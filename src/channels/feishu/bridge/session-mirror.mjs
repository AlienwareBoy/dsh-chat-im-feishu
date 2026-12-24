import { MAX_STEP_PUSH_SEND_STATES } from './step-format.mjs';
import { bridgeEnsureStepCard, bridgeAppendStepCardUpdate, bridgeMorphStepCardAnswerToNote, bridgeStreamStepCardAnswer } from './step-content.mjs';
import { MIRROR_CHECK_MS } from './settings.mjs';
import { orderedHistoryEvents, validEventSeq } from './history.mjs';
import { bridgeQueueEventTask } from './watches.mjs';
import { extractCompletedTurnAnswer } from '../../shared/deferred-delivery.mjs';
import { bridgeFinishStepCard, bridgeStepCardToolBlock } from './step-render.mjs';
import { bridgeClearMirrorRecovery, bridgeSealOrphanMirrors } from './mirror-recovery.mjs';
import { isExpiredMirrorError, goalRoundLabel } from './events-format.mjs';
import { AssistantTextAccumulator, textFromHarnessContent } from '../../shared/harness-client.mjs';
import { isToolJobCompletion } from './interaction-state.mjs';

/** True while this bridge owns the IM ask; capture before queuing events. */
export function bridgeIsImTurn(bridgeCtx, sessionId) {
  for (const key of bridgeCtx.imTurnKeys) {
    if (bridgeCtx.state.sessionFor?.(key) === sessionId) return true;
  }
  return false;
}

export function bridgeBeginImTurn(bridgeCtx, key) { bridgeCtx.imTurnKeys.add(key); }

export function bridgeEndImTurn(bridgeCtx, key) { bridgeCtx.imTurnKeys.delete(key); }

/** Ensure Alien Buddy can compute total duration even when step-push is off. */
export function bridgeEnsureAlienTurnClock(bridgeCtx, key) {
  const prior = bridgeCtx.stepPushSendState.get(key);
  if (Number.isFinite(prior?.turnStartedAt)) return;
  if (bridgeCtx.stepPushSendState.size >= MAX_STEP_PUSH_SEND_STATES && !prior) {
    const oldest = bridgeCtx.stepPushSendState.keys().next().value;
    if (oldest !== undefined) bridgeCtx.stepPushSendState.delete(oldest);
  }
  bridgeCtx.stepPushSendState.set(key, {
    silenceSince: prior?.silenceSince ?? bridgeCtx.stepPushClock.now(),
    turnStartedAt: bridgeCtx.stepPushClock.now(),
    lastSentAt: prior?.lastSentAt ?? 0,
    pendingRecallIds: prior?.pendingRecallIds ?? [],
    activitySeq: prior?.activitySeq ?? 0,
    count: prior?.count ?? 0,
    breakerLogged: prior?.breakerLogged ?? false,
  });
}

export function bridgeMirrorKey(bridgeCtx, sessionId, turn) { return `session-sync\0${sessionId}\0${turn}`; }

export function bridgeRestoreMirrorCard(bridgeCtx, key, entry) {
  if (!Array.isArray(entry?.blocks) || !entry.cardIds?.length) return false;
  const card = bridgeEnsureStepCard(bridgeCtx, key, entry.chatId, null);
  Object.assign(card, {
    blocks: structuredClone(entry.blocks), cardIds: [...entry.cardIds],
    messageId: entry.cardIds.at(-1), chunkCount: entry.cardIds.length,
    activeCardStart: 0, renderedCardContents: new Map(),
    answerStart: entry.answerStart ?? null, answerEnd: entry.answerEnd ?? null,
    deliveryViaOpenId: true,
  });
  return true;
}

export function bridgeScheduleMirrorCheck(bridgeCtx, key, task) {
  if (bridgeCtx.signal?.aborted || bridgeCtx.sessionSyncIdleTimers.has(key)) return;
  const timer = setTimeout(() => {
    bridgeCtx.sessionSyncIdleTimers.delete(key);
    if (!bridgeCtx.signal?.aborted) void task();
  }, MIRROR_CHECK_MS);
  timer.unref?.();
  bridgeCtx.sessionSyncIdleTimers.set(key, timer);
}

