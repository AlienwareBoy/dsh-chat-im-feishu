import { STEP_STREAM_PATCH_MIN_INTERVAL_MS } from './settings.mjs';
import { stepStreamCard, stepStreamCardPlain, splitStepStreamCardBlocks } from '../feishu-cards.mjs';
import { bridgeStepCardBranding, bridgeWriteStepCardAnswer, bridgeStepIntentSummary } from './step-content.mjs';
import { logStepCardDebug, stepPushLine } from './format.mjs';
import { bridgeSendCard, bridgeCardRequest } from './card-transport.mjs';
import { mirrorErrorText } from './events-format.mjs';
import { bridgeIsRetriableSendError } from './heartbeat.mjs';
import { t } from '../../shared/i18n.mjs';
import { cardLinks } from '../web-links.mjs';

export function bridgeQueueStepCardRender(bridgeCtx, key, chatId) {
  const card = bridgeCtx.stepCards.get(key);
  if (!card || card.broken || card.renderQueued) return;
  card.renderQueued = true;
  // First paint (no message yet) must not wait — otherwise the topic stays
  // on「暂无回复」for the whole coalescing window while the agent thinks.
  const wait = card.messageId === null
    ? 0
    : Math.max(
      0,
      card.lastRenderAt + STEP_STREAM_PATCH_MIN_INTERVAL_MS - bridgeCtx.stepPushClock.now(),
    );
  const previous = card.renderChain ?? Promise.resolve();
  card.renderChain = previous
    .catch(() => {})
    .then(() => bridgeCtx.stepPushClock.delay(wait))
    .then(() => bridgeRenderStepCardNow(bridgeCtx, chatId, card))
    .finally(() => {
      card.renderQueued = false;
    });
}

/**
 * Persist the mirror state for a session-sync card after a successful
 * render. Plain IM cards (no sessionSyncSessionId) are never recorded —
 * their lifecycle is owned by the ask path, not the mirror recovery.
 * lastContent keeps stepStreamCard's raw JSON string (single-encoded).
 */
export async function bridgePersistMirrorState(bridgeCtx, card, liveBlocks, status) {
  const sessionId = card.sessionSyncSessionId;
  if (!sessionId || typeof bridgeCtx.state.setMirror !== 'function') return;
  await bridgeCtx.state.setMirror(card.sessionSyncKey, {
    sessionId, turn: card.sessionSyncTurn, targetId: card.sessionSyncTargetId,
    chatId: card.chatId,
    cardIds: [...card.cardIds],
    claimedAt: Date.now(),
    lastContent: stepStreamCard(liveBlocks, {
      status, branding: bridgeStepCardBranding(bridgeCtx),
    }),
    blocks: structuredClone(card.blocks), answerStart: card.answerStart, answerEnd: card.answerEnd,
    lastSeq: bridgeCtx.sessionSyncTurns.get(card.sessionSyncKey)?.lastSeq ?? -1,
    pendingStep: bridgeCtx.sessionSyncTurns.get(card.sessionSyncKey)?.pendingStep ?? null,
  });
}

/** Sync only this interaction's cards; earlier interactions remain sealed. */
export async function bridgeDeliverStepCardContent(bridgeCtx, card, blocks, status, existingId = null) {
  const branding = bridgeStepCardBranding(bridgeCtx);
  // Built on demand: the plain fallback is only rendered when the rich card is rejected.
  const build = {
    rich: () => stepStreamCard(blocks, { status, branding }),
    plain: () => stepStreamCardPlain(blocks, { status, branding }),
  };
  let lastError = null;
  for (const mode of card.plainOnly ? ['plain'] : ['rich', 'plain']) {
    const content = build[mode]();
    // The card on Feishu already shows exactly this content: no PATCH needed.
    if (existingId && card.renderedCardContents.get(existingId) === content) {
      return { id: existingId, content, mode };
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        if (existingId) {
          await bridgePatchStepCard(bridgeCtx, existingId, content);
          logStepCardDebug('patch_ok', {
            mode, messageId: existingId, status, blocks: blocks.length,
          });
          return { id: existingId, content, mode };
        }
        const id = await bridgeSendCard(bridgeCtx, card.chatId, content, card.deliveryViaOpenId
          ? { receiveIdType: 'open_id' }
          : {
            replyTo: card.replyToMessageId,
            replyInThread: true,
            // Never silently dump a process card onto the main feed.
            strictRoute: true,
          });
        logStepCardDebug('create_ok', {
          mode, messageId: id, status, blocks: blocks.length,
          replyTo: card.replyToMessageId,
        });
        if (mode === 'plain') card.plainOnly = true;
        return { id, content, mode };
      } catch (error) {
        lastError = error;
        logStepCardDebug('deliver_fail', {
          mode,
          status,
          existingId,
          replyTo: card.replyToMessageId,
          attempt,
          error: mirrorErrorText(error),
          code: error?.code ?? error?.feishuCode ?? null,
        });
        // A rate-limited PATCH gets one retry after the patch interval before
        // the card degrades to plain or freezes for the rest of the turn.
        if (attempt === 0 && existingId && bridgeIsRetriableSendError(bridgeCtx, error)) {
          await bridgeCtx.stepPushClock.delay(STEP_STREAM_PATCH_MIN_INTERVAL_MS);
          continue;
        }
        break;
      }
    }
  }
  throw lastError ?? new Error('step card deliver failed');
}

