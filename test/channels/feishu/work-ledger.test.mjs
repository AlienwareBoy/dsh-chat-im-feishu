import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workDocs } from '../../../plugin-src/host/bot-cli/work-docs.mjs';
import { refreshBotAvatar } from '../../../src/channels/feishu/bot-avatar.mjs';
import { PluginConfigStore } from '../../../src/channels/feishu/plugin-config-store.mjs';
import { GroupHistoryStore } from '../../../src/channels/shared/group-history-store.mjs';

test('docx and wiki keep the same bot SDK, handle empty content and reject non-docx nodes', async () => {
  const signal = new AbortController().signal;
  let type = 'docx';
  const client = { docx: { v1: { document: { rawContent: async (req, opt) => {
    assert.equal(opt.signal, signal); assert.equal(req.path.document_id, 'doc1');
    return { code: 0, data: { content: '' } };
  } } } }, wiki: { v2: { space: { getNode: async () => ({ code: 0, data: { node: { obj_type: type, obj_token: 'doc1' } } }) } } } };
  for (const document of ['doc1', 'https://team.feishu.cn/wiki/wiki1']) {
    assert.deepEqual(await workDocs(client, 'document-read', { document }, signal), { documentId: 'doc1', content: '' });
  }
  type = 'sheet';
  await assert.rejects(workDocs(client, 'document-read', { document: 'https://team.feishu.cn/wiki/wiki1' }), { code: 'UNSUPPORTED_DOCUMENT_TYPE' });
});

test('500 rows produce one SDK write, stable receipt and explicit failures', async () => {
  const key = 'a42a462d-b33d-40bd-acc6-c2dd1820a111';
  const rows = Array.from({ length: 500 }, (_, i) => ({ fields: { 问题: String(i) } }));
  const ids = rows.map((_, i) => 'rec' + i);
  let calls = 0, result = { code: 0, data: { records: ids.map(record_id => ({ record_id })) } };
  const client = { bitable: { v1: { appTableRecord: {
    batchCreate: async req => {
      calls++;
      assert.deepEqual(req, { path: { app_token: 'base', table_id: 'tbl' }, params: { client_token: key }, data: { records: rows } });
      return result;
    },
    batchGet: async req => ({ code: 0, data: { records: [], forbidden_record_ids: req.data.record_ids } }),
  } } } };
  const args = { base: 'base', table: 'tbl', records: JSON.stringify(rows), 'idempotency-key': key };
  assert.deepEqual(await workDocs(client, 'base-records-add', args), { count: 500, recordIds: ids });
  assert.equal(calls, 1);
  await assert.rejects(workDocs(client, 'base-records-add', { ...args, 'idempotency-key': 'missing' }), { code: 'INVALID_IDEMPOTENCY_KEY' });
  assert.equal(calls, 1);
  result = { code: 0, data: { records: [] } };
  await assert.rejects(workDocs(client, 'base-records-add', args), { code: 'WRITE_OUTCOME_UNKNOWN' });
  result = { code: 1254302 };
  await assert.rejects(workDocs(client, 'base-records-add', args), { code: 'FEISHU_REJECTED' });
  assert.deepEqual(await workDocs(client, 'base-records-get', { ...args, ids: '["rec1"]' }), { records: [], forbidden_record_ids: ['rec1'] });
  await assert.rejects(workDocs(client, 'base-records-get', { ...args, ids: JSON.stringify(ids) }), { code: 'INVALID_BATCH' });
});

test('avatar backfill survives reload and cannot resurrect a removed bot', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bot-face-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'bots.json'), store = await new PluginConfigStore(path).load();
  const config = await store.saveBot({ id: 'bot1', appId: 'app', secretRef: 'REF', ownerOpenIds: ['owner'], botOpenId: 'ou_bot' });
  const avatarUrl = 'https://s1-imfile.feishucdn.com/static-resource/v1/face';
  let changes = 0;
  const opts = { store, config, changed: () => changes++, verify: async () => ({ avatarUrl, openId: 'ou_bot' }), secret: () => 'test' };
  await refreshBotAvatar(opts);
  assert.equal((await new PluginConfigStore(path).load()).getBot('bot1').avatarUrl, avatarUrl);
  await store.removeBot('bot1');
  await refreshBotAvatar(opts);
  assert.equal(store.getBot('bot1'), null); assert.equal(changes, 1);
});

test('Feishu group page preserves attachment ownership, cap, cursor and Chinese search', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bot-history-'));
  const store = new GroupHistoryStore(dir);
  t.after(async () => { await store.close(); await rm(dir, { recursive: true, force: true }); });
  const time = Date.now() - 60000;
  const base = { channel: 'feishu', groupId: 'chat', senderId: 'person', sentAt: time };
  const group = await store.capture({ ...base, messageId: 'a', text: '整改事项', attachments:
    Array.from({ length: 12 }, (_, i) => ({ key: String(i).padStart(2,'0'), name: 'file-' + i })) });
  await store.capture({ ...base, sentAt: time + 1, messageId: 'b', text: '第二条' });
  await store.idle();
  const first = await store.query(group.groupId, { limit: 1 });
  assert.deepEqual(first.items[0].attachments.map(v => v.name), Array.from({ length: 10 }, (_, i) => 'file-' + i));
  assert.equal(first.items[0].attachmentsTruncated, true);
  const second = await store.query(group.groupId, { limit: 1, cursor: first.nextCursor });
  assert.deepEqual(second.items[0].attachments, []); assert.equal(second.nextCursor, null);
  assert.deepEqual((await store.query(group.groupId, { keyword: '整改' })).items.map(v => v.text), ['整改事项']);
});
