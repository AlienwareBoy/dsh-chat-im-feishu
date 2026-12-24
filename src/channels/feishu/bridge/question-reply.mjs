import { bridgeIsResolvedQuestionReply, bridgeDiscardResolvedInteractionReply, bridgePresentInteraction, bridgeCancelPendingInteraction, bridgeRememberResolvedInteraction, bridgeClearPendingInteraction } from './interactions.mjs';
import { bridgeEnqueueMessage } from './message-queue.mjs';
import { extractText } from '../message-utils.mjs';
import { bridgeSend } from './outbound.mjs';
import { t } from '../../shared/i18n.mjs';
import { INTERACTION_RESOLVED_TEXT, RESOLVED_REPLY_TTL_MS } from './settings.mjs';
import { runControlCommand } from '../../shared/control-command.mjs';
import { bridgePatchCardMessage } from './card-transport.mjs';
import { questionCard, answeredQuestionCard } from '../feishu-cards.mjs';
import { harnessAnswerForQuestion } from '../../shared/harness-question.mjs';

export async function bridgeProcessInteractionReply(bridgeCtx, event, messageId, key, expected, processingReaction) {
  bridgeCtx.signal?.throwIfAborted();
  const current = bridgeCtx.pendingInteractions.get(key);
  const claimed = expected.claimedReplyMessageId === messageId;
  if (!current || current !== expected || current.submitting) {
    if (bridgeIsResolvedQuestionReply(bridgeCtx, event, key)) {
      return bridgeDiscardResolvedInteractionReply(bridgeCtx, event, messageId);
    }
    if (claimed && (!current || current !== expected)) {
      return bridgeDiscardResolvedInteractionReply(bridgeCtx, event, messageId);
    }
    return bridgeEnqueueMessage(bridgeCtx, event, messageId, key, processingReaction, {
      releaseMessageId: false,
      finalize: false,
    });
  }
  if (bridgeCtx.state.hasSeen(messageId)) return;
  await bridgeCtx.state.markSeen(messageId);
  bridgeCtx.status.lastMessageAt = new Date().toISOString();
  bridgeCtx.status.messagesReceived += 1;

  const text = extractText(event);
  if (!text) {
    await bridgeSend(bridgeCtx, event.message.chat_id, t('请用文字回答当前问题。'));
    return;
  }

  const pending = bridgeCtx.pendingInteractions.get(key);
  if (!pending || pending !== expected || pending.submitting) {
    if (bridgeIsResolvedQuestionReply(bridgeCtx, event, key)) {
      await bridgeSend(bridgeCtx, event.message.chat_id, INTERACTION_RESOLVED_TEXT(), { replyTo: event.message.message_id }).catch(() => undefined);
      return;
    }
    if (claimed && (!pending || pending !== expected)) {
      await bridgeSend(bridgeCtx, event.message.chat_id, INTERACTION_RESOLVED_TEXT(), { replyTo: event.message.message_id });
      return;
    }
    return bridgeEnqueueMessage(bridgeCtx, event, messageId, key, processingReaction, {
      releaseMessageId: false,
      alreadyRecorded: true,
      finalize: false,
    });
  }
  pending.chatId = event.message.chat_id;
  pending.receiveIdType = 'chat_id';
  if (pending.needsPresentation) {
    try {
      await bridgePresentInteraction(bridgeCtx, pending);
    } catch {
      bridgeCtx.status.lastError = '飞书交互问题发送失败。';
      bridgeCtx.logger.error?.('[dsh-feishu] failed to retry an interaction question');
      pending.interaction.reconnect?.();
    }
    return;
  }
  const question = pending.questions[pending.index];
  if (!question) return;

  await bridgeSubmitQuestionAnswer(bridgeCtx, pending, text, {
    chatId: event.message.chat_id,
    messageId,
    questionMessageId: pending.questionCardMessageId,
  });
}

