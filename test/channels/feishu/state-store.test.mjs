import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { StateStore } from '../../../src/channels/feishu/state-store.mjs';

test('StateStore persists sessions and dedupe ids', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-state-'));
  const path = join(dir, 'state.json');
  const first = await new StateStore(path).load();
  await first.setSession('group:one', 'session-one');
  await first.markSeen('message-one');

  const second = await new StateStore(path).load();
  assert.equal(second.sessionFor('group:one'), 'session-one');
  assert.equal(second.hasSeen('message-one'), true);
  assert.equal(JSON.parse(await readFile(path, 'utf8')).version, 1);
});

test('StateStore resumes writes after a rename failure and persists queued changes', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-state-recovery-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'state.json');
  const backup = join(dir, 'state.backup.json');
  const store = await new StateStore(path).load();
  await store.setSession('group:one', 'session-before');

  // A directory at the destination makes rename fail on every supported OS.
  await rename(path, backup);
  await mkdir(path);
  await assert.rejects(store.markSeen('message-failed'), (error) => error.syscall === 'rename');
  assert.deepEqual(JSON.parse(await readFile(backup, 'utf8')).seenMessageIds, []);
  assert.deepEqual(JSON.parse(await readFile(`${path}.tmp`, 'utf8')).seenMessageIds, ['message-failed']);

  await rm(path, { recursive: true });
  await rename(backup, path);
  // Reuse the same instance: recovery must not depend on a bot restart.
  await Promise.all([
    store.markSeen('message-after'),
    store.setSession('group:one', 'session-after'),
    store.markSeen('message-last'),
  ]);

  const reloaded = await new StateStore(path).load();
  assert.equal(reloaded.sessionFor('group:one'), 'session-after');
  assert.deepEqual(reloaded.snapshot().seenMessageIds, [
    'message-failed', 'message-after', 'message-last',
  ]);
});

test('StateStore keeps a fixed window of seen ids across eviction and reload', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-state-seen-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'state.json');
  const store = await new StateStore(path).load();
  await Promise.all(Array.from({ length: 1_002 }, (_, index) => store.markSeen(`message-${index}`)));
  assert.equal(store.hasSeen('message-1'), false);
  assert.equal(store.hasSeen('message-2'), true);
  assert.equal(store.hasSeen('message-1001'), true);

  // An evicted id may be seen again; it then becomes the newest entry.
  await store.markSeen('message-0');
  assert.equal(store.hasSeen('message-0'), true);
  assert.equal(store.hasSeen('message-2'), false);

  const reloaded = await new StateStore(path).load();
  assert.equal(reloaded.hasSeen('message-1'), false);
  assert.equal(reloaded.hasSeen('message-0'), true);
  assert.equal(reloaded.snapshot().seenMessageIds.length, 1_000);
});

test('StateStore coalesces concurrent mutations instead of writing once per mutation', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-state-coalesce-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'state.json');
  // A payload large enough for a single write to take measurable time.
  const sessions = Object.fromEntries(
    Array.from({ length: 60_000 }, (_, index) => [`group:${index}`, `session-${index}`]),
  );
  await writeFile(path, JSON.stringify({ version: 1, sessions, seenMessageIds: [], watches: {} }));
  const store = await new StateStore(path).load();

  const singleStarted = performance.now();
  await store.setSession('group:single', 'session-single');
  const singleWriteMs = performance.now() - singleStarted;

  const batchStarted = performance.now();
  await Promise.all(Array.from({ length: 200 }, (_, index) => store.markSeen(`message-${index}`)));
  const batchMs = performance.now() - batchStarted;

  // The write already in flight plus one trailing write; never 200 × a single write.
  assert.ok(
    batchMs < singleWriteMs * 12,
    `200 concurrent mutations took ${batchMs.toFixed(1)}ms; one write takes ${singleWriteMs.toFixed(1)}ms`,
  );
  const reloaded = await new StateStore(path).load();
  assert.equal(reloaded.snapshot().seenMessageIds.length, 200);
  assert.equal(reloaded.sessionFor('group:single'), 'session-single');
});

test('StateStore resolves a mutation only after the disk file contains it', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-state-durable-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'state.json');
  const store = await new StateStore(path).load();
  // Both arrive before any write has finished, so they share one write loop.
  const first = store.setSession('group:one', 'session-one');
  const second = store.markSeen('message-late');
  await second;
  const persisted = JSON.parse(await readFile(path, 'utf8'));
  assert.deepEqual(persisted.seenMessageIds, ['message-late']);
  assert.equal(persisted.sessions['group:one'], 'session-one');
  await first;
});

