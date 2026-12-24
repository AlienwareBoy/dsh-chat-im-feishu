import { bridgeOnHarnessEvent, bridgeCompensateMissedEvents, bridgeCompensateSession } from './completion.mjs';
import { bridgeCheckMirror } from './session-mirror.mjs';
import { COMPLETION_OBSERVATION_TTL_MS, MAX_OBSERVED_COMPLETIONS_PER_SESSION, MAX_OBSERVED_COMPLETION_SESSIONS, MAX_OBSERVED_COMPLETIONS } from './settings.mjs';
import { t } from '../../shared/i18n.mjs';
import { bridgeVisibleSessions, bridgeRememberMenu } from './navigation.mjs';
import { validLastSeq, watchBoundary } from './history.mjs';
import { nonEmptyString, safeErrorText } from './format.mjs';
import { bridgeCardDataSignal } from './fast-command.mjs';
import { bridgeSend } from './outbound.mjs';
import { MAX_WATCHES_PER_KEY } from '../state-store.mjs';
import { bridgeSendCard } from './card-transport.mjs';
import { watchListCard } from '../feishu-cards.mjs';

export function bridgeEnsureEventWatcher(bridgeCtx) {
  if (bridgeCtx.eventWatcher) return;
  if (typeof bridgeCtx.harness?.watchHarnessEvents !== 'function') {
    bridgeCtx.logger.warn?.('[dsh-feishu] harness lacks watchHarnessEvents; session-sync mirror disabled');
    return;
  }
  if (bridgeCtx.signal?.aborted) return;
  const signal = bridgeCtx.signal ?? new AbortController().signal;
  try {
    bridgeCtx.eventWatcher = bridgeCtx.harness.watchHarnessEvents({
      signal,
      onSessionEvent: (payload) => {
        bridgeOnHarnessEvent(bridgeCtx, payload);
      },
      onReconnect: () => {
        void bridgeCompensateMissedEvents(bridgeCtx);
        void bridgeCtx.deferred.resume();
        for (const mirror of bridgeCtx.sessionSyncTurns.values()) {
          if (!mirror.finishedAt) void bridgeCheckMirror(bridgeCtx, mirror);
        }
      },
    });
    Promise.resolve(bridgeCtx.eventWatcher).catch((error) => {
      if (!signal.aborted) {
        bridgeCtx.logger.warn?.('[dsh-feishu] event watcher stopped:', error.message);
      }
    });
  } catch (error) {
    bridgeCtx.eventWatcher = null;
    bridgeCtx.logger.warn?.('[dsh-feishu] event watcher failed to start:', error.message);
  }
}

export function bridgeQueueEventTask(bridgeCtx, sessionId, task) {
  const previous = bridgeCtx.eventTails.get(sessionId) ?? Promise.resolve();
  let next;
  next = previous.then(task, task).catch((error) => {
    if (!bridgeCtx.signal?.aborted) {
      bridgeCtx.logger.warn?.('[dsh-feishu] completion event failed:', error.message);
    }
  }).finally(() => {
    if (bridgeCtx.eventTails.get(sessionId) === next) bridgeCtx.eventTails.delete(sessionId);
  });
  bridgeCtx.eventTails.set(sessionId, next);
  return next;
}

export function bridgePruneObservedCompletionEvents(bridgeCtx, now = Date.now()) {
  let total = 0;
  for (const [sessionId, observed] of bridgeCtx.observedCompletionEvents) {
    for (const [seq, record] of observed) {
      if (!Number.isSafeInteger(record?.arrivalAt)
        || record.arrivalAt < 0
        || record.arrivalAt + COMPLETION_OBSERVATION_TTL_MS <= now) {
        observed.delete(seq);
      }
    }
    while (observed.size > MAX_OBSERVED_COMPLETIONS_PER_SESSION) {
      const oldest = observed.keys().next().value;
      if (oldest === undefined) break;
      observed.delete(oldest);
    }
    if (observed.size === 0) bridgeCtx.observedCompletionEvents.delete(sessionId);
    else total += observed.size;
  }
  while (bridgeCtx.observedCompletionEvents.size > MAX_OBSERVED_COMPLETION_SESSIONS) {
    const oldestSessionId = bridgeCtx.observedCompletionEvents.keys().next().value;
    if (oldestSessionId === undefined) break;
    total -= bridgeCtx.observedCompletionEvents.get(oldestSessionId)?.size ?? 0;
    bridgeCtx.observedCompletionEvents.delete(oldestSessionId);
  }
  while (total > MAX_OBSERVED_COMPLETIONS) {
    const oldestSessionId = bridgeCtx.observedCompletionEvents.keys().next().value;
    if (oldestSessionId === undefined) break;
    const observed = bridgeCtx.observedCompletionEvents.get(oldestSessionId);
    const oldestSeq = observed?.keys().next().value;
    if (oldestSeq === undefined) {
      bridgeCtx.observedCompletionEvents.delete(oldestSessionId);
      continue;
    }
    observed.delete(oldestSeq);
    total -= 1;
    if (observed.size === 0) bridgeCtx.observedCompletionEvents.delete(oldestSessionId);
  }
}