export async function bridgeMirrorHistory(bridgeCtx, sessionId, turn) {
  if (typeof bridgeCtx.harness.rpc !== 'function') return null;
  const events = [];
  let beforeSeq;
  for (let page = 0; page < 10; page += 1) {
    const history = await bridgeCtx.harness.rpc('session.history', {
      sessionId, maxMessages: 100,
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
    }, 10_000, { signal: bridgeCtx.signal });
    const batch = orderedHistoryEvents(history);
    events.unshift(...batch);
    if (!history?.hasMore || batch.some((event) => event.type === 'turn/start' && event.data?.turn === turn)) {
      return events;
    }
    const oldest = batch[0]?.seq;
    if (!validEventSeq(oldest) || oldest === beforeSeq) break;
    beforeSeq = oldest;
  }
  return null; // A truncated history cannot prove the final answer is complete.
}

export function bridgeCheckMirror(bridgeCtx, mirror) {
  return bridgeQueueEventTask(bridgeCtx, mirror.sessionId, async () => {
    if (mirror.finishedAt || bridgeCtx.signal?.aborted) return;
    try {
      const events = await bridgeMirrorHistory(bridgeCtx, mirror.sessionId, mirror.turn);
      const outcome = extractCompletedTurnAnswer(events, { turn: mirror.turn });
      if (outcome.endSeq >= 0) {
        await bridgeFinishSessionSyncMirror(bridgeCtx, mirror, outcome.text ?? mirror.assistant.text, outcome.reason);
      }
    } catch (error) {
      bridgeCtx.logger.warn?.('[dsh-feishu] mirror history check failed:', error?.message ?? error);
    }
    if (!mirror.finishedAt) bridgeScheduleMirrorCheck(bridgeCtx, mirror.key, () => bridgeCheckMirror(bridgeCtx, mirror));
  });
}

export async function bridgeFinishSessionSyncMirror(bridgeCtx, mirror, text, reason = 'completed') {
  if (mirror.finishedAt) return mirror.result?.ok === true && mirror.result.text === text;
  const recovering = mirror.recovered;
  if (mirror.recovered) {
    const events = await bridgeMirrorHistory(bridgeCtx, mirror.sessionId, mirror.turn);
    const outcome = extractCompletedTurnAnswer(events, { turn: mirror.turn });
    if (outcome.endSeq < 0) return false;
    text = outcome.text ?? text;
    reason = outcome.reason;
    mirror.recovered = false;
  }
  clearTimeout(bridgeCtx.sessionSyncIdleTimers.get(mirror.key));
  bridgeCtx.sessionSyncIdleTimers.delete(mirror.key);
  const result = await bridgeFinishStepCard(bridgeCtx, mirror.key, {
    stopped: reason !== 'completed', answerText: text,
  });
  mirror.result = { ok: result?.ok === true, text };
  mirror.finishedAt = Date.now();
  // Keep the last successful snapshot on failure so recovery can preserve it.
  if (result?.ok) await bridgeClearMirrorRecovery(bridgeCtx, mirror.key);
  else if (isExpiredMirrorError(result?.error)) {
    await bridgeClearMirrorRecovery(bridgeCtx, mirror.key, 'message expired');
  } else if (recovering) {
    bridgeCtx.sessionSyncTurns.delete(mirror.key);
    bridgeScheduleMirrorCheck(bridgeCtx, `recovery\0${mirror.key}`, () => bridgeSealOrphanMirrors(bridgeCtx, mirror.key));
  }
  return result?.ok === true;
}

export async function bridgeDeliverSessionSyncMirror(bridgeCtx, { target, sessionId, turn, text }) {
  if (bridgeCtx.signal?.aborted) return false;
  return await bridgeQueueEventTask(bridgeCtx, sessionId, async () => {
    const mirror = bridgeCtx.sessionSyncTurns.get(bridgeMirrorKey(bridgeCtx, sessionId, turn));
    if (!mirror || mirror.target.targetId !== target.targetId) return false;
    return bridgeFinishSessionSyncMirror(bridgeCtx, mirror, text);
  }) === true;
}

