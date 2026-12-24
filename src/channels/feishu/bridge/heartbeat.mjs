import { cardLinks, webText } from '../web-links.mjs';
import { bridgeSend } from './outbound.mjs';
import { bridgeReplyInThreadFor, bridgeRegisterTopicReply } from './topic-binding.mjs';
import { nonEmptyString } from './format.mjs';
import { RETRIABLE_FEISHU_CODES, RETRIABLE_FEISHU_CODES_PATTERN, STEP_PUSH_HEARTBEAT_RECALL_ATTEMPTS, STEP_PUSH_HEARTBEAT_REFRESH_MS, STEP_PUSH_HEARTBEAT_MAX_UPDATES, STEP_PUSH_HEARTBEAT_AFTER_MS } from './settings.mjs';
import { t } from '../../shared/i18n.mjs';

/**
 * Rich-text (post) delivery for step messages. Degradation ladder:
 * post（限流重试 ×2）→ 同话题纯文本回复 → 主界面纯文本。Returns
 * `{ ok, messageId?, error? }` — callers decide whether a failure is
 * tolerable (process notes: log and continue) or fatal (final answer:
 * surface it).
 */
export async function bridgeSendStepPost(bridgeCtx, chatId, replyToMessageId, paragraphs, fallbackText) {
  const content = JSON.stringify({ zh_cn: { content: cardLinks(paragraphs,bridgeCtx.alienBuddy?.domain) } });
  if (!replyToMessageId) {
    const sentId = await bridgeSend(bridgeCtx, chatId, fallbackText);
    return { ok: true, messageId: typeof sentId === 'string' ? sentId : null };
  }
  const replyInThread = bridgeReplyInThreadFor(bridgeCtx, replyToMessageId);
  let lastError = null;
  // 1) 富文本 post；限流/瞬时失败重试两次（结构化 code 感知）。
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await bridgeReplyStepMessage(bridgeCtx,
        chatId, replyToMessageId, 'post', content, replyInThread,
      );
      return {
        ok: true,
        messageId: nonEmptyString(response?.data?.message_id) ?? null,
      };
    } catch (error) {
      lastError = error;
      if (attempt < 2 && bridgeIsRetriableSendError(bridgeCtx, error)) {
        await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
        continue;
      }
      break;
    }
  }
  // 2) 明确降级：仅富文本格式被拒时，话题内纯文本回复仍然可用——
  //    优先留在话题内，而不是直接漏到主界面。
  try {
    const response = await bridgeReplyStepMessage(bridgeCtx,
      chatId, replyToMessageId, 'text', JSON.stringify({ text: webText(fallbackText,bridgeCtx.alienBuddy?.domain) }), replyInThread,
    );
    return {
      ok: true,
      messageId: nonEmptyString(response?.data?.message_id) ?? null,
    };
  } catch (error) {
    lastError = lastError ?? error;
  }
  // 3) 最后兜底：主界面纯文本。
  bridgeCtx.logger.warn?.(
    '[dsh-feishu] step push post failed; falling back to main chat text:',
    lastError?.message ?? String(lastError),
  );
  try {
    const sentId = await bridgeSend(bridgeCtx, chatId, fallbackText);
    return { ok: true, messageId: typeof sentId === 'string' ? sentId : null };
  } catch (fallbackError) {
    bridgeCtx.logger.warn?.(
      '[dsh-feishu] step push send failed:',
      fallbackError?.message ?? String(fallbackError),
    );
    return { ok: false, error: lastError ?? fallbackError };
  }
}

/** Reply with one msg_type; throws errors carrying the structured Feishu code. */
export async function bridgeReplyStepMessage(bridgeCtx, chatId, messageId, msgType, contentString, replyInThread) {
  const response = await bridgeCtx.client.im.v1.message.reply({
    path: { message_id: messageId },
    data: {
      msg_type: msgType,
      content: contentString,
      ...(replyInThread ? { reply_in_thread: true } : {}),
    },
  });
  if (response?.code && response.code !== 0) {
    const error = new Error(`Feishu reply failed: ${response.msg || response.code}`);
    // Preserve the structured code: rate-limit detection must not depend on
    // the human-readable message surviving.
    error.code = response.code;
    error.feishuCode = response.code;
    throw error;
  }
  // 与其他回复路径同一条登记逻辑：响应通常带 thread_id，没带就回读被回复的消息
  // （#registerTopicReply → #ensureTopicRegistered）。逐步消息以前只认响应，
  // 于是话题开出来了却没登记，话题内的追问会从托管键掉回聊天自己的会话。
  // 两个分支都以「该消息仍是待开话题的候选根」为前提，不是候选就是空操作。
  await bridgeRegisterTopicReply(bridgeCtx, messageId, chatId, response?.data?.thread_id);
  return response;
}

