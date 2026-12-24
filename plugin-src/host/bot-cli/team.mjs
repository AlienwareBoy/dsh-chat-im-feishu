import { randomUUID } from 'node:crypto';
import { catalog, fail } from '../../../cli/catalog.mjs';
import { ownerOf } from './store.mjs';
export function team(
  name,
  a,
  ctx,
  { store, gateways = {}, knowledgeTeams = {} },
) {
  const db = store(),
    owner = ownerOf(ctx),
    action = a.action;
  if (name === 'gateway-url') {
    const url = Object.hasOwn(gateways, a.port) ? gateways[a.port] : undefined;
    if (!url) fail('PREVIEW_GATEWAY_NOT_CONFIGURED');
    return { port: Number(a.port), url: new URL(url).href };
  }
  if (name === 'permission-admin') {
    const id = 'policy:' + owner,
      denied = new Set(db.get(id)?.value ?? []);
    if (action === 'deny' || action === 'allow') {
      if (
        !Object.hasOwn(catalog, a.command) ||
        [
          'permission-admin',
          'permission-context',
          'security-policy-get',
        ].includes(a.command)
      )
        fail('INVALID_COMMAND');
      if (action === 'deny') denied.add(a.command);
      else denied.delete(a.command);
      db.set(id, owner, 'policy', [...denied]);
    } else if (action !== 'list') fail('INVALID_ACTION');
    return { denied: [...denied], scope: 'current bot, caller and session' };
  }
  if (name === 'knowledge') {
    const info = ctx.route.info,
      group = knowledgeTeams[info.botId],
      teamId = group?.team ? 'knowledge-team:' + group.team : owner;
    const reviewer = group?.reviewers?.includes(info.actorId) === true;
    const show = (x) => ({ id: x.id, ...x.value });
    if (action === 'list')
      return db
        .list(teamId, 'knowledge')
        .filter(
          (x) => x.value.submitter === owner || x.value.status === 'accepted',
        )
        .map(show);
    if (action === 'review') {
      if (!reviewer) fail('REVIEWER_REQUIRED');
      return db
        .list(teamId, 'knowledge')
        .filter((x) => x.value.status === 'requested')
        .map(show);
    }
    if (action === 'accept') {
      if (!reviewer || !a.id) fail('REVIEWER_REQUIRED');
      const r = db.get(a.id);
      if (r?.owner !== teamId || r.kind !== 'knowledge') fail('NOT_FOUND');
      db.set(r.id, teamId, r.kind, { ...r.value, status: 'accepted' });
      return { id: r.id, status: 'accepted' };
    }
    if (action !== 'request' || !a.text?.trim()) fail('INVALID_ACTION');
    const id = randomUUID();
    db.set(id, teamId, 'knowledge', {
      text: a.text,
      at: new Date().toISOString(),
      status: 'requested',
      submitter: owner,
    });
    return { id, status: 'requested' };
  }
  const me = ctx.route.info.botId;
  if (action === 'declare') {
    if (!a.capabilities) fail('CAPABILITIES_REQUIRED');
    db.set('cap:' + owner, owner, 'capabilities', {
      bot: me,
      capabilities: a.capabilities,
    });
    return { declared: true };
  }
  if (action === 'capabilities')
    return db.get('cap:' + owner)?.value ?? { bot: me, capabilities: '' };
  if (action === 'invite') {
    if (!a.peer || a.peer === me) fail('INVALID_PEER');
    const id = randomUUID();
    db.set(id, owner, 'invite', {
      from: me,
      to: a.peer,
      expires: Date.now() + 86400000,
    });
    return { id, to: a.peer };
  }
  const row = a.id && db.get(a.id);
  if (action === 'accept') {
    if (
      row?.kind !== 'invite' ||
      row.value.to !== me ||
      row.value.expires < Date.now() ||
      row.value.peerOwner
    )
      fail('INVALID_INVITE');
    db.set(row.id, row.owner, row.kind, { ...row.value, peerOwner: owner });
    return { accepted: true };
  }
  if (action === 'inbox')
    return db.list(owner, 'message').map((x) => ({ id: x.id, ...x.value }));
  if (action === 'send') {
    if (
      row?.kind !== 'invite' ||
      !row.value.peerOwner ||
      !a.text ||
      ![row.owner, row.value.peerOwner].includes(owner)
    )
      fail('NO_COLLABORATION');
    const id = randomUUID();
    db.set(
      id,
      row.owner === owner ? row.value.peerOwner : row.owner,
      'message',
      { from: me, invite: row.id, text: a.text },
    );
    return { id };
  }
  fail('INVALID_ACTION');
}