export function bridgeRecordObservedCompletion(bridgeCtx, sessionId, event, now = Date.now()) {
  bridgePruneObservedCompletionEvents(bridgeCtx, now);
  let observed = bridgeCtx.observedCompletionEvents.get(sessionId);
  if (!observed) observed = new Map();
  const rawReason = event?.data?.reason;
  const reason = typeof rawReason === 'string'
    ? rawReason
    : typeof rawReason?.kind === 'string'
      ? { kind: rawReason.kind }
      : null;
  observed.delete(event.seq);
  observed.set(event.seq, {
    arrivalAt: now,
    event: {
      type: 'turn/end',
      seq: event.seq,
      ...(Number.isSafeInteger(event.time) && event.time >= 0 ? { time: event.time } : {}),
      data: { reason },
    },
  });
  // Refresh the session as a unit so both session and entry eviction are LRU.
  bridgeCtx.observedCompletionEvents.delete(sessionId);
  bridgeCtx.observedCompletionEvents.set(sessionId, observed);
  bridgePruneObservedCompletionEvents(bridgeCtx, now);
}

/**
 * Resolve a /watch target READ-ONLY: a session id is validated against
 * the registered workspaces' listings, an index against the current
 * workspace. Nothing is bound and no workspace is switched.
 */
export async function bridgeResolveWatchTarget(bridgeCtx, target, { workspaceHint = null, signal = bridgeCtx.signal } = {}) {
  if (typeof target !== 'string' || target === '') {
    return { error: t('用法：/watch <Session ID 或当前工作区序号>') };
  }
  const numeric = /^\d{1,4}$/.test(target) ? Number(target) : null;
  const currentPath = typeof bridgeCtx.harness?.currentWorkspace === 'function'
    ? bridgeCtx.harness.currentWorkspace()
    : null;
  const listSessions = async (workspace) => {
    const listed = await bridgeCtx.harness.listWorkspaceSessions(workspace, { signal });
    return Array.isArray(listed?.sessions) ? listed.sessions : [];
  };
  if (numeric !== null) {
    if (!currentPath) return { error: t('当前机器人没有可用的工作区，无法按序号解析会话。') };
    const sessions = bridgeVisibleSessions(bridgeCtx, await listSessions(currentPath));
    const session = sessions[numeric - 1];
    if (!session?.sessionId) {
      return { error: t('当前工作区只有 {count} 个会话。', { count: sessions.length }) };
    }
    return {
      sessionId: session.sessionId,
      title: session.title ?? t('暂无标题'),
      workspace: currentPath,
      ...(validLastSeq(session.lastSeq) ? { lastSeq: session.lastSeq } : {}),
    };
  }
  let paths;
  if (nonEmptyString(workspaceHint)) {
    paths = [workspaceHint];
  } else {
    const extraPaths = typeof bridgeCtx.harness?.listWorkspaces === 'function'
      ? (await bridgeCtx.harness.listWorkspaces({ signal })).filter((path) => path !== currentPath)
      : [];
    paths = [currentPath, ...extraPaths].filter(Boolean);
  }
  for (const workspace of paths) {
    const sessions = await listSessions(workspace);
    const session = sessions.find((candidate) => candidate.sessionId === target);
    if (session) {
      return {
        sessionId: target,
        title: session.title ?? t('暂无标题'),
        workspace,
        ...(validLastSeq(session.lastSeq) ? { lastSeq: session.lastSeq } : {}),
      };
    }
  }
  return { error: t('没有找到这个会话，请用 /sessionlist 查看可用会话。') };
}

