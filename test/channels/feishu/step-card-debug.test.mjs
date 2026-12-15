import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createStepCardDebugLog } from '../../../src/channels/feishu/step-card-debug.mjs';

async function tempDir(t, prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const parseLines = async (path) => (await readFile(path, 'utf8'))
  .trimEnd()
  .split('\n')
  .map((line) => JSON.parse(line));

test('step-card debug log appends lines in call order, creating the directory once', async (t) => {
  const dir = await tempDir(t, 'dsh-feishu-step-card-debug-');
  const path = join(dir, 'nested', 'step-card-debug.ndjson');
  const log = createStepCardDebugLog(path);
  for (let index = 0; index < 500; index += 1) log.write('step', { index });
  await log.flush();

  const lines = await parseLines(path);
  assert.deepEqual(lines.map((line) => line.index), Array.from({ length: 500 }, (_, index) => index));
  assert.ok(lines.every((line) => line.event === 'step' && typeof line.at === 'string'));
});

test('step-card debug log rotates past its size limit and keeps one previous file', async (t) => {
  const dir = await tempDir(t, 'dsh-feishu-step-card-debug-rotate-');
  const path = join(dir, 'step-card-debug.ndjson');
  const log = createStepCardDebugLog(path, { maxBytes: 2_000 });
  // Each line is ~560 bytes, so the fourth line is the first that no longer fits.
  for (let index = 0; index < 6; index += 1) log.write('step', { index, pad: 'x'.repeat(500) });
  await log.flush();

  assert.deepEqual((await parseLines(`${path}.1`)).map((line) => line.index), [0, 1, 2]);
  assert.deepEqual((await parseLines(path)).map((line) => line.index), [3, 4, 5]);
  assert.ok((await readFile(path)).length <= 2_000);
});

test('step-card debug log writes nothing when disabled', async (t) => {
  const dir = await tempDir(t, 'dsh-feishu-step-card-debug-off-');
  const path = join(dir, 'step-card-debug.ndjson');
  const log = createStepCardDebugLog(path, { enabled: false });
  log.write('step');
  await log.flush();
  await assert.rejects(readFile(path), { code: 'ENOENT' });
});
