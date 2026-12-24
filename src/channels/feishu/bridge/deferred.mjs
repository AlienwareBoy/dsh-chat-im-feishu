import { bridgeRememberTopicReply, bridgeRememberTopicRoot, bridgeReplyInThreadFor, bridgeRegisterTopicReply } from './topic-binding.mjs';
import { managedTopicRoot } from '../message-utils.mjs';
import { nonEmptyString, answerTextForDelivery } from './format.mjs';
import { deferredOutcomeText } from '../../shared/deferred-delivery-coordinator.mjs';
import { bridgeSend } from './outbound.mjs';
import { bridgeSendAnswerText } from './answer-delivery.mjs';

export async function bridgeDeliverDeferredOutcome(bridgeCtx, entry, outcome) {
  bridgeRememberTopicReply(bridgeCtx, entry.replyToMessageId, entry.key);
  // A late answer still has to open the topic it was rooted at, so re-arm the
  // root candidate: the key alone says whether this route was a managed topic.
  if (managedTopicRoot(entry.key) === nonEmptyString(entry.replyToMessageId)) {
    bridgeRememberTopicRoot(bridgeCtx, entry.replyToMessageId);
  }
  const text = deferredOutcomeText(outcome);
  if (outcome.found) {
    return bridgeDeliverDeferredText(bridgeCtx, entry.chatId, answerTextForDelivery(text, []), entry.replyToMessageId);
  }
  await bridgeSend(bridgeCtx, entry.chatId, text, { replyTo: entry.replyToMessageId });
  return true;
}

export async function bridgeDeliverDeferredText(bridgeCtx, chatId, markdownText, replyToMessageId) {
  if (bridgeCtx.channel?.stream) {
    try {
      await bridgeCtx.channel.stream(chatId, {
        markdown: async (controller) => {
          await controller.setContent(markdownText, { final: true });
        },
      }, {
        ...(bridgeCtx.signal ? { signal: bridgeCtx.signal } : {}),
        ...(replyToMessageId ? { replyTo: replyToMessageId } : {}),
        ...(bridgeReplyInThreadFor(bridgeCtx, replyToMessageId) ? {
          replyInThread: true,
          onReplyThreadId: async (threadId) => bridgeRegisterTopicReply(bridgeCtx,
            replyToMessageId,
            chatId,
            threadId,
          ),
        } : {}),
      });
      return true;
    } catch (error) {
      if (bridgeCtx.signal?.aborted || error?.deliveryOutcome === 'unknown') throw error;
      bridgeCtx.logger.warn?.(
        '[dsh-feishu] deferred stream delivery failed; falling back to text:',
        error.message,
      );
    }
  }
  try {
    await bridgeSendAnswerText(bridgeCtx, chatId, markdownText, {
      deliveryId: `deferred-${Date.now()}`,
      presentation: 'feishu-deferred-text',
      ...(replyToMessageId ? { replyTo: replyToMessageId } : {}),
    });
    return true;
  } catch (error) {
    bridgeCtx.logger.warn?.('[dsh-feishu] deferred text delivery failed:', error.message);
    throw error;
  }
}
