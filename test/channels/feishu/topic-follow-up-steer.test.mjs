import assert from 'node:assert/strict';
import test from 'node:test';
import { FeishuHarnessBridge } from '../../../src/channels/feishu/bridge.mjs';
import { isFeishuTopicFollowUp } from '../../../src/channels/feishu/bridge/command-format.mjs';

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test('topic parent and root links are follow-ups, a bare topic root is not', () => {
  assert.equal(isFeishuTopicFollowUp({ message: {
    message_id: 'om_follow', thread_id: 'omt_1', parent_id: 'om_root', root_id: 'om_root',
  } }), true);
  assert.equal(isFeishuTopicFollowUp({ message: {
    message_id: 'om_root', thread_id: 'omt_1',
  } }), false);
  assert.equal(isFeishuTopicFollowUp({ message: {
    message_id: 'om_quote', parent_id: 'om_root',
  } }), false);
});

test('a topic follow-up while the first turn is running steers instead of opening another ask', async () => {
  const sessions = new Map([['group:oc_chat:thread:omt_busy', 'session-topic']]);
  const seen = new Set();
  const asked = [];
  const steered = [];
  const hold = deferred();
  const started = deferred();
  let active = false;
  const bridge = new FeishuHarnessBridge({
    client: { im: { v1: { message: {
      reply: async () => ({ code: 0, data: { message_id: 'om_reply', thread_id: 'omt_busy' } }),
      create: async () => ({ code: 0, data: { message_id: 'om_create', thread_id: 'omt_busy' } }),
      patch: async () => ({ code: 0 }),
    } } } },
    channel: {},
    harness: {
      ensureRunning: async () => true,
      currentBusyMessageMode: () => 'steer',
      workspaceSession: () => ({
        sessionExists: async () => true,
        ask: async (_session, text) => {
          asked.push(text);
          active = true;
          started.resolve();
          await hold.promise;
          active = false;
          return '第一轮完成';
        },
        steerActiveTurn: async (text) => {
          if (!active) return false;
          steered.push(text);
          return true;
        },
      }),
    },
    state: {
      hasSeen: (id) => seen.has(id),
      markSeen: async (id) => { seen.add(id); },
      sessionFor: (key) => sessions.get(key) ?? null,
      setSession: async (key, sessionId) => { sessions.set(key, sessionId); },
      topicRootFor: () => null,
    },
    status: { messagesReceived: 0, messagesReplied: 0, messagesRejected: 0 },
    allowedSenderOpenIds: new Set(['ou_user']),
    botOpenId: 'ou_bot',
    groupResponseMode: 'mention',
    mentionTopicReply: true,
    logger: { warn() {}, error() {}, info() {} },
  });

  const first = bridge.accept({
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_user' } },
    message: {
      message_id: 'om_root', message_type: 'text', chat_type: 'group', chat_id: 'oc_chat',
      thread_id: 'omt_busy', mentions: [{ id: { open_id: 'ou_bot' } }],
      content: JSON.stringify({ text: '@_user_1 先看仓库' }),
    },
  });
  await started.promise;
  await bridge.accept({
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_user' } },
    message: {
      message_id: 'om_follow', message_type: 'text', chat_type: 'group', chat_id: 'oc_chat',
      thread_id: 'omt_busy', parent_id: 'om_root', root_id: 'om_root',
      mentions: [{ id: { open_id: 'ou_bot' } }],
      content: JSON.stringify({ text: '@_user_1 顺便看看另一个机器人' }),
    },
  });
  assert.equal(steered.length, 1);
  assert.match(steered[0], /顺便看看另一个机器人/);
  assert.equal(asked.length, 1);
  hold.resolve();
  await first;
  await bridge.waitForIdle();
  assert.equal(asked.length, 1);
});
