import { extractInboundMessage, isBotSender, isAllowedSender, isTopicKey, managedTopicRoot, extractText } from '../message-utils.mjs';
import { nonEmptyString } from './format.mjs';
import { senderOpenId } from './history.mjs';
import { captureGroupHistory } from '../../shared/group-history.mjs';
import { bridgeIsAddressed, bridgeResolveKey, bridgeRememberTopicReply, bridgeRememberTopicRoot } from './topic-binding.mjs';
import { FEISHU_GROUP_RESPONSE_MODES } from '../group-response-mode.mjs';
import { hasInboundImages } from '../../shared/image-prompt.mjs';
import { hasInboundFiles } from '../../shared/inbound-file.mjs';
import { evaluateInboundAccess } from '../../shared/inbound-access.mjs';
import { isSharedLocalCommand } from '../../shared/command-permission.mjs';
import { isFeishuLocalCommand, isBareMentionMenuRequest, isFeishuTopicFollowUp } from './command-format.mjs';
import { NUMBER_REPLY, CARD_COMMAND } from './settings.mjs';
import { hasReplyReference } from '../../shared/semantic/reply-reference.mjs';
import { bridgeFinishAccessDecision, bridgeFinishBatchResult, bridgeEnqueueMessage, bridgeHandleMessageFailure } from './message-queue.mjs';
import { rememberConnectionTestTarget } from '../../shared/connection-test.mjs';
import { captureContextEnhancement } from '../../shared/context-enhancement.mjs';
import { bridgeBeginReaction, bridgeFinishReaction, bridgeSend } from './outbound.mjs';
import { isBatchInputCommand, batchInputGroupUnsupportedMessage, batchInputBusyMessage } from '../../shared/batch-input.mjs';
import { isNewCommand } from '../../shared/new-command.mjs';
import { bridgeHandle } from './dispatch.mjs';
import { isHistoryCommand, runHistoryCommand } from '../../shared/history-command.mjs';
import { isPermissionCommand, runPermissionCommand } from '../../shared/permission-command.mjs';
import { isControlCommand, runControlCommand } from '../../shared/control-command.mjs';
import { isModelCommand, runModelCommand } from '../../shared/model-command.mjs';
import { isPresetCommand, runPresetCommand } from '../../shared/preset-command.mjs';
import { bridgeProcessFastCommand } from './fast-command.mjs';
import { bridgeIsResolvedQuestionReply, bridgeDiscardResolvedInteractionReply } from './interactions.mjs';
import { bridgeInterruptQuestionForImage, bridgeProcessInteractionReply } from './question-reply.mjs';
import { canClaimInteractionReply } from './interaction-state.mjs';
import { canAutomaticallySteer } from '../../shared/busy-message-dispatcher.mjs';
import { bridgeNoteUserSupplement } from './step-content.mjs';
import { t } from '../../shared/i18n.mjs';
import { rememberBotChat } from '../chat-tabs.mjs';

export function bridgeAccept(bridgeCtx, event) {
  if (!bridgeCtx.groupHistory || event?.message?.chat_type !== 'group') return bridgeAcceptInbound(bridgeCtx, event);
  return bridgeCaptureGroupHistoryThenAccept(bridgeCtx, event);
}

