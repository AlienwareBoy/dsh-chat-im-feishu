import { STEP_PUSH_INTENT_FIELDS, STEP_STREAM_NOTE_MAX_CHARS, STEP_STREAM_PANEL_MAX_BYTES, STEP_STREAM_ANSWER_CHUNK_MAX_BYTES } from './step-format.mjs';
import { stepPushLine } from './format.mjs';
import { STEP_PUSH_SUMMARY_MAX_CHARS, STEP_PUSH_ARGUMENTS_MAX_CHARS, STEP_PUSH_MAX_MESSAGES_PER_TURN, STEP_PUSH_MIN_INTERVAL_MS } from './settings.mjs';
import { t } from '../../shared/i18n.mjs';
import { bridgeRecallPendingHeartbeats, bridgeSendStepPost } from './heartbeat.mjs';
import { bridgeQueueStepCardRender } from './step-render.mjs';
import { stripLocalImageMarkdown } from '../message-utils.mjs';
import { chunkMarkdownText } from '../../shared/markdown-chunks.mjs';

/** One-line intent summary built from a tool call's JSON arguments. */
export function bridgeStepIntentSummary(bridgeCtx, argumentsText) {
  if (typeof argumentsText !== 'string' || !argumentsText.trim()) return null;
  let source = null;
  try {
    const parsed = JSON.parse(argumentsText);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const field of STEP_PUSH_INTENT_FIELDS) {
        const value = parsed[field];
        if (typeof value === 'string' && value.trim()) {
          source = value;
          break;
        }
        if (typeof value === 'number' && Number.isFinite(value)) {
          source = String(value);
          break;
        }
      }
    }
  } catch {
    source = argumentsText;
  }
  if (source === null) return null;
  return stepPushLine(source).slice(0, STEP_PUSH_SUMMARY_MAX_CHARS) || null;
}

