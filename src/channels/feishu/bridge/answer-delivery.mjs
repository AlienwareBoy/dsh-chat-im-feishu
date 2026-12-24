import { makeFeishuRoute } from '../../../../plugin-src/host/bot-cli/feishu.mjs';
import { senderOpenId } from './history.mjs';
import { bridgeReplyInThreadFor, bridgeRegisterTopicReply } from './topic-binding.mjs';
import { evaluateInboundAccess } from '../../shared/inbound-access.mjs';
import { bridgeHandleInteraction, bridgeHandleInteractionResolved } from './interactions.mjs';
import { splitText } from '../message-utils.mjs';
import { bridgeSend } from './outbound.mjs';
import { createDeliveryReceipt } from '../../shared/semantic/delivery.mjs';
import { splitStepPostMarkdown } from './step-format.mjs';
import { bridgeSendStepPost } from './heartbeat.mjs';
import { nonEmptyString, artifactFailureText } from './format.mjs';
import { deliverOutboundArtifacts } from '../../shared/semantic/artifact-delivery.mjs';
import { setLastMessageFailure, messageFailureText } from '../../shared/message-failure.mjs';

export function bridgeInteractionAskOptions(bridgeCtx, event, key, files, images) {
  return {
    groupHistory: event.groupHistory,
    cliRoute: makeFeishuRoute({ client: bridgeCtx.client, channel: bridgeCtx.channel, botId: bridgeCtx.botId,
      appId: bridgeCtx.appId, botOpenId: bridgeCtx.botOpenId, domain: bridgeCtx.groupHistoryScope,
      actorId: senderOpenId(event), message: event.message, key, cards: bridgeCtx.cliCards,
      thread: Boolean(event.message.thread_id || bridgeReplyInThreadFor(bridgeCtx, event.message.message_id)),
      allowCommands: Boolean(bridgeCtx.accessPolicy) && evaluateInboundAccess(bridgeCtx.accessPolicy, { conversationType: event.message.chat_type === 'p2p' ? 'direct' : 'group', senderIds: senderOpenId(event), isCommand: true }).allowed }),
    timeoutMs: bridgeCtx.replyTimeoutMs,
    signal: bridgeCtx.signal,
    control: { owner: bridgeCtx.owner, key },
    onInteraction: (interaction) => bridgeHandleInteraction(bridgeCtx, interaction, {
      key,
      actor: senderOpenId(event),
      chatId: event.message.chat_id,
      requiresMention: event.message.chat_type !== 'p2p',
      replyToMessageId: event.message.message_id,
    }),
    onInteractionResolved: (resolution) => bridgeHandleInteractionResolved(bridgeCtx, resolution),
    files,
    images,
  };
}

export async function bridgeSendAnswerText(bridgeCtx, chatId, answer, { deliveryId, presentation, replyTo = null }) {
  const providerMessageIds = [];
  for (const chunk of splitText(answer)) {
    bridgeCtx.signal?.throwIfAborted();
    const messageId = await bridgeSend(bridgeCtx, chatId, chunk, { replyTo });
    if (messageId) providerMessageIds.push(messageId);
  }
  return createDeliveryReceipt({
    deliveryId,
    presentation,
    providerMessageIds,
  });
}

export async function bridgeSendAnswerMarkdown(bridgeCtx, chatId, answer, { deliveryId, presentation, replyTo }) {
  const providerMessageIds = [];
  // 最终答案保留 Markdown；复用富文本投递的限流重试、话题路由与纯文本兜底。
  for (const chunk of splitStepPostMarkdown(answer)) {
    bridgeCtx.signal?.throwIfAborted();
    const result = await bridgeSendStepPost(bridgeCtx, chatId, replyTo, [[{ tag: 'md', text: chunk }]], chunk);
    if (!result.ok) throw result.error ?? new Error('Feishu final answer delivery failed');
    if (result.messageId) providerMessageIds.push(result.messageId);
  }
  return createDeliveryReceipt({ deliveryId, presentation, providerMessageIds });
}

export async function bridgeMaybeSendVoiceReply(bridgeCtx, key, chatId, answer, replyTo = null) {
  const voiceTurn = bridgeCtx.voiceTurns.get(key);
  if (!voiceTurn) return;
  bridgeCtx.voiceTurns.delete(key);
  try {
    await bridgeSendVoiceAnswer(bridgeCtx, chatId, answer, voiceTurn.replyTo ?? replyTo);
  } catch (error) {
    bridgeCtx.logger.warn?.('[dsh-feishu-voice] 语音回复失败:', error?.message ?? String(error));
  }
}

