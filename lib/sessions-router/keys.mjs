/**
 * Managed-topic key: one per Feishu topic the bot auto-rooted at a message.
 * `scope` is the conversation the topic belongs to (`group:<chat_id>` for a
 * group, `p2p:<open_id>` for a direct chat).
 */
export function managedTopicKey(scope, rootMessageId) {
  if (!scope) throw new Error('Feishu managed-topic key needs a conversation scope');
  if (!rootMessageId) throw new Error('Feishu managed-topic key needs a root message id');
  return `${scope}:managed:${rootMessageId}`;
}

/** Root message id encoded in a managed-topic key, or null for any other key. */
export function managedTopicRoot(key) {
  if (typeof key !== 'string') return null;
  const marker = ':managed:';
  const at = key.lastIndexOf(marker);
  if (at <= 0) return null;
  return key.slice(at + marker.length) || null;
}

/**
 * Whether a key denotes a topic-isolated conversation: either a thread the
 * platform created (a topic group, a topic the reader opened, or the topic the
 * bot's own reply opened) or a managed topic the bot rooted at one message.
 */
export function isTopicKey(key) {
  return typeof key === 'string'
    && (key.startsWith('group:') || key.startsWith('p2p:'))
    && (key.includes(':thread:') || key.includes(':managed:'));
}

/**
 * The conversation a message belongs to, without the topic dimension: the
 * stable identity a managed-topic key is built on. Group events are identified
 * by chat id; a direct chat is identified by its peer.
 */
export function conversationScope(event) {
  const chatType = event?.message?.chat_type;
  if (chatType === 'p2p') {
    const senderId = event?.sender?.sender_id?.open_id || event?.sender?.sender_id?.user_id;
    if (!senderId) throw new Error('Feishu p2p event has no sender id');
    return `p2p:${senderId}`;
  }
  const chatId = event?.message?.chat_id;
  if (!chatId) throw new Error('Feishu group event has no chat id');
  return `group:${chatId}`;
}

export function conversationKey(event) {
  const scope = conversationScope(event);
  // Topic groups: every message belongs to a thread, so key the session per
  // thread to keep each topic's Harness conversation isolated. Regular group
  // chats carry no thread_id and keep the single shared `group:<chat_id>` key.
  //
  // Base key for chat mode; topic-mode policies live in index.mjs.
  const threadId = event?.message?.thread_id;
  if (event?.message?.chat_type !== 'p2p'
    && typeof threadId === 'string' && threadId.trim()) {
    return `${scope}:thread:${threadId}`;
  }
  return scope;
}
