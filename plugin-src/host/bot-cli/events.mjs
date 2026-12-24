import {
  randomBytes,
  randomUUID,
  createHash,
  timingSafeEqual,
} from 'node:crypto';
import { fail } from '../../../cli/catalog.mjs';
import { ownerOf } from './store.mjs';
export const hookPath = '/api/feishu-im/v1/events';
const digest = (s) => createHash('sha256').update(s).digest();
const eventTypes = {
  'Push Hook': 'push',
  'Merge Request Hook': 'mr',
  'Note Hook': 'comment',
};
function events(raw) {
  const list = raw.split(',').map((s) => s.trim());
  if (!list.length || list.some((x) => !['push', 'mr', 'comment'].includes(x)))
    fail('INVALID_EVENTS');
  return [...new Set(list)];
}
export async function manageEvent(name, a, ctx, { store, origin, gitHook }) {
  const owner = ownerOf(ctx),
    kind = name.startsWith('codebase') ? 'git' : 'callback',
    op = name.split('-').at(-1),
    db = store();
  const visible = ({ id, value }) => ({
    id,
    ...Object.fromEntries(
      Object.entries(value).filter(([k]) => !['hash', 'sessionId'].includes(k)),
    ),
  });
  if (op === 'list') return db.list(owner, kind).map(visible);
  if (op === 'create') {
    if (!origin?.()) fail('WEBHOOK_UNAVAILABLE');
    const id = randomUUID(),
      secret = randomBytes(32).toString('hex'),
      ttl = Number(a.ttl ?? 600);
    if (
      kind === 'callback' &&
      (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > 86400)
    )
      fail('INVALID_TTL');
    if (kind === 'git' && !/^[\w.-]+(?:\/[\w.-]+)+$/.test(a.repository))
      fail('INVALID_REPOSITORY');
    const value = {
      sessionId: ctx.sessionId,
      hash: digest(secret).toString('hex'),
      created: new Date().toISOString(),
      ...(kind === 'git'
        ? { repository: a.repository, events: events(a.events) }
        : { expires: Date.now() + ttl * 1000 }),
    };
    const url = new URL(hookPath + '?id=' + id, origin()).href;
    if (kind === 'git' && gitHook) {
      value.hookId = await gitHook({
        action: 'create',
        repository: a.repository,
        events: value.events,
        url,
        secret,
        signal: ctx.abort.signal,
      });
    }
    db.set(id, owner, kind, value);
    return {
      ...visible({ id, value }),
      url,
      ...(value.hookId ? {} : { secret }),
      ...(kind === 'git'
        ? {
            registration: value.hookId
              ? 'registered'
              : 'configure repository webhook',
            header: 'X-Gitlab-Token',
          }
        : { header: 'Authorization: Bearer' }),
    };
  }
  const row = db.get(a.id);
  if (row?.owner !== owner || row.kind !== kind) fail('NOT_FOUND');
  if (row.value.hookId && ['delete', 'update'].includes(op)) {
    if (!gitHook) fail('GIT_PROVIDER_REQUIRED');
    await gitHook({
      action: op,
      repository: row.value.repository,
      hookId: row.value.hookId,
      events: op === 'update' ? events(a.events) : [],
      url: new URL(hookPath + '?id=' + row.id, origin()).href,
      signal: ctx.abort.signal,
    });
  }
  if (op === 'delete') {
    db.remove(a.id, owner);
    return { deleted: true };
  }
  if (op === 'update') {
    row.value.events = events(a.events);
    db.set(a.id, owner, kind, row.value);
  }
  return visible(row);
}
export function eventHandler({ store, enqueue }) {
  return async (req, res) => {
    const reply = (code, obj) => {
      res.writeHead(code, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      });
      res.end(JSON.stringify(obj));
    };
    try {
      if (req.method !== 'POST') return reply(405, { ok: false });
      const id = new URL(req.url, 'http://localhost').searchParams.get('id'),
        db = store(),
        row = id && db.get(id);
      if (!row || !['git', 'callback'].includes(row.kind))
        return reply(404, { ok: false });
      const v = row.value,
        git = row.kind === 'git';
      const supplied = git
        ? req.headers['x-gitlab-token']
        : (req.headers.authorization ?? '').match(/^Bearer (.+)$/)?.[1];
      if (
        typeof supplied !== 'string' ||
        !timingSafeEqual(digest(supplied), Buffer.from(v.hash, 'hex'))
      )
        return reply(403, { ok: false });
      if (!git && (v.expires <= Date.now() || v.used))
        return reply(410, { ok: false });
      let size = 0;
      const parts = [];
      for await (const c of req) {
        if ((size += c.length) > 262144) return reply(413, { ok: false });
        parts.push(c);
      }
      let data;
      try {
        data = JSON.parse(Buffer.concat(parts));
      } catch {
        return reply(400, { ok: false });
      }
      let text, key;
      if (git) {
        const event = eventTypes[req.headers['x-gitlab-event']],
          delivery =
            req.headers['x-gitlab-event-uuid'] ??
            req.headers['x-gitlab-webhook-uuid'];
        if (typeof delivery !== 'string' || !delivery || delivery.length > 200)
          return reply(400, { ok: false });
        if (
          data?.project?.path_with_namespace !== v.repository ||
          !v.events.includes(event)
        )
          return reply(202, { ignored: true });
        key = id + ':' + delivery;
        text =
          'Repository event: ' +
          JSON.stringify({
            repository: v.repository,
            event,
            ref: data.ref ?? null,
            id:
              data.object_attributes?.iid ?? data.object_attributes?.id ?? null,
          });
      } else {
        if (
          typeof data?.text !== 'string' ||
          !data.text.trim() ||
          data.text.length > 8000
        )
          return reply(400, { ok: false });
        key = id;
        text = data.text;
      }
      // Re-read after streaming the request: deletion/update/expiry during upload must win.
      const latest = db.get(id);
      if (
        !latest ||
        JSON.stringify(latest.value) !== JSON.stringify(v) ||
        (!git && v.expires <= Date.now())
      )
        return reply(409, { ok: false });
      if (!db.claim(key))
        return db.status(key) === 'queued'
          ? reply(200, { duplicate: true })
          : reply(409, { error: 'ADMISSION_UNCONFIRMED' });
      if (!git) db.set(id, row.owner, row.kind, { ...v, used: true });
      // An uncertain admission is never retried automatically.
      try {
        await enqueue(v.sessionId, text, AbortSignal.timeout(15000));
        db.finish(key, 'queued');
      } catch {
        db.finish(key, 'unknown');
        throw new Error('ADMISSION_UNCONFIRMED');
      }
      return reply(202, { queued: true });
    } catch {
      return reply(503, { ok: false, error: 'ADMISSION_UNCONFIRMED' });
    }
  };
}
