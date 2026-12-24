import { bridgeBeginImTurn, bridgeEndImTurn } from './session-mirror.mjs';
import { bridgePreparePrompt } from './prompt.mjs';
import { MAX_STEP_PUSH_SEND_STATES, splitStepPostMarkdown } from './step-format.mjs';
import { normalizeReplyContent } from '../../shared/reply-content.mjs';
import { FEISHU_STEP_PUSH_MODES } from '../step-push-mode.mjs';
import { bridgeReplyInThreadFor } from './topic-binding.mjs';
import { logStepCardDebug, stepPushLine, answerTextForDelivery } from './format.mjs';
import { FeishuLiveCot } from '../live-cot.mjs';
import { bridgeFinishStepCard, bridgeRotateStepCard, bridgeStepCardToolBlock } from './step-render.mjs';
import { bridgeEnsureStepCard, bridgeAppendStepCardUpdate, bridgeSendStepMessage, bridgeMorphStepCardAnswerToNote, bridgeStreamStepCardAnswer, bridgeFormatStepToolPost, bridgeClearStepCardAnswer } from './step-content.mjs';
import { bridgeInteractionAskOptions, bridgeMaybeSendVoiceReply, bridgeDeliverArtifacts, bridgeSendAnswerText } from './answer-delivery.mjs';
import { t } from '../../shared/i18n.mjs';
import { AssistantTextAccumulator } from '../../shared/harness-client.mjs';
import { bridgeStartThinkingStatusWatchdog, bridgeSendStepPost } from './heartbeat.mjs';
import { bridgeAskWithConfiguredEngine } from './engine.mjs';
import { bridgeSend } from './outbound.mjs';
import { STEP_PUSH_ERROR_MAX_CHARS } from './settings.mjs';
import { mirrorErrorText } from './events-format.mjs';
import { bridgeSendAlienResult } from './result-delivery.mjs';
import { createDeliveryReceipt } from '../../shared/semantic/delivery.mjs';
import { channelDeliveryFailure, setLastMessageFailure } from '../../shared/message-failure.mjs';

/**
 * 分步直推：`#answerWithStream` 流式分支在开关开启时的完整替代路径。
 * 过程（工具调用、助手中间说明）与最终答案均以富文本 post 逐条直推
 * （工具参数折叠为代码块）；post 失败走既有纯文本降级。
 */