export async function bridgeInterruptQuestionForImage(bridgeCtx, event, key, pending) {
  if (bridgeCtx.signal?.aborted || bridgeCtx.pendingInteractions.get(key) !== pending) return;
  const question = pending.questions[pending.index];
  const questionMessageId = pending.questionCardMessageId;
  const index = pending.index;
  const wasSubmitting = pending.submitting;
  pending.submitting = true;
  try {
    await runControlCommand('/stop', bridgeCtx.harness, bridgeCtx.state, key, {
      signal: bridgeCtx.signal,
      control: { owner: bridgeCtx.owner, key },
    });
  } catch (error) {
    if (bridgeCtx.pendingInteractions.get(key) === pending) pending.submitting = wasSubmitting;
    bridgeCtx.logger.warn?.('[dsh-feishu] could not stop the question turn for an image:', error.message);
    await bridgeSend(bridgeCtx, event.message.chat_id,
      t('图片已排队，但暂时无法结束当前提问。请先回答问题或发送 /stop，结束后会继续处理图片。'),
      { replyTo: event.message.message_id }).catch(() => undefined);
    return;
  }
  await bridgeCancelPendingInteraction(bridgeCtx, key, pending.interactionId);
  const resolvedText = t('已结束本轮提问，将在当前会话中继续处理图片。');
  if (questionMessageId) {
    await bridgePatchCardMessage(bridgeCtx, event.message.chat_id, questionMessageId, questionCard({
      ...question,
      interactionId: pending.interactionId,
      index,
      total: pending.questions.length,
      resolvedText,
    }));
  }
  await bridgeSend(bridgeCtx, event.message.chat_id, resolvedText, { replyTo: event.message.message_id }).catch(() => undefined);
}

export async function bridgeSubmitQuestionAnswer(bridgeCtx, pending, answerText, { chatId, messageId, questionMessageId } = {}) {
  const expectedIndex = pending.index;
  try { if (pending.validate) await pending.validate(); }
  catch {
    if (chatId) await bridgeSend(bridgeCtx, chatId, INTERACTION_RESOLVED_TEXT(), { replyTo: messageId }).catch(() => undefined);
    return;
  }
  if (pending.inactive || pending.submitting || pending.index !== expectedIndex) return;
  const question = pending.questions[pending.index];
  if (!question) return;
  pending.chatId = chatId ?? pending.chatId;
  if (chatId) pending.receiveIdType = 'chat_id';

  // issue #162：已答状态卡以推进前的题号渲染，并整卡替换原提问卡。
  const answeredIndex = pending.index;
  const answeredCardJson = answeredQuestionCard({
    interactionId: pending.interactionId,
    // 评审补充（#162）：与呈现提问卡保持一致，传入原题的文本/标题/说明，
    // 否则回执会退化为「请输入你的回答。」。
    question: question.question,
    header: question.header,
    detail: question.detail,
    options: Array.isArray(question?.options) ? question.options : [],
    chosen: answerText,
    index: answeredIndex,
    total: pending.questions.length,
  });
  const patchAnsweredCard = () => bridgePatchCardMessage(bridgeCtx,
    pending.chatId,
    questionMessageId ?? pending.questionCardMessageId,
    answeredCardJson,
  );

  pending.answers.push(harnessAnswerForQuestion(question, answerText));
  pending.index += 1;
  if (pending.index < pending.questions.length) {
    if (pending.claimedReplyMessageId === messageId) {
      pending.claimedReplyMessageId = null;
    }
    pending.needsPresentation = true;
    await patchAnsweredCard();
    try {
      await bridgePresentInteraction(bridgeCtx, pending);
    } catch {
      bridgeCtx.status.lastError = '飞书交互问题发送失败。';
      bridgeCtx.logger.error?.('[dsh-feishu] failed to send the next interaction question');
      pending.interaction.reconnect?.();
    }
    return;
  }

  pending.submitting = true;
  const key = pending.key;
  try {
    await pending.interaction.respond({
      ok: true,
      value: {
        sessionId: pending.sessionId,
        answer: { answers: pending.answers },
      },
    });
    await patchAnsweredCard();
    bridgeCtx.answeredInteractionIds.set(pending.interactionId, Date.now() + RESOLVED_REPLY_TTL_MS);
    bridgeRememberResolvedInteraction(bridgeCtx, key, pending);
    bridgeClearPendingInteraction(bridgeCtx, key, pending.interactionId);
    bridgeCtx.status.lastError = null;
  } catch (error) {
    if (bridgeCtx.signal?.aborted) return;
    if (bridgeCtx.pendingInteractions.get(key) !== pending) return;
    if (error?.code === 'interaction-not-pending') {
      bridgeRememberResolvedInteraction(bridgeCtx, key, pending);
      bridgeClearPendingInteraction(bridgeCtx, key, pending.interactionId);
      if (chatId && messageId) {
        await bridgeSend(bridgeCtx, chatId, INTERACTION_RESOLVED_TEXT(), { replyTo: messageId }).catch(() => undefined);
      }
      return;
    }
    pending.submitting = false;
    pending.answers.pop();
    pending.index -= 1;
    bridgeCtx.status.lastError = '回答提交失败。';
    bridgeCtx.logger.error?.('[dsh-feishu] failed to answer a Harness interaction');
    if (chatId) {
      await bridgeSend(bridgeCtx, chatId, t('回答提交失败，请重新发送当前问题的答案。'))
        .catch(() => undefined);
    }
  }
}