test('StateStore persists managed-topic roots (thread_id → root message)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-state-topics-'));
  const path = join(dir, 'state.json');
  const first = await new StateStore(path).load();
  assert.equal(first.topicRootFor('omt_missing'), null);
  await first.setTopic('omt_created', { rootMessageId: 'om_root', chatId: 'oc_group' });
  assert.deepEqual(first.topicRootFor('omt_created'), { rootMessageId: 'om_root', chatId: 'oc_group' });
  await first.setTopic('omt_second', { rootMessageId: 'om_root2', chatId: 'oc_group' });

  const second = await new StateStore(path).load();
  assert.deepEqual(second.topicRootFor('omt_created'), { rootMessageId: 'om_root', chatId: 'oc_group' });
  assert.deepEqual(second.topicRootFor('omt_second'), { rootMessageId: 'om_root2', chatId: 'oc_group' });
  assert.equal(second.topicRootFor('omt_missing'), null);
});

test('StateStore loads legacy documents without a topics field', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-state-legacy-'));
  const path = join(dir, 'state.json');
  const { writeFile } = await import('node:fs/promises');
  await writeFile(path, JSON.stringify({ version: 1, sessions: {}, seenMessageIds: [], watches: {} }), 'utf8');
  const store = await new StateStore(path).load();
  assert.equal(store.topicRootFor('omt_anything'), null);
  await store.setTopic('omt_created', { rootMessageId: 'om_root', chatId: 'oc_group' });
  assert.deepEqual(store.topicRootFor('omt_created'), { rootMessageId: 'om_root', chatId: 'oc_group' });
});

test('separate bot StateStores isolate identical conversations and message ids', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-state-bots-'));
  const alpha = await new StateStore(join(dir, 'bot-alpha', 'state.json')).load();
  const beta = await new StateStore(join(dir, 'bot-beta', 'state.json')).load();

  await alpha.setSession('p2p:ou_same', 'session-alpha');
  await beta.setSession('p2p:ou_same', 'session-beta');
  await alpha.markSeen('om_same');

  assert.equal(alpha.sessionFor('p2p:ou_same'), 'session-alpha');
  assert.equal(beta.sessionFor('p2p:ou_same'), 'session-beta');
  assert.equal(alpha.hasSeen('om_same'), true);
  assert.equal(beta.hasSeen('om_same'), false);
});

test('StateStore persists deferred delivery entries (round-trip and filters)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-state-deferred-'));
  const path = join(dir, 'state.json');
  const store = await new StateStore(path).load();

  await store.putDeferred({
    id: 'k s1 3', key: 'k', chatId: 'oc', replyToMessageId: null, sessionId: 's1',
    turn: 3, afterSeq: 5, lastSeenEndSeq: -1, attempts: 0, status: 'pending', createdAt: 1,
  });
  await store.putDeferred({
    id: 'k s2 any', key: 'k', chatId: 'oc', replyToMessageId: null, sessionId: 's2',
    turn: null, afterSeq: -1, lastSeenEndSeq: -1, attempts: 0, status: 'pending', createdAt: 2,
  });

  assert.equal(store.deferredEntries().length, 2);

  const patched = await store.patchDeferred('k s1 3', { lastSeenEndSeq: 9 });
  assert.equal(patched.lastSeenEndSeq, 9);
  assert.equal(store.deferredEntries()[0].lastSeenEndSeq, 9);

  await store.removeDeferred('k s1 3');
  assert.deepEqual(store.deferredEntries().map((entry) => entry.sessionId), ['s2']);

  const reopened = await new StateStore(path).load();
  assert.deepEqual(reopened.deferredEntries().map((entry) => entry.id), ['k s2 any']);
});

test('StateStore rejects malformed deferred entries and unknown patches', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-state-deferred-bad-'));
  const store = await new StateStore(join(dir, 'state.json')).load();
  await assert.rejects(() => store.putDeferred({ id: 'x', key: 'k' }), TypeError);
  assert.equal(await store.patchDeferred('missing id', { attempts: 1 }), null);
});

test('StateStore loads legacy documents without a deferred field', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-state-deferred-legacy-'));
  const path = join(dir, 'state.json');
  const { writeFile } = await import('node:fs/promises');
  await writeFile(path, JSON.stringify({ version: 1, sessions: {}, seenMessageIds: [], watches: {} }), 'utf8');
  const store = await new StateStore(path).load();
  assert.deepEqual(store.deferredEntries(), []);
});