export async function bridgeAnswerWithStepPush(bridgeCtx, event, key, message, { onAskComplete } = {}) {
  bridgeBeginImTurn(bridgeCtx, key);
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
  // 与流式分支一致的提示内容构造：图片与回复引用展开为富提示内容，已接受
  // 的上下文增强按原样重放。直推分流发生在 `#answerWithStream` 构造之前，
  // 这里就是本回合唯一一次构造（无重复的 prompt 往返）。
  const prompt = await bridgePreparePrompt(bridgeCtx, event, key, message);
  const { content, contextEnhanced } = prompt;
  // Every turn reopens the per-conversation circuit breaker.
  const priorState = bridgeCtx.stepPushSendState.get(key);
  if (bridgeCtx.stepPushSendState.size >= MAX_STEP_PUSH_SEND_STATES && !priorState) {
    const oldest = bridgeCtx.stepPushSendState.keys().next().value;
    if (oldest !== undefined) bridgeCtx.stepPushSendState.delete(oldest);
  }
  bridgeCtx.stepPushSendState.set(key, {
    // 思考中状态的静默基线 = 回合开始时刻；lastSentAt 仅供真实推送刷新，
    // 不参与心跳判定（否则首个真实步骤的节流等待会被误判/误伤）。
    silenceSince: bridgeCtx.stepPushClock.now(),
    turnStartedAt: bridgeCtx.stepPushClock.now(),
    lastSentAt: priorState?.lastSentAt ?? 0,
    // 撤回失败的心跳跨回合携带：回合边界没撤掉的「正在思考中」在下个
    // 回合的真实事件/结束时继续重试，而不是被 reopen 静默丢弃。
    pendingRecallIds: priorState?.pendingRecallIds ?? [],
    activitySeq: 0,
    count: 0,
    breakerLogged: false,
  });
  // 流式卡片模式：每轮一张过程卡（原地 patch），过程与最终答案都进卡；
  // post 模式维持逐条直推。先预建卡片状态，纯问答回合也能在收尾时开卡。
  // 飞书原生思考过程按 chat_id 创建，不会落进话题（#244）；话题内的回合改用
  // 实时过程卡（以 reply_in_thread 回复留在话题内），避免过程出现在话题外。
  // 只发最终回答的回合（三项内容全关）不能留下任何过程呈现：原生思考过程、
  // 实时过程卡与"思考中"心跳都是过程内容，答案出现即是唯一消息。
  const replyContent = normalizeReplyContent(bridgeCtx.harness.currentReplyContent?.());
  const answerOnly = !replyContent.narration && !replyContent.tools && !replyContent.thinking;
  const liveCotInTopic = bridgeCtx.stepPushMode === FEISHU_STEP_PUSH_MODES.LIVE_COT
    && bridgeReplyInThreadFor(bridgeCtx, messageId);
  const streamingCard = !answerOnly
    && (bridgeCtx.stepPushMode === FEISHU_STEP_PUSH_MODES.STREAMING_CARD || liveCotInTopic);
  const liveCot = !answerOnly
    && bridgeCtx.stepPushMode === FEISHU_STEP_PUSH_MODES.LIVE_COT
    && !liveCotInTopic
    && typeof bridgeCtx.channel?.createCot === 'function'
    && typeof bridgeCtx.channel?.writeCotEvents === 'function';
  logStepCardDebug('turn_start', {
    key,
    messageId,
    chatId,
    stepPush: bridgeCtx.stepPush,
    stepPushMode: bridgeCtx.stepPushMode,
    answerOnly,
    streamingCard,
    liveCot: Boolean(liveCot),
    replyContent,
    replyInThread: bridgeReplyInThreadFor(bridgeCtx, messageId),
    alienBuddy: Boolean(bridgeCtx.alienBuddy),
  });
  const cot = liveCot
    ? new FeishuLiveCot(bridgeCtx.channel, chatId, {
        replyTo: messageId,
        hidden: false,
        onFailure: (error) => bridgeCtx.logger.warn?.(
          '[dsh-feishu] native live process failed; final answer will continue:',
          error?.message ?? String(error),
        ),
      })
    : null;
  if (streamingCard) {
    if (bridgeCtx.stepCards.has(key)) {
      // 上一轮异常退出留下的「运行中」卡片先收尾，避免与本轮混淆。
      await bridgeFinishStepCard(bridgeCtx, key);
    }
    bridgeEnsureStepCard(bridgeCtx, key, chatId, messageId);
  }
  // /stop 打标：回合进行中收到停止请求时，封存为「已停止」而非「已完成」。
  const stepStopFlag = streamingCard ? { requested: false } : null;
  if (streamingCard) bridgeCtx.stepStopFlags.set(key, stepStopFlag);
  const baseAskOptions = bridgeInteractionAskOptions(bridgeCtx, event, key, message.files, message.images);

  // 上下文注入动作在详细级别下也体现为一条步骤（注入细节可忽略）。
  // 不计入工具/助手消息的熔断计数（规格口径：熔断只管「工具 + 助手」）。
  // 只发最终回答的回合连这条过程提示也不发。
  if (!answerOnly && (contextEnhanced || content)) {
    if (streamingCard) {
      await bridgeAppendStepCardUpdate(bridgeCtx,
        key, chatId, messageId,
        { kind: 'message', text: t('📎 已注入会话上下文') },
        { billable: false },
      );
    } else if (!liveCot) {
      // 实时直播模式下过程由飞书原生思考面板承载,而该面板要等本轮第一个
      // 进度事件才创建,此刻还没有可写入的容器;单独发一条 post 会落在
      // 直播面板之外,用户看到孤零零一句「已注入会话上下文」。
      await bridgeSendStepMessage(bridgeCtx,
        chatId, key,
        [[{ tag: 'text', text: t('📎 已注入会话上下文') }]],
        t('📎 已注入会话上下文'),
        messageId,
        { billable: false },
      );
    }
  }

  // 缓冲-确认策略：每步定稿的助手文本先进缓冲；工具调用或更大 step 的定稿
  // 证明它是过程说明时才 flush 为 💬 消息。turn 结束时缓冲内剩余的即最终步
  // ——不直推，改为最终答案的富文本 post 内容，避免同一句话重复出现。
  let pendingStep = null;
  const liveFinalAnswer = liveCot ? new AssistantTextAccumulator() : null;
  const flushPendingStep = async () => {
    if (!pendingStep) return;
    const note = pendingStep;
    pendingStep = null;
    if (streamingCard) {
      // 答案草稿被后续工具证实为过程说明：原位收进折叠的思考面板。
      bridgeMorphStepCardAnswerToNote(bridgeCtx, key, note.text);
      return;
    }
    await bridgeSendStepMessage(bridgeCtx,
      chatId, key,
      [[{ tag: 'md', text: `💬 ${note.text}` }]],
      `💬 ${note.text}`,
      messageId,
    );
  };
  const watchdog = streamingCard || liveCot || answerOnly
    ? null
    : bridgeStartThinkingStatusWatchdog(bridgeCtx, key, chatId, messageId);
  let completed;
  try {
    completed = await bridgeAskWithConfiguredEngine(bridgeCtx, {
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
    // Real boot phases → process card (Aiden-style 启动过程), not decorative copy.
    onPhase: streamingCard
      ? async (phase) => {
        const line = phase === 'workspace' ? t('初始化工作区')
          : phase === 'credentials' ? t('初始化用户凭证')
            : phase === 'agent' ? t('启动 Agent')
              : null;
        if (!line) return;
        await bridgeAppendStepCardUpdate(bridgeCtx,
          key, chatId, messageId,
          { kind: 'boot', lines: [line] },
          { billable: false },
        );
      }
      : undefined,
    askOptions: {
      ...baseAskOptions,
      progressMode: liveCot ? 'live' : 'all',
      ...(liveCot ? { finalAnswerOnly: true } : {}),
      // 提问卡弹出前先定格当前过程卡（审批已自动放行，不再换卡）。
      ...(streamingCard ? {
        onInteraction: async (interaction) => {
          if (interaction?.kind === 'question') {
            await bridgeRotateStepCard(bridgeCtx, key);
          }
          await baseAskOptions.onInteraction?.(interaction);
        },
      } : {}),
      onUpdate: async (update) => {
        if (liveCot) {
          await cot.handle(update);
          if (update.type === 'assistant-message') {
            liveFinalAnswer.setCanonical(update.step, update.text);
          } else if (update.type === 'tool') {
            liveFinalAnswer.clear();
          }
          return;
        }
        if (update.type === 'turn-start' && streamingCard) {
          await bridgeAppendStepCardUpdate(bridgeCtx,
            key, chatId, messageId,
            { kind: 'boot', lines: [t('思考中')] },
            { billable: false },
          );
          return;
        }
        if (update.type === 'assistant-message') {
          if (pendingStep && Number(update.step) > Number(pendingStep.step)) {
            await flushPendingStep();
          }
          pendingStep = update;
          // Alien Buddy: process card = thinking/tools only; answer is a
          // separate result card (Aiden Buddy layout).
          if (streamingCard && !bridgeCtx.alienBuddy) {
            bridgeStreamStepCardAnswer(bridgeCtx, key, chatId, messageId, update.text);
          }
          return;
        }
        if (update.type === 'tool') {
          await flushPendingStep();
          if (streamingCard) {
            await bridgeAppendStepCardUpdate(bridgeCtx, key, chatId, messageId, bridgeStepCardToolBlock(bridgeCtx, update));
            return;
          }
          const { paragraphs, fallbackText } = bridgeFormatStepToolPost(bridgeCtx, update);
          await bridgeSendStepMessage(bridgeCtx, chatId, key, paragraphs, fallbackText, messageId);
          return;
        }
        if (update.type === 'status' && update.error) {
          const name = stepPushLine(update.toolName) || t('工具');
          const excerpt = stepPushLine(update.error).slice(0, STEP_PUSH_ERROR_MAX_CHARS);
          if (streamingCard) {
            await bridgeAppendStepCardUpdate(bridgeCtx,
              key, chatId, messageId,
              { kind: 'message', text: `⚠️ **${name}** — ${excerpt}` },
            );
            return;
          }
          await bridgeSendStepMessage(bridgeCtx,
            chatId, key,
            [[{ tag: 'md', text: `⚠️ **${name}** — ${excerpt}` }]],
            `⚠️ ${name} — ${excerpt}`,
            messageId,
          );
        }
        // text / status（无错误）保持静默：详细级直推完全取代简略级进度行。
      },
    },
    });
  } catch (error) {
    await cot?.finish(error);
    if (streamingCard) {
      bridgeCtx.stepStopFlags.delete(key);
      await bridgeFinishStepCard(bridgeCtx, key, { stopped: true });
    }
    throw error;
  } finally {
    // 回合结束（成功/失败/中断）：停看门狗并撤回残留思考中心跳。
    await watchdog?.stop();
  }
  markAskComplete(completed.sessionId);
  await cot?.finish();
  const finalStepText = liveCot ? liveFinalAnswer.text : pendingStep?.text;
  pendingStep = null;
  const finalText = (typeof finalStepText === 'string' && finalStepText.trim())
    ? finalStepText
    : completed.answer;
  const deliveryText = answerTextForDelivery(finalText, completed.artifacts ?? []);
  // 流式卡模式：
  // - Alien Buddy：过程卡封存为可折叠「任务已完成」，答案另发结果卡（Aiden 双消息）。
  // - 非 Alien：答案写进过程卡后封存。
  // 无卡/坏卡/失败时才回退到下方 post 阶梯。
  if (streamingCard) {
    bridgeCtx.stepStopFlags.delete(key);
    if (bridgeCtx.alienBuddy) {
      const live = bridgeCtx.stepCards.get(key);
      if (live) bridgeClearStepCardAnswer(bridgeCtx, live);
      const seal = await bridgeFinishStepCard(bridgeCtx, key, {
        answerText: null,
        stopped: stepStopFlag?.requested === true,
      });
      logStepCardDebug('alien_finish', {
        key,
        messageId,
        sealOk: seal?.ok === true,
        sealError: seal?.error ? mirrorErrorText(seal.error) : (seal ? null : 'no process card'),
        sealCardIds: seal?.cardIds ?? null,
      });
      try {
        const receipt = await bridgeSendAlienResult(bridgeCtx,
          event,
          key,
          deliveryText,
          completed.sessionId,
        );
        bridgeCtx.status.streamResponses = (bridgeCtx.status.streamResponses ?? 0) + 1;
        await bridgeMaybeSendVoiceReply(bridgeCtx, key, chatId, deliveryText, messageId);
        const delivery = await bridgeDeliverArtifacts(bridgeCtx,
          chatId,
          messageId,
          completed.artifacts ?? [],
          receipt,
        );
        if (!seal?.ok) {
          bridgeCtx.logger.warn?.(
            '[dsh-feishu] process card missing or broken; Alien Buddy answer was still sent:',
            seal?.error ? mirrorErrorText(seal.error) : 'no process card',
          );
        }
        return { ...delivery, textDeliveryErrors: 0 };
      } catch (error) {
        bridgeCtx.logger.warn?.(
          '[dsh-feishu] Alien Buddy finish failed; falling back to text delivery:',
          error?.message ?? String(error),
        );
      }
    } else {
      const seal = await bridgeFinishStepCard(bridgeCtx, key, {
        answerText: deliveryText,
        stopped: stepStopFlag?.requested === true,
      });
      if (seal?.ok) {
        const cardReceipt = createDeliveryReceipt({
          deliveryId: messageId,
          presentation: 'feishu-step-push-card',
          providerMessageIds: seal.cardIds,
        });
        bridgeCtx.status.streamResponses = (bridgeCtx.status.streamResponses ?? 0) + 1;
        await bridgeMaybeSendVoiceReply(bridgeCtx, key, chatId, deliveryText, messageId);
        const delivery = await bridgeDeliverArtifacts(bridgeCtx,
          chatId,
          messageId,
          completed.artifacts ?? [],
          cardReceipt,
        );
        return { ...delivery, textDeliveryErrors: 0 };
      }
    }
  }
  let textReceipt;
  let postDeliveryError = null;
  try {
    // 分步直推模式下最终答案以富文本 post（md 标签，GFM 全语法）推送；
    // 超长答案按段落边界切分为多条 post（单条 content 上限 30KB）。
    // 任一分段失败都视为最终答案失败——进入 catch 阶梯上抛，
    // 决不允许「用户没收到答案、状态却记为已回复」。
    const providerMessageIds = [];
    const chunks = bridgeCtx.alienBuddy ? [] : splitStepPostMarkdown(deliveryText);
    if (bridgeCtx.alienBuddy) {
      const receipt = await bridgeSendAlienResult(bridgeCtx, event, key, deliveryText, completed.sessionId);
      providerMessageIds.push(...receipt.providerMessageIds);
    }
    let failedChunkIndex = -1;
    for (let index = 0; index < chunks.length; index += 1) {
      const chunk = chunks[index];
      const result = await bridgeSendStepPost(bridgeCtx,
        chatId,
        messageId,
        [[{ tag: 'md', text: chunk }]],
        chunk,
      );
      if (!result.ok) {
        postDeliveryError ??= new Error(
          result.error?.message ?? 'step push post delivery failed',
          { cause: result.error },
        );
        failedChunkIndex = index;
        break;
      }
      if (result.messageId) providerMessageIds.push(result.messageId);
    }
    if (postDeliveryError) {
      postDeliveryError.failedChunkIndex = failedChunkIndex;
      postDeliveryError.providerMessageIds = providerMessageIds;
      postDeliveryError.remainingChunks = chunks.slice(failedChunkIndex);
      throw postDeliveryError;
    }
    textReceipt = createDeliveryReceipt({
      deliveryId: messageId,
      presentation: liveCot ? 'feishu-live-cot-answer' : 'feishu-step-push-post',
      providerMessageIds,
    });
    bridgeCtx.status.streamResponses = (bridgeCtx.status.streamResponses ?? 0) + 1;
    await bridgeMaybeSendVoiceReply(bridgeCtx, key, chatId, deliveryText, messageId);
  } catch (error) {
    bridgeCtx.status.streamErrors = (bridgeCtx.status.streamErrors ?? 0) + 1;
    bridgeCtx.logger.warn?.('[dsh-feishu] step push post failed; sending final text:', error.message);
    let textSendError = null;
    const providerMessageIds = Array.isArray(error?.providerMessageIds)
      ? [...error.providerMessageIds]
      : [];
    const remainingChunks = Array.isArray(error?.remainingChunks)
      ? error.remainingChunks
      : [deliveryText];
    for (const chunk of remainingChunks) {
      try {
        const receipt = await bridgeSendAnswerText(bridgeCtx, chatId, chunk, {
          deliveryId: messageId,
          presentation: 'feishu-step-push-text',
          replyTo: messageId,
        });
        providerMessageIds.push(...receipt.providerMessageIds);
      } catch (fallbackError) {
        textSendError = channelDeliveryFailure(fallbackError);
        bridgeCtx.logger.warn?.(
          '[dsh-feishu] fallback text delivery failed; continuing with result files:',
          fallbackError,
        );
        break;
      }
    }
    textReceipt = providerMessageIds.length > 0
      ? createDeliveryReceipt({
          deliveryId: messageId,
          presentation: 'feishu-step-push-post-and-text',
          providerMessageIds,
        })
      : undefined;
    const delivery = await bridgeDeliverArtifacts(bridgeCtx,
      chatId,
      messageId,
      completed.artifacts ?? [],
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
    await bridgeMaybeSendVoiceReply(bridgeCtx, key, chatId, deliveryText, messageId);
    return { ...delivery, textDeliveryErrors: textSendError ? 1 : 0 };
  }
  await bridgeMaybeSendVoiceReply(bridgeCtx, key, chatId, deliveryText, messageId);
  const delivery = await bridgeDeliverArtifacts(bridgeCtx,
    chatId,
    messageId,
    completed.artifacts ?? [],
    textReceipt,
  );
  return { ...delivery, textDeliveryErrors: 0 };
}
