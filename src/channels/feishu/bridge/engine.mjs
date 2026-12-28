import { normalizeFeishuGroupResponseMode } from '../group-response-mode.mjs';
import { FEISHU_STEP_PUSH_MODES } from '../step-push-mode.mjs';
import { normalizeEngineMode, engineModeSummary } from '../engine-mode.mjs';
import { isCursorEngine, resolveCursorSdkModelId, cursorEngineUserMessage, CURSOR_ENGINE_AUTH, askWithCursorAgent } from '../cursor-engine-runtime.mjs';
import {
  abortCodexRun,
  askCodex,
  codexEngineUserMessage,
  isCodexEngine,
  loadCodexModelCatalog,
} from '../codex-engine-runtime.mjs';
import { askInWorkspaceSession } from '../../shared/workspace-session.mjs';
import { t } from '../../shared/i18n.mjs';
import { startNewConversation } from '../../shared/new-command.mjs';

export function bridgeSetGroupResponseMode(bridgeCtx, value) {
  bridgeCtx.groupResponseMode = normalizeFeishuGroupResponseMode(value);
}

export function bridgeSetMentionTopicReply(bridgeCtx, value) {
  bridgeCtx.mentionTopicReply = value !== false;
}

export function bridgeSetMenuOnNew(bridgeCtx, value) {
  bridgeCtx.menuOnNew = false;
}

export function bridgeSetStepPush(bridgeCtx, _value) {
  bridgeCtx.stepPush = true;
}

export function bridgeSetStepPushMode(bridgeCtx, _value) {
  bridgeCtx.stepPushMode = FEISHU_STEP_PUSH_MODES.STREAMING_CARD;
}

function clearAlternateEngineBindings(bridgeCtx) {
  void bridgeCtx.cursorAgents.clearBot(bridgeCtx.botId).catch((error) => {
    bridgeCtx.logger.warn?.(
      '[dsh-feishu] unable to clear Cursor agents after engine switch:',
      error?.message ?? error,
    );
  });
  void bridgeCtx.codexThreads?.clearBot?.(bridgeCtx.botId).catch((error) => {
    bridgeCtx.logger.warn?.(
      '[dsh-feishu] unable to clear Codex threads after engine switch:',
      error?.message ?? error,
    );
  });
}

export function bridgeSetEngineMode(bridgeCtx, value) {
  const previous = normalizeEngineMode(bridgeCtx.engineMode);
  const next = normalizeEngineMode(value);
  bridgeCtx.engineMode = next;
  // Engine or Cursor/Codex model switches start a fresh alternate-engine thread.
  if (previous.engine !== next.engine
    || previous.cursorModel !== next.cursorModel
    || previous.codexModel !== next.codexModel) {
    clearAlternateEngineBindings(bridgeCtx);
  }
}

export function bridgeWorkspaceCwdFor(bridgeCtx, key) {
  if (typeof bridgeCtx.harness?.currentConversationWorkspace === 'function') {
    const scoped = bridgeCtx.harness.currentConversationWorkspace(key);
    if (typeof scoped === 'string' && scoped.trim()) return scoped.trim();
  }
  if (typeof bridgeCtx.harness?.currentWorkspace === 'function') {
    const current = bridgeCtx.harness.currentWorkspace();
    if (typeof current === 'string' && current.trim()) return current.trim();
  }
  return null;
}

function textPromptFromParams({ content, text, askOptions }) {
  if (askOptions?.files?.length || askOptions?.images?.length) return null;
  if (typeof content === 'string' && content.trim()) return content;
  if (typeof text === 'string') return text;
  return '';
}

