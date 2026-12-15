import { deferredStateAccess, normalizeDeferredState } from '../shared/deferred-state.mjs';
import { createSessionRingSupport, normalizePendingTitles, normalizeSessionRings } from '../shared/session-ring-support.mjs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const EMPTY_STATE = Object.freeze({
  version: 1,
  sessions: {},
  seenMessageIds: [],
  watches: {},
  deferred: {},
  includeArchivedSessions: false,
  topics: {},
  mirrors: {},
  /** Buzz the requester in-app when a task longer than three minutes finishes. */
  longTaskUrgent: true,
});

/** One conversation key may watch at most this many sessions. */
export const MAX_WATCHES_PER_KEY = 20;

/** A persisted watch entry: the watched session plus its delivery target. */
function validWatchEntry(value) {
  return value
    && typeof value === 'object'
    && typeof value.sessionId === 'string' && value.sessionId.length > 0
    && typeof value.chatId === 'string' && value.chatId.length > 0;
}

export class StateStore {
  #path;
  #state = structuredClone(EMPTY_STATE);
  /** `seenMessageIds` mirrored as a Set so hasSeen() is O(1) instead of a 1000-element scan. */
  #seen = new Set();
  /** Bumped by every persist() request; the disk file is "caught up" once the newest pass covers it. */
  #revision = 0;
  #writer = null;
  #waiters = [];
  #dirReady = null;
  #deferred = deferredStateAccess(() => this.#state, () => this.#persist());

  constructor(path) {
    this.#path = path;
    // The navigation ring is a view over this store's state, shared with the
    // channels that inherit `ConversationStateStore`.
    Object.assign(this, createSessionRingSupport({
      state: () => this.#state,
      persist: () => this.#persist(),
    }));
  }

