import { t } from '../../shared/i18n.mjs';
import { beginStatusReaction } from '../../shared/status-reaction.mjs';
import { webText } from '../web-links.mjs';
import { bridgeReplyInThreadFor, bridgeRegisterTopicFromReply, bridgeForgetTopicRoot } from './topic-binding.mjs';
import { nonEmptyString } from './format.mjs';

export function bridgeProgressText(bridgeCtx, update) {
  if (update.type === 'text' && update.text) return update.text;
  if (update.type === 'tool') {
    if (update.name === 'web_search') return t('_正在搜索网络并整理信息…_');
    return t('_正在使用 {name}…_', { name: update.name || t('工具') });
  }
  return t('_{text}_', { text: update.text || t('正在处理…') });
}

export function bridgeBeginReaction(bridgeCtx, messageId) {
  return beginStatusReaction({
    adapter: bridgeCtx.channel,
    target: messageId,
    reactions: { processing: 'OnIt', success: 'DONE', error: 'ERROR' },
    status: bridgeCtx.status,
    logger: bridgeCtx.logger,
    label: 'feishu',
  });
}

export function bridgeRemoveProcessingReaction(bridgeCtx, _messageId, processingReaction) {
  processingReaction.clear();
}

export function bridgeFinishReaction(bridgeCtx, _messageId, processingReaction, finalEmojiType) {
  if (finalEmojiType === 'ERROR') processingReaction.error();
  else processingReaction.success();
}

export async function bridgeSend(bridgeCtx, chatId, text, { replyTo, receiveIdType = 'chat_id' } = {}) {
  const content = JSON.stringify({ text: webText(text,bridgeCtx.alienBuddy?.domain) });
  if (replyTo) {
    try {
      const response = await bridgeCtx.client.im.v1.message.reply({
        path: { message_id: replyTo },
        data: {
          msg_type: 'text',
          content,
          ...(bridgeReplyInThreadFor(bridgeCtx, replyTo) ? { reply_in_thread: true } : {}),
        },
      });
      if (response?.code && response.code !== 0) {
        throw new Error(`Feishu reply failed: ${response.msg || response.code}`);
      }
      await bridgeRegisterTopicFromReply(bridgeCtx, replyTo, chatId, response);
      return nonEmptyString(response?.data?.message_id);
    } catch (error) {
      // The referenced message may be gone (recalled/deleted); keep the
      // delivery promise by falling back to a plain chat message.
      bridgeCtx.logger.warn?.(
        '[dsh-feishu] threaded reply failed; falling back to a plain message:',
        error?.message ?? String(error),
      );
      // The topic never opened; a managed root candidate must not linger.
      bridgeForgetTopicRoot(bridgeCtx, replyTo);
    }
  }
  const response = await bridgeCtx.client.im.v1.message.create({
    params: { receive_id_type: receiveIdType },
    data: {
      receive_id: chatId,
      msg_type: 'text',
      content,
    },
  });
  if (response?.code && response.code !== 0) {
    throw new Error(`Feishu send failed: ${response.msg || response.code}`);
  }
  return nonEmptyString(response?.data?.message_id);
}