async function askCodexEngine(bridgeCtx, params) {
  const {
    key,
    text,
    content,
    onNotice,
    onPhase,
    askOptions,
  } = params;
  const cwd = bridgeWorkspaceCwdFor(bridgeCtx, key);
  if (!cwd) {
    const error = new Error('Codex 引擎需要先设置 Harness 仓库目录。');
    error.code = 'codex-engine-unavailable';
    throw error;
  }
  const prompt = textPromptFromParams({ content, text, askOptions });
  if (typeof prompt !== 'string' || !prompt.trim()) {
    const error = new Error('Codex 当前仅支持文字，请移除附件后重试。');
    error.code = 'codex-engine-run-failed';
    throw error;
  }

  const mode = normalizeEngineMode(bridgeCtx.engineMode);
  const existing = await bridgeCtx.codexThreads.get(bridgeCtx.botId, key);
  const forceNew = !existing
    || existing.model !== mode.codexModel
    || existing.cwd !== cwd;
  const catalog = await loadCodexModelCatalog().catch(() => ({ models: null }));

  if (forceNew) {
    await onPhase?.('agent');
    await onNotice?.(t('正在创建 Codex 会话（{model}）…', {
      model: engineModeSummary(mode, { codexCatalog: catalog.models }),
    }));
  }

  const run = new AbortController();
  const signals = [run.signal, askOptions?.signal, bridgeCtx.signal].filter(Boolean);
  bridgeCtx.codexRuns.set(key, run);
  try {
    const result = await askCodex({
      cwd,
      prompt,
      threadId: forceNew ? null : existing?.threadId,
      model: mode.codexModel,
      signal: signals.length === 1 ? signals[0] : AbortSignal.any(signals),
      timeoutMs: askOptions?.timeoutMs ?? bridgeCtx.replyTimeoutMs,
    });
    await bridgeCtx.codexThreads.set(bridgeCtx.botId, key, {
      threadId: result.sessionId,
      model: mode.codexModel,
      cwd,
    });
    try {
      await bridgeCtx.state.setSession?.(key, result.sessionId);
    } catch (error) {
      bridgeCtx.logger.warn?.(
        '[dsh-feishu] unable to bind Codex thread as session id:',
        error?.message ?? error,
      );
    }
    if (result.created) {
      await onNotice?.(t('已新建 Codex 会话。'));
    }
    return {
      sessionId: result.sessionId,
      answer: result.answer,
      artifacts: [],
    };
  } catch (error) {
    if (error?.code === 'turn-stopped' || error?.code === 'aborted') throw error;
    const wrapped = new Error(codexEngineUserMessage(error));
    wrapped.code = error?.code ?? 'codex-engine-unavailable';
    wrapped.cause = error;
    throw wrapped;
  } finally {
    if (bridgeCtx.codexRuns.get(key) === run) bridgeCtx.codexRuns.delete(key);
  }
}

/**
 * DeepSeek → Harness ask; Cursor → local @cursor/sdk; Codex → local CLI.
 * Returns the same `{ sessionId, answer, artifacts }` shape callers expect.
 */
