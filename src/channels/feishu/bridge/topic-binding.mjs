import { conversationScope, extractText, isTopicKey } from '../message-utils.mjs';
import { resolveSessionKey } from '../../../../lib/sessions-router/index.mjs';
import { isBareMentionMessage } from './command-format.mjs';
import { NUMBER_REPLY, ROOT_CANDIDATE_TTL_MS, MAX_ROOT_CANDIDATES, MAX_CONVERSATION_ROUTES } from './settings.mjs';
import { nonEmptyString } from './format.mjs';

export function bridgeIsAddressed(bridgeCtx, event) {
  if (event?.message?.chat_type === 'p2p') return true;
  return bridgeIsMentioned(bridgeCtx, event);
}

/**
 * Whether this message mentions the bot. Unlike #isAddressed — which answers
 * "does this chat expect a reply at all" and is therefore always true in a
 * direct chat — this asks the literal question, so a topic is only opened for
 * a message the reader actually addressed to the bot.
 */
export function bridgeIsMentioned(bridgeCtx, event) {
  const mentions = Array.isArray(event?.message?.mentions) ? event.message.mentions : [];
  if (!bridgeCtx.botOpenId) return mentions.length > 0;
  return mentions.some((mention) => mention?.id?.open_id === bridgeCtx.botOpenId
    || mention?.open_id === bridgeCtx.botOpenId);
}

export function bridgeResolveKey(bridgeCtx, event) {
  const msg=event.message,base=conversationScope(event);
  const text=extractText(event)?.trim()||'';
  return resolveSessionKey(event,{
    topicMode:bridgeCtx.mentionTopicReply, mentioned:bridgeIsMentioned(bridgeCtx, event), bare:isBareMentionMessage(event),
    control:text.startsWith('/') || bridgeCtx.batchInputs.status(base).phase==='collecting'
      || bridgeCtx.pendingInteractions.has(base) || (NUMBER_REPLY.test(text)&&bridgeCtx.menus.has(base)),
    lookup:id=>bridgeCtx.state?.topicRootFor?.(id),bound:key=>bridgeCtx.state.sessionFor?.(key),
    anchor:bridgeCtx.cardKeys.get(msg.parent_id),
  });
}

/**
 * Record whether replies anchored on `messageId` should stay in a topic.
 * `asRoot` marks a main-feed question this bot will auto-open as a topic.
 * The flag is keyed on the conversation shape alone: once a conversation is
 * happening inside a topic, its replies belong to that topic whether the
 * bot auto-opens topics (群话题回复) or the user maintains them manually.
 */
export function bridgeRememberTopicReply(bridgeCtx, messageId, key) {
  if (!nonEmptyString(messageId)) return;
  bridgeCtx.anchorTopicReply.set(messageId, isTopicKey(key));
  if (bridgeCtx.anchorTopicReply.size > 2048) {
    const oldest = bridgeCtx.anchorTopicReply.keys().next().value;
    if (oldest !== undefined) bridgeCtx.anchorTopicReply.delete(oldest);
  }
  if (typeof key === 'string' && key.startsWith('group:')) {
    const chatId = key.split(':')[1];
    if (chatId) bridgeCtx.groupChatIds.add(chatId);
  }
}

/** Whether a reply anchored on `replyTo` must ask Feishu to keep it in a topic. */
export function bridgeReplyInThreadFor(bridgeCtx, replyTo) {
  // Topic membership is decided by the conversation shape alone (see
  // #rememberTopicReply): a manual-topic chat threads its replies even
  // when the 群话题回复 switch is off.
  return nonEmptyString(replyTo)
    && bridgeCtx.anchorTopicReply.get(replyTo) === true;
}

/** Drop expired root candidates so a silently dropped reply cannot leak memory. */
export function bridgePruneRootCandidates(bridgeCtx, now = Date.now()) {
  for (const [messageId, expiresAt] of bridgeCtx.rootCandidates) {
    if (expiresAt <= now) bridgeCtx.rootCandidates.delete(messageId);
  }
}

/** Track a main-feed root this bot will auto-open as a topic, bounded + TTL'd. */
export function bridgeRememberTopicRoot(bridgeCtx, messageId) {
  if (!nonEmptyString(messageId)) return;
  const now = Date.now();
  bridgePruneRootCandidates(bridgeCtx, now);
  bridgeCtx.rootCandidates.delete(messageId);
  bridgeCtx.rootCandidates.set(messageId, now + ROOT_CANDIDATE_TTL_MS);
  while (bridgeCtx.rootCandidates.size > MAX_ROOT_CANDIDATES) {
    const oldest = bridgeCtx.rootCandidates.keys().next().value;
    if (oldest === undefined) break;
    bridgeCtx.rootCandidates.delete(oldest);
  }
}