/** Render one tool call as a rich-text post: headline + folded code block. */
export function bridgeFormatStepToolPost(bridgeCtx, update) {
  const summary = bridgeStepIntentSummary(bridgeCtx, update.arguments);
  const name = stepPushLine(update.name) || t('工具');
  const headline = `✅ ${name}${summary ? ` — ${summary}` : ''}`;
  const detail = typeof update.arguments === 'string' && update.arguments
    ? update.arguments.slice(0, STEP_PUSH_ARGUMENTS_MAX_CHARS)
    : '';
  const paragraphs = [[{ tag: 'text', text: headline }]];
  if (detail) {
    const language = /^\s*[[{]/.test(detail) ? 'JSON' : undefined;
    paragraphs.push(language
      ? [{ tag: 'code_block', language, text: detail }]
      : [{ tag: 'code_block', text: detail }]);
  }
  return {
    paragraphs,
    fallbackText: detail ? `${headline}\n▸ ${detail}` : headline,
  };
}

/**
 * Push one step message through the conversation's serial step queue: the
 * 250ms minimum interval guards Feishu's 5 QPS per-chat limit, and a turn
 * past the message cap stays silent (circuit breaker) while the final
 * answer still follows. Send failures are logged, never thrown — a flaky
 * step message must never break the turn.
 */
export async function bridgeSendStepMessage(bridgeCtx, chatId, key, paragraphs, fallbackText, replyToMessageId = null, { billable = true } = {}) {
  const state = bridgeCtx.stepPushSendState.get(key)
    ?? { lastSentAt: 0, count: 0, breakerLogged: false };
  bridgeCtx.stepPushSendState.set(key, state);
  // 真实事件到达：先撤回思考中心跳再推真实消息。
  // pendingRecallIds 是唯一撤回清单（live 心跳创建时即入队），避免同一 id 双撤回；
  // 撤回失败的 id 留在队列里待下个边界重试，不能在这里无条件清空。
  await bridgeRecallPendingHeartbeats(bridgeCtx, state);
  if (billable && state.count >= STEP_PUSH_MAX_MESSAGES_PER_TURN) {
    if (!state.breakerLogged) {
      state.breakerLogged = true;
      bridgeCtx.logger.warn?.(
        `[dsh-feishu] step push hit ${STEP_PUSH_MAX_MESSAGES_PER_TURN} messages for this turn; staying silent until it ends`,
      );
    }
    // 熔断静默期内同样刷新 silenceSince：用户仍在活动，静默窗口重新计时，
    // 避免看门狗在每个被拦截的事件后重建/撤回心跳。activitySeq 单调递增，
    // 供心跳创建返回后识别「创建在途期间出现了真实活动」（同毫秒事件也能识别）。
    state.silenceSince = bridgeCtx.stepPushClock.now();
    state.activitySeq = (state.activitySeq ?? 0) + 1;
    return;
  }
  bridgeCtx.signal?.throwIfAborted();
  const wait = state.lastSentAt + STEP_PUSH_MIN_INTERVAL_MS - bridgeCtx.stepPushClock.now();
  if (wait > 0) await bridgeCtx.stepPushClock.delay(wait);
  // /stop or shutdown during the wait window must not let the queued
  // message land after the teardown has begun.
  bridgeCtx.signal?.throwIfAborted();
  state.lastSentAt = bridgeCtx.stepPushClock.now();
  state.silenceSince = state.lastSentAt;
  state.activitySeq = (state.activitySeq ?? 0) + 1;
  if (billable) state.count += 1;
  bridgeCtx.status.streamUpdates = (bridgeCtx.status.streamUpdates ?? 0) + 1;
  await bridgeSendStepPost(bridgeCtx, chatId, replyToMessageId, paragraphs, fallbackText);
}

/**
 * Process card stays secondary (no purple Alien Buddy twin). Only stepIcons
 * are passed so boot rows can use uploaded PNGs; the result card alone keeps
 * the cat + purple header.
 */
export function bridgeStepCardBranding(bridgeCtx) {
  if (!bridgeCtx.alienBuddy) return null;
  return {
    stepIcons: bridgeCtx.alienBuddy.stepIcons ?? null,
  };
}

/** Drop streamed answer draft so the process card stays process-only. */
export function bridgeClearStepCardAnswer(bridgeCtx, card) {
  if (!card || card.answerStart === null) return;
  card.blocks.splice(card.answerStart, card.answerEnd - card.answerStart + 1);
  card.answerStart = null;
  card.answerEnd = null;
  card.answerVersion = (card.answerVersion ?? 0) + 1;
}

/** Ensure the per-turn card state exists without scheduling a render. */
export function bridgeEnsureStepCard(bridgeCtx, key, chatId, replyToMessageId) {
  let card = bridgeCtx.stepCards.get(key);
  if (!card) {
    card = {
      blocks: [],
      messageId: null,
      chatId,
      replyToMessageId,
      broken: false,
      lastRenderAt: 0,
      renderQueued: false,
      renderChain: null,
      chunkCount: 1,
      cardIds: [],
      activeCardStart: 0,
      renderedCardContents: new Map(),
      answerStart: null,
      answerEnd: null,
      // Answer-integrity tracking: the version bumps every time the draft
      // is rewritten in memory; `renderedAnswerVersion` records the version
      // covered by the last SUCCESSFUL render. The seal may only skip the
      // post fallback when both match (the final answer is provably
      // visible on a delivered card).
      answerVersion: 0,
      renderedAnswerVersion: 0,
    };
    bridgeCtx.stepCards.set(key, card);
  }
  return card;
}

/**
 * Fold a busy-path follow-up into the live process card's thinking notes.
 * Returns true when the note landed (caller can skip a separate chat receipt).
 */
export function bridgeNoteUserSupplement(bridgeCtx, key, rawText, { mode = 'steer' } = {}) {
  const card = bridgeCtx.stepCards.get(key);
  if (!card || card.broken) return false;
  const body = String(rawText ?? '').replace(/\s+/g, ' ').trim();
  if (!body) return false;
  const excerpt = body.length > STEP_STREAM_NOTE_MAX_CHARS
    ? `${body.slice(0, STEP_STREAM_NOTE_MAX_CHARS)}…`
    : body;
  const line = mode === 'queue'
    ? t('用户补充了信息（当前任务结束后处理）：{text}', { text: excerpt })
    : t('用户补充了信息：{text}。让我再看看。', { text: excerpt });

  // Keep the live answer draft below thinking notes when both exist.
  const answerStart = card.answerStart;
  const searchEnd = answerStart === null ? card.blocks.length : answerStart;
  let notes = null;
  for (let i = searchEnd - 1; i >= 0; i -= 1) {
    if (card.blocks[i]?.kind === 'notes') {
      notes = card.blocks[i];
      break;
    }
  }
  if (notes) {
    bridgePushPanelLine(bridgeCtx, notes, line);
  } else if (answerStart !== null) {
    card.blocks.splice(answerStart, 0, { kind: 'notes', lines: [line], omitted: 0 });
    card.answerStart += 1;
    card.answerEnd += 1;
  } else {
    card.blocks.push({ kind: 'notes', lines: [line], omitted: 0 });
  }
  bridgeQueueStepCardRender(bridgeCtx, key, card.chatId);
  return true;
}

export async function bridgeAppendStepCardUpdate(bridgeCtx, key, chatId, replyToMessageId, block, { billable = true } = {}) {
  const card = bridgeEnsureStepCard(bridgeCtx, key, chatId, replyToMessageId);
  if (card.broken) return;
  const last = card.blocks[card.blocks.length - 1];
  if ((block.kind === 'tools' || block.kind === 'notes' || block.kind === 'boot')
    && last?.kind === block.kind) {
    for (const line of block.lines) bridgePushPanelLine(bridgeCtx, last, line);
  } else {
    card.blocks.push(block);
  }
  if (billable) {
    bridgeCtx.status.streamUpdates = (bridgeCtx.status.streamUpdates ?? 0) + 1;
  }
  const needsFirstPaint = card.messageId === null;
  bridgeQueueStepCardRender(bridgeCtx, key, chatId);
  // First boot/tool line must land in the topic before the agent thinks for
  // minutes — await the render chain so「暂无回复」is not the only UI.
  if (needsFirstPaint) {
    try {
      await card.renderChain;
    } catch {
      /* render marks card.broken; ask continues */
    }
  }
}

/** Append one line to a foldable panel, shedding oldest lines past budget. */
export function bridgePushPanelLine(bridgeCtx, block, line) {
  if (!Array.isArray(block.lines)) {
    block.lines = [];
    block.bytes = 0;
  }
  block.omitted = Number(block.omitted) || 0;
  // `block.bytes` is the summed byte length of the lines, so byteLength(lines.join('\n'))
  // is derived instead of re-measured on every push.
  let sum = block.bytes ??= block.lines.reduce((total, existing) => total + Buffer.byteLength(existing, 'utf8'), 0);
  const incoming = Buffer.byteLength(line, 'utf8');
  let size = block.lines.length > 0 ? sum + block.lines.length - 1 : 0;
  while (block.lines.length > 0 && size + incoming > STEP_STREAM_PANEL_MAX_BYTES) {
    const removed = block.lines.shift();
    block.omitted += 1;
    sum -= Buffer.byteLength(removed, 'utf8');
    size = block.lines.length > 0 ? sum + block.lines.length - 1 : 0;
  }
  block.lines.push(line);
  block.bytes = sum + incoming;
}

/**
 * Stream one finalized assistant step into the card as the live answer
 * draft: the newest step rewrites the draft blocks, so the answer grows in
 * place like ZCode's streaming card. Long answers are pre-chunked at
 * paragraph bounds so the block splitter can always spill them across
 * sealed cards. When a later tool call proves the draft interim,
 * #morphStepCardAnswerToNote folds it into the thinking panel.
 */
export function bridgeStreamStepCardAnswer(bridgeCtx, key, chatId, replyToMessageId, text) {
  const card = bridgeEnsureStepCard(bridgeCtx, key, chatId, replyToMessageId);
  if (card.broken) return;
  const body = String(text ?? '');
  if (!body.trim()) return;
  bridgeWriteStepCardAnswer(bridgeCtx, card, body);
  bridgeQueueStepCardRender(bridgeCtx, key, chatId);
}

/** Replace the draft interval with `text` chunked into splitter-safe blocks. */
export function bridgeWriteStepCardAnswer(bridgeCtx, card, text) {
  // Feishu rejects the whole card update when a Markdown image points at a
  // local file (`![x](/tmp/x.png)` -> 230099 / 200570), which freezes the
  // card mid-turn. Images the reader must see are uploaded separately; the
  // text keeps their caption instead.
  const safeText = stripLocalImageMarkdown(text);
  // JSON can expand one UTF-16 unit to six bytes (for example a control
  // character). Leave room for the element wrapper, and let the existing
  // Markdown splitter reopen fences in each independently rendered block.
  const chunks = Buffer.byteLength(JSON.stringify(safeText), 'utf8') + 128 <= STEP_STREAM_ANSWER_CHUNK_MAX_BYTES
    ? [safeText]
    : chunkMarkdownText(safeText, Math.floor((STEP_STREAM_ANSWER_CHUNK_MAX_BYTES - 128) / 6));
  const blocks = chunks
    .map((chunk) => ({ kind: 'message', text: chunk }));
  if (card.answerStart !== null) {
    card.blocks.splice(card.answerStart, card.answerEnd - card.answerStart + 1, ...blocks);
  } else {
    card.blocks.push(...blocks);
  }
  card.answerStart = card.blocks.length - blocks.length;
  card.answerEnd = card.blocks.length - 1;
  // The in-memory draft changed; nothing rendered so far can prove the new
  // answer is visible. The next successful render re-aligns the versions.
  card.answerVersion = (card.answerVersion ?? 0) + 1;
}

/** Convert the live answer draft into a folded thinking note in place. */
export function bridgeMorphStepCardAnswerToNote(bridgeCtx, key, text) {
  const card = bridgeCtx.stepCards.get(key);
  if (!card || card.broken) return;
  const body = String(text ?? '');
  if (!body.trim()) return;
  if (card.answerStart !== null) {
    card.blocks.splice(card.answerStart, card.answerEnd - card.answerStart + 1);
    card.answerStart = null;
    card.answerEnd = null;
  }
  const excerpt = body.length > STEP_STREAM_NOTE_MAX_CHARS
    ? `${body.slice(0, STEP_STREAM_NOTE_MAX_CHARS)}…`
    : body;
  const last = card.blocks[card.blocks.length - 1];
  if (last?.kind === 'notes') {
    bridgePushPanelLine(bridgeCtx, last, excerpt);
  } else {
    card.blocks.push({ kind: 'notes', lines: [excerpt], omitted: 0 });
  }
  bridgeQueueStepCardRender(bridgeCtx, key, card.chatId);
}