  async load() {
    try {
      const parsed = JSON.parse(await readFile(this.#path, 'utf8'));
      this.#state = {
        version: 1,
        sessions: parsed.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {},
        seenMessageIds: Array.isArray(parsed.seenMessageIds) ? parsed.seenMessageIds.slice(-1000) : [],
        watches: parsed.watches && typeof parsed.watches === 'object' ? parsed.watches : {},
        deferred: normalizeDeferredState(parsed.deferred),
        includeArchivedSessions: typeof parsed.includeArchivedSessions === 'boolean'
          ? parsed.includeArchivedSessions
          : false,
        topics: parsed.topics && typeof parsed.topics === 'object' ? parsed.topics : {},
        mirrors: parsed.mirrors && typeof parsed.mirrors === 'object' ? parsed.mirrors : {},
        // A state file written before the navigation ring existed loads unchanged.
        ...(Object.keys(normalizeSessionRings(parsed.rings)).length
          ? { rings: normalizeSessionRings(parsed.rings) }
          : {}),
        ...(Object.keys(normalizePendingTitles(parsed.pendingTitles)).length
          ? { pendingTitles: normalizePendingTitles(parsed.pendingTitles) }
          : {}),
        longTaskUrgent: parsed.longTaskUrgent !== false,
      };
      this.#seen = new Set(this.#state.seenMessageIds);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      await this.#persist();
    }
    return this;
  }

  deferredEntries() { return this.#deferred.entries(); }
  putDeferred(entry) { return this.#deferred.put(entry); }
  patchDeferred(id, patch) { return this.#deferred.patch(id, patch); }
  removeDeferred(id) { return this.#deferred.remove(id); }

  // ── Mirrors (persisted: open session-sync cards, recovered at startup) ──
  setMirror(sessionId, entry) {
    this.#state.mirrors[sessionId] = entry;
    return this.#persist();
  }

  clearMirror(sessionId) {
    delete this.#state.mirrors[sessionId];
    return this.#persist();
  }

  mirrorEntries() {
    return Object.entries(this.#state.mirrors ?? {});
  }

  sessionFor(key) {
    return this.#state.sessions[key] ?? null;
  }

  async setSession(key, sessionId) {
    this.#state.sessions[key] = sessionId;
    await this.#persist();
  }

  async clearSession(key) {
    delete this.#state.sessions[key];
    await this.#persist();
  }

  async clearSessions() {
    this.#state.sessions = {};
    await this.#persist();
  }

  hasSeen(messageId) {
    return this.#seen.has(messageId);
  }

  async markSeen(messageId) {
    if (this.hasSeen(messageId)) return;
    const ids = this.#state.seenMessageIds;
    ids.push(messageId);
    this.#seen.add(messageId);
    if (ids.length > 1000) {
      for (const evicted of ids.splice(0, ids.length - 1000)) this.#seen.delete(evicted);
    }
    await this.#persist();
  }

  snapshot() {
    return structuredClone(this.#state);
  }

  // ── Watches (persisted: surviving restarts) ─────────────────────────────

  watchEntries(key) {
    const list = this.#state.watches[key];
    return Array.isArray(list) ? list.filter(validWatchEntry) : [];
  }

  watchEntry(key, sessionId) {
    return this.watchEntries(key).find((entry) => entry.sessionId === sessionId) ?? null;
  }

  async setWatch(key, entry) {
    const list = this.#state.watches[key] ?? [];
    const index = list.findIndex((existing) => existing.sessionId === entry.sessionId);
    if (index === -1) {
      if (list.length >= MAX_WATCHES_PER_KEY) list.shift();
      list.push(entry);
    } else {
      list[index] = entry;
    }
    this.#state.watches[key] = list;
    await this.#persist();
  }

  async removeWatch(key, sessionId) {
    const list = this.#state.watches[key] ?? [];
    this.#state.watches[key] = list.filter((entry) => entry.sessionId !== sessionId);
    await this.#persist();
  }

  async clearWatches(key) {
    delete this.#state.watches[key];
    await this.#persist();
  }

  /** Every conversation key currently watching the given session. */
  keysWatching(sessionId) {
    return Object.entries(this.#state.watches)
      .filter(([, list]) => Array.isArray(list) && list.some((entry) => validWatchEntry(entry) && entry.sessionId === sessionId))
      .map(([key]) => key);
  }

  /** Unique watched session ids across all keys (restart compensation). */
  watchedSessionIds() {
    const ids = new Set();
    for (const list of Object.values(this.#state.watches)) {
      if (!Array.isArray(list)) continue;
      for (const entry of list) if (validWatchEntry(entry)) ids.add(entry.sessionId);
    }
    return [...ids];
  }

  // ── Deferred delivery (persisted: surviving restarts) ───────────────────

  // ── Managed Feishu topics (thread_id → root message, persisted) ────────

  topicRootFor(threadId) {
    const entry = this.#state.topics[threadId];
    return entry && typeof entry === 'object'
      && typeof entry.rootMessageId === 'string' && entry.rootMessageId.length > 0
      && typeof entry.chatId === 'string' && entry.chatId.length > 0
      ? { rootMessageId: entry.rootMessageId, chatId: entry.chatId }
      : null;
  }

  async setTopic(threadId, root) {
    const validRoot = root && typeof root === 'object'
      && typeof root.rootMessageId === 'string' && root.rootMessageId.length > 0
      && typeof root.chatId === 'string' && root.chatId.length > 0;
    if (!validRoot) throw new TypeError('Invalid Feishu topic root');
    this.#state.topics[threadId] = {
      rootMessageId: root.rootMessageId,
      chatId: root.chatId,
    };
    await this.#persist();
  }

  // ── Session-list archived policy (per bot) ───────────────────

  includesArchivedSessions() {
    return this.#state.includeArchivedSessions === true;
  }

  async setIncludeArchivedSessions(include) {
    this.#state.includeArchivedSessions = include === true;
    await this.#persist();
  }

  // ── Long-task urgent (per bot, persisted) ──────────────────────────────

  longTaskUrgentEnabled() {
    return this.#state.longTaskUrgent !== false;
  }

  async setLongTaskUrgent(enabled) {
    this.#state.longTaskUrgent = enabled === true;
    await this.#persist();
  }

  /**
   * A mutation is on disk once the promise returned here resolves. Writes are
   * coalesced rather than queued one per mutation: while one write is in
   * flight, every mutation that arrives shares a single trailing write.
   */
  #persist() {
    const target = ++this.#revision;
    if (!this.#writer) this.#writer = this.#runWriteLoop();
    return new Promise((resolve, reject) => {
      this.#waiters.push({ target, resolve, reject });
    });
  }

  #runWriteLoop() {
    const pass = () => {
      const target = this.#revision;
      const snapshot = JSON.stringify(this.#state, null, 2) + '\n';
      return this.#writeToDisk(snapshot).then(
        () => {
          this.#settleWaiters(null, target);
          if (target === this.#revision) {
            this.#writer = null;
            return;
          }
          return pass();
        },
        (error) => {
          // Only the revisions this pass captured share its failure; newer ones get their own write.
          this.#settleWaiters(error, target);
          if (target === this.#revision) {
            this.#writer = null;
            return;
          }
          return pass();
        },
      );
    };
    return pass();
  }

  #settleWaiters(error, coveredRevision) {
    const waiting = [];
    for (const waiter of this.#waiters) {
      if (waiter.target > coveredRevision) {
        waiting.push(waiter);
      } else if (error) {
        waiter.reject(error);
      } else {
        waiter.resolve();
      }
    }
    this.#waiters = waiting;
  }

  async #writeToDisk(snapshot) {
    if (!this.#dirReady) {
      this.#dirReady = mkdir(dirname(this.#path), { recursive: true, mode: 0o700 })
        .catch((error) => {
          this.#dirReady = null;
          throw error;
        });
    }
    await this.#dirReady;
    const temporary = `${this.#path}.tmp`;
    await writeFile(temporary, snapshot, { encoding: 'utf8', mode: 0o600 });
    await rename(temporary, this.#path);
  }
}
