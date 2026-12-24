import { bridgeBeginImTurn, bridgeEnsureAlienTurnClock, bridgeEndImTurn } from './session-mirror.mjs';
import { bridgeAnswerWithStepPush } from './step-turn.mjs';
import { bridgePreparePrompt } from './prompt.mjs';
import { bridgeAskWithConfiguredEngine } from './engine.mjs';
import { bridgeSend, bridgeProgressText } from './outbound.mjs';
import { bridgeInteractionAskOptions, bridgeSendAnswerMarkdown, bridgeMaybeSendVoiceReply, bridgeDeliverArtifacts } from './answer-delivery.mjs';
import { bridgeSendAlienResult } from './result-delivery.mjs';
import { answerTextForDelivery } from './format.mjs';
import { channelDeliveryFailure, setLastMessageFailure } from '../../shared/message-failure.mjs';
import { bridgeMakeAlienResult, bridgeRememberAlienCard, bridgeNotifyAlienRecipient } from './result-memory.mjs';
import { bridgeReplyInThreadFor, bridgeRegisterTopicReply } from './topic-binding.mjs';
import { t } from '../../shared/i18n.mjs';
import { createDeliveryReceipt, providerMessageIdsFor } from '../../shared/semantic/delivery.mjs';

export async function bridgeAnswerWithStream(bridgeCtx, event, key, message, { onAskComplete } = {}) {
  bridgeBeginImTurn(bridgeCtx, key);
  bridgeEnsureAlienTurnClock(bridgeCtx, key);
  const chatId = event.message.chat_id;
  const messageId = event.message.message_id;
  const text = message.content;
  let askCompleted = false;
  const markAskComplete = (sessionId) => {
    if (askCompleted) return;
    askCompleted = true;
    prompt.onAskComplete?.(sessionId);
    bridgeEndImTurn(bridgeCtx, key);
    onAskComplete?.();
  };
  // 分步直推：开关开启且通道支持流式卡时，在构造提示内容之前分流到完整替
  // 代路径（`#answerWithStepPush` 自行构造一次，回复引用回合不做第二次
  // promptContentForInboundMessage 往返）；关闭或无流式卡通道时与 main
  // 零差异（含下方 `!this.#channel?.stream` 纯文本路径）。
  if (bridgeCtx.stepPush && bridgeCtx.channel?.stream) {
    return bridgeAnswerWithStepPush(bridgeCtx, event, key, message, { onAskComplete });
  }
  const prompt = await bridgePreparePrompt(bridgeCtx, event, key, message);
  const { content, contextEnhanced } = prompt;
  if (!bridgeCtx.channel?.stream) {
    const { sessionId, answer, artifacts = [] } = await bridgeAskWithConfiguredEngine(bridgeCtx, {
      onNotice: (notice) => bridgeSend(bridgeCtx, chatId, notice, { replyTo: messageId }),
      deferredDelivery: () => ({ coordinator: bridgeCtx.deferred, chatId, replyToMessageId: messageId }),
      harness: bridgeCtx.harness,
      state: bridgeCtx.state,
      key,
      text,
      content,
      titleText: event.batchSubmission?.title,
      sourceGuidance: prompt.sourceGuidance,
      prepareContent: prompt.prepareContent,
      contextEnhanced,
      createOptions: { signal: bridgeCtx.signal },
      existsOptions: { signal: bridgeCtx.signal },
      askOptions: bridgeInteractionAskOptions(bridgeCtx, event, key, message.files, message.images),
    });
    markAskComplete(sessionId);
    let textReceipt;
    let textSendError = null;
    try {
      textReceipt = bridgeCtx.alienBuddy
        ? await bridgeSendAlienResult(bridgeCtx, event, key, answerTextForDelivery(answer, artifacts), sessionId)
        : await bridgeSendAnswerMarkdown(bridgeCtx,
        chatId,
        answerTextForDelivery(answer, artifacts),
        {
          deliveryId: messageId,
          presentation: 'feishu-text',
          replyTo: messageId,
        },
      );
    } catch (error) {
      textSendError = channelDeliveryFailure(error);
      bridgeCtx.logger.warn?.(
        '[dsh-feishu] final text delivery failed; continuing with result files:',
        error,
      );
    }
    await bridgeMaybeSendVoiceReply(bridgeCtx, key, chatId, answerTextForDelivery(answer, artifacts), messageId);
    const delivery = await bridgeDeliverArtifacts(bridgeCtx, chatId, messageId, artifacts, textReceipt);
    const artifactDispatched = delivery.receipt.artifacts.some(
      ({ outcome }) => outcome === 'sent' || outcome === 'unknown',
    );
    if (textSendError && !artifactDispatched && !delivery.failureNoticeVisible) {
      throw textSendError;
    }
    if (textSendError && delivery.artifactSendErrors === 0) {
      setLastMessageFailure(bridgeCtx.status, textSendError);
    }
    bridgeCtx.status.streamFallbacks = (bridgeCtx.status.streamFallbacks ?? 0) + 1;
    return { ...delivery, textDeliveryErrors: textSendError ? 1 : 0 };
  }

  let promptStarted = false;
  let progressCardUnavailable = false;
  let completedAnswer = '';
  let completedArtifacts = [];
  let completedResult = null;
  let stream;
  try {
    stream = await bridgeCtx.channel.stream(chatId, {
      markdown: async (controller) => {
        promptStarted = true;
        const baseAskOptions = bridgeInteractionAskOptions(bridgeCtx, event, key, message.files, message.images);
        const askOptions = {
          ...baseAskOptions,
          // issue #86：提问卡落在占位卡下方前先换卡。审批已自动放行，不换卡。
          onInteraction: async (interaction) => {
            try {
              if (interaction?.kind === 'question'
                && typeof controller?.rotate === 'function') {
                await controller.rotate();
              }
              await baseAskOptions.onInteraction(interaction);
            } finally {
              // issue #163：呈现完成（或失败）即解除换卡挂起，此后建的新卡
              // 必然位于交互消息下方；interactionPresented 不存在时静默跳过。
              controller?.interactionPresented?.();
            }
          },
          onUpdate: async (update) => {
            if (progressCardUnavailable) return;
            try {
              await controller.setContent(bridgeProgressText(bridgeCtx, update), {
                transient: update.type !== 'text',
              });
              bridgeCtx.status.streamUpdates = (bridgeCtx.status.streamUpdates ?? 0) + 1;
            } catch (error) {
              if (bridgeCtx.signal?.aborted || error?.code === 'turn-stopped') throw error;
              // An optional preview must not interrupt model generation.
              // Try final delivery once the saved result is available.
              progressCardUnavailable = true;
              bridgeCtx.logger.warn?.('[dsh-feishu] CardKit preview unavailable; continuing generation:', error.message);
            }
          },
        };
        const completed = await bridgeAskWithConfiguredEngine(bridgeCtx, {
          onNotice: (notice) => bridgeSend(bridgeCtx, chatId, notice, { replyTo: messageId }),
          deferredDelivery: () => ({ coordinator: bridgeCtx.deferred, chatId, replyToMessageId: messageId }),
          harness: bridgeCtx.harness,
          state: bridgeCtx.state,
          key,
          text,
          content,
          titleText: event.batchSubmission?.title,
          sourceGuidance: prompt.sourceGuidance,
          prepareContent: prompt.prepareContent,
          contextEnhanced,
          createOptions: { signal: bridgeCtx.signal },
          existsOptions: { signal: bridgeCtx.signal },
          askOptions,
        });
        markAskComplete(completed.sessionId);
        completedAnswer = completed.answer;
        completedArtifacts = completed.artifacts ?? [];
        if (bridgeCtx.alienBuddy) {
          completedResult = await bridgeMakeAlienResult(bridgeCtx, event, key,
            answerTextForDelivery(completedAnswer, completedArtifacts), completed.sessionId);
          controller.setResult?.(completedResult);
        }
        await controller.setContent(completedResult?.summary
          ?? answerTextForDelivery(completedAnswer, completedArtifacts), { final: true });
        await bridgeMaybeSendVoiceReply(bridgeCtx, key, chatId, answerTextForDelivery(completedAnswer, completedArtifacts), messageId);
      },
    }, {
      ...(bridgeCtx.signal ? { signal: bridgeCtx.signal } : {}),
      replyTo: messageId,
      ...(bridgeCtx.alienBuddy ? {
        iconKey: bridgeCtx.alienBuddy.iconKey,
        onFinalCard: (card, record) => bridgeRememberAlienCard(bridgeCtx, card, record),
      } : {}),
      ...(bridgeReplyInThreadFor(bridgeCtx, messageId)
        ? { replyInThread: true, onReplyThreadId: async (threadId) => bridgeRegisterTopicReply(bridgeCtx, messageId, chatId, threadId) }
        : {}),
    });
  } catch (error) {
    bridgeCtx.status.streamErrors = (bridgeCtx.status.streamErrors ?? 0) + 1;
    if (bridgeCtx.signal?.aborted || error?.code === 'turn-stopped') throw error;
    if (error?.deliveryOutcome === 'unknown') {
      // The card may already contain the answer. Never send that answer a
      // second time; preserve independent result files and surface uncertainty.
      if (completedArtifacts.length > 0) {
        await bridgeDeliverArtifacts(bridgeCtx, chatId, messageId, completedArtifacts).catch((artifactError) => {
          bridgeCtx.logger.warn?.('[dsh-feishu] unable to deliver result files after uncertain CardKit delivery:', artifactError);
        });
      }
      throw error;
    }
    if (completedAnswer || completedArtifacts.length > 0) {
      bridgeCtx.logger.warn?.(
        '[dsh-feishu] native stream failed after generation; sending final text:',
        error.message,
      );
      let textReceipt;
      let textSendError = null;
      try {
        textReceipt = await bridgeSendAnswerMarkdown(bridgeCtx,
          chatId,
          answerTextForDelivery(completedAnswer, completedArtifacts),
          {
            deliveryId: messageId,
            presentation: 'feishu-text-fallback',
            replyTo: messageId,
          },
        );
      } catch (fallbackError) {
        textSendError = channelDeliveryFailure(fallbackError);
        bridgeCtx.logger.warn?.(
          '[dsh-feishu] fallback text delivery failed; continuing with result files:',
          fallbackError,
        );
      }
      await bridgeMaybeSendVoiceReply(bridgeCtx, key, chatId, answerTextForDelivery(completedAnswer, completedArtifacts), messageId);
      const delivery = await bridgeDeliverArtifacts(bridgeCtx,
        chatId,
        messageId,
        completedArtifacts,
        textReceipt,
      );
      const artifactDispatched = delivery.receipt.artifacts.some(
        ({ outcome }) => outcome === 'sent' || outcome === 'unknown',
      );
      if (textSendError && !artifactDispatched && !delivery.failureNoticeVisible) {
        throw textSendError;
      }
      if (textSendError && delivery.artifactSendErrors === 0) {
        setLastMessageFailure(bridgeCtx.status, textSendError);
      }
      bridgeCtx.status.streamFallbacks = (bridgeCtx.status.streamFallbacks ?? 0) + 1;
      return { ...delivery, textDeliveryErrors: textSendError ? 1 : 0 };
    }
    if (promptStarted) throw error;

    bridgeCtx.logger.warn?.('[dsh-feishu] native stream unavailable; using text fallback:', error.message);
    const { sessionId, answer, artifacts = [] } = await bridgeAskWithConfiguredEngine(bridgeCtx, {
      onNotice: (notice) => bridgeSend(bridgeCtx, chatId, notice, { replyTo: messageId }),
      deferredDelivery: () => ({ coordinator: bridgeCtx.deferred, chatId, replyToMessageId: messageId }),
      harness: bridgeCtx.harness,
      state: bridgeCtx.state,
      key,
      text,
      content,
      titleText: event.batchSubmission?.title,
      sourceGuidance: prompt.sourceGuidance,
      prepareContent: prompt.prepareContent,
      contextEnhanced,
      createOptions: { signal: bridgeCtx.signal },
      existsOptions: { signal: bridgeCtx.signal },
      askOptions: bridgeInteractionAskOptions(bridgeCtx, event, key, message.files, message.images),
    });
    markAskComplete(sessionId);
    let textReceipt;
    let textSendError = null;
    try {
      textReceipt = await bridgeSendAnswerMarkdown(bridgeCtx,
        chatId,
        answerTextForDelivery(answer, artifacts),
        {
          deliveryId: messageId,
          presentation: 'feishu-text-fallback',
          replyTo: messageId,
        },
      );
    } catch (fallbackError) {
      textSendError = channelDeliveryFailure(fallbackError);
      bridgeCtx.logger.warn?.(
        '[dsh-feishu] fallback text delivery failed; continuing with result files:',
        fallbackError,
      );
    }
    await bridgeMaybeSendVoiceReply(bridgeCtx, key, chatId, answerTextForDelivery(answer, artifacts), messageId);
    const delivery = await bridgeDeliverArtifacts(bridgeCtx, chatId, messageId, artifacts, textReceipt);
    const artifactDispatched = delivery.receipt.artifacts.some(
      ({ outcome }) => outcome === 'sent' || outcome === 'unknown',
    );
    if (textSendError && !artifactDispatched && !delivery.failureNoticeVisible) {
      throw textSendError;
    }
    if (textSendError && delivery.artifactSendErrors === 0) {
      setLastMessageFailure(bridgeCtx.status, textSendError);
    }
    bridgeCtx.status.streamFallbacks = (bridgeCtx.status.streamFallbacks ?? 0) + 1;
    return { ...delivery, textDeliveryErrors: textSendError ? 1 : 0 };
  }
  if (completedResult) {
    const record = await bridgeCtx.results.get(completedResult.id);
    try { await bridgeNotifyAlienRecipient(bridgeCtx, record, record.messages.at(-1)?.messageId ?? messageId); }
    catch (error) {
      bridgeCtx.logger.warn?.('[dsh-feishu] recipient handoff not confirmed:', error.message);
      await bridgeSend(bridgeCtx, chatId, t('未能确认本次 @ 交接，请检查对象和群权限。'),
        { replyTo: messageId }).catch(() => undefined);
    }
  }
  const delivery = await bridgeDeliverArtifacts(bridgeCtx,
    chatId,
    messageId,
    completedArtifacts,
    createDeliveryReceipt({
      deliveryId: messageId,
      presentation: 'feishu-cardkit',
      providerMessageIds: providerMessageIdsFor(stream),
    }),
  );
  bridgeCtx.status.streamResponses = (bridgeCtx.status.streamResponses ?? 0) + 1;
  return delivery;
}
