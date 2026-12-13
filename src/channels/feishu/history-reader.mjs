import { readNearbyHistory } from './nearby-history.mjs';
import { normalizeExternalText } from './external-consumer.mjs';
import {
  extractFeishuPlainText,
  FEISHU_HISTORY_CARD_CONTENT_TYPE,
} from './message-utils.mjs';

function refuse(code) { throw Object.assign(new Error(code), { code }); }
function identifier(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 512;
}

function check(response) {
  if ([230027, 99991672, 99991679].includes(response?.code)) refuse('history-permission-denied');
  if (response?.code) refuse('history-unavailable');
}

async function checkedSdkRead(operation, signal) {
  let response;
  try { response = await operation(); }
  catch (error) {
    signal?.throwIfAborted();
    if (error?.name === 'AbortError') throw error;
    if (error?.code === 'ABORT_ERR' || error?.code === 'ERR_CANCELED') refuse('cancelled');
    // The SDK rejects HTTP 403 before returning the provider's JSON payload.
    // Never expose its raw Axios error (which can contain credential headers).
    check(error?.response?.data);
    refuse('history-unavailable');
  }
  signal?.throwIfAborted();
  check(response);
  return response;
}

function historyActor(item) {
  const type = item?.sender?.sender_type;
  const id = item?.sender?.id;
  if (!identifier(id)) return null;
  if (type === 'user' && item.sender?.id_type === 'open_id') {
    return { kind: 'user', id, senderType: 'user' };
  }
  // Feishu list/receive may label other apps as bot or app; both are other agents.
  if (type === 'bot' || type === 'app') {
    return { kind: 'bot', id, senderType: type };
  }
  return null;
}

function historyEvidence(item, identity, text, actor) {
  const mentions = Object.freeze((item.mentions ?? []).map((mention) => {
    const id = identifier(mention?.id);
    const key = identifier(mention?.key);
    if (!id || !key) return null;
    return Object.freeze({
      id,
      key,
      ...(identifier(mention?.name) ? { name: mention.name } : {}),
    });
  }).filter(Boolean));
  if ((item.mentions?.length ?? 0) > 100 || mentions.length !== (item.mentions?.length ?? 0)) {
    return null;
  }
  const milliseconds = Number(item.create_time);
  const timestamp = new Date(milliseconds);
  if (!Number.isFinite(milliseconds) || milliseconds <= 0 || !Number.isFinite(timestamp.getTime())) {
    return null;
  }
  if (typeof text !== 'string' || !text.trim() || text.length > 16000) return null;
  const messageId = item.message_id;
  const conversationId = item.chat_id;
  if (!identifier(messageId) || !identifier(conversationId)) return null;
  return Object.freeze({
    version: 1,
    channel: 'feishu',
    botId: identity.botId,
    fingerprint: identity.fingerprint,
    eventId: `history:${messageId}`,
    messageId,
    actor: Object.freeze({
      kind: actor.kind,
      id: actor.id,
      ...(identifier(item.sender?.sender_name) ? { name: item.sender.sender_name } : {}),
    }),
    conversation: Object.freeze({ kind: 'group', id: conversationId }),
    mentions,
    mentionedAccount: mentions.some((mention) => mention.id === identity.botOpenId),
    at: timestamp.toISOString(),
    text,
    reply: Object.freeze({
      messageId,
      conversationId,
      actorId: actor.id,
      ...(identifier(item.thread_id) ? { threadId: item.thread_id } : {}),
      ...(identifier(item.root_id) ? { rootId: item.root_id } : {}),
      ...(identifier(item.parent_id) ? { parentId: item.parent_id } : {}),
    }),
    replay: Object.freeze({ kind: 'provider-redelivery', resumeCursor: false, gapPossible: true }),
  });
}

