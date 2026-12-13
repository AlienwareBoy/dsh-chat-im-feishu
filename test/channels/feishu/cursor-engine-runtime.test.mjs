import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  askWithCursorAgent,
  createCursorAgentStore,
  cursorEngineUserMessage,
  isCursorEngine,
  resolveCursorSdkModelId,
  CURSOR_ENGINE_AUTH,
} from '../../../src/channels/feishu/cursor-engine-runtime.mjs';

test('resolveCursorSdkModelId maps catalog ids', () => {
  assert.equal(resolveCursorSdkModelId('auto'), 'auto');
  assert.equal(resolveCursorSdkModelId('other'), 'auto');
  assert.equal(resolveCursorSdkModelId('grok-4.7'), 'grok-4.7');
  assert.equal(resolveCursorSdkModelId('composer-2.5'), 'composer-2.5');
});

test('isCursorEngine reads normalized mode', () => {
  assert.equal(isCursorEngine({ engine: 'cursor', cursorModel: 'auto' }), true);
  assert.equal(isCursorEngine({ engine: 'deepseek' }), false);
  assert.equal(isCursorEngine(null), false);
});

test('cursor agent store persists and clears bindings', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cursor-agents-'));
  const path = join(dir, 'cursor-agents.json');
  try {
    const store = createCursorAgentStore({ path, now: () => '2026-01-01T00:00:00.000Z' });
    assert.equal(await store.get('bot-a', 'chat-1'), null);
    await store.set('bot-a', 'chat-1', {
      agentId: 'agent-1',
      model: 'grok-4.7',
      cwd: '/tmp/repo',
    });
    assert.deepEqual(await store.get('bot-a', 'chat-1'), {
      agentId: 'agent-1',
      model: 'grok-4.7',
      cwd: '/tmp/repo',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    const raw = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(raw.agents['bot-a::chat-1'].agentId, 'agent-1');
    await store.clearBot('bot-a');
    assert.equal(await store.get('bot-a', 'chat-1'), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('askWithCursorAgent creates agent, sends prompt, returns answer', async () => {
  const created = [];
  const result = await askWithCursorAgent({
    model: 'grok-4.7',
    cwd: '/tmp/ws',
    prompt: 'hello',
    forceNew: true,
    createAgent: async ({ modelId, cwd }) => {
      created.push({ modelId, cwd });
      return {
        agentId: 'agent-created',
        send: async (prompt) => {
          assert.equal(prompt, 'hello');
          return {
            wait: async () => ({ status: 'finished', result: 'hi from cursor' }),
          };
        },
      };
    },
  });
  assert.deepEqual(created, [{ modelId: 'grok-4.7', cwd: '/tmp/ws' }]);
  assert.equal(result.agentId, 'agent-created');
  assert.equal(result.answer, 'hi from cursor');
  assert.equal(result.created, true);
});

test('askWithCursorAgent maps auth failures', async () => {
  await assert.rejects(
    () => askWithCursorAgent({
      cwd: '/tmp/ws',
      prompt: 'hello',
      forceNew: true,
      createAgent: async () => {
        throw new Error('Missing CURSOR_API_KEY');
      },
    }),
    (error) => error.code === CURSOR_ENGINE_AUTH,
  );
  assert.match(cursorEngineUserMessage({ code: CURSOR_ENGINE_AUTH }), /CURSOR_API_KEY/);
});