/** Rate-limit / transient send errors are worth one more attempt. */
export function bridgeIsRetriableSendError(bridgeCtx, error) {
  const structured = [error?.code, error?.feishuCode, error?.response?.data?.code]
    .map((value) => String(value ?? ''));
  return structured.some((code) => RETRIABLE_FEISHU_CODES.has(code))
    || RETRIABLE_FEISHU_CODES_PATTERN.test(error?.message ?? '');
}

export function bridgeFormatElapsed(bridgeCtx, ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, '0')}`;
}

/**
 * 撤回待撤回心跳清单：撤回成功（recallMessage 返回 true）的 id 移出队列；
 * 失败的保留，待下个真实事件/回合结束边界重试，单条最多尝试
 * STEP_PUSH_HEARTBEAT_RECALL_ATTEMPTS 次后放弃并告警（消息可能已被手动
 * 删除或接口持续受限，避免队列无限增长）。live 心跳撤回失败且仍在队列时
 * 保留 heartbeatMessageId：消息仍在会话里，看门狗继续原地刷新同一条，
 * 而不是另建一条造成重复。
 */
export async function bridgeRecallPendingHeartbeats(bridgeCtx, state) {
  const remaining = [];
  for (const entry of state.pendingRecallIds ?? []) {
    let recalled = false;
    try {
      recalled = (await bridgeCtx.channel?.recallMessage?.(entry.id)) === true;
    } catch (error) {
      bridgeCtx.logger.warn?.('[dsh-feishu] heartbeat recall failed:', error?.message ?? String(error));
    }
    if (recalled) continue;
    const attempts = (entry.attempts ?? 0) + 1;
    if (attempts >= STEP_PUSH_HEARTBEAT_RECALL_ATTEMPTS) {
      bridgeCtx.logger.warn?.(`[dsh-feishu] heartbeat recall gave up after ${attempts} attempts: ${entry.id}`);
      continue;
    }
    remaining.push({ id: entry.id, attempts });
  }
  state.pendingRecallIds = remaining;
  const liveId = state.heartbeatMessageId;
  if (liveId && !remaining.some((entry) => entry.id === liveId)) state.heartbeatMessageId = null;
}

/**
 * 撤回一条刚创建、但创建返回时已过时（回合已结束或创建在途期间出现了
 * 真实活动）的心跳：成功即丢弃；失败则按失败保留策略入队，待下个边界重试。
 */
export async function bridgeRecallLateHeartbeat(bridgeCtx, state, messageId) {
  let recalled = false;
  try {
    recalled = (await bridgeCtx.channel?.recallMessage?.(messageId)) === true;
  } catch (error) {
    bridgeCtx.logger.warn?.('[dsh-feishu] late heartbeat recall failed:', error?.message ?? String(error));
  }
  if (recalled) return;
  state.pendingRecallIds = [...(state.pendingRecallIds ?? []), { id: messageId, attempts: 1 }];
}

/**
 * 思考中状态看门狗：直推回合内静默满阈值时推送/原地刷新一条「⏳ 正在思考中…」
 * 心跳 post；真实事件或回合结束时撤回。轮询检查可注入 stepPushClock（测试
 * 手动推进时钟），生命周期归属当前回合（stop 后循环退出）。
 */
export function bridgeStartThinkingStatusWatchdog(bridgeCtx, key, chatId, replyToMessageId) {
  const state = bridgeCtx.stepPushSendState.get(key);
  if (!state) return { stop: async () => {} };
  state.heartbeatStopped = false;
  state.heartbeatMessageId = null;
  state.heartbeatNextAttemptAt = 0;
  const watchdog = { stopped: false };
  void (async () => {
    try {
      // 轮询式看门狗：每 10ms 检查一次（真实时间），静默判定读取可注入
      // 时钟——生产随真实时间自然触发；测试手动推进时钟即可确定性验证。
      while (!watchdog.stopped && !bridgeCtx.signal?.aborted && !state.heartbeatStopped) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (watchdog.stopped || bridgeCtx.signal?.aborted || state.heartbeatStopped) return;
        const now = bridgeCtx.stepPushClock.now();
        // 静默基线 = silenceSince（回合开始播种，每次真实推送刷新）。
        const silentFor = now - (state.silenceSince ?? state.turnStartedAt ?? now);
        if (state.heartbeatMessageId) {
          if (now - (state.heartbeatUpdatedAt ?? 0) < STEP_PUSH_HEARTBEAT_REFRESH_MS) continue;
          const elapsed = bridgeFormatElapsed(bridgeCtx, now - (state.heartbeatShownAt ?? state.heartbeatUpdatedAt));
          state.heartbeatUpdatedAt = bridgeCtx.stepPushClock.now();
          state.heartbeatUpdates = (state.heartbeatUpdates ?? 0) + 1;
          if (state.heartbeatUpdates > STEP_PUSH_HEARTBEAT_MAX_UPDATES) {
            state.heartbeatStopped = true;
            continue;
          }
          try {
            const response = await bridgeCtx.client.im.v1.message.update({
              path: { message_id: state.heartbeatMessageId },
              data: {
                msg_type: 'post',
                content: JSON.stringify({
                  zh_cn: { content: [[{ tag: 'text', text: t('⏳ 正在思考中…（已运行 {elapsed}）', { elapsed }) }]] },
                }),
              },
            });
            if (response?.code && response.code !== 0) {
              bridgeCtx.logger.warn?.('[dsh-feishu] heartbeat update failed:', response.msg || response.code);
            }
          } catch (error) {
            // 更新失败：保留心跳（消息仍在会话中），留待真实事件/回合结束撤回。
            bridgeCtx.logger.warn?.('[dsh-feishu] heartbeat update failed:', error.message);
          }
          continue;
        }
        if (now < (state.heartbeatNextAttemptAt ?? 0)) continue;
        if (silentFor < STEP_PUSH_HEARTBEAT_AFTER_MS) continue;
        // 记录发起创建时的活动序号：创建请求在途期间若出现真实活动
        // （真实推送或熔断分支都会推进 activitySeq），这条心跳返回时
        // 已过时，必须立即撤回而不是登记为当前状态。
        const activitySeqAtDispatch = state.activitySeq ?? 0;
        const shownAt = now;
        const result = await bridgeSendStepPost(bridgeCtx,
          chatId, replyToMessageId,
          [[{ tag: 'text', text: t('⏳ 正在思考中…（已运行 {elapsed}）', { elapsed: bridgeFormatElapsed(bridgeCtx, 0) }) }]],
          t('⏳ 正在思考中…'),
        );
        if (watchdog.stopped || bridgeCtx.signal?.aborted) {
          // 创建期间回合已结束：立即撤回刚发出的心跳，避免残留。
          if (result.ok && result.messageId) await bridgeRecallLateHeartbeat(bridgeCtx, state, result.messageId);
          return;
        }
        if ((state.activitySeq ?? 0) !== activitySeqAtDispatch) {
          // 创建期间出现真实活动：这条「正在思考中」会排在真实步骤之后，
          // 立即撤回且不登记（不进入原地刷新，也不作为 live 心跳）。
          if (result.ok && result.messageId) await bridgeRecallLateHeartbeat(bridgeCtx, state, result.messageId);
          continue;
        }
        if (result.ok) {
          state.heartbeatMessageId = result.messageId ?? null;
          state.pendingRecallIds = [...(state.pendingRecallIds ?? []), { id: result.messageId, attempts: 0 }];
          state.heartbeatShownAt = shownAt;
          state.heartbeatUpdatedAt = shownAt;
        } else {
          // 发送失败：退避后再试，避免每个轮询都重试造成堆积。
          state.heartbeatNextAttemptAt = now + 5_000;
        }
      }
    } catch (error) {
      if (!bridgeCtx.signal?.aborted) {
        bridgeCtx.logger.warn?.('[dsh-feishu] thinking status watchdog failed:', error.message);
      }
    }
  })();
  return {
    stop: async () => {
      watchdog.stopped = true;
      // 回合结束撤回：失败项保留在队列里（跨回合携带），待下个边界重试。
      await bridgeRecallPendingHeartbeats(bridgeCtx, state);
    },
  };
}
