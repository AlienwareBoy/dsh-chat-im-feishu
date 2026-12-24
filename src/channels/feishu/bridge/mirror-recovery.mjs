import { bridgeQueueEventTask } from './watches.mjs';
import { MIRROR_STALE_MS, MIRROR_RECOVERY_MAX_FAILURES } from './settings.mjs';
import { bridgeMirrorHistory, bridgeScheduleMirrorCheck, bridgeRestoreMirrorCard } from './session-mirror.mjs';
import { extractCompletedTurnAnswer } from '../../shared/deferred-delivery.mjs';
import { bridgeFinishStepCard, bridgePatchStepCard } from './step-render.mjs';
import { stepStatusText } from '../feishu-cards.mjs';
import { isExpiredMirrorError, mirrorErrorText } from './events-format.mjs';

/** Recover only a known finished turn, using its last successful card JSON. */
export async function bridgeSealOrphanMirrors(bridgeCtx, onlyKey = null) {
  for (const [key, queuedEntry] of bridgeCtx.state.mirrorEntries?.() ?? []) {
    if (onlyKey !== null && key !== onlyKey) continue;
    if (!queuedEntry?.sessionId) continue;
    await bridgeQueueEventTask(bridgeCtx, queuedEntry.sessionId, async () => {
      if (bridgeCtx.signal?.aborted) return;
      // An adopted turn now owns this record and will finish through its queue.
      if (bridgeCtx.sessionSyncTurns.has(key)) return;
      // A queued timer must not resurrect a deleted record or overwrite a
      // newer snapshot/failure count with the entry captured before queuing.
      let entry = bridgeCtx.state.mirrorEntries?.().find(([entryKey]) => entryKey === key)?.[1];
      if (!entry?.chatId || !entry.sessionId || !Number.isSafeInteger(entry.turn)
        || !Array.isArray(entry.cardIds) || !entry.cardIds.length) return;
      const now = Date.now();
      if (!Number.isFinite(entry.claimedAt) || entry.claimedAt <= 0 || entry.claimedAt > now) {
        entry = { ...entry, claimedAt: now };
        await bridgeCtx.state.setMirror?.(key, entry);
      }
      if (now - entry.claimedAt >= MIRROR_STALE_MS) {
        await bridgeClearMirrorRecovery(bridgeCtx, key, 'snapshot expired');
        return;
      }
      const failures = Number.isSafeInteger(entry.recoveryFailures) && entry.recoveryFailures > 0
        ? entry.recoveryFailures : 0;
      if (failures >= MIRROR_RECOVERY_MAX_FAILURES) {
        await bridgeClearMirrorRecovery(bridgeCtx, key, 'recovery failure limit reached');
        return;
      }
      try {
        const events = await bridgeMirrorHistory(bridgeCtx, entry.sessionId, entry.turn);
        if (bridgeCtx.signal?.aborted) return;
        const outcome = extractCompletedTurnAnswer(events, { turn: entry.turn });
        if (outcome.endSeq < 0) {
          bridgeScheduleMirrorCheck(bridgeCtx, `recovery\0${key}`, () => bridgeSealOrphanMirrors(bridgeCtx, key));
          return;
        }
        if (bridgeRestoreMirrorCard(bridgeCtx, key, entry)) {
          const result = await bridgeFinishStepCard(bridgeCtx, key, {
            answerText: outcome.text, stopped: outcome.reason !== 'completed',
          });
          if (!result?.ok) throw result?.error ?? new Error('Recovered mirror could not deliver its final answer');
          await bridgeClearMirrorRecovery(bridgeCtx, key);
          return;
        }
        const content = JSON.parse(entry.lastContent);
        const elements = content?.body?.elements;
        if (!Array.isArray(elements)) return;
        const last = elements.at(-1);
        const status = `_${stepStatusText(outcome.reason === 'completed' ? 'completed' : 'stopped')}_`;
        if (last?.tag === 'markdown' && /^_.*_$/s.test(last.content ?? '')) last.content = status;
        else elements.push({ tag: 'markdown', content: status });
        // Earlier chunks are sealed history; update only the live card.
        await bridgePatchStepCard(bridgeCtx, entry.cardIds.at(-1), JSON.stringify(content));
        await bridgeClearMirrorRecovery(bridgeCtx, key);
      } catch (error) {
        if (bridgeCtx.signal?.aborted) return;
        const current = bridgeCtx.state.mirrorEntries?.().find(([entryKey]) => entryKey === key)?.[1];
        if (!current) return;
        if (isExpiredMirrorError(error)) {
          await bridgeClearMirrorRecovery(bridgeCtx, key, 'message expired');
          return;
        }
        await bridgeCtx.state.setMirror?.(key, { ...current, recoveryFailures: failures + 1 });
        if (failures + 1 >= MIRROR_RECOVERY_MAX_FAILURES) {
          await bridgeClearMirrorRecovery(bridgeCtx, key, 'recovery failure limit reached');
          return;
        }
        bridgeCtx.logger.warn?.('[dsh-feishu] mirror recovery failed:', mirrorErrorText(error),
          { sessionId: entry.sessionId, turn: entry.turn, recoveryFailures: failures + 1 });
        bridgeScheduleMirrorCheck(bridgeCtx, `recovery\0${key}`, () => bridgeSealOrphanMirrors(bridgeCtx, key));
      }
    });
  }
}

export async function bridgeClearMirrorRecovery(bridgeCtx, key, reason = null) {
  const timerKey = `recovery\0${key}`;
  clearTimeout(bridgeCtx.sessionSyncIdleTimers.get(timerKey));
  bridgeCtx.sessionSyncIdleTimers.delete(timerKey);
  const entry = bridgeCtx.state.mirrorEntries?.().find(([entryKey]) => entryKey === key)?.[1];
  await bridgeCtx.state.clearMirror?.(key);
  if (reason && entry) {
    bridgeCtx.logger.warn?.('[dsh-feishu] mirror recovery stopped:', reason,
      { sessionId: entry.sessionId, turn: entry.turn, recoveryFailures: entry.recoveryFailures ?? 0 });
  }
}