export async function bridgeSyncStepCardChunks(bridgeCtx, card, chunks, status) {
  const answerVersion = card.answerVersion ?? 0;
  const activeIds = card.cardIds.slice(card.activeCardStart);
  const groups = chunks.length ? [...chunks] : [[]];
  // Retain the last message as the live card when a rewritten answer shrinks.
  // Clear stale prefixes without introducing a separate deletion/retry path.
  while (groups.length < activeIds.length) {
    groups.unshift([{ kind: 'message', text: t('内容已合并至后续消息。') }]);
  }
  for (let index = 0; index < groups.length; index += 1) {
    const blocks = groups[index];
    const liveStatus = index === groups.length - 1 ? status : 'sealed';
    let id = activeIds[index];
    const delivered = await bridgeDeliverStepCardContent(bridgeCtx,
      card, blocks, liveStatus, id ?? null,
    );
    if (!id) {
      card.cardIds.push(delivered.id);
      activeIds.push(delivered.id);
      id = delivered.id;
    }
    card.renderedCardContents.set(id, delivered.content);
  }
  card.messageId = activeIds.at(-1);
  card.chunkCount = activeIds.length;
  card.renderedAnswerVersion = answerVersion;
}

export async function bridgeRenderStepCardNow(bridgeCtx, chatId, card) {
  if (card.broken) return;
  const chunks = splitStepStreamCardBlocks(card.blocks);
  if (!chunks.length && card.messageId === null) return;
  const live = chunks[chunks.length - 1] ?? [];
  try {
    await bridgeSyncStepCardChunks(bridgeCtx, card, chunks, 'running');
    await bridgePersistMirrorState(bridgeCtx, card, live, 'running');
    card.lastRenderAt = bridgeCtx.stepPushClock.now();
  } catch (error) {
    card.broken = true;
    card.lastError = error;
    logStepCardDebug('render_broken', {
      chatId,
      replyTo: card.replyToMessageId,
      error: mirrorErrorText(error),
      blockKinds: (card.blocks ?? []).map((b) => b?.kind),
    });
    bridgeCtx.logger.warn?.(
      '[dsh-feishu] step streaming card render failed; the turn continues without it:',
      mirrorErrorText(error),
    );
    if (card.deliveryViaOpenId) {
      bridgeCtx.logger.warn?.('[dsh-feishu] session-sync mirror card render failed:',
        mirrorErrorText(error),
        { sessionId: card.sessionSyncSessionId, turn: card.sessionSyncTurn });
    }
  }
}

/**
 * Seal the turn's card with a terminal status and the final answer. The
 * streamed answer draft is rewritten in place with the delivery text; when
 * no draft exists the answer is appended. Returns `{ ok, cardIds }` when
 * the answer is visible, `{ ok: false, error }` on failure, or null when
 * no card exists. Callers fall back unless ok is true. Safe to call twice.
 */
