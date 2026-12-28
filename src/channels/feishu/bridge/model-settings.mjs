import { bridgeCardDataSignal, bridgeHasPendingInteraction } from './fast-command.mjs';
import { bridgeSendCard } from './card-transport.mjs';
import { presetCard, modelCard, modeCard, REASONING_DEFAULT_SENTINEL, modeResultCard } from '../feishu-cards.mjs';
import { bridgeSendFailure } from './message-queue.mjs';
import { normalizeEngineMode, FEISHU_ENGINES, engineModeSummary } from '../engine-mode.mjs';
import { loadCodexModelCatalog } from '../codex-engine-runtime.mjs';
import { runModelCommand } from '../../shared/model-command.mjs';
import { bridgeSend } from './outbound.mjs';

/**
 * Fetch the preset catalog and show the preset selection card.
 */
export async function bridgeShowPresetCard(bridgeCtx, key, chatId, { updateMessageId = null } = {}) {
  try {
    const settings = await bridgeCtx.harness.agentPresetSettings({ signal: bridgeCardDataSignal(bridgeCtx) });
    const catalog = settings.agentPresetCatalog;
    // Inject the current preset id so the card can render the selection
    catalog._currentId = settings.agentPreset;
    await bridgeSendCard(bridgeCtx, chatId, presetCard(catalog), { key, updateMessageId });
  } catch (error) {
    await bridgeSendFailure(bridgeCtx, chatId, error, { logLabel: 'preset card', replyTo: updateMessageId });
  }
}

/**
 * Fetch the model catalog and show the model selection card.
 */
export async function bridgeShowModelCard(bridgeCtx, key, chatId, { updateMessageId = null, page = 0 } = {}) {
  try {
    const catalog = await bridgeLoadModelCatalog(bridgeCtx, key);
    await bridgeSendCard(bridgeCtx, chatId, modelCard(catalog, { page }), { key, updateMessageId, modelPage: page });
  } catch (error) {
    await bridgeSendFailure(bridgeCtx, chatId, error, { logLabel: 'model card', replyTo: updateMessageId });
  }
}

export async function bridgeLoadModelCatalog(bridgeCtx, key) {
  const signal = bridgeCardDataSignal(bridgeCtx);
  await bridgeCtx.harness.ensureRunning({ signal });
  const sessionId = bridgeCtx.state?.sessionFor?.(key);
  if (typeof sessionId === 'string' && sessionId) {
    const session = bridgeCtx.harness.workspaceSession(sessionId, key);
    if (session?.models) {
      return session.models({ signal });
    }
  }
  return bridgeCtx.harness.listModels({ signal });
}

export function bridgeSeedModeDraft(bridgeCtx, catalog) {
  const saved = normalizeEngineMode(bridgeCtx.engineMode);
  const currentId = catalog?.current
    ? `${catalog.current.provider}/${catalog.current.model}`
    : null;
  return {
    ...saved,
    deepseekModelId: currentId,
    reasoningEffort: catalog?.current?.reasoningEffort ?? null,
    codexCatalog: catalog?.codexCatalog ?? null,
    codexCatalogHelp: catalog?.codexCatalogHelp ?? null,
  };
}

export async function bridgeShowModeCard(bridgeCtx, key, chatId, {
  updateMessageId = null, replyTo = null, draft = null,
} = {}) {
  try {
    const catalog = await bridgeLoadModelCatalog(bridgeCtx, key);
    const codexCatalog = await loadCodexModelCatalog().catch(() => ({
      models: null,
      help: '未能读取本机 Codex 模型目录。当前只能跟随 CLI 默认模型。',
    }));
    const modeCatalog = {
      ...catalog,
      codexCatalog: codexCatalog.models,
      codexCatalogHelp: codexCatalog.help,
    };
    const modeDraft = draft ?? bridgeSeedModeDraft(bridgeCtx, modeCatalog);
    await bridgeSendCard(bridgeCtx, chatId, modeCard({
      draft: modeDraft,
      catalog: modeCatalog,
      codexCatalog: modeDraft.codexCatalog ?? modeCatalog.codexCatalog,
      codexCatalogHelp: modeDraft.codexCatalogHelp ?? modeCatalog.codexCatalogHelp,
    }), {
      key,
      updateMessageId,
      replyTo,
      modeDraft,
    });
  } catch (error) {
    await bridgeSendFailure(bridgeCtx, chatId, error, {
      logLabel: 'mode card',
      replyTo: updateMessageId ?? replyTo,
    });
  }
}

export async function bridgeHandleModeDraft(bridgeCtx, key, chatId, messageId, route, patch) {
  const catalog = await bridgeLoadModelCatalog(bridgeCtx, key).catch(() => null);
  const base = route?.modeDraft ?? bridgeSeedModeDraft(bridgeCtx, catalog);
  const next = { ...base };
  if (typeof patch.engine === 'string' && patch.engine) {
    next.engine = patch.engine === FEISHU_ENGINES.CURSOR
      ? FEISHU_ENGINES.CURSOR
      : (patch.engine === FEISHU_ENGINES.CODEX
        ? FEISHU_ENGINES.CODEX
        : FEISHU_ENGINES.DEEPSEEK);
    if (next.engine === FEISHU_ENGINES.CURSOR && !next.cursorModel) {
      next.cursorModel = 'auto';
    }
    if (next.engine === FEISHU_ENGINES.CODEX && !next.codexModel) {
      next.codexModel = 'auto';
    }
  }
  if (typeof patch.modelId === 'string' && patch.modelId) {
    if (next.engine === FEISHU_ENGINES.CURSOR) {
      next.cursorModel = patch.modelId;
    } else if (next.engine === FEISHU_ENGINES.CODEX) {
      next.codexModel = patch.modelId;
    } else {
      next.deepseekModelId = patch.modelId;
      next.reasoningEffort = null;
    }
  }
  if (typeof patch.reasoningEffort === 'string' && patch.reasoningEffort) {
    next.reasoningEffort = patch.reasoningEffort;
  }
  await bridgeShowModeCard(bridgeCtx, key, chatId, {
    updateMessageId: messageId,
    draft: next,
  });
}

