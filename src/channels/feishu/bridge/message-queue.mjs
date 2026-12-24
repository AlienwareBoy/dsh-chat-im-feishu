import { bridgeSend, bridgeFinishReaction, bridgeRemoveProcessingReaction } from './outbound.mjs';
import { t } from '../../shared/i18n.mjs';
import { COMMAND_PERMISSION_DENIED_MESSAGE } from '../../shared/inbound-access.mjs';
import { bridgeHandle } from './dispatch.mjs';
import { setLastMessageFailure, messageFailureDiagnostic, messageFailureText } from '../../shared/message-failure.mjs';
import { inboundFileUserMessage } from '../../shared/inbound-file.mjs';
import { imagePromptUserMessage, imagePromptDiagnostic } from '../../shared/image-prompt.mjs';

export function bridgeFinishBatchResult(bridgeCtx, event, messageId, processingReaction, result) {
  let current;
  current = Promise.resolve()
    .then(async () => {
      if (bridgeCtx.state.hasSeen(messageId)) return;
      await bridgeCtx.state.markSeen(messageId);
      bridgeCtx.status.lastMessageAt = new Date().toISOString();
      bridgeCtx.status.messagesReceived += 1;
      if (result?.message) await bridgeSend(bridgeCtx, event.message.chat_id, result.message, { replyTo: event.message.message_id });
      bridgeCtx.status.lastError = null;
    })
    .then(() => bridgeFinishReaction(bridgeCtx, messageId, processingReaction, 'DONE'))
    .catch((error) => bridgeHandleMessageFailure(bridgeCtx,
      event,
      messageId,
      processingReaction,
      error,
    ))
    .finally(() => {
      bridgeCtx.acceptedMessageIds.delete(messageId);
      bridgeCtx.commandTasks.delete(current);
    });
  bridgeCtx.commandTasks.add(current);
  return current;
}

export function bridgeLogAccessDenied(bridgeCtx, conversationType, reason) {
  bridgeCtx.logger.info?.('[dsh-feishu] inbound access denied', {
    botId: bridgeCtx.accessPolicy?.botId,
    conversationType,
    reason,
  });
}

export function bridgeFinishAccessDecision(bridgeCtx, event, messageId, access) {
  let current;
  current = Promise.resolve().then(async () => {
    if (bridgeCtx.state.hasSeen(messageId)) return;
    await bridgeCtx.state.markSeen(messageId);
    bridgeLogAccessDenied(bridgeCtx, event.message.chat_type === 'p2p' ? 'direct' : 'group', access.reason);
    if (access.reason === 'command-not-allowed') {
      bridgeCtx.status.lastMessageAt = new Date().toISOString();
      bridgeCtx.status.messagesReceived += 1;
      await bridgeSend(bridgeCtx,
        event.message.chat_id,
        t(COMMAND_PERMISSION_DENIED_MESSAGE),
        { replyTo: event.message.message_id },
      );
      bridgeCtx.status.messagesReplied += 1;
      bridgeCtx.status.lastReplyAt = new Date().toISOString();
    } else {
      bridgeCtx.status.messagesRejected += 1;
      bridgeCtx.status.lastRejectedAt = new Date().toISOString();
    }
    bridgeCtx.status.lastError = null;
  }).catch((error) => {
    if (bridgeCtx.signal?.aborted) return;
    bridgeCtx.status.lastError = error?.message ?? String(error);
    bridgeCtx.logger.warn?.('[dsh-feishu] failed to apply inbound access policy');
  }).finally(() => {
    bridgeCtx.acceptedMessageIds.delete(messageId);
    bridgeCtx.commandTasks.delete(current);
  });
  bridgeCtx.commandTasks.add(current);
  return current;
}

export function bridgeEnqueueMessage(bridgeCtx, event, messageId, key, processingReaction, {
  releaseMessageId = true,
  alreadyRecorded = false,
  finalize = true,
} = {}) {
  const previous = bridgeCtx.queues.get(key) ?? Promise.resolve();
  const work = previous
    .catch(() => undefined)
    .then(() => bridgeHandle(bridgeCtx, event, key, { alreadyRecorded }));
  const settled = finalize
    ? work
      .then(async (receipt) => {
        await bridgeFinishReaction(bridgeCtx, messageId, processingReaction, 'DONE');
        return receipt;
      })
      .catch((error) => bridgeHandleMessageFailure(bridgeCtx,
        event,
        messageId,
        processingReaction,
        error,
      ))
    : work;
  let current;
  current = settled.finally(() => {
    if (releaseMessageId) bridgeCtx.acceptedMessageIds.delete(messageId);
    if (bridgeCtx.queues.get(key) === current) bridgeCtx.queues.delete(key);
  });
  bridgeCtx.queues.set(key, current);
  return current;
}