export async function bridgeCaptureGroupHistoryThenAccept(bridgeCtx, event) {
  const content = extractInboundMessage({ ...event, message: { ...event.message, mentions: [] } }, bridgeCtx.client);
  let text = typeof content.content === 'string' ? content.content : '';
  // Interactive cards (other bots' Alien Buddy / process cards) only carry the
  // title on the event; archive the body so later dsh_im_group_history can see it.
  if (content.card) {
    try {
      const loaded = await content.card.load({ signal: bridgeCtx.signal });
      const cardBody = nonEmptyString(loaded?.content);
      if (cardBody && cardBody.length > text.length) text = cardBody;
    } catch (error) {
      bridgeCtx.logger.warn?.('[dsh-feishu-card] group-history card body load failed:',
        error?.message ?? String(error));
    }
  }
  const message = {
    ...content,
    content: text,
    kind: 'group',
    senderId: senderOpenId(event),
    senderIsBot: isBotSender(event),
  };
  await captureGroupHistory(bridgeCtx.groupHistory, message, {
    channel: 'feishu',
    scope: bridgeCtx.groupHistoryScope,
    groupId: event.message.chat_id,
    messageId: event.message.message_id,
    sentAt: Number(event.message.create_time),
    type: event.message.message_type,
    text,
    threadId: event.message.thread_id,
    replyToMessageId: event.message.parent_id,
    capability: '需授权 im:message.group_msg 或 im:message.group_msg.include_bot:read；授权采集不改变群回复模式。',
  }, { logger: bridgeCtx.logger });
  event.groupHistory = message.groupHistory;
  return bridgeAcceptInbound(bridgeCtx, event);
}

