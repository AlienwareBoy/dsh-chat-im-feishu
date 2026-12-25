import { fail } from '../../../cli/catalog.mjs';

const tokenPattern = /^[A-Za-z0-9_-]{1,128}$/;
function token(value) {
  if (typeof value !== 'string' || !tokenPattern.test(value)) fail('INVALID_RESOURCE_ID');
  return value;
}

function documentRef(input) {
  if (tokenPattern.test(input)) return { type: 'docx', id: token(input) };
  let url;
  try { url = new URL(input); } catch { fail('INVALID_DOCUMENT_LINK'); }
  const match = /^\/(docx|wiki)\/([A-Za-z0-9_-]{1,128})\/?$/.exec(url.pathname);
  if (!match || url.protocol !== 'https:' || url.username || url.password ||
      !/(^|\.)(feishu\.cn|larksuite\.com|larkoffice\.com|doubao\.com)$/.test(url.hostname)) fail('INVALID_DOCUMENT_LINK');
  return { type: match[1], id: match[2] };
}

function batch(raw, max, valid) {
  let items;
  try { items = JSON.parse(raw); } catch { fail('INVALID_BATCH_JSON'); }
  if (!Array.isArray(items) || !items.length || items.length > max || !items.every(valid)) fail('INVALID_BATCH');
  return items;
}

function payload(response) {
  if (response?.code !== 0 || !response.data)
    fail('FEISHU_REJECTED', 'Feishu code: ' + (response?.code ?? 'missing'));
  return response.data;
}

export const workDocCommands = new Set(['document-read', 'base-records-get', 'base-records-add']);

export async function workDocs(client, name, args, signal) {
  const options = { signal };
  if (name === 'document-read') {
    const ref = documentRef(args.document);
    if (ref.type === 'wiki') {
      const { node } = payload(await client.wiki.v2.space.getNode({ params: { token: ref.id } }, options));
      if (node?.obj_type !== 'docx') fail('UNSUPPORTED_DOCUMENT_TYPE');
      ref.id = token(node.obj_token);
    }
    const { content } = payload(await client.docx.v1.document.rawContent({ path: { document_id: ref.id } }, options));
    if (typeof content !== 'string') fail('INVALID_DOCUMENT_RESPONSE');
    return { documentId: ref.id, content };
  }
  const path = { app_token: token(args.base), table_id: token(args.table) };
  if (name === 'base-records-get') {
    const ids = batch(args.ids, 100, id => typeof id === 'string' && tokenPattern.test(id));
    const data = payload(await client.bitable.v1.appTableRecord.batchGet({ path, data: { record_ids: ids } }, options));
    if (!Array.isArray(data.records)) fail('INVALID_RECORD_RESPONSE');
    return data;
  }
  if (name !== 'base-records-add') fail('UNKNOWN_COMMAND');
  const key = args['idempotency-key'];
  if (!/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(key)) fail('INVALID_IDEMPOTENCY_KEY');
  const records = batch(args.records, 1000, r => r && Object.keys(r).length === 1 &&
    r.fields && typeof r.fields === 'object' && !Array.isArray(r.fields) && Object.keys(r.fields).length > 0);
  const data = payload(await client.bitable.v1.appTableRecord.batchCreate({
    path, params: { client_token: key }, data: { records },
  }, options));
  if (data.records?.length !== records.length || !data.records.every(r => typeof r.record_id === 'string' && r.record_id))
    fail('WRITE_OUTCOME_UNKNOWN', '写入回执不完整，请核对原批次。');
  return { count: records.length, recordIds: data.records.map(r => r.record_id) };
}