export async function bridgeFreshWatchTargets(bridgeCtx, workspace) {
  const selectedWorkspace = nonEmptyString(workspace)
    ?? (typeof bridgeCtx.harness?.currentWorkspace === 'function'
      ? nonEmptyString(bridgeCtx.harness.currentWorkspace())
      : null);
  if (!selectedWorkspace || typeof bridgeCtx.harness?.listWorkspaceSessions !== 'function') {
    return new Map();
  }
  const listed = await bridgeCtx.harness.listWorkspaceSessions(
    selectedWorkspace,
    { signal: bridgeCardDataSignal(bridgeCtx) },
  );
  return new Map(bridgeVisibleSessions(bridgeCtx, Array.isArray(listed?.sessions) ? listed.sessions : [])
    .filter((session) => nonEmptyString(session?.sessionId))
    .map((session) => [session.sessionId, {
      sessionId: session.sessionId,
      title: session.title ?? session.name ?? t('暂无标题'),
      workspace: selectedWorkspace,
      ...(validLastSeq(session.lastSeq) ? { lastSeq: session.lastSeq } : {}),
    }]));
}

export function bridgeScheduleCompensation(bridgeCtx, sessionId) {
  const pending = bridgeCtx.pendingCompensations.get(sessionId);
  if (pending) {
    pending.requested = true;
    return pending.promise;
  }
  const state = { requested: true, promise: null };
  bridgeCtx.pendingCompensations.set(sessionId, state);
  state.promise = Promise.resolve().then(async () => {
    try {
      // A watch can be persisted after an in-progress compensation already
      // snapshotted its keys. Remember that request and run one trailing pass.
      do {
        state.requested = false;
        await bridgeQueueEventTask(bridgeCtx, sessionId, () => bridgeCompensateSession(bridgeCtx, sessionId));
      } while (state.requested && !bridgeCtx.signal?.aborted);
    } finally {
      if (bridgeCtx.pendingCompensations.get(sessionId) === state) {
        bridgeCtx.pendingCompensations.delete(sessionId);
      }
    }
  });
  return state.promise;
}

export async function bridgeRunWatch(bridgeCtx, key, chatId, target, {
  notify = true,
  validatedTarget = null,
  workspaceHint = null,
  replyTo = null,
} = {}) {
  const watchRequestedAt = Date.now();
  const reply = async (message) => {
    if (!notify) return;
    await bridgeSend(bridgeCtx, chatId, message, { replyTo }).catch((error) => {
      bridgeCtx.logger.warn?.('[dsh-feishu] watch notification failed:', error.message);
    });
  };
  bridgeEnsureEventWatcher(bridgeCtx);
  if (typeof bridgeCtx.state?.setWatch !== 'function') {
    await reply(t('当前状态存储不支持关注。'));
    return { ok: false, changed: false, reason: 'unsupported' };
  }
  let resolved;
  try {
    resolved = validatedTarget?.sessionId === target
      ? validatedTarget
      : await bridgeResolveWatchTarget(bridgeCtx, target, {
        workspaceHint,
        signal: workspaceHint ? bridgeCardDataSignal(bridgeCtx) : bridgeCtx.signal,
      });
  } catch (error) {
    await reply(t('无法解析会话：{message}', { message: safeErrorText(error) }));
    return { ok: false, changed: false, reason: 'resolve' };
  }
  if (resolved.error) {
    await reply(resolved.error);
    return { ok: false, changed: false, reason: 'not-found' };
  }
  const existing = bridgeCtx.state.watchEntries?.(key) ?? [];
  const existingEntry = existing.find((entry) => entry.sessionId === resolved.sessionId);
  if (!existingEntry && existing.length >= MAX_WATCHES_PER_KEY) {
    await reply(t('每个聊天最多关注 {count} 个会话。', { count: MAX_WATCHES_PER_KEY }));
    return { ok: false, changed: false, reason: 'limit' };
  }
  const lastSeq = validLastSeq(existingEntry?.lastSeq)
    ? existingEntry.lastSeq
    : validLastSeq(resolved.lastSeq)
      ? resolved.lastSeq
      : null;
  // session.list's projection asOfSeq can be stale for a cold session. Every
  // new watch therefore keeps a durable wall-clock boundary; lastSeq is only
  // a lower bound for the history scan. Existing settled and legacy entries
  // keep their prior semantics when /watch is repeated.
  const existingBoundary = watchBoundary(existingEntry);
  const watchStartedAt = existingBoundary ?? (existingEntry ? null : watchRequestedAt);
  try {
    await bridgeCtx.state.setWatch(key, {
      sessionId: resolved.sessionId,
      title: resolved.title,
      chatId,
      lastSeq,
      ...(watchStartedAt !== null ? { watchStartedAt } : {}),
      // Remember where the watch was created so completion pushes can be
      // delivered as replies inside the same Feishu topic.
      ...(replyTo
        ? { replyToMessageId: replyTo }
        : existingEntry?.replyToMessageId
          ? { replyToMessageId: existingEntry.replyToMessageId }
          : {}),
    });
  } catch (error) {
    await reply(t('关注失败：{message}', { message: safeErrorText(error) }));
    return { ok: false, changed: false, reason: 'persist' };
  }
  // Always compensate a newly created or still-unsettled watch. This closes
  // both target-list and durable-persistence windows.
  if (!existingEntry || watchStartedAt !== null || !validLastSeq(lastSeq)) {
    void bridgeScheduleCompensation(bridgeCtx, resolved.sessionId);
  }
  await reply(t('已关注会话「{title}」，任务完成会推送结果。', { title: String(resolved.title).replace(/\s+/gu, ' ') }));
  return { ok: true, changed: !existingEntry, entry: bridgeCtx.state.watchEntry?.(key, resolved.sessionId) };
}

