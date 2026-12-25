import { chmod, mkdir, rename, writeFile } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { officialLink } from '../../../cli/hooks/official-link.mjs';

const waiting = new Set(['starting', 'qr_ready', 'polling', 'slow_down', 'domain_switched']);

// The profile owner may request exactly one operation. The normal turn ticket
// cannot invoke this route; the mutable controller never leaves Host.
export function createManagement(dir, getController, interval = 500) {
  const key = randomBytes(32).toString('hex');
  let active = false;
  async function publish(socket) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, 'create.local.json');
    const temp = path + '.' + randomUUID();
    await chmod(socket, 0o600);
    await writeFile(temp, JSON.stringify({ socket, key }), { flag: 'wx', mode: 0o600 });
    await rename(temp, path);
  }
  async function handle(req, res) {
    if (req.method !== 'POST' || req.headers.authorization !== 'Bearer ' + key) {
      res.writeHead(403).end(); return;
    }
    const controller = getController();
    if (!controller || active) { res.writeHead(active ? 409 : 503).end(); return; }
    active = true;
    const stop = new AbortController();
    res.once('close', () => stop.abort());
    const emit = value => res.write(JSON.stringify(value) + '\n');
    let id;
    try {
      res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
      res.flushHeaders();
      const initial = await controller.startRegistration();
      id = initial.registration.attempt;
      const deadline = Date.now() + 15 * 60_000;
      const beginDeadline = Date.now() + 20_000;
      let sent = false;
      while (!stop.signal.aborted) {
        const current = await controller.registrationStatus(id);
        const reg = current?.registration;
        if (!reg || reg.attempt !== id) throw new Error();
        if (reg.state === 'succeeded') {
          emit({ status: 'bound', botId: reg.botId, connected: current.connected === true }); break;
        }
        if (['expired', 'cancelled', 'error'].includes(reg.state)) {
          emit({ status: reg.state === 'error' && reg.error?.code === 'access_denied' ? 'denied' : reg.state }); break;
        }
        if (!sent && reg.qrCodeUrl) {
          const url = officialLink(reg.qrCodeUrl);
          if (!url) throw new Error();
          emit({ status: 'confirm', url });
          sent = true;
        }
        if (Date.now() >= deadline || (!sent && reg.state === 'starting' && Date.now() >= beginDeadline)) {
          emit({ status: reg.state === 'saving' ? 'submitted' : 'timeout' }); break;
        }
        await delay(interval, undefined, { signal: stop.signal });
      }
    } catch {
      if (!res.destroyed) emit({ status: 'error' });
    } finally {
      try {
        // Do not roll back an application after Feishu has confirmed it.
        if (id && waiting.has((await controller.registrationStatus(id))?.registration?.state))
          await controller.cancelRegistration(id, { onlyPending: true });
      } catch { /* Host may be stopping */ }
      active = false;
      res.end();
    }
  }
  return { publish, handle };
}
