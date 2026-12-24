import { waitForFeishuOperation } from '../feishu-channel.mjs';
import { cardLinks } from '../web-links.mjs';
import { nonEmptyString } from './format.mjs';
import { bridgeReplyInThreadFor, bridgeRegisterTopicFromReply, bridgeForgetTopicRoot } from './topic-binding.mjs';

export function bridgeRememberCardRoute(bridgeCtx, messageId, chatId, options) {
  if (!options.key || !messageId) return;
  bridgeCtx.cardKeys.delete(messageId);
  bridgeCtx.cardKeys.set(messageId, {
    key: options.key,
    resultId: options.resultId ?? null,
    chatId,
    conversationWorkspace: options.conversationWorkspace,
    menuContext: options.menuContext ?? null,
    sessionWorkspace: typeof options.sessionWorkspace === 'string' && options.sessionWorkspace
      ? options.sessionWorkspace
      : null,
    sessionPage: Number.isSafeInteger(options.sessionPage) && options.sessionPage >= 0
      ? options.sessionPage
      : 0,
    modelPage: Number.isSafeInteger(options.modelPage) && options.modelPage >= 0
      ? options.modelPage
      : 0,
    sessionLimit: Number.isSafeInteger(options.sessionLimit) && options.sessionLimit > 0
      ? options.sessionLimit
      : null,
    modeDraft: options.modeDraft ?? null,
  });
  if (bridgeCtx.cardKeys.size > 200) {
    const oldest = bridgeCtx.cardKeys.keys().next().value;
    if (oldest !== undefined) bridgeCtx.cardKeys.delete(oldest);
  }
}

/**
 * 已处理交互卡的原地替换。patch 失败仅记录警告并明确降级——
 * 回执缺失不应影响答案提交，也不得像 #sendCard 那样回退成发送新卡。
 */
export async function bridgePatchCardMessage(bridgeCtx, chatId, messageId, cardJson) {
  if (!messageId) return null;
  try {
    const response = await bridgeCtx.client.im.v1.message.patch({
      path: { message_id: messageId },
      data: { content: cardJson },
    });
    if (response?.code && response.code !== 0) {
      throw new Error(`Feishu card update failed: ${response.msg || response.code}`);
    }
    return messageId;
  } catch (error) {
    bridgeCtx.logger.warn?.('[dsh-feishu] resolved interaction card patch failed:', error?.message ?? error);
    return null;
  }
}

export function bridgeCardRequest(bridgeCtx, stage, operation) {
  return waitForFeishuOperation(operation, {
    signal: bridgeCtx.signal,
    timeoutMs: bridgeCtx.requestTimeoutMs,
    stage: `${stage} (${bridgeCtx.requestTimeoutMs}ms)`,
  });
}

export async function bridgeSendCard(bridgeCtx, chatId, cardJson, options = {}) {
  cardJson=JSON.stringify(cardLinks(JSON.parse(cardJson),bridgeCtx.alienBuddy?.domain));
  const updateMessageId = nonEmptyString(options.updateMessageId);
  const replyTo = nonEmptyString(options.replyTo);

  // Session-sync cards target the user's openId (the synced DM is a user,
  // not a chat), delivered fresh without topic/thread handling.
  if (options.receiveIdType === 'open_id') {
    const response = await bridgeCardRequest(bridgeCtx, 'card create', () => bridgeCtx.client.im.v1.message.create({
      params: { receive_id_type: 'open_id' },
      data: {
        receive_id: chatId,
        msg_type: 'interactive',
        content: cardJson,
      },
    }));
    if (response?.code && response.code !== 0) {
      throw new Error(`Feishu card send failed: ${response.msg || response.code}`);
    }
    const sentId = nonEmptyString(response?.data?.message_id);
    if (!sentId) throw new Error('Feishu card send returned no message_id');
    bridgeRememberCardRoute(bridgeCtx, sentId, response?.data?.chat_id ?? chatId, options);
    return sentId;
  }

  if (updateMessageId) {
    try {
      const response = await bridgeCardRequest(bridgeCtx, 'card patch', () => bridgeCtx.client.im.v1.message.patch({
        path: { message_id: updateMessageId },
        data: { content: cardJson },
      }));
      if (response?.code && response.code !== 0) {
        throw new Error(`Feishu card update failed: ${response.msg || response.code}`);
      }
      bridgeRememberCardRoute(bridgeCtx, updateMessageId, chatId, options);
      return updateMessageId;
    } catch (error) {
      bridgeCtx.logger.warn?.('[dsh-feishu] card update failed:', error?.code ?? error?.message ?? error, 'sending new');
    }
  }

  // A brand-new card triggered by an inbound message is delivered as a
  // threaded reply so it lands inside the same Feishu topic. Falls back to
  // a plain chat message when the referenced message is gone.
  const content = cardJson;
  if (replyTo) {
    try {
      const response = await bridgeCardRequest(bridgeCtx, 'card reply', () => bridgeCtx.client.im.v1.message.reply({
        path: { message_id: replyTo },
        data: {
          msg_type: 'interactive',
          content,
          ...((options.replyInThread ?? bridgeReplyInThreadFor(bridgeCtx, replyTo)) ? { reply_in_thread: true } : {}),
        },
      }));
      if (response?.code && response.code !== 0) {
        throw new Error(`Feishu card reply failed: ${response.msg || response.code}`);
      }
      const repliedMessageId = nonEmptyString(response?.data?.message_id);
      await bridgeRegisterTopicFromReply(bridgeCtx, replyTo, chatId, response);
      if (repliedMessageId) {
        bridgeRememberCardRoute(bridgeCtx, repliedMessageId, chatId, options);
        return repliedMessageId;
      }
      if (options.strictRoute) throw new Error('Feishu card reply returned no message_id');
    } catch (error) {
      if (options.strictRoute) throw error;
      bridgeCtx.logger.warn?.('[dsh-feishu] threaded card reply failed; sending a plain card:', error?.message ?? String(error));
      // The topic never opened; a managed root candidate must not linger.
      bridgeForgetTopicRoot(bridgeCtx, replyTo);
    }
  }
  const response = await bridgeCardRequest(bridgeCtx, 'card create', () => bridgeCtx.client.im.v1.message.create({
    params: { receive_id_type: 'chat_id' },
    data: { receive_id: chatId, msg_type: 'interactive', content: cardJson },
  }));
  if (response?.code && response.code !== 0) {
    throw new Error(`Feishu card send failed: ${response.msg || response.code}`);
  }
  const messageId = nonEmptyString(response?.data?.message_id);
  if (options.strictRoute && !messageId) throw new Error('Feishu card send returned no message_id');
  bridgeRememberCardRoute(bridgeCtx, messageId, chatId, options);
  return messageId;
}