export async function bridgeFeedSessionSyncTurn(bridgeCtx, sessionId, event, imOwned = false) {
  if (bridgeCtx.signal?.aborted || imOwned) return;
  const type = event.type;
  // Retain recent receipts for coordinator callbacks that lag the event mux.
  for (const [key, prior] of bridgeCtx.sessionSyncTurns) {
    if (prior.finishedAt && Date.now() - prior.finishedAt > 300_000) bridgeCtx.sessionSyncTurns.delete(key);
  }
  let turn = event.data?.turn;
  if (!Number.isSafeInteger(turn)) turn = bridgeCtx.sessionSyncCurrentTurns.get(sessionId);
  if (!Number.isSafeInteger(turn)) return;
  const key = bridgeMirrorKey(bridgeCtx, sessionId, turn);
  let mirror = bridgeCtx.sessionSyncTurns.get(key);
  if (!mirror) {
    const started = bridgeCtx.goalTurnStarts.get(sessionId);
    if (started?.turn === turn && started.background) return;
    if (!['turn/start', 'user/message', 'assistant/message', 'tool/call'].includes(type)) return;
    const targets = await bridgeCtx.sessionSyncTargetsFor(sessionId);
    const target = (Array.isArray(targets) ? targets : []).find((item) => item.botId === bridgeCtx.botId);
    if (!target?.openId || !target?.targetId || bridgeCtx.signal?.aborted) return;
    mirror = { key, sessionId, turn, target, assistant: new AssistantTextAccumulator(), pendingStep: null, lastSeq: -1 };
    bridgeCtx.sessionSyncTurns.set(key, mirror);
    bridgeCtx.sessionSyncCurrentTurns.set(sessionId, turn);
    const saved = bridgeCtx.state.mirrorEntries?.().find(([entryKey]) => entryKey === key)?.[1];
    if (saved?.targetId === target.targetId && saved.chatId === target.openId
      && bridgeRestoreMirrorCard(bridgeCtx, key, saved)) {
      mirror.recovered = true;
      mirror.lastSeq = saved.lastSeq ?? -1;
      mirror.pendingStep = saved.pendingStep ?? null;
    }
    const card = bridgeEnsureStepCard(bridgeCtx, key, target.openId, null);
    Object.assign(card, {
      deliveryViaOpenId: true, sessionSyncSessionId: sessionId,
      sessionSyncTargetId: target.targetId, sessionSyncTurn: turn, sessionSyncKey: key,
    });
  }
  if (mirror.finishedAt || event.seq <= mirror.lastSeq) return;
  mirror.lastSeq = event.seq;
  bridgeScheduleMirrorCheck(bridgeCtx, key, () => bridgeCheckMirror(bridgeCtx, mirror));
  const openId = mirror.target.openId;
  if (type === 'user/message' && event.surfaceOp === 'append') {
    const source = event.data?.source;
    if (isToolJobCompletion(source) || source?.kind === 'runtime-context' || source?.form === 'snapshot') return;
    // Goal rounds carry a `<goal_round>` driver prompt: announce the round
    // instead of echoing that machine text into the chat.
    const text = source?.kind === 'goal'
      ? goalRoundLabel(source.round)
      : textFromHarnessContent(event.data?.content);
    if (text.trim()) {
      const excerpt = text.length > 400 ? `${text.slice(0, 399)}…` : text;
      await bridgeAppendStepCardUpdate(bridgeCtx, key, openId, null,
        { kind: 'message', text: `> 👤 **我问：**${excerpt.replaceAll('\n', '\n> ')}` }, { billable: false });
    }
  } else if (type === 'tool/call') {
    if (mirror.pendingStep) {
      bridgeMorphStepCardAnswerToNote(bridgeCtx, key, mirror.pendingStep);
      mirror.pendingStep = null;
    }
    await bridgeAppendStepCardUpdate(bridgeCtx, key, openId, null, bridgeStepCardToolBlock(bridgeCtx, {
      name: event.data?.name ?? '',
      arguments: typeof event.data?.arguments === 'string' ? event.data.arguments : '',
    }), { billable: false });
  } else if (type === 'assistant/message' && event.surfaceOp === 'append' && event.data?.interrupted !== true) {
    const text = textFromHarnessContent(event.data?.message?.content);
    if (text.trim()) {
      mirror.assistant.setCanonical(event.data?.step, text);
      mirror.pendingStep = text;
      bridgeStreamStepCardAnswer(bridgeCtx, key, openId, null, text);
    }
  } else if (type === 'turn/end') {
    const reason = typeof event.data?.reason === 'string' ? event.data.reason : event.data?.reason?.kind;
    await bridgeFinishSessionSyncMirror(bridgeCtx, mirror, mirror.assistant.text, reason);
  }
}

/** Any conversation route bound to this session (the goal-round target). */
export function bridgeHasConversationFor(bridgeCtx, sessionId) {
  for (const key of bridgeCtx.conversationRoutes.keys()) {
    if (bridgeCtx.state.sessionFor?.(key) === sessionId) return true;
  }
  return false;
}
