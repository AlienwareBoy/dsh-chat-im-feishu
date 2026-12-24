import { isToolJobCompletion } from './interaction-state.mjs';
import { accumulateFinalAssistantText, textFromHarnessContent, AssistantTextAccumulator } from '../../shared/harness-client.mjs';
import { bridgeMorphStepCardAnswerToNote, bridgeAppendStepCardUpdate, bridgeStreamStepCardAnswer, bridgeWriteStepCardAnswer, bridgeStepCardBranding } from './step-content.mjs';
import { bridgeStepCardToolBlock, bridgeFinishStepCard } from './step-render.mjs';
import { validEventSeq } from './history.mjs';
import { bridgeMirrorKey } from './session-mirror.mjs';
import { goalRoundLabel, mirrorErrorText } from './events-format.mjs';
import { nonEmptyString } from './format.mjs';
import { stripLocalImageMarkdown, isTopicKey } from '../message-utils.mjs';
import { bridgeSend } from './outbound.mjs';
import { splitStepStreamCardBlocks, stepStreamCard } from '../feishu-cards.mjs';
import { bridgeSendCard } from './card-transport.mjs';

/**
 * A goal round is injected by the Harness goal driver: no inbound message
 * opened it, so the step-card ladder of #answerWithStepPush never runs and
 * a conversation bound to that session stays silent for the whole round.
 * Announce the round and stream its tools/answer into the same live card
 * the IM turns use, so a long auto-run still shows progress and delivers
 * each round's result.
 *
 * Ownership is decided from the event itself, never from `#imTurnKeys`: the
 * goal driver opens the next round in the same tick as `turn/end`, while the
 * previous IM ask is still sealing its card, so an `#isImTurn` snapshot taken
 * then is stale and used to drop the whole round.
 */
export async function bridgeFeedGoalRoundTurn(bridgeCtx, sessionId, event) {
  if (bridgeCtx.signal?.aborted) return;
  const type = event.type;
  const started = bridgeCtx.goalTurnStarts.get(sessionId);
  if (type === 'turn/start') {
    const turn = event.data?.turn;
    if (Number.isSafeInteger(turn) && (!started || event.seq > started.seq)) {
      bridgeCtx.goalTurnStarts.set(sessionId, { turn, seq: event.seq, hasInput: false });
    }
    return;
  }
  if (type === 'step/start') {
    if (started?.turn === event.data?.turn && event.seq > (started.stepSeq ?? started.seq)) {
      started.step = event.data?.step;
      started.stepSeq = event.seq;
    }
    return;
  }
  if (type === 'user/message') {
    const source = event.data?.source;
    const backgroundNotice = isToolJobCompletion(source);
    const turn = bridgeGoalRoundTurn(bridgeCtx, sessionId, event);
    const matchingStart = started && started.turn === turn && event.seq > started.seq;
    if (backgroundNotice) {
      // Harness uses the same notice for wakeups and injections. Only the
      // first substantive input of the first step can open a delivery.
      if (event.surfaceOp !== 'append' || !matchingStart || started.ended
        || started.step !== 1 || started.hasInput) return;
      started.hasInput = true;
      started.background = true;
    } else {
      // Runtime snapshots are context, not a human taking over the card.
      if (source?.kind === 'runtime-context' || source?.form === 'snapshot') return;
      if (matchingStart) started.hasInput = true;
      if (source?.kind !== 'goal') {
        bridgeReleaseGoalRounds(bridgeCtx, sessionId);
        return;
      }
    }
    if (!Number.isSafeInteger(turn) || bridgeGoalRoundsFor(bridgeCtx, sessionId, turn).length > 0) return;
    await bridgeOpenGoalRounds(bridgeCtx, sessionId, turn, source.round, { background: backgroundNotice });
    return;
  }
  if (type !== 'tool/call' && type !== 'assistant/message' && type !== 'turn/end') return;
  if (started && (!Number.isSafeInteger(event.data?.turn) || event.data.turn === started.turn)
    && event.seq > started.seq) {
    started.hasInput = true;
    if (type === 'turn/end') started.ended = true;
  }
  const turn = event.data?.turn;
  if (!Number.isSafeInteger(turn)) {
    // Older Harness payloads carry no turn on these events.
    for (const round of bridgeGoalRoundsFor(bridgeCtx, sessionId)) {
      await bridgeApplyGoalRoundEvent(bridgeCtx, round, sessionId, event);
    }
    return;
  }
  const rounds = bridgeGoalRoundsFor(bridgeCtx, sessionId, turn);
  if (!rounds.length) {
    // A turn that is not a registered round means a human took over: hand
    // the still-open rounds over so that ask keeps rendering its card.
    bridgeReleaseGoalRounds(bridgeCtx, sessionId, turn);
    return;
  }
  for (const round of rounds) await bridgeApplyGoalRoundEvent(bridgeCtx, round, sessionId, event);
}