// Application-defined checked read: destination is derived from an authenticated source.
// Lark has Chat/time-range listing and Thread listing, not a native around-message API.
// Coverage includes human text and other bots' text/interactive cards when the
// tenant has im:message.group_msg.include_bot:read (or equivalent list visibility).
export async function readExternalHistory(client, identity, route, query, signal) {
  if (!route || !identifier(route.messageId) || !identifier(route.conversationId)
    || !identifier(route.actorId) || ['threadId', 'rootId', 'parentId'].some(key => route[key] !== undefined && !identifier(route[key])) || !['group', 'nearby', 'thread'].includes(query?.scope)
    || !Number.isInteger(query.limit) || query.limit < 1 || query.limit > 20
    || (query.cursor !== undefined && (typeof query.cursor !== 'string' || !query.cursor || query.cursor.length > 4096)))
    refuse('bad-request');
  if (query.scope === 'nearby' && [query.beforeCount ?? 10, query.afterCount ?? 5]
    .some(value => !Number.isInteger(value) || value < 0 || value > 20)) refuse('bad-request');
  signal?.throwIfAborted();
  const reference = await checkedSdkRead(() => client.im.v1.message.get({ path: { message_id: route.messageId }, params: { with_sender_name: true } }, { signal }), signal);
  signal?.throwIfAborted();
  const source = (Array.isArray(reference?.data?.items) ? reference.data.items : []).find(item => item?.message_id === route.messageId);
  if (!source || source.deleted || source.chat_id !== route.conversationId
    || source.sender?.sender_type !== 'user' || source.sender?.id_type !== 'open_id'
    || source.sender?.id !== route.actorId || (source.thread_id || undefined) !== route.threadId
    || (source.root_id || undefined) !== route.rootId || (source.parent_id || undefined) !== route.parentId)
    refuse('stale-route');
  if (query.scope === 'thread' && !route.threadId) refuse('thread-unavailable');
  signal?.throwIfAborted();
  const seconds = Math.floor(Number(source.create_time) / 1000);
  if (!Number.isFinite(seconds) || seconds <= 0) refuse('stale-route');
  const readPage = async params => {
    const response = await checkedSdkRead(() => client.im.v1.message.list({
      params: {
        with_sender_name: true,
        card_msg_content_type: FEISHU_HISTORY_CARD_CONTENT_TYPE,
        ...params,
      },
    }, { signal }), signal);
    signal?.throwIfAborted();
    const items = response?.data?.items;
    if (!Array.isArray(items) || items.length > query.limit || typeof response.data.has_more !== 'boolean')
      refuse('history-unavailable');
    const events = [];
    let omitted = 0;
    for (const item of items) {
      if (!item || item.chat_id !== route.conversationId
        || (query.scope === 'thread' && item.thread_id !== route.threadId)) refuse('untrusted-source');
      const actor = historyActor(item);
      if (item.deleted || !actor
        || (item.msg_type !== 'text' && item.msg_type !== 'interactive')) {
        ++omitted;
        continue;
      }
      if (item.mentions !== undefined && (!Array.isArray(item.mentions) || item.mentions.length > 100)) {
        ++omitted;
        continue;
      }
      let event = null;
      if (actor.kind === 'user' && item.msg_type === 'text') {
        try {
          event = normalizeExternalText({
            event_id: `history:${item.message_id}`,
            sender: {
              sender_type: 'user',
              sender_id: { open_id: item.sender.id },
              sender_name: item.sender.sender_name,
            },
            message: {
              ...item,
              chat_type: 'group',
              message_type: item.msg_type,
              content: item.body?.content,
              mentions: (item.mentions ?? []).map(mention => ({ ...mention, id: { open_id: mention?.id } })),
            },
          }, identity);
        } catch (error) {
          if (error?.code !== 'invalid-inbound') throw error;
          ++omitted;
          continue;
        }
      } else {
        const text = extractFeishuPlainText(item.msg_type, item.body?.content);
        event = historyEvidence(item, identity, text, actor);
      }
      if (!event) { ++omitted; continue; }
      events.push(event);
    }
    const nextCursor = response.data.has_more ? response.data.page_token : undefined;
    if (response.data.has_more && (typeof nextCursor !== 'string' || !nextCursor || nextCursor.length > 4096))
      refuse('history-unavailable');
    return {events, omitted, hasMore:response.data.has_more, ...(nextCursor ? {nextCursor} : {})};
  };
  if (query.scope === 'nearby') return readNearbyHistory(readPage, route, query, Number(source.create_time));
  if (query.beforeCount !== undefined || query.afterCount !== undefined) refuse('bad-request');
  const page = await readPage({
    container_id_type: query.scope === 'thread' ? 'thread' : 'chat',
    container_id: query.scope === 'thread' ? route.threadId : route.conversationId,
    sort_type: 'ByCreateTimeDesc',
    page_size: query.limit,
    ...(query.cursor === undefined ? {} : { page_token: query.cursor }),
  });
  return { version: 1, scope: query.scope, ...page, coverage: 'provider-visible-text' };
}
