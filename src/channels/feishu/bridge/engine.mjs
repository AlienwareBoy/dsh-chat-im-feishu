import { normalizeFeishuGroupResponseMode } from '../group-response-mode.mjs';
import { FEISHU_STEP_PUSH_MODES } from '../step-push-mode.mjs';
import { normalizeEngineMode, engineModeSummary } from '../engine-mode.mjs';
import { isCursorEngine, resolveCursorSdkModelId, cursorEngineUserMessage, CURSOR_ENGINE_AUTH, askWithCursorAgent } from '../cursor-engine-runtime.mjs';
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

export function bridgeSetEngineMode(bridgeCtx, value) {
  const previous = bridgeCtx.engineMode;
  const next = normalizeEngineMode(value);
  bridgeCtx.engineMode = next;
  // Model/engine switches start a fresh Cursor agent on the next message.
  if (previous.engine !== next.engine
    || previous.cursorModel !== next.cursorModel) {
    void bridgeCtx.cursorAgents.clearBot(bridgeCtx.botId).catch((error) => {
      bridgeCtx.logger.warn?.(
        '[dsh-feishu] unable to clear Cursor agents after engine switch:',
        error?.message ?? error,
      );
    });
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

/**
 * DeepSeek → Harness ask; Cursor → local @cursor/sdk Agent.send.
 * Returns the same `{ sessionId, answer, artifacts }` shape callers expect.
 */
export async function bridgeAskWithConfiguredEngine(bridgeCtx, params) {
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
