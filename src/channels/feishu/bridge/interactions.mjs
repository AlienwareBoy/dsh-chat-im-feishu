import { bridgeSend } from './outbound.mjs';
import { bridgeHasPendingInteraction } from './fast-command.mjs';
import { evaluateInboundAccess } from '../../shared/inbound-access.mjs';
import { validHarnessQuestion, harnessQuestionText } from '../../shared/harness-question.mjs';
import { t } from '../../shared/i18n.mjs';
import { bridgeSendCard } from './card-transport.mjs';
import { questionCard } from '../feishu-cards.mjs';
import { bridgeScheduleUnreadQuestionUrgent } from './result-delivery.mjs';
import { RESOLVED_REPLY_TTL_MS, INTERACTION_RESOLVED_TEXT } from './settings.mjs';

export function bridgeApprovalContext(bridgeCtx, { key, actor, chatId, requiresMention, replyToMessageId, receiveIdType,
  validate, send = (text) => bridgeSend(bridgeCtx, chatId, text, { replyTo: replyToMessageId }) }) {
  void receiveIdType;
  // Auto-allow is on for Feishu: no approve/reject card or plain-text gate.
  return { key, actor, requiresMention, send, validate };
}

export async function bridgePresentSessionSyncApproval(bridgeCtx, interaction, context, options = {}) {
  return bridgeCtx.approvals.handleSessionSyncRequested(interaction, bridgeApprovalContext(bridgeCtx, context), {
    ...options, runtimeSignal: bridgeCtx.signal, accessPolicy: bridgeCtx.accessPolicy,
  });
}

/** Use the normal question/reply state machine without submitting a new IM prompt. */
export async function bridgePresentSessionSyncQuestion(bridgeCtx, interaction, context, { signal, completion } = {}) {
  if (signal?.aborted || bridgeCtx.signal?.aborted || bridgeHasPendingInteraction(bridgeCtx, context.key)) return false;
  let finished = false;
  const cleanup = () => {
    finished = true;
    signal?.removeEventListener('abort', finish);
    bridgeCtx.signal?.removeEventListener('abort', onStop);
  };
  const finish = () => {
    const pending = bridgeCtx.pendingInteractions.get(context.key);
    if (pending?.interactionId === interaction.interactionId) {
      bridgeRememberResolvedInteraction(bridgeCtx, context.key, pending);
      bridgeClearPendingInteraction(bridgeCtx, context.key, pending.interactionId);
    }
    cleanup();
  };
  const withdraw = async () => {
    finish();
    await interaction.withdraw?.();
  };
  const onStop = () => {
    void withdraw().catch((error) => bridgeCtx.logger.warn?.('[dsh-feishu] question withdrawal failed:', error?.code));
  };
  const validate = async () => {
    try {
      await context.validate?.();
      if (finished || signal?.aborted || bridgeCtx.signal?.aborted
        || (!bridgeCtx.accessPolicy && !bridgeCtx.allowedSenderOpenIds.has('*')
          && !bridgeCtx.allowedSenderOpenIds.has(context.actor))
        || !context.actor || !evaluateInboundAccess(bridgeCtx.accessPolicy, {
          conversationType: 'direct', senderIds: [context.actor], text: 'yes',
        }).allowed) throw new Error('Question recipient is no longer available');
    } catch (cause) {
      await withdraw();
      throw Object.assign(new Error('Question is no longer answerable', { cause }), { code: 'interaction-not-pending' });
    }
  };
  signal?.addEventListener('abort', finish, { once: true });
  bridgeCtx.signal?.addEventListener('abort', onStop, { once: true });
  Promise.resolve(completion).then(finish, finish);
  try {
    await validate();
    await bridgeHandleInteraction(bridgeCtx, interaction, {
      ...context, validate, onClear: cleanup, lifecycle: 'session-sync',
    });
    if (finished) finish(); // A completion during delivery must not leave a pending behind.
    const available = !finished && bridgeCtx.pendingInteractions.get(context.key)?.interactionId === interaction.interactionId;
    if (!available) cleanup();
    return available;
  } catch (error) {
    await withdraw();
    throw error;
  }
}

