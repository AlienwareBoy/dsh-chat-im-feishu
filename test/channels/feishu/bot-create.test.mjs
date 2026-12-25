import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { EXISTING_APP_NOTICE } from '../../../cli/hooks/registration-notice.mjs';
import { botCreate } from '../../../cli/strategies/create.mjs';
import { openBroker } from '../../../plugin-src/host/bot-cli/broker.mjs';
import { createManagement } from '../../../plugin-src/host/bot-cli/create-management.mjs';
import { createRegistrationOptions } from '../../../src/channels/feishu/permission-guide.mjs';

const cli = new URL('../../../cli/main.mjs', import.meta.url).pathname;
const official = 'https://open.feishu.cn/page/launcher?user_code=one';
async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'fim-create-'));
  const dir = join(home, 'profiles', 'desktop', 'feishu-im-cli');
  const reg = { attempt: 'reg_test', state: 'qr_ready', qrCodeUrl: official };
  const fx = { reg, starts: 0, cancels: 0, reads: 0, env: { DSH_HOME: home, DISPLAY: ':0' } };
  const controller = {
    startRegistration() { fx.starts++; return { registration: reg }; },
    registrationStatus(id) {
      assert.equal(id, reg.attempt); fx.reads++;
      return { registration: reg, credentials: { client_secret: 'private-test-secret' }, connected: true };
    },
    cancelRegistration(id) { assert.equal(id, reg.attempt); fx.cancels++; reg.state = 'cancelled'; },
  };
  const broker = await openBroker({ createManagement: createManagement(dir, () => controller, 5) });
  const path = join(dir, 'create.local.json');
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  fx.address = JSON.parse(await readFile(path));
  assert.equal((await stat(fx.address.socket)).mode & 0o777, 0o600);
  t.after(async () => { await broker.close(); await rm(home, { recursive: true, force: true }); });
  return fx;
}

test('headless executable: no bot or turn, prints only the official link then a final receipt', async t => {
  const fx = await fixture(t);
  const child = spawn(process.execPath, [cli, 'bot-connect', '--no-open'], { env: fx.env });
  let err = '', out = '';
  child.stdout.on('data', x => { out += x; });
  child.stderr.on('data', x => { err += x; Object.assign(fx.reg, { state: 'succeeded', botId: 'bot_test' }); });
  assert.deepEqual(await once(child, 'exit'), [0, null]);
  assert.equal(err, EXISTING_APP_NOTICE + '\n' + official + '\n');
  assert.equal(out, '{"ok":true,"data":{"status":"bound","botId":"bot_test","connected":true,"permissions":"requested_unverified"}}\n');
  assert.equal(fx.starts, 1); assert.equal(fx.cancels, 0);
});

test('ordinary terminal opens once; no desktop falls back to the link; never silently retries a denial or expiry', async t => {
  const fx = await fixture(t);
  let opened = 0, notes = [];
  await assert.rejects(botCreate([], { env: fx.env, tty: true, open: async url => {
    assert.equal(url, official); opened++; fx.reg.state = 'expired';
  }, notice: x => notes.push(x) }), { code: 'CREATE_EXPIRED' });
  assert.equal(opened, 1); assert.deepEqual(notes, [EXISTING_APP_NOTICE, '等待飞书确认…']);
  Object.assign(fx.reg, { state: 'qr_ready' }); notes = [];
  await assert.rejects(botCreate([], { env: fx.env, tty: true, open: async () => { throw Error(); },
    notice: x => { notes.push(x); Object.assign(fx.reg, { state: 'error', error: { code: 'access_denied' } }); }
  }), { code: 'CREATE_DENIED' });
  assert.deepEqual(notes, [EXISTING_APP_NOTICE, official]); assert.equal(fx.starts, 2);
});

test('interrupting the CLI before consent cancels just its own attempt', async t => {
  const fx = await fixture(t);
  const child = spawn(process.execPath, [cli, 'bot-create'], { env: fx.env });
  child.stderr.once('data', () => child.kill('SIGINT'));
  await once(child, 'exit');
  for (let i = 0; i < 100 && !fx.cancels; i++) await delay(5);
  assert.equal(fx.cancels, 1);
});
test('a turn credential cannot create applications, and an invalid link is never opened', async t => {
  const fx = await fixture(t);
  const status = await new Promise((resolve, reject) => {
    const req = http.request({ socketPath: fx.address.socket, path: '/v1/bot-connect', method: 'POST',
      headers: { authorization: 'Bearer turn-ticket' } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject); req.end();
  });
  assert.equal(status, 403); assert.equal(fx.starts, 0);
  await assert.rejects(botCreate([], { env: { ...fx.env, DSH_FEISHU_CLI_TICKET: 'turn-ticket' } }), { code: 'LOCAL_ONLY' });
  fx.reg.qrCodeUrl = 'https://example.org/untrusted';
  const events = [];
  await assert.rejects(botCreate(['--no-open'], { env: fx.env, notice: x => events.push(x) }), { code: 'CREATE_ERROR' });
  assert.deepEqual(events, []); assert.equal(fx.cancels, 1);
});

test('create requests minimal work permissions without tenant-wide base management', () => {
  const opts = createRegistrationOptions(), scopes = opts.addons.scopes.tenant;
  for (const key of ['createOnly','appId','appPreset']) assert.equal(Object.hasOwn(opts, key), false);
  assert.deepEqual(scopes.filter(x => /^(docx|base|bitable):/.test(x)), ['docx:document:readonly','base:record:read','base:record:create']);
  assert.deepEqual(opts.addons.events.items.tenant, ['im.message.receive_v1']);
  assert.deepEqual(opts.addons.callbacks.items, ['card.action.trigger']);
});
test('CLI missing Host reports a usable error without creating a bot', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'fim-empty-')); t.after(() => rm(dir, { recursive: true, force: true }));
  await assert.rejects(promisify(execFile)(process.execPath, [cli, 'bot-create'], { env: { DSH_HOME: dir } }),
    e => e.code === 1 && JSON.parse(e.stdout).error.code === 'HOST_UNAVAILABLE');
});