export function bridgeRecordFailure(bridgeCtx, error, {
  logLabel = 'operation',
  logLevel = 'warn',
  userMessage,
  reason,
} = {}) {
  bridgeCtx.status.lastError = error?.message ?? String(error);
  const failure = setLastMessageFailure(bridgeCtx.status, error, { userMessage, reason });
  bridgeCtx.logger?.[logLevel]?.(
    `[dsh-feishu] ${logLabel} failed [${failure.referenceId}]:`,
    messageFailureDiagnostic(error, failure),
  );
  return failure;
}

export async function bridgeSendFailure(bridgeCtx, chatId, error, options = {}) {
  const failure = bridgeRecordFailure(bridgeCtx, error, options);
  const text = options.appendMessage
    ? `${messageFailureText(failure)}\n\n${options.appendMessage}`
    : messageFailureText(failure);
  await bridgeSend(bridgeCtx, chatId, text, { replyTo: options.replyTo }).catch(() => undefined);
  return failure;
}

export async function bridgeHandleMessageFailure(bridgeCtx, event, messageId, processingReaction, error) {
  if (error?.code === 'turn-stopped') {
    await bridgeRemoveProcessingReaction(bridgeCtx, messageId, processingReaction);
    if (error?.batchInputMessage) {
      await bridgeSend(bridgeCtx, event.message.chat_id, error.batchInputMessage, { replyTo: event.message.message_id }).catch(() => undefined);
    }
    return;
  }
  if (bridgeCtx.signal?.aborted) {
    await bridgeRemoveProcessingReaction(bridgeCtx, messageId, processingReaction);
    return;
  }
  const userMessage = inboundFileUserMessage(error)
    ?? imagePromptUserMessage(error);
  const failure = bridgeRecordFailure(bridgeCtx, error, {
    logLabel: 'message handling',
    logLevel: 'error',
    userMessage,
    reason: imagePromptDiagnostic(error)?.reason,
  });
  await bridgeFinishReaction(bridgeCtx, messageId, processingReaction, 'ERROR');
  const failureText = error?.batchInputMessage
    ? `${messageFailureText(failure)}\n\n${error.batchInputMessage}`
    : messageFailureText(failure);
  await bridgeSend(bridgeCtx,
    event.message.chat_id,
    failureText,
    { replyTo: event.message.message_id },
  ).catch(() => undefined);
}

export async function bridgeWaitForIdle(bridgeCtx) {
  await bridgeCtx.busyMessages.whenIdle();
  // Drain to a fixed point: awaited work can register compensation or
  // another serialized tail before it settles.
  for (;;) {
    await bridgeCtx.deferred.whenIdle();
    const tasks = [
      ...bridgeCtx.queues.values(),
      ...[...bridgeCtx.pendingInteractions.values()].flatMap((pending) => (
        pending.queue ? [pending.queue] : []
      )),
      ...bridgeCtx.interactionTasks,
      ...bridgeCtx.commandTasks,
      ...bridgeCtx.cardActionTasks,
      ...bridgeCtx.eventTails.values(),
      ...[...bridgeCtx.pendingCompensations.values()].map((pending) => pending.promise),
    ];
    if (tasks.length === 0) return;
    await Promise.allSettled(tasks);
    await bridgeCtx.deferred.whenIdle();
    if (bridgeCtx.queues.size === 0
      && bridgeCtx.interactionTasks.size === 0
      && bridgeCtx.commandTasks.size === 0
      && bridgeCtx.cardActionTasks.size === 0
      && bridgeCtx.eventTails.size === 0
      && bridgeCtx.pendingCompensations.size === 0
      && ![...bridgeCtx.pendingInteractions.values()].some((pending) => pending.queue)) return;
  }
}