export async function bridgeHandleInteraction(bridgeCtx, interaction, {
  key,
  actor,
  chatId,
  requiresMention,
  replyToMessageId,
  receiveIdType,
  validate,
  onClear,
  lifecycle = 'turn',
}) {
  if (await bridgeCtx.approvals.handleRequested(interaction, bridgeApprovalContext(bridgeCtx, {
    key, actor, chatId, requiresMention, replyToMessageId,
  }))) return;

  // Approval requests return above; the existing question state machine stays unchanged.
  if (interaction?.kind !== 'question') return;
  const questions = interaction?.payload?.questions;
  const interactionId = typeof interaction?.interactionId === 'string'
    ? interaction.interactionId
    : interaction?.rpcId;
  if (typeof interaction.rpcId !== 'string'
    || typeof interactionId !== 'string'
    || typeof interaction.sessionId !== 'string'
    || !Array.isArray(questions)
    || questions.length === 0
    || questions.some((question) => !validHarnessQuestion(question))) {
    bridgeCtx.logger.warn?.('[dsh-feishu] ignored an invalid Harness question interaction');
    return;
  }

  if (interaction.recovered === true) {
    await interaction.respond({
      ok: false,
      error: {
        code: 'cancelled',
        message: 'Feishu safely cancelled an interaction left by an earlier client.',
        details: {},
      },
    });
    await bridgeSend(bridgeCtx,
      chatId,
      t('检测到这个 Session 中遗留的待回答问题，已安全取消并继续处理你刚才的消息。'),
      { replyTo: replyToMessageId },
    ).catch(() => undefined);
    return;
  }

  const existing = bridgeCtx.pendingInteractions.get(key);
  if (existing?.interactionId === interactionId) {
    existing.interaction = interaction;
    if (existing.needsPresentation) await bridgePresentInteraction(bridgeCtx, existing);
    return;
  }
  if (bridgeCtx.interactionKeys.has(interactionId)) return;
  if (existing) {
    if (interaction.withdraw) {
      await interaction.withdraw();
      return;
    }
    await interaction.respond({
      ok: false,
      error: {
        code: 'cancelled',
        message: 'Feishu is already handling another user interaction.',
        details: {},
      },
    });
    return;
  }

  const pending = {
    kind: 'question',
    interactionId,
    sessionId: interaction.sessionId,
    interaction,
    key,
    actor,
    requiresMention,
    questions,
    answers: [],
    index: 0,
    chatId,
    replyToMessageId,
    receiveIdType,
    validate,
    onClear,
    lifecycle,
    queue: null,
    claimedReplyMessageId: null,
    submitting: false,
    needsPresentation: true,
    questionMessageIds: new Set(),
    questionCardMessageId: null,
    inactive: false,
  };
  bridgeCtx.pendingInteractions.set(key, pending);
  bridgeCtx.interactionKeys.set(pending.interactionId, key);
  await bridgePresentInteraction(bridgeCtx, pending);
}

export async function bridgeHandleInteractionResolved(bridgeCtx, resolution) {
  if (await bridgeCtx.approvals.handleResolved(resolution)) return;
  const interactionId = resolution?.interactionId;
  if (resolution?.kind !== 'question' || typeof interactionId !== 'string') return;
  const key = bridgeCtx.interactionKeys.get(interactionId);
  if (!key) return;
  const pending = bridgeCtx.pendingInteractions.get(key);
  if (pending) bridgeRememberResolvedInteraction(bridgeCtx, key, pending);
  bridgeClearPendingInteraction(bridgeCtx, key, interactionId);
}

export async function bridgePresentInteraction(bridgeCtx, pending) {
  if (pending.validate) await pending.validate();
  if (pending.inactive) return;
  const question = pending.questions[pending.index];
  if (!question) return;
  const options = Array.isArray(question?.options) ? question.options : [];
  // Single-choice questions with options render as interactive cards by
  // default. Multi-select or free-text questions and the text reply flow
  // remain when `interactionCards` is disabled (or DSH_IM_INTERACTION_CARDS=0).
  const interactive = bridgeCtx.interactionCards
    && options.length > 0
    && question.multiSelect !== true;
  let messageId;
  let presentedAsCard = false;
  // 评审补充（#162）：每次呈现先重置——本题走文本路径（或卡片回退到文本）
  // 时不得沿用上一题的卡消息 id，否则后一题的回执会覆盖前一张已答卡。
  pending.questionCardMessageId = null;
  // The previous question was answered; its unread reminder no longer applies.
  clearTimeout(pending.unreadUrgentTimer);
  if (interactive) {
    // Single-choice question with options: render each option as a button.
    messageId = await bridgeSendCard(bridgeCtx,
      pending.chatId,
      questionCard({
        interactionId: pending.interactionId,
        header: question.header,
        question: question.question,
        detail: question.detail,
        options,
        index: pending.index,
        total: pending.questions.length,
      }),
      { key: pending.key, replyTo: pending.replyToMessageId, receiveIdType: pending.receiveIdType },
    ).then((sent) => {
      presentedAsCard = true;
      return sent;
    }).catch(async () => {
      // Fall back to the plain-text question if the card cannot be sent.
      // If the text send also fails, let the error propagate so the pending
      // question is not marked as presented and the existing retry logic runs.
      if (pending.inactive) return null;
      if (pending.validate) await pending.validate();
      return bridgeSend(bridgeCtx,
        pending.chatId,
        harnessQuestionText(question, pending.index, pending.questions.length, {
          requiresMention: pending.requiresMention,
        }),
        { replyTo: pending.replyToMessageId, receiveIdType: pending.receiveIdType },
      );
    });
  } else {
    // Multi-select or free-text questions keep the plain-text reply flow.
    messageId = await bridgeSend(bridgeCtx,
      pending.chatId,
      harnessQuestionText(
        question,
        pending.index,
        pending.questions.length,
        { requiresMention: pending.requiresMention },
      ),
      { replyTo: pending.replyToMessageId, receiveIdType: pending.receiveIdType },
    );
  }
  if (messageId) {
    pending.questionMessageIds.add(messageId);
    // issue #162：仅卡片路径成功时记录——文本回退产生的消息 id 不参与已答回写。
    if (presentedAsCard) pending.questionCardMessageId = messageId;
    if (pending.inactive) bridgeRememberResolvedInteraction(bridgeCtx, pending.key, pending);
    if (!pending.inactive) bridgeScheduleUnreadQuestionUrgent(bridgeCtx, pending, messageId);
  }
  pending.needsPresentation = false;
}