export async function bridgeFinishStepCard(bridgeCtx, key, { stopped = false, answerText = null } = {}) {
  const card = bridgeCtx.stepCards.get(key);
  bridgeCtx.stepCards.delete(key);
  if (!card) return null;
  try {
    await card.renderChain?.catch?.(() => {});
  } catch { /* the seal below decides what the user sees */ }
  if (card.broken) {
    // The card froze on an earlier failed render; callers must fall back.
    bridgeCtx.logger.warn?.(
      '[dsh-feishu] step streaming card is broken; the seal was skipped:',
      mirrorErrorText(card.lastError),
    );
    return { ok: false, error: card.lastError };
  }
  const status = stopped ? 'stopped' : 'completed';
  const body = typeof answerText === 'string' ? answerText : '';
  // Whether the answer was already visible from a streamed draft render —
  // decided BEFORE the seal writes the final text.
  const streamedDraft = card.answerStart !== null;
  if (body.trim()) {
    bridgeWriteStepCardAnswer(bridgeCtx, card, body);
  }
  const chunks = splitStepStreamCardBlocks(card.blocks);
  try {
    await bridgeSyncStepCardChunks(bridgeCtx, card, chunks, status);
    return {
      ok: true,
      cardIds: card.cardIds,
      blocks: card.blocks,
      finalContent: card.renderedCardContents.get(card.cardIds.at(-1)),
    };
  } catch (error) {
    // Only trust the streamed draft when the LAST SUCCESSFUL render actually
    // covered the current answer version. A draft sitting in memory while
    // its render failed (or never ran) does not prove the answer is visible.
    const answerVisible = card.messageId !== null
      && body.trim()
      && (card.renderedAnswerVersion ?? 0) === (card.answerVersion ?? 0)
      && streamedDraft;
    if (answerVisible) {
      bridgeCtx.logger.warn?.(
        '[dsh-feishu] step streaming card seal failed; the delivered answer stays visible:',
        error?.message ?? String(error),
      );
      return { ok: true, cardIds: card.cardIds, blocks: card.blocks };
    }
    bridgeCtx.logger.warn?.(
      '[dsh-feishu] step streaming card finish failed:',
      mirrorErrorText(error),
      { sessionId: card.sessionSyncSessionId, turn: card.sessionSyncTurn },
    );
    return { ok: false, error };
  }
}

export function bridgeStepCardToolBlock(bridgeCtx, update) {
  const summary = bridgeStepIntentSummary(bridgeCtx, update.arguments);
  const name = stepPushLine(update.name) || t('工具');
  return { kind: 'tools', lines: [`✅ ${name}${summary ? ` — ${summary}` : ''}`], omitted: 0 };
}

/** Flag the in-flight streaming-card turn as user-stopped (seals 已停止). */
export function bridgeMarkStepStopRequested(bridgeCtx, key) {
  const flag = bridgeCtx.stepStopFlags.get(key);
  if (flag) flag.requested = true;
}

/**
 * Freeze the live process card before an approval/question card renders;
 * later steps stream into a fresh card below the interaction (mirrors the
 * main streaming path's rotate). A failed seal never blocks the
 * interaction — the old card keeps its last rendered state.
 */
export async function bridgeRotateStepCard(bridgeCtx, key) {
  const card = bridgeCtx.stepCards.get(key);
  if (!card || card.broken) return;
  await card.renderChain?.catch?.(() => {});
  if (card.broken) return;
  if (card.messageId === null) return;
  try {
    const chunks = splitStepStreamCardBlocks(card.blocks);
    await bridgeSyncStepCardChunks(bridgeCtx, card, chunks, 'sealed');
  } catch (error) {
    bridgeCtx.logger.warn?.(
      '[dsh-feishu] step streaming card rotate seal failed:',
      error?.message ?? String(error),
    );
  }
  // Restart the stream on a fresh card below the interaction message.
  card.activeCardStart = card.cardIds.length;
  card.renderedCardContents.clear();
  card.blocks = [];
  card.messageId = null;
  card.chunkCount = 1;
  card.answerStart = null;
  card.answerEnd = null;
  card.lastRenderAt = 0;
}

export async function bridgePatchStepCard(bridgeCtx, messageId, cardJson) {
  cardJson=JSON.stringify(cardLinks(JSON.parse(cardJson),bridgeCtx.alienBuddy?.domain));
  const response = await bridgeCardRequest(bridgeCtx, 'step card patch', () => bridgeCtx.client.im.v1.message.patch({
    path: { message_id: messageId },
    data: { content: cardJson },
  }));
  if (response?.code && response.code !== 0) {
    const error = new Error(`Feishu step card patch failed: ${response.msg || response.code}`);
    error.code = response.code;
    error.feishuCode = response.code;
    throw error;
  }
}