/** Forget a root candidate once its topic opened or the reply degraded. */
export function bridgeForgetTopicRoot(bridgeCtx, messageId) {
  if (!nonEmptyString(messageId)) return;
  bridgeCtx.rootCandidates.delete(messageId);
}

/** Persist thread_id once Feishu auto-opened a topic from a managed root. */
export async function bridgeRegisterTopicFromReply(bridgeCtx, replyTo, chatId, response) {
  await bridgeRegisterTopicReply(bridgeCtx, replyTo, chatId, response?.data?.thread_id);
}

/**
 * Record the topic for a root this bot asked Feishu to open. The reply
 * response carries the thread_id in most cases; when it does not — we have
 * seen a topic come back without one — read it back from the message we
 * replied to. Feishu opened the topic either way, and a topic left
 * unrecorded would answer its follow-ups from the chat's own session instead
 * of the topic's.
 */
export async function bridgeRegisterTopicReply(bridgeCtx, rootMessageId, chatId, threadId) {
  const known = nonEmptyString(threadId);
  if (known) {
    await bridgeRegisterTopicThreadId(bridgeCtx, known, rootMessageId, chatId);
    return;
  }
  await bridgeEnsureTopicRegistered(bridgeCtx, rootMessageId, chatId);
}

/**
 * Fallback for a threaded reply that reported no thread_id: ask Feishu which
 * topic the replied-to message now belongs to. Only runs while that message
 * is still a pending root candidate, so a topic already recorded — or a
 * conversation that has no topics at all — costs no extra API call.
 */
export async function bridgeEnsureTopicRegistered(bridgeCtx, rootMessageId, chatId) {
  bridgePruneRootCandidates(bridgeCtx);
  if (!nonEmptyString(rootMessageId) || !bridgeCtx.rootCandidates.has(rootMessageId)) return;
  const threadId = await bridgeReadTopicThreadId(bridgeCtx, rootMessageId);
  if (threadId) {
    await bridgeRegisterTopicThreadId(bridgeCtx, threadId, rootMessageId, chatId);
    return;
  }
  // Still no topic: drop the candidate so a later addressed question opens a
  // fresh session rather than reusing a stale slot.
  bridgeForgetTopicRoot(bridgeCtx, rootMessageId);
}

/** The topic a message belongs to, or null when it is not in one. */
export async function bridgeReadTopicThreadId(bridgeCtx, messageId) {
  const read = bridgeCtx.client?.im?.v1?.message?.get;
  if (typeof read !== 'function') return null;
  try {
    const response = await read({ path: { message_id: messageId } });
    if (response?.code && response.code !== 0) return null;
    const items = Array.isArray(response?.data?.items) ? response.data.items : [];
    const item = items.find((candidate) => nonEmptyString(candidate?.message_id) === messageId)
      ?? items[0];
    return nonEmptyString(item?.thread_id);
  } catch (error) {
    bridgeCtx.logger.warn?.(
      '[dsh-feishu] could not read the topic of a replied-to message:',
      error?.message ?? String(error),
    );
    return null;
  }
}

/** Persist thread_id when the reply anchor is a root this bot auto-opened. */
export async function bridgeRegisterTopicThreadId(bridgeCtx, threadId, rootMessageId, chatId) {
  bridgePruneRootCandidates(bridgeCtx);
  if (!threadId || !bridgeCtx.rootCandidates.has(rootMessageId)) return;
  bridgeCtx.rootCandidates.delete(rootMessageId);
  if (!chatId || typeof bridgeCtx.state?.setTopic !== 'function') return;
  try {
    await bridgeCtx.state.setTopic(threadId, { rootMessageId, chatId });
  } catch (error) {
    bridgeCtx.logger.warn?.('[dsh-feishu] failed to record managed topic:', error?.message ?? String(error));
  }
}

/**
 * Remember where a conversation posts, so a turn opened outside the IM can
 * render into it later. Called for every accepted inbound message; a host
 * that already knows a binding can register it the same way.
 */
export function bridgeRememberConversationRoute(bridgeCtx, key, { chatId, replyToMessageId = null } = {}) {
  const conversation = nonEmptyString(chatId);
  if (!nonEmptyString(key) || !conversation) return;
  bridgeCtx.conversationRoutes.delete(key);
  bridgeCtx.conversationRoutes.set(key, {
    chatId: conversation,
    replyToMessageId: nonEmptyString(replyToMessageId),
  });
  while (bridgeCtx.conversationRoutes.size > MAX_CONVERSATION_ROUTES) {
    bridgeCtx.conversationRoutes.delete(bridgeCtx.conversationRoutes.keys().next().value);
  }
}
