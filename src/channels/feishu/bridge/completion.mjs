import { validEventSeq, watchNeedsBaseline, validLastSeq, orderedHistoryEvents, watchBoundary } from './history.mjs';
import { bridgeIsImTurn, bridgeFeedSessionSyncTurn, bridgeHasConversationFor } from './session-mirror.mjs';
import { bridgeQueueEventTask, bridgeRecordObservedCompletion, bridgePruneObservedCompletionEvents, bridgeScheduleCompensation } from './watches.mjs';
import { bridgeFeedGoalRoundTurn } from './goal-rounds.mjs';
import { bridgeRememberTopicReply } from './topic-binding.mjs';
import { bridgeSendCard } from './card-transport.mjs';
import { completionCard } from '../feishu-cards.mjs';

export function bridgeOnHarnessEvent(bridgeCtx, { sessionId, event }) {
  if (bridgeCtx.signal?.aborted
    || !sessionId
    || !event
    || typeof event !== 'object'
    || !validEventSeq(event.seq)) return;

  // Session-sync mirror: turns opened OUTSIDE the IM (DSH Web / CLI) are
  // rendered into the synced DM with the same #stepCards ladder as IM
  // turns. The mirror consumes EVERY event type (turn/start opens the
  // card, tool/call and assistant/message feed it, turn/end seals it);
  // IM-opened turns are skipped — they already own their card via the ask
  // callbacks. turn/end ALSO continues below for watch completions.
  const imOwned = bridgeIsImTurn(bridgeCtx, sessionId);
  if (bridgeCtx.sessionSyncTargetsFor) {
    void bridgeQueueEventTask(bridgeCtx, sessionId, () => bridgeFeedSessionSyncTurn(bridgeCtx, sessionId, event, imOwned));
  }
  // Goal auto-continuation: a round opened by the Harness goal driver has
  // no inbound message behind it, so it renders into the bound conversation
  // through this bridge instead of an ask callback. Same event ladder.
  if (bridgeCtx.goalRounds.size > 0 || bridgeHasConversationFor(bridgeCtx, sessionId)) {
    void bridgeQueueEventTask(bridgeCtx, sessionId, () => bridgeFeedGoalRoundTurn(bridgeCtx, sessionId, event));
  }
  if (event.type !== 'turn/end') return;
  // Record before consulting state: /watch may still be resolving its target
  // or waiting for setWatch persistence and therefore have no visible entry.
  bridgeRecordObservedCompletion(bridgeCtx, sessionId, event);
  void bridgeQueueEventTask(bridgeCtx, sessionId, async () => {
    const keys = bridgeCtx.state.keysWatching?.(sessionId) ?? [];
    const needsBaseline = keys.some((key) => (
      watchNeedsBaseline(bridgeCtx.state.watchEntry?.(key, sessionId))
    ));
    const hasFailedDelivery = keys
      .some((key) => bridgeCtx.failedWatchSeqs.has(`${key}\0${sessionId}`));
    if (needsBaseline || hasFailedDelivery) await bridgeCompensateSession(bridgeCtx, sessionId);
    await bridgeDeliverCompletion(bridgeCtx, sessionId, event);
    await bridgeCtx.deferred.onEvent({ sessionId, event });
  });
}

export async function bridgeDeliverCompletion(bridgeCtx, sessionId, event, { keys: targetKeys = null } = {}) {
  if (bridgeCtx.signal?.aborted || typeof bridgeCtx.state?.keysWatching !== 'function') return;
  const reason = event?.data?.reason?.kind ?? event?.data?.reason ?? null;
  const keys = targetKeys ?? bridgeCtx.state.keysWatching(sessionId);
  for (const key of keys) {
    if (bridgeCtx.signal?.aborted) return;
    const entry = bridgeCtx.state.watchEntry?.(key, sessionId);
    const deliveryKey = `${key}\0${sessionId}`;
    let failedSeq = bridgeCtx.failedWatchSeqs.get(deliveryKey);
    if (validEventSeq(failedSeq)
      && validLastSeq(entry?.lastSeq)
      && entry.lastSeq >= failedSeq) {
      bridgeCtx.failedWatchSeqs.delete(deliveryKey);
      failedSeq = undefined;
    }
    if (!entry?.chatId
      || watchNeedsBaseline(entry)
      || (validLastSeq(entry.lastSeq) && entry.lastSeq >= event.seq)
      || (validEventSeq(failedSeq) && event.seq > failedSeq)) continue;
    try {
      // Re-derive topic intent at delivery time: the push may outlive the
      // bounded in-memory anchor cache, but the conversation key still tells
      // us whether the completion belongs to a Feishu topic.
      bridgeRememberTopicReply(bridgeCtx, entry.replyToMessageId ?? null, key);
      await bridgeSendCard(bridgeCtx,
        entry.chatId,
        completionCard(sessionId, entry.title, reason),
        { key, replyTo: entry.replyToMessageId ?? null },
      );
      const current = bridgeCtx.state.watchEntry?.(key, sessionId);
      if (!current
        || current.chatId !== entry.chatId
        || watchNeedsBaseline(current)
        || (validLastSeq(current.lastSeq) && current.lastSeq >= event.seq)) continue;
      await bridgeCtx.state.setWatch(key, { ...current, lastSeq: event.seq });
      if (failedSeq === event.seq) bridgeCtx.failedWatchSeqs.delete(deliveryKey);
    } catch (error) {
      bridgeCtx.failedWatchSeqs.set(
        deliveryKey,
        validEventSeq(failedSeq) ? Math.min(failedSeq, event.seq) : event.seq,
      );
      bridgeCtx.logger.warn?.('[dsh-feishu] completion push failed:', error.message);
    }
  }
}