/** Stream one round event into the round's card. */
export async function bridgeApplyGoalRoundEvent(bridgeCtx, round, sessionId, event) {
  if (round.finished || event.seq <= round.lastSeq
    || (round.background && event.data?.turn !== round.turn)) return;
  if (bridgeCtx.state.sessionFor?.(round.key) !== sessionId) {
    // The conversation was rebound to another session: this session's later
    // output must not land in the card the user now sees there.
    await bridgeSealGoalRound(bridgeCtx, round, round.background ? 'rebound' : 'completed');
    return;
  }
  round.lastSeq = event.seq;
  const type = event.type;
  if (round.background && type !== 'turn/end') {
    if (event.data?.interrupted !== true && (type !== 'assistant/message' || event.surfaceOp === 'append')) {
      accumulateFinalAssistantText(round.assistant, event);
    }
    return;
  }
  if (type === 'tool/call') {
    if (round.pendingStep) {
      bridgeMorphStepCardAnswerToNote(bridgeCtx, round.key, round.pendingStep);
      round.pendingStep = null;
    }
    await bridgeAppendStepCardUpdate(bridgeCtx, round.key, round.chatId, round.replyToMessageId,
      bridgeStepCardToolBlock(bridgeCtx, {
        name: event.data?.name ?? '',
        arguments: typeof event.data?.arguments === 'string' ? event.data.arguments : '',
      }), { billable: false });
    return;
  }
  if (type === 'assistant/message'
    && event.surfaceOp === 'append'
    && event.data?.interrupted !== true) {
    const text = textFromHarnessContent(event.data?.message?.content);
    if (!text.trim()) return;
    round.assistant.setCanonical(event.data?.step, text);
    round.pendingStep = text;
    bridgeStreamStepCardAnswer(bridgeCtx, round.key, round.chatId, round.replyToMessageId, text);
    return;
  }
  if (type === 'turn/end') {
    const reason = typeof event.data?.reason === 'string' ? event.data.reason : event.data?.reason?.kind;
    await bridgeSealGoalRound(bridgeCtx, round, reason);
  }
}

/**
 * Drop round bookkeeping without touching the cards, so an ask that is about
 * to render into the same conversation keeps its own card.
 */
export function bridgeReleaseGoalRounds(bridgeCtx, sessionId, beforeTurn = null) {
  for (const round of bridgeGoalRoundsFor(bridgeCtx, sessionId)) {
    if (beforeTurn !== null && round.turn >= beforeTurn) continue;
    round.finished = true;
    bridgeCtx.goalRounds.delete(round.key);
  }
}

/**
 * The turn a goal round belongs to. Harness `user/message` events injected by
 * the goal driver omit `data.turn`, so fall back to the turn/start that
 * opened the turn immediately before it.
 */
export function bridgeGoalRoundTurn(bridgeCtx, sessionId, event) {
  const declared = event.data?.turn;
  if (Number.isSafeInteger(declared)) return declared;
  const started = bridgeCtx.goalTurnStarts.get(sessionId);
  if (!started || !validEventSeq(started.seq) || started.seq >= event.seq) return undefined;
  return started.turn;
}

export function bridgeGoalRoundsFor(bridgeCtx, sessionId, turn = null) {
  const rounds = [];
  for (const round of bridgeCtx.goalRounds.values()) {
    if (round.sessionId !== sessionId) continue;
    if (turn !== null && round.turn !== turn) continue;
    rounds.push(round);
  }
  return rounds;
}

export async function bridgeOpenGoalRounds(bridgeCtx, sessionId, turn, roundNumber, { background = false } = {}) {
  const mirror = background ? bridgeCtx.sessionSyncTurns.get(bridgeMirrorKey(bridgeCtx, sessionId, turn)) : null;
  const syncedOpenIds = background
    ? new Set(mirror?.target?.openId ? [mirror.target.openId] : [])
    : await bridgeSessionSyncOpenIds(bridgeCtx, sessionId);
  for (const [key, route] of bridgeCtx.conversationRoutes) {
    // Only this session's own conversations take part. A key bound to some
    // other session is not "rebound" from here — it is another session's
    // card, and its round keeps running until that session says otherwise.
    if (bridgeCtx.state.sessionFor?.(key) !== sessionId) continue;
    const existing = bridgeCtx.goalRounds.get(key);
    if (existing && existing.turn !== turn) {
      // The previous round never reported turn/end (dropped event, crashed
      // Host): it cannot be updated any more, so close it instead of
      // letting it block this round.
      await bridgeSealGoalRound(bridgeCtx, existing, existing.background ? 'superseded' : 'completed');
    }
    if (bridgeIsSyncedDmKey(bridgeCtx, key, syncedOpenIds)) continue;
    if (bridgeCtx.goalRounds.has(key)) continue;
    if (background) {
      bridgeCtx.goalRounds.set(key, {
        key, sessionId, turn, background, lastSeq: -1,
        assistant: new AssistantTextAccumulator(),
      });
      continue;
    }
    // The previous IM turn's ask may still be sealing its card: the goal
    // driver starts the next round in the same tick as turn/end. Let the
    // ask finish with its card instead of replacing it mid-delivery.
    for (let waited = 0; waited < 60
      && !bridgeCtx.signal?.aborted
      && bridgeCtx.state.sessionFor?.(key) === sessionId
      && (bridgeCtx.imTurnKeys.has(key) || bridgeCtx.stepCards.has(key)); waited += 1) {
      await bridgeCtx.stepPushClock.delay(50);
    }
    // Waiting can outlive the binding or connection. Never seal the new
    // session's card or publish the old session's round into its chat.
    if (bridgeCtx.signal?.aborted || bridgeCtx.state.sessionFor?.(key) !== sessionId) continue;
    // A card left open by an abnormal exit is sealed before the new round
    // reuses the conversation's card slot.
    if (bridgeCtx.stepCards.has(key)) await bridgeFinishStepCard(bridgeCtx, key);
    if (bridgeCtx.signal?.aborted || bridgeCtx.state.sessionFor?.(key) !== sessionId) continue;
    bridgeCtx.goalRounds.set(key, {
      key,
      sessionId,
      turn,
      chatId: route.chatId,
      replyToMessageId: route.replyToMessageId,
      assistant: new AssistantTextAccumulator(),
      pendingStep: null,
      lastSeq: -1,
      finished: false,
    });
    await bridgeAppendStepCardUpdate(bridgeCtx, key, route.chatId, route.replyToMessageId,
      { kind: 'message', text: goalRoundLabel(roundNumber) }, { billable: false });
  }
}