export async function bridgeConfirmModeCard(bridgeCtx, key, chatId, messageId, route) {
  const catalog = await bridgeLoadModelCatalog(bridgeCtx, key).catch(() => null);
  const draft = route?.modeDraft ?? bridgeSeedModeDraft(bridgeCtx, catalog);
  const engine = draft.engine === FEISHU_ENGINES.CURSOR
    ? FEISHU_ENGINES.CURSOR
    : (draft.engine === FEISHU_ENGINES.CODEX
      ? FEISHU_ENGINES.CODEX
      : FEISHU_ENGINES.DEEPSEEK);
  try {
    if (engine === FEISHU_ENGINES.DEEPSEEK && draft.deepseekModelId) {
      const result = await runModelCommand(
        `/model ${draft.deepseekModelId}`,
        bridgeCtx.harness,
        bridgeCtx.state,
        key,
        {
          signal: bridgeCtx.signal,
          pendingInteraction: bridgeHasPendingInteraction(bridgeCtx, key),
          control: { owner: bridgeCtx.owner, key },
        },
      );
      for (const reply of result?.messages ?? [result?.message]) {
        if (reply) await bridgeSend(bridgeCtx, chatId, reply, { replyTo: messageId });
      }
      if (draft.reasoningEffort
        && draft.reasoningEffort !== REASONING_DEFAULT_SENTINEL) {
        const reasoning = await runModelCommand(
          `/reasoning ${draft.reasoningEffort}`,
          bridgeCtx.harness,
          bridgeCtx.state,
          key,
          {
            signal: bridgeCtx.signal,
            pendingInteraction: bridgeHasPendingInteraction(bridgeCtx, key),
            control: { owner: bridgeCtx.owner, key },
          },
        );
        for (const reply of reasoning?.messages ?? [reasoning?.message]) {
          if (reply) await bridgeSend(bridgeCtx, chatId, reply, { replyTo: messageId });
        }
      } else if (draft.reasoningEffort === REASONING_DEFAULT_SENTINEL) {
        const reasoning = await runModelCommand(
          '/reasoning --default',
          bridgeCtx.harness,
          bridgeCtx.state,
          key,
          {
            signal: bridgeCtx.signal,
            pendingInteraction: bridgeHasPendingInteraction(bridgeCtx, key),
            control: { owner: bridgeCtx.owner, key },
          },
        );
        for (const reply of reasoning?.messages ?? [reasoning?.message]) {
          if (reply) await bridgeSend(bridgeCtx, chatId, reply, { replyTo: messageId });
        }
      }
    }

    const saved = normalizeEngineMode({
      engine,
      cursorModel: draft.cursorModel,
      codexModel: draft.codexModel,
    });
    if (bridgeCtx.onEngineModeSave) {
      bridgeCtx.engineMode = normalizeEngineMode(await bridgeCtx.onEngineModeSave(saved));
    } else {
      bridgeCtx.engineMode = saved;
    }
    // Drop prior Cursor/Codex bindings so the next message creates a fresh session.
    await bridgeCtx.cursorAgents.clearBot(bridgeCtx.botId).catch(() => undefined);
    await bridgeCtx.codexThreads?.clearBot?.(bridgeCtx.botId).catch(() => undefined);

    const summary = engineModeSummary(bridgeCtx.engineMode, {
      deepseekModelId: engine === FEISHU_ENGINES.DEEPSEEK
        ? draft.deepseekModelId
        : null,
      reasoningEffort: engine === FEISHU_ENGINES.DEEPSEEK
        && draft.reasoningEffort
        && draft.reasoningEffort !== REASONING_DEFAULT_SENTINEL
        ? draft.reasoningEffort
        : null,
      codexCatalog: draft.codexCatalog,
    });
    const note = engine === FEISHU_ENGINES.CURSOR
      ? `✅ 已切换到 ${summary}\n下一条消息会在当前 Harness 仓库目录新建 Cursor 会话（需 CURSOR_API_KEY）。也可先发 /new。`
      : engine === FEISHU_ENGINES.CODEX
        ? `✅ 已切换到 ${summary}\n下一条消息会在当前 Harness 仓库目录新建只读 Codex 会话（本机已登录 CLI）。也可先发 /new。`
        : `✅ 已切换到 ${summary}`;
    await bridgeSendCard(bridgeCtx, chatId, modeResultCard(note), {
      key,
      updateMessageId: messageId,
      modeDraft: null,
    });
  } catch (error) {
    await bridgeSendFailure(bridgeCtx, chatId, error, {
      logLabel: 'mode confirm',
      replyTo: messageId,
    });
  }
}

export async function bridgeCloseModeCard(bridgeCtx, chatId, messageId, key) {
  await bridgeSendCard(bridgeCtx, chatId, modeResultCard('已关闭。发送 `/mode` 可重新打开。'), {
    key,
    updateMessageId: messageId,
    modeDraft: null,
  });
}