export async function bridgeCompensateSession(bridgeCtx, sessionId) {
  if (bridgeCtx.signal?.aborted || typeof bridgeCtx.harness?.rpc !== 'function') return;
  try {
    const history = await bridgeCtx.harness.rpc(
      'session.history',
      { sessionId, maxMessages: 20 },
      30_000,
      { signal: bridgeCtx.signal },
    );
    const historicalEvents = orderedHistoryEvents(history);
    bridgePruneObservedCompletionEvents(bridgeCtx);
    const observed = bridgeCtx.observedCompletionEvents.get(sessionId) ?? new Map();
    const eventsBySeq = new Map(historicalEvents.map((event) => [event.seq, event]));
    // The event mux can be ahead of the history projection. Retain a bounded,
    // minimal completion payload so a pre-persistence live frame is not lost.
    for (const [seq, record] of observed) {
      if (!eventsBySeq.has(seq)) eventsBySeq.set(seq, record.event);
    }
    const events = [...eventsBySeq.values()].sort((left, right) => left.seq - right.seq);
    const latestSeq = events.at(-1)?.seq ?? -1;
    const keys = typeof bridgeCtx.state?.keysWatching === 'function'
      ? bridgeCtx.state.keysWatching(sessionId)
      : [];

    // Establish independent baselines for every chat watching this Session.
    // New watches carry a durable wall-clock boundary; old persisted null
    // watches retain the legacy "baseline latest without replay" behavior.
    for (const key of keys) {
      const entry = bridgeCtx.state.watchEntry?.(key, sessionId);
      if (!watchNeedsBaseline(entry)) continue;
      const watchStartedAt = watchBoundary(entry);
      const lowerBound = validLastSeq(entry.lastSeq) ? entry.lastSeq : -1;
      const firstKnownNew = watchStartedAt === null
        ? null
        : events.find((event) => {
          if (event.seq <= lowerBound) return false;
          const eventTime = Number.isSafeInteger(event.time) && event.time >= 0
            ? event.time
            : observed.get(event.seq)?.arrivalAt;
          return Number.isSafeInteger(eventTime) && eventTime >= watchStartedAt;
        });
      // Unknown events before the first event proven post-boundary are
      // conservatively part of the baseline. Sequence order proves all later
      // events are post-boundary. With no proof, replay nothing.
      const baselineSeq = firstKnownNew
        ? Math.max(lowerBound, firstKnownNew.seq - 1)
        : Math.max(lowerBound, latestSeq);
      const current = bridgeCtx.state.watchEntry?.(key, sessionId);
      if (!current
        || current.chatId !== entry.chatId
        || current.lastSeq !== entry.lastSeq
        || watchBoundary(current) !== watchStartedAt) continue;
      const { watchStartedAt: _watchStartedAt, ...settled } = current;
      await bridgeCtx.state.setWatch(key, { ...settled, lastSeq: baselineSeq });
    }

    for (const event of events) {
      if (event.type === 'turn/end') await bridgeDeliverCompletion(bridgeCtx, sessionId, event, { keys });
    }
  } catch (error) {
    if (!bridgeCtx.signal?.aborted) {
      bridgeCtx.logger.warn?.(`[dsh-feishu] watch compensation failed for ${sessionId}:`, error.message);
    }
  }
}

/** Replay recent turn completions missed while the mux was disconnected. */
export async function bridgeCompensateMissedEvents(bridgeCtx) {
  const sessionIds = typeof bridgeCtx.state?.watchedSessionIds === 'function'
    ? bridgeCtx.state.watchedSessionIds()
    : [];
  if (bridgeCtx.signal?.aborted) return;
  await Promise.allSettled(sessionIds.map((sessionId) => bridgeScheduleCompensation(bridgeCtx, sessionId)));
}