export async function bridgeSendVoiceAnswer(bridgeCtx, chatId, text, replyTo = null) {
  const opus = await bridgeCtx.voice.synthesize(text);
  if (!opus) return null;
  const upload = await bridgeCtx.client.im.v1.file.create({
    data: { file_type: 'opus', file_name: 'dsh-im-voice-reply.opus', file: opus },
  });
  const fileKey = upload?.file_key ?? upload?.data?.file_key;
  if (!fileKey) throw new Error('音频上传无 file_key');
  const content = JSON.stringify({ file_key: fileKey });
  if (replyTo) {
    try {
      const response = await bridgeCtx.client.im.v1.message.reply({
        path: { message_id: replyTo },
        data: { msg_type: 'audio', content },
      });
      if (!response?.code || response.code === 0) return response?.data?.message_id ?? null;
    } catch (error) {
      bridgeCtx.logger.warn?.('[dsh-feishu-voice] 音频回复失败,改发普通消息:', error?.message ?? String(error));
    }
  }
  const response = await bridgeCtx.client.im.v1.message.create({
    params: { receive_id_type: 'chat_id' },
    data: { receive_id: chatId, msg_type: 'audio', content },
  });
  if (response?.code && response.code !== 0) {
    throw new Error(`Feishu audio send failed: ${response.msg || response.code}`);
  }
  return nonEmptyString(response?.data?.message_id);
}

export async function bridgeDeliverArtifacts(bridgeCtx, chatId, replyTo, artifacts = [], baseReceipt) {
  const delivery = await deliverOutboundArtifacts({
    artifacts,
    baseReceipt,
    deliveryId: baseReceipt?.deliveryId ?? artifacts[0]?.deliveryKey ?? replyTo,
    aggregatePresentation: baseReceipt ? 'feishu-text-and-files' : 'feishu-files',
    channelKey: 'feishu',
    signal: bridgeCtx.signal,
    sendImage: typeof bridgeCtx.channel?.sendImage === 'function'
      ? (file) => bridgeCtx.channel.sendImage(chatId, file, {
          replyTo,
          signal: bridgeCtx.signal,
          ...(bridgeReplyInThreadFor(bridgeCtx, replyTo)
            ? { replyInThread: true, onReplyThreadId: async (threadId) => bridgeRegisterTopicReply(bridgeCtx, replyTo, chatId, threadId) }
            : {}),
        })
      : undefined,
    sendFile: typeof bridgeCtx.channel?.sendFile === 'function'
      ? (file) => bridgeCtx.channel.sendFile(chatId, file, {
          replyTo,
          signal: bridgeCtx.signal,
          ...(bridgeReplyInThreadFor(bridgeCtx, replyTo)
            ? { replyInThread: true, onReplyThreadId: async (threadId) => bridgeRegisterTopicReply(bridgeCtx, replyTo, chatId, threadId) }
            : {}),
        })
      : undefined,
    onFailure: (artifact, error) => setLastMessageFailure(bridgeCtx.status, error, {
      userMessage: artifactFailureText(artifact?.fileName, error),
      reason: error?.code,
    }),
    sendFailureNotice: async (_artifact, _error, failure) => ({
      messageId: await bridgeSend(bridgeCtx,
        chatId,
        messageFailureText(failure),
      ),
    }),
    logger: bridgeCtx.logger,
  });
  bridgeCtx.status.artifactsSent = (bridgeCtx.status.artifactsSent ?? 0)
    + delivery.artifactsSent;
  bridgeCtx.status.artifactSendErrors = (bridgeCtx.status.artifactSendErrors ?? 0)
    + delivery.artifactSendErrors;
  if (!delivery.receipt) {
    return {
      receipt: createDeliveryReceipt({
        deliveryId: replyTo,
        presentation: 'feishu-files',
      }),
      failureNoticeVisible: delivery.failureNoticeVisible,
      artifactSendErrors: delivery.artifactSendErrors,
    };
  }
  return {
    receipt: delivery.receipt,
    failureNoticeVisible: delivery.failureNoticeVisible,
    artifactSendErrors: delivery.artifactSendErrors,
  };
}