export async function bridgeRunUnwatch(bridgeCtx, key, chatId, target, { notify = true, replyTo = null } = {}) {
  const reply = async (message) => {
    if (!notify) return;
    await bridgeSend(bridgeCtx, chatId, message, { replyTo }).catch((error) => {
      bridgeCtx.logger.warn?.('[dsh-feishu] unwatch notification failed:', error.message);
    });
  };
  if (typeof bridgeCtx.state?.removeWatch !== 'function') {
    return { ok: false, changed: false, reason: 'unsupported' };
  }
  const entries = bridgeCtx.state.watchEntries?.(key) ?? [];
  const entry = typeof target === 'string' && /^\d{1,4}$/.test(target)
    ? entries[Number(target) - 1]
    : entries.find((candidate) => candidate.sessionId === target);
  if (!entry) {
    await reply(t('关注列表里没有这个会话，回复 /watchlist 查看。'));
    return { ok: true, changed: false, reason: 'absent' };
  }
  try {
    await bridgeCtx.state.removeWatch(key, entry.sessionId);
    bridgeCtx.failedWatchSeqs.delete(`${key}\0${entry.sessionId}`);
  } catch (error) {
    await reply(t('取消失败：{message}', { message: safeErrorText(error) }));
    return { ok: false, changed: false, reason: 'persist' };
  }
  await reply(t('已取消关注「{title}」。', { title: String(entry.title ?? '').replace(/\s+/gu, ' ') }));
  return { ok: true, changed: true, entry };
}

export async function bridgeShowWatchList(bridgeCtx, key, chatId, { updateMessageId = null, replyTo = null } = {}) {
  const entries = bridgeCtx.state.watchEntries?.(key) ?? [];
  // 收集可选会话（用于「添加关注」多选下拉）；失败则传空数组 → 只渲染移除/列表。
  let availableSessions = [];
  let currentWorkspace = null;
  try {
    currentWorkspace = typeof bridgeCtx.harness?.currentWorkspace === 'function'
      ? bridgeCtx.harness.currentWorkspace()
      : null;
    if (currentWorkspace && typeof bridgeCtx.harness?.listWorkspaceSessions === 'function') {
      const listed = await bridgeCtx.harness.listWorkspaceSessions(
        currentWorkspace,
        { signal: bridgeCardDataSignal(bridgeCtx) },
      );
      availableSessions = bridgeVisibleSessions(bridgeCtx,
        Array.isArray(listed?.sessions) ? listed.sessions : [],
      )
        .map((session) => ({
          sessionId: session.sessionId,
          title: session.title ?? session.name ?? session.sessionId,
        }));
    }
  } catch { /* add-select section degrades to remove-only */ }
  bridgeRememberMenu(bridgeCtx, key, { kind: 'watches', entries });
  await bridgeSendCard(bridgeCtx,
    chatId,
    watchListCard(entries, availableSessions),
    {
      key,
      updateMessageId,
      replyTo,
      sessionWorkspace: currentWorkspace,
    },
  );
}