/**
 * Peers whose synced DM already mirrors this session with this bot. The
 * mirror owns exactly that direct chat, not every conversation bound to the
 * session, so a group topic keeps rendering alongside it.
 */
export async function bridgeSessionSyncOpenIds(bridgeCtx, sessionId) {
  if (!bridgeCtx.sessionSyncTargetsFor) return new Set();
  try {
    const targets = await bridgeCtx.sessionSyncTargetsFor(sessionId);
    const openIds = new Set();
    for (const target of Array.isArray(targets) ? targets : []) {
      if (target?.botId === bridgeCtx.botId && nonEmptyString(target?.openId)) openIds.add(target.openId);
    }
    return openIds;
  } catch {
    return new Set();
  }
}

/** The plain peer DM key the session-sync mirror delivers into. */
export function bridgeIsSyncedDmKey(bridgeCtx, key, openIds) {
  if (!(openIds instanceof Set) || openIds.size === 0) return false;
  if (!key.startsWith('p2p:')) return false;
  const peer = key.slice(4);
  // Managed topics inside a DM are separate surfaces the mirror does not
  // reach: only the plain direct chat is duplicated by it.
  return !peer.includes(':') && openIds.has(peer);
}

export async function bridgeSealGoalRound(bridgeCtx, round, reason = 'completed') {
  if (round.finished) return;
  round.finished = true;
  bridgeCtx.goalRounds.delete(round.key);
  if (round.background) {
    if (reason === 'completed') await bridgeDeliverToolJobResult(bridgeCtx, round);
    return;
  }
  const sealed = await bridgeFinishStepCard(bridgeCtx, round.key, {
    stopped: reason === 'stopped' || reason === 'aborted' || reason === 'cancelled',
    answerText: round.assistant.text,
  });
  // Unlike an IM turn, a continuation round has no second delivery path:
  // when the card cannot be sealed (broken render, lost message) the result
  // would vanish, so post it as a plain reply instead.
  if (sealed?.ok) return;
  const answer = stripLocalImageMarkdown(String(round.assistant.text ?? '')).trim();
  if (!answer) return;
  bridgeCtx.logger.warn?.(
    '[dsh-feishu] goal round card seal failed; replying with the result:',
    mirrorErrorText(sealed?.error),
  );
  await bridgeSend(bridgeCtx, round.chatId, answer, { replyTo: round.replyToMessageId }).catch(() => undefined);
}

export async function bridgeDeliverToolJobResult(bridgeCtx, round) {
  const text = round.assistant.text.trim();
  const route = bridgeCtx.conversationRoutes.get(round.key);
  const thread = isTopicKey(round.key);
  if (!text || !route || (thread && !route.replyToMessageId)) return;
  const card = { blocks: [], answerStart: null };
  bridgeWriteStepCardAnswer(bridgeCtx, card, text);
  const chunks = splitStepStreamCardBlocks(card.blocks);
  for (const blocks of chunks) {
    if (bridgeCtx.signal?.aborted || bridgeCtx.state.sessionFor?.(round.key) !== round.sessionId
      || bridgeCtx.conversationRoutes.get(round.key) !== route) return;
    try {
      await bridgeSendCard(bridgeCtx, route.chatId, stepStreamCard(blocks, {
        status: 'completed',
        branding: bridgeStepCardBranding(bridgeCtx),
      }), { replyTo: route.replyToMessageId, strictRoute: true, replyInThread: thread });
    } catch (error) {
      // An ambiguous acknowledgement never triggers a resend or a reply
      // to the parent chat. The provider may already have accepted it.
      bridgeCtx.logger.warn?.('[dsh-feishu] background job result delivery failed:', mirrorErrorText(error));
      return;
    }
  }
}
