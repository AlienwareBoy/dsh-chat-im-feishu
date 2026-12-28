import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import {
  askCodex,
  buildCodexExecArgs,
  createCodexThreadStore,
  isCodexEngine,
  loadCodexModelCatalog,
  resetCodexModelCatalogCache,
  resolveCodexBin,
} from '../../../src/channels/feishu/codex-engine-runtime.mjs';

const THREAD_ID = '123e4567-e89b-12d3-a456-426614174000';

function fakeChild({ lines, code = 0 }) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stdin = new PassThrough();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = () => {
    child.signalCode = 'SIGKILL';
    child.stdout.end();
    child.emit('close', code);
  };
  queueMicrotask(() => {
    for (const line of lines) child.stdout.write(`${line}\n`);
    child.stdout.end();
    child.exitCode = code;
    child.emit('close', code);
  });
  return child;
}

test('resolveCodexBin prefers env, then bundled path, then PATH', () => {
  assert.equal(resolveCodexBin({
    env: { DSH_FEISHU_CODEX_BIN: '/custom/codex' },
    exists: () => true,
  }), '/custom/codex');
  assert.match(resolveCodexBin({ env: {}, exists: () => true }), /ChatGPT\.app/);
  assert.equal(resolveCodexBin({ env: {}, exists: () => false }), 'codex');
});

test('buildCodexExecArgs includes --model for a concrete slug and omits it for auto', () => {
  assert.deepEqual(buildCodexExecArgs({ model: 'auto' }), [
    'exec', '--json', '--sandbox', 'read-only', '--skip-git-repo-check', '-',
  ]);
  assert.deepEqual(buildCodexExecArgs({ model: 'gpt-6.3-astra', threadId: THREAD_ID }), [
    'exec', '--json', '--sandbox', 'read-only', '--skip-git-repo-check',
    '--model', 'gpt-6.3-astra', 'resume', THREAD_ID, '-',
  ]);
  assert.equal(buildCodexExecArgs({ model: 'gpt-6.3-astra' }).includes('--last'), false);
});

test('isCodexEngine reads normalized mode', () => {
  assert.equal(isCodexEngine({ engine: 'codex', codexModel: 'auto' }), true);
  assert.equal(isCodexEngine({ engine: 'cursor' }), false);
});

test('loadCodexModelCatalog filters hide entries from CLI JSON', async () => {
  resetCodexModelCatalogCache();
  const dir = await mkdtemp(join(tmpdir(), 'dsh-codex-catalog-'));
  try {
    const catalog = await loadCodexModelCatalog({
      executable: 'codex',
      cachePath: join(dir, 'cache.json'),
      force: true,
      spawnImpl: () => fakeChild({
        lines: [JSON.stringify({
          models: [
            { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra', visibility: 'list' },
            { slug: 'gpt-reserve', display_name: 'GPT-Reserve', visibility: 'hide' },
          ],
        })],
      }),
    });
    assert.deepEqual(catalog.models.map((entry) => entry.id), ['auto', 'gpt-6.3-astra']);
    assert.equal(catalog.source, 'cli');
  } finally {
    resetCodexModelCatalogCache();
    await rm(dir, { recursive: true, force: true });
  }
});

test('askCodex argv includes --model for a concrete slug and omits it for auto', async () => {
  const seen = [];
  const spawnImpl = (_bin, args) => {
    seen.push(args);
    return fakeChild({
      lines: [
        JSON.stringify({ type: 'thread.started', thread_id: THREAD_ID }),
        JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'hello from codex' } }),
        JSON.stringify({ type: 'turn.completed' }),
      ],
    });
  };
  const auto = await askCodex({
    cwd: '/tmp/ws',
    prompt: 'hi',
    model: 'auto',
    spawnImpl,
  });
  const concrete = await askCodex({
    cwd: '/tmp/ws',
    prompt: 'hi',
    model: 'gpt-6.3-astra',
    spawnImpl,
  });
  assert.equal(seen[0].includes('--model'), false);
  assert.deepEqual(seen[1].slice(5, 7), ['--model', 'gpt-6.3-astra']);
  assert.equal(auto.answer, 'hello from codex');
  assert.equal(concrete.sessionId, THREAD_ID);
});

test('codex thread store persists and clears bindings', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-codex-threads-'));
  const path = join(dir, 'codex-threads.json');
  try {
    const store = createCodexThreadStore({ path, now: () => '2026-12-27T00:00:00.000Z' });
    assert.equal(await store.get('bot-a', 'chat-1'), null);
    await store.set('bot-a', 'chat-1', {
      threadId: THREAD_ID,
      model: 'gpt-6.3-astra',
      cwd: '/tmp/repo',
    });
    assert.deepEqual(await store.get('bot-a', 'chat-1'), {
      threadId: THREAD_ID,
      model: 'gpt-6.3-astra',
      cwd: '/tmp/repo',
      updatedAt: '2026-12-27T00:00:00.000Z',
    });
    await store.clearBot('bot-a');
    assert.equal(await store.get('bot-a', 'chat-1'), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