export function bridgeIsAnsweredInteraction(bridgeCtx, interactionId) {
  const now = Date.now();
  for (const [id, expiresAt] of bridgeCtx.answeredInteractionIds) {
    if (expiresAt <= now) bridgeCtx.answeredInteractionIds.delete(id);
  }
  return bridgeCtx.answeredInteractionIds.has(interactionId);
}

export function bridgeRememberResolvedInteraction(bridgeCtx, key, pending) {
  const expiresAt = Date.now() + RESOLVED_REPLY_TTL_MS;
  for (const messageId of pending.questionMessageIds ?? []) {
    bridgeCtx.resolvedQuestionReplies.set(messageId, { key, expiresAt });
  }
}

export function bridgeIsResolvedQuestionReply(bridgeCtx, event, key) {
  const now = Date.now();
  for (const [messageId, resolution] of bridgeCtx.resolvedQuestionReplies) {
    if (resolution.expiresAt <= now) bridgeCtx.resolvedQuestionReplies.delete(messageId);
  }
  for (const reference of [event?.message?.parent_id, event?.message?.root_id]) {
    const resolution = bridgeCtx.resolvedQuestionReplies.get(reference);
    if (resolution?.key === key && resolution.expiresAt > now) return true;
  }
  return false;
}

export async function bridgeDiscardResolvedInteractionReply(bridgeCtx, event, messageId) {
  if (bridgeCtx.state.hasSeen(messageId)) return;
  await bridgeCtx.state.markSeen(messageId);
  bridgeCtx.status.lastMessageAt = new Date().toISOString();
  bridgeCtx.status.messagesReceived += 1;
  await bridgeSend(bridgeCtx, event.message.chat_id, INTERACTION_RESOLVED_TEXT(), { replyTo: event.message.message_id }).catch(() => undefined);
}

export function bridgeTakePendingInteraction(bridgeCtx, key, interactionId) {
  const pending = bridgeCtx.pendingInteractions.get(key);
  if (!pending
    || (interactionId !== undefined && pending.interactionId !== interactionId)) return null;
  bridgeCtx.pendingInteractions.delete(key);
  bridgeCtx.interactionKeys.delete(pending.interactionId);
  pending.inactive = true;
  clearTimeout(pending.unreadUrgentTimer);
  pending.onClear?.();
  return pending;
}

export function bridgeClearPendingInteraction(bridgeCtx, key, interactionId) {
  return bridgeTakePendingInteraction(bridgeCtx, key, interactionId) !== null;
}

export async function bridgeCancelPendingInteraction(bridgeCtx, key, interactionId) {
  const pending = bridgeTakePendingInteraction(bridgeCtx, key, interactionId);
  if (!pending || pending.kind !== 'question') return;
  bridgeRememberResolvedInteraction(bridgeCtx, key, pending);
  try {
    // A synced question is owned by its upstream provider, not this IM turn.
    // Withdraw the IM route so the provider also releases its delivery state;
    // DS Bot's answer endpoint does not accept a Harness cancellation answer.
    if (pending.lifecycle === 'session-sync' && pending.interaction.withdraw) {
      await pending.interaction.withdraw();
      return;
    }
    await pending.interaction.respond({
      ok: false,
      error: {
        code: 'cancelled',
        message: 'The Feishu interaction ended before the user answered.',
        details: {},
      },
    }, { signal: AbortSignal.timeout(5_000) });
  } catch (error) {
    if (error?.code !== 'interaction-not-pending') {
      bridgeCtx.logger.warn?.('[dsh-feishu] failed to cancel a pending Harness interaction');
    }
  }
}