export async function bridgeAskWithConfiguredEngine(bridgeCtx, params) {
  if (isCodexEngine(bridgeCtx.engineMode)) {
    return askCodexEngine(bridgeCtx, params);
  }
  if (!isCursorEngine(bridgeCtx.engineMode)) {
    return askInWorkspaceSession(params);
  }

  const {
    key,
    text,
    content,
    titleText,
    onNotice,
    onPhase,
    askOptions,
  } = params;
  const cwd = bridgeWorkspaceCwdFor(bridgeCtx, key);
  if (!cwd) {
    const error = new Error('Cursor 引擎需要先设置 Harness 仓库目录。');
    error.code = 'cursor-engine-unavailable';
    throw error;
  }

  const mode = normalizeEngineMode(bridgeCtx.engineMode);
  const prompt = typeof content === 'string' && content.trim()
    ? content
    : (typeof text === 'string' ? text : '');
  const existing = await bridgeCtx.cursorAgents.get(bridgeCtx.botId, key);
  const modelId = resolveCursorSdkModelId(mode.cursorModel);
  const forceNew = !existing
    || existing.model !== modelId
    || existing.cwd !== cwd;

  let apiKey = null;
  try {
    const resolved = await bridgeCtx.getCursorApiKey?.();
    apiKey = typeof resolved?.key === 'string' ? resolved.key : null;
  } catch (error) {
    bridgeCtx.logger.warn?.(
      '[dsh-feishu] unable to resolve Cursor API key:',
      error?.message ?? error,
    );
  }
  if (!apiKey) {
    const missing = new Error(cursorEngineUserMessage({ code: CURSOR_ENGINE_AUTH }));
    missing.code = CURSOR_ENGINE_AUTH;
    throw missing;
  }

  if (forceNew) {
    await onPhase?.('agent');
    await onNotice?.(t('正在创建 Cursor 会话（{model}）…', {
      model: engineModeSummary(mode),
    }));
  }

  try {
    const result = await askWithCursorAgent({
      agentId: forceNew ? null : existing?.agentId,
      model: mode.cursorModel,
      cwd,
      prompt,
      apiKey,
      signal: askOptions?.signal ?? bridgeCtx.signal,
      forceNew,
    });
    await bridgeCtx.cursorAgents.set(bridgeCtx.botId, key, {
      agentId: result.agentId,
      model: modelId,
      cwd,
    });
    // Keep conversation state pointing at the Cursor agent id for /status etc.
    try {
      await bridgeCtx.state.setSession?.(key, result.agentId);
    } catch (error) {
      bridgeCtx.logger.warn?.(
        '[dsh-feishu] unable to bind Cursor agent as session id:',
        error?.message ?? error,
      );
    }
    if (result.created) {
      await onNotice?.(t('已新建 Cursor 会话。'));
    }
    // Best-effort title for brand-new agents when the first prompt carries text.
    if (result.created && typeof titleText === 'string' && titleText.trim()) {
      // Cursor SDK has no rename API here; title stays implicit.
    }
    return {
      sessionId: result.agentId,
      answer: result.answer,
      artifacts: [],
    };
  } catch (error) {
    const message = cursorEngineUserMessage(error);
    const wrapped = new Error(message);
    wrapped.code = error?.code ?? 'cursor-engine-unavailable';
    wrapped.cause = error;
    throw wrapped;
  }
}

export async function bridgeStartEngineConversation(bridgeCtx, key, { title = null } = {}) {
  if (isCodexEngine(bridgeCtx.engineMode)) {
    abortCodexRun(bridgeCtx, key);
    await bridgeCtx.codexThreads.clear(bridgeCtx.botId, key);
    try {
      await bridgeCtx.state.clearSession?.(key);
    } catch (error) {
      bridgeCtx.logger.warn?.(
        '[dsh-feishu] unable to clear Harness session before Codex /new:',
        error?.message ?? error,
      );
    }
    const catalog = await loadCodexModelCatalog().catch(() => ({ models: null }));
    const parts = [t('已开启全新 Codex 会话（{model}）。直接发消息即可。', {
      model: engineModeSummary(bridgeCtx.engineMode, { codexCatalog: catalog.models }),
    })];
    if (typeof title === 'string' && title.trim()) {
      parts.push(t('标题：{title}', { title: title.trim() }));
    }
    return parts.join('\n');
  }
  if (isCursorEngine(bridgeCtx.engineMode)) {
    await bridgeCtx.cursorAgents.clear(bridgeCtx.botId, key);
    try {
      await bridgeCtx.state.clearSession?.(key);
    } catch (error) {
      bridgeCtx.logger.warn?.(
        '[dsh-feishu] unable to clear Harness session before Cursor /new:',
        error?.message ?? error,
      );
    }
    const parts = [t('已开启全新 Cursor 会话（{model}）。直接发消息即可。', {
      model: engineModeSummary(bridgeCtx.engineMode),
    })];
    if (typeof title === 'string' && title.trim()) {
      parts.push(t('标题：{title}', { title: title.trim() }));
    }
    return parts.join('\n');
  }
  return startNewConversation({
    state: bridgeCtx.state,
    harness: bridgeCtx.harness,
    key,
    title,
  });
}

export function bridgeSetVoice(bridgeCtx, voice) {
  bridgeCtx.voice = voice ?? null;
}

export function bridgeGetStepPushMode(bridgeCtx) {
  return bridgeCtx.stepPushMode;
}