export function bridgeAcceptInbound(bridgeCtx, event) {
  if (bridgeCtx.signal?.aborted) return Promise.resolve();
  const messageId = nonEmptyString(event?.message?.message_id);
  if (!messageId) return Promise.resolve();
  const addressed = bridgeIsAddressed(bridgeCtx, event);
  // Bot messages require a known, explicit group mention even in all-message mode.
  if (isBotSender(event) && (
    event?.message?.chat_type !== 'group'
    || !bridgeCtx.botOpenId
    || !addressed
    || senderOpenId(event) === bridgeCtx.botOpenId
  )) return Promise.resolve();
  if (!bridgeCtx.accessPolicy && !isAllowedSender(event, bridgeCtx.allowedSenderOpenIds)) {
    bridgeCtx.status.messagesRejected += 1;
    bridgeCtx.status.lastRejectedAt = new Date().toISOString();
    bridgeCtx.logger.warn?.('[dsh-feishu] ignored a message from a sender outside the legacy allowlist');
    return Promise.resolve();
  }
  if (bridgeCtx.state.hasSeen(messageId) || bridgeCtx.acceptedMessageIds.has(messageId)) {
    return Promise.resolve();
  }

  let key;
  try {
    key = bridgeResolveKey(bridgeCtx, event);
  } catch {
    bridgeCtx.status.messagesRejected += 1;
    bridgeCtx.status.lastRejectedAt = new Date().toISOString();
    return Promise.resolve();
  }
  // A topic this bot already answered keeps receiving follow-ups even when the
  // later message does not repeat the mention. A new group topic still needs @.
  const continuingTopic = isFeishuTopicFollowUp(event) && Boolean(bridgeCtx.state.sessionFor?.(key));
  if (event?.message?.chat_type !== 'p2p'
    && bridgeCtx.groupResponseMode === FEISHU_GROUP_RESPONSE_MODES.MENTION
    && !addressed
    && !continuingTopic) {
    return Promise.resolve();
  }
  bridgeRememberTopicReply(bridgeCtx, messageId, key);
  rememberBotChat(bridgeCtx.botId, event.message.chat_id);
  bridgeCtx.owner.rememberConversationRoute(key, {
    chatId: event.message.chat_id,
    replyToMessageId: messageId,
  });

  const commandMessage = extractInboundMessage(event, bridgeCtx.client);
  const commandText = nonEmptyString(commandMessage.content) ?? '';
  const hasImages = hasInboundImages(commandMessage);
  const hasFiles = hasInboundFiles(commandMessage);
  const conversationType = event.message.chat_type === 'p2p' ? 'direct'
    : event.message.chat_type === 'group' ? 'group' : null;
  const access = evaluateInboundAccess(bridgeCtx.accessPolicy, {
    conversationType,
    senderIds: senderOpenId(event),
    text: commandText,
    hasImages,
    hasFiles,
    isCommand: isSharedLocalCommand(commandText, {
      hasImages,
      hasFiles,
    }) || isFeishuLocalCommand(commandText, { hasImages, hasFiles })
      || (!hasImages && !hasFiles && NUMBER_REPLY.test(commandText) && bridgeCtx.menus.has(key))
      // Opening the menu on a bare mention is the `/m` command by another
      // route, so it must clear the same command gate. Treating it as plain
      // chat let a sender without `canExecuteCommands` receive a menu that
      // carries workspace paths and other session titles.
      || isBareMentionMenuRequest(event, commandText, {
        hasImages,
        hasFiles,
        hasReply: hasReplyReference(commandMessage),
      }),
  });
  if (!access.allowed) {
    bridgeCtx.acceptedMessageIds.set(messageId, null);
    return bridgeFinishAccessDecision(bridgeCtx, event, messageId, access);
  }
  // Register a managed-topic root only after access is allowed, so a
  // rejected or ignored question never reserves a candidate slot.
  if (bridgeCtx.mentionTopicReply
    && isTopicKey(key)
    && managedTopicRoot(key)===messageId) {
    bridgeRememberTopicRoot(bridgeCtx, messageId);
  }
  if (event.message.chat_type === 'p2p') {
    const chatId = nonEmptyString(event.message.chat_id);
    if (chatId) rememberConnectionTestTarget(bridgeCtx.state, { chatId });
  }

  bridgeCtx.acceptedMessageIds.set(messageId, captureContextEnhancement(
    bridgeCtx.contextEnhancement,
    conversationType,
  ));
  const processingReaction = bridgeBeginReaction(bridgeCtx, messageId);
  const batchText = event.message.message_type === 'text'
    ? nonEmptyString(extractText(event)) ?? ''
    : '';
  const batchCommand = event.message.message_type === 'text'
    && isBatchInputCommand(batchText);
  const pending = bridgeCtx.pendingInteractions.get(key);
  const batchStatus = bridgeCtx.batchInputs.status(key);
  if (batchCommand && event.message.chat_type !== 'p2p') {
    return bridgeFinishBatchResult(bridgeCtx,
      event,
      messageId,
      processingReaction,
      { message: batchInputGroupUnsupportedMessage() },
    );
  }
  if (event.message.chat_type === 'p2p'
    && (batchCommand || batchStatus.phase === 'collecting')) {
    const exactBatchStart = /^\/batch$/iu.test(batchText);
    const result = exactBatchStart
      && batchStatus.phase === 'idle'
      && (bridgeCtx.queues.has(key) || pending || bridgeCtx.approvals.hasPending(key))
      ? { handled: true, kind: 'busy', message: batchInputBusyMessage() }
      : bridgeCtx.batchInputs.handle(key, batchText, {
          plainText: event.message.message_type === 'text'
            && Boolean(batchText)
            && !hasReplyReference(commandMessage),
        });
    if (result.handled) {
      if (result.kind === 'submit') {
        const submissionEvent = {
          ...event,
          batchSubmission: { token: result.token, title: result.title },
          message: {
            ...event.message,
            message_type: 'text',
            content: JSON.stringify({ text: result.prompt }),
            mentions: [],
            // The submission is exactly the collected text, so quoting the
            // message that carried /send must not attach it to the batch.
            parent_id: undefined,
            root_id: undefined,
          },
        };
        return bridgeEnqueueMessage(bridgeCtx,
          submissionEvent,
          messageId,
          key,
          processingReaction,
        );
      }
      return bridgeFinishBatchResult(bridgeCtx,
        event,
        messageId,
        processingReaction,
        result,
      );
    }
  }
  // Card commands (/m, /help, /status, etc.) bypass the queue so they
  // respond immediately even when a harness task is still streaming.
  if (CARD_COMMAND.test(commandText) || isNewCommand(commandText)) {
    const processing = Promise.resolve()
      .then(() => bridgeHandle(bridgeCtx, event, key, { alreadyRecorded: false }))
      .then(() => bridgeFinishReaction(bridgeCtx, messageId, processingReaction, 'DONE'))
      .catch((error) => bridgeHandleMessageFailure(bridgeCtx,
        event,
        messageId,
        processingReaction,
        error,
      ))
      .finally(() => bridgeCtx.acceptedMessageIds.delete(messageId));
    return processing;
  }
  const commandRunner = isHistoryCommand(commandText) ? runHistoryCommand
    : isPermissionCommand(commandText) ? runPermissionCommand
    : hasInboundFiles(commandMessage) ? null : isControlCommand(commandText)
    ? runControlCommand
    : (isModelCommand(commandText)
        ? runModelCommand
        : (isPresetCommand(commandText) ? runPresetCommand : null));
  // In all-message group mode, history must still be refused locally rather
  // than becoming a normal prompt when no mention is present.
  if (commandRunner && (addressed || commandRunner === runHistoryCommand)) {
    const processing = bridgeProcessFastCommand(bridgeCtx,
      event,
      messageId,
      key,
      commandMessage,
      commandRunner,
    );
    let current;
    current = processing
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
  if (!hasImages && bridgeIsResolvedQuestionReply(bridgeCtx, event, key)) {
    const current = Promise.resolve()
      .then(() => bridgeDiscardResolvedInteractionReply(bridgeCtx, event, messageId))
      .then(() => bridgeFinishReaction(bridgeCtx, messageId, processingReaction, 'DONE'))
      .catch((error) => bridgeHandleMessageFailure(bridgeCtx,
        event,
        messageId,
        processingReaction,
        error,
      ))
      .finally(() => bridgeCtx.acceptedMessageIds.delete(messageId));
    return current;
  }
  const approvalReply = bridgeCtx.approvals.claimReply({
    key,
    actor: senderOpenId(event),
    messageId,
    text: extractText(event) ?? '',
    addressed,
    hasPendingQuestion: Boolean(pending),
    questionCompletion: pending?.submitting || pending?.claimedReplyMessageId
      ? pending.queue
      : null,
    isQuestionPending: () => bridgeCtx.pendingInteractions.has(key),
    send: (text) => bridgeSend(bridgeCtx, event.message.chat_id, text, { replyTo: event.message.message_id }),
  });
  if (approvalReply) {
    const processing = approvalReply.process(async () => {
      if (bridgeCtx.state.hasSeen(messageId)) return false;
      await bridgeCtx.state.markSeen(messageId);
      bridgeCtx.status.lastMessageAt = new Date().toISOString();
      bridgeCtx.status.messagesReceived += 1;
      return true;
    });
    let current;
    current = processing
      .then(() => bridgeFinishReaction(bridgeCtx, messageId, processingReaction, 'DONE'))
      .catch((error) => bridgeHandleMessageFailure(bridgeCtx,
        event,
        messageId,
        processingReaction,
        error,
      ))
      .finally(() => {
        bridgeCtx.acceptedMessageIds.delete(messageId);
        bridgeCtx.interactionTasks.delete(current);
      });
    bridgeCtx.interactionTasks.add(current);
    return current;
  }
  if (pending && senderOpenId(event) !== pending.actor) {
    return bridgeEnqueueMessage(bridgeCtx, event, messageId, key, processingReaction);
  }
  if (pending && hasImages) {
    const previous = pending.queue ?? Promise.resolve();
    const interruption = previous.catch(() => undefined)
      .then(() => bridgeInterruptQuestionForImage(bridgeCtx, event, key, pending))
      .finally(() => {
        if (pending.queue === interruption) pending.queue = null;
        bridgeCtx.interactionTasks.delete(interruption);
      });
    pending.queue = interruption;
    bridgeCtx.interactionTasks.add(interruption);
    // Reserve the image's FIFO position before stopping releases the original turn.
    return bridgeEnqueueMessage(bridgeCtx, event, messageId, key, processingReaction);
  }
  if (pending?.submitting || pending?.claimedReplyMessageId) {
    return bridgeEnqueueMessage(bridgeCtx, event, messageId, key, processingReaction);
  }
  if (pending) {
    if (canClaimInteractionReply(event, pending)) pending.claimedReplyMessageId = messageId;
    const previous = pending.queue ?? Promise.resolve();
    const processing = previous
      .catch(() => undefined)
      .then(() => bridgeProcessInteractionReply(bridgeCtx,
        event,
        messageId,
        key,
        pending,
        processingReaction,
      ));
    pending.queue = processing;

    const releaseInteraction = () => {
      if (pending.claimedReplyMessageId === messageId) {
        pending.claimedReplyMessageId = null;
      }
      if (pending.queue === processing) pending.queue = null;
    };
    let current;
    current = processing
      .then(
        () => {
          releaseInteraction();
          return bridgeFinishReaction(bridgeCtx, messageId, processingReaction, 'DONE');
        },
        (error) => {
          releaseInteraction();
          return bridgeHandleMessageFailure(bridgeCtx,
            event,
            messageId,
            processingReaction,
            error,
          );
        },
      )
      .finally(() => {
        releaseInteraction();
        bridgeCtx.acceptedMessageIds.delete(messageId);
        bridgeCtx.interactionTasks.delete(current);
      });
    bridgeCtx.interactionTasks.add(current);
    return current;
  }
  return bridgeCtx.busyMessages.dispatch({
    key, messageId, text: commandText,
    eligible: () => event.message.message_type === 'text' && !hasImages && !hasFiles
      && (!hasReplyReference(commandMessage) || isFeishuTopicFollowUp(event))
      && !isFeishuLocalCommand(commandText)
      && !(NUMBER_REPLY.test(commandText) && bridgeCtx.menus.has(key))
      && canAutomaticallySteer(bridgeCtx.accessPolicy, conversationType, senderOpenId(event)),
    harness: bridgeCtx.harness, state: bridgeCtx.state, status: bridgeCtx.status,
    signal: bridgeCtx.signal, control: { owner: bridgeCtx.owner, key }, logger: bridgeCtx.logger,
    acceptedMessageIds: bridgeCtx.acceptedMessageIds,
    pendingInteraction: () => bridgeCtx.pendingInteractions.has(key) || bridgeCtx.approvals.hasPending(key),
    enhancement: {
      snapshot: bridgeCtx.acceptedMessageIds.get(messageId),
      source: () => ({ channel: 'feishu', senderId: senderOpenId(event),
        chatId: event.message.chat_id, threadId: event.message.thread_id }),
    },
    isQueued: () => bridgeCtx.queues.has(key),
    enqueue: (options) => bridgeEnqueueMessage(bridgeCtx, event, messageId, key, processingReaction, options),
    send: (reply) => bridgeSend(bridgeCtx, event.message.chat_id, reply, { replyTo: messageId }),
    // Feishu: fold busy receipts into the live process card instead of a
    // second Alien Buddy / plain notice that splits the thread.
    steerReceipt: false,
    onSteered: async () => {
      if (!bridgeNoteUserSupplement(bridgeCtx, key, commandText, { mode: 'steer' })) {
        await bridgeSend(bridgeCtx,
          event.message.chat_id,
          t('已提交补充指令，Agent 会在下一步读取。'),
          { replyTo: messageId },
        ).catch(() => undefined);
      }
      await bridgeFinishReaction(bridgeCtx, messageId, processingReaction, 'DONE');
    },
    onQueued: async ({ text: queuedText }) => (
      bridgeNoteUserSupplement(bridgeCtx, key, queuedText ?? commandText, { mode: 'queue' })
    ),
    onError: (error) => bridgeHandleMessageFailure(bridgeCtx, event, messageId, processingReaction, error),
  });
}
