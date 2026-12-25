import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { catalog, validate, fail } from '../../../cli/catalog.mjs';
import { MAX } from '../../../cli/hooks/transport.mjs';
import { matchInput } from './bindings.mjs';
import { hostStrategies } from './dispatch.mjs';
import { ownerOf } from './store.mjs';
export async function openBroker(services = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'fim-')),
    socket = join(directory, 's');
  const tickets = new Map(),
    active = new WeakMap(),
    claims = new WeakMap();
  function revoke(agent) {
    const t = active.get(agent);
    if (t) {
      tickets.delete(t.ticket);
      active.delete(agent);
      t.abort.abort();
    }
  }
  function claim({ agent, message, turn }) {
    revoke(agent);
    const sessionId = agent?.session?.id,
      match = matchInput(sessionId, message);
    const previous = claims.get(agent);
    claims.set(agent, { turn });
    // Multiple inputs in one turn can have different principals; never pick the last one.
    if (previous?.turn === turn) return;
    if (!match) return;
    const item = {
      ...match,
      sessionId,
      turn,
      ticket: randomBytes(32).toString('hex'),
      abort: new AbortController(),
    };
    active.set(agent, item);
    tickets.set(item.ticket, item);
  }
  function resolve({ agent }) {
    const item = active.get(agent);
    return item?.valid()
      ? {
          DSH_FEISHU_CLI_SOCKET: socket,
          DSH_FEISHU_CLI_TICKET: item.ticket,
          DSH_FEISHU_CLI: services.bin ?? 'alien-bot-cli',
        }
      : {};
  }
  const server = http.createServer(async (req, res) => {
    if (req.url === '/v1/bot-connect' && services.createManagement) {
      await services.createManagement.handle(req, res); return;
    }
    const write = (status, value) => {
      const data = JSON.stringify(value);
      if (Buffer.byteLength(data) > MAX) fail('OUTPUT_TOO_LARGE');
      res.writeHead(status, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      });
      res.end(data);
    };
    const clientAbort = new AbortController();
    res.once('close', () => {
      if (!res.writableEnded) clientAbort.abort();
    });
    try {
      const item = tickets.get(
        req.headers.authorization?.match(/^Bearer ([0-9a-f]{64})$/)?.[1],
      );
      if (req.method !== 'POST' || req.url !== '/v1/run' || !item?.valid())
        fail('NO_BOUND_TURN');
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX) fail('INPUT_TOO_LARGE');
        chunks.push(chunk);
      }
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks));
      } catch {
        fail('INVALID_JSON');
      }
      if (!item.valid() || item.abort.signal.aborted) fail('NO_BOUND_TURN');
      const { name, args } = body;
      validate(name, args);
      const signal = AbortSignal.any([
        item.abort.signal,
        clientAbort.signal,
        AbortSignal.timeout(30000),
      ]);
      const domain = catalog[name].domain;
      const canWrite = item.route.allowCommands === true;
      const denied = new Set(
        services.store?.().get('policy:' + ownerOf(item))?.value ?? [],
      );
      const canUse = (command) =>
        Object.hasOwn(hostStrategies, catalog[command].domain) &&
        !denied.has(command) &&
        (!command.startsWith('repo-admin-') || services.repositories?.canAdmin?.(item)===true) &&
        (catalog[command].domain !== 'repositories' || services.repositories?.supports?.(command)!==false) &&
        (catalog[command].domain !== 'repositories' || (Boolean(services.repositories) && item.route.repositoryIdentity?.direct === true)) &&
        (catalog[command].domain !== 'events' ||
          Boolean(services.origin?.())) &&
        (command !== 'gateway-url' ||
          Object.keys(services.gateways ?? {}).length > 0) &&
        (canWrite ||
          [
            'permission-context',
            'security-policy-get',
            'aiden-run-context',
          ].includes(command)) &&
        (catalog[command].domain !== 'timers' ||
          Boolean(services.schedule?.()));
      if (domain === 'repositories' && canWrite && item.route.repositoryIdentity?.direct && !services.repositories) fail('REPO_READER_NOT_CONFIGURED');
      if (!canUse(name)) fail('COMMAND_NOT_ALLOWED');
      const out = await hostStrategies[domain]({
        name,
        args,
        item,
        services,
        signal,
        allowed: Object.keys(catalog).filter(canUse),
      });
      write(200, { ok: true, data: out ?? null });
    } catch (e) {
      // SDK/HTTP errors can contain headers, credentials and entire payloads.
      const code =
        typeof e?.code === 'string' && /^[A-Z_a-z0-9-]{1,64}$/.test(e.code)
          ? e.code
          : 'OPERATION_FAILED';
      if (!res.headersSent && !res.destroyed)
        write(400, { ok: false, error: { code, message: code } });
    }
  });
  server.requestTimeout = 35000;
  server.headersTimeout = 5000;
  try {
    await new Promise((yes, no) => {
      server.once('error', no);
      server.listen(socket, yes);
    });
    await services.createManagement?.publish(socket);
  } catch (e) {
    server.close();
    await rm(directory, { recursive: true, force: true });
    throw e;
  }
  server.unref();
  return {
    resolve,
    claim,
    revoke,
    async close() {
      for (const item of tickets.values()) item.abort.abort();
      tickets.clear();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
      await rm(directory, { recursive: true, force: true });
    },
  };
}
