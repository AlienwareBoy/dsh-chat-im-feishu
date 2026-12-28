import { t } from '../../shared/i18n.mjs';
import { bridgeSend } from './outbound.mjs';
import { bridgeSendFailure } from './message-queue.mjs';
import { bridgeCardDataSignal, bridgeHasPendingInteraction } from './fast-command.mjs';
import { bridgeSendCard } from './card-transport.mjs';
import { statusCard, helpCard, steerCard, REASONING_DEFAULT_SENTINEL } from '../feishu-cards.mjs';
import { WORKSPACE_HELP_LINES } from './command-format.mjs';
import { runCompactCommand } from '../../shared/compact-command.mjs';
import { runClearCommand } from '../../shared/clear-command.mjs';
import { runControlCommand } from '../../shared/control-command.mjs';
import { bridgeMarkStepStopRequested } from './step-render.mjs';
import { bridgeCancelPendingInteraction } from './interactions.mjs';
import { bridgeRememberMenu } from './navigation.mjs';
import { captureContextEnhancementSource } from '../../shared/context-enhancement.mjs';
import { runPresetCommand } from '../../shared/preset-command.mjs';
import { bridgeSendMenuCard } from './menu.mjs';
import { runModelCommand } from '../../shared/model-command.mjs';
import { bridgeShowModelCard } from './model-settings.mjs';
import { abortCodexRun, isCodexEngine } from '../codex-engine-runtime.mjs';

/**
 * Gather system status and show the status card.
 */
export async function bridgeShowStatusText(bridgeCtx, key, chatId, replyTo = null) {
  try {
    await bridgeCtx.harness.ensureRunning({ signal: bridgeCtx.signal });
    const lines = [t('连接正常')];
    const ws = typeof bridgeCtx.harness.currentWorkspace === 'function'
      ? bridgeCtx.harness.currentWorkspace()
      : null;
    if (ws) lines.push(t('工作区：{workspace}', { workspace: ws }));
    const settings = typeof bridgeCtx.harness.agentPresetSettings === 'function'
      ? await bridgeCtx.harness.agentPresetSettings({ signal: bridgeCtx.signal }).catch(() => null)
      : null;
    if (settings) {
      const item = settings.agentPresetCatalog?.items?.find((i) => i.id === settings.agentPreset);
      lines.push(t('预设：{preset}', {
        preset: item
          ? `${item.label}（${item.id}）`
          : (settings.agentPreset || t('跟随默认')),
      }));
    }
    lines.push((bridgeCtx.state?.longTaskUrgentEnabled?.() ?? true)
      ? t('长任务加急：开启（超过 3 分钟的任务完成后加急提醒）')
      : t('长任务加急：关闭'));
    await bridgeSend(bridgeCtx, chatId, lines.join('\n'), { replyTo });
  } catch (error) {
    await bridgeSendFailure(bridgeCtx, chatId, error, { logLabel: 'status text', replyTo });
  }
}

export async function bridgeShowStatusCard(bridgeCtx, key, chatId, { updateMessageId = null } = {}) {
  try {
    const signal = bridgeCardDataSignal(bridgeCtx);
    await bridgeCtx.harness.ensureRunning({ signal });
    const info = { connected: true, workspace: null, preset: null, model: null, sessionCount: 0 };

    // Current workspace
    try {
      const ws = typeof bridgeCtx.harness.currentWorkspace === 'function'
        ? bridgeCtx.harness.currentWorkspace()
        : null;
      info.workspace = ws || t('未知');
    } catch { /* ignore */ }

    // Preset
    try {
      const settings = await bridgeCtx.harness.agentPresetSettings({ signal });
      const item = settings.agentPresetCatalog.items.find((i) => i.id === settings.agentPreset);
      info.preset = item
        ? `${item.label}（${item.id}）`
        : (settings.agentPreset || t('跟随默认'));
    } catch { /* ignore */ }

    // Model (from bound session or harness)
    try {
      const sessionId = bridgeCtx.state?.sessionFor?.(key);
      if (typeof sessionId === 'string' && sessionId) {
        const session = bridgeCtx.harness.workspaceSession(sessionId, key);
        if (session?.models) {
          const cat = await session.models({ signal });
          if (cat.current) info.model = `${cat.current.provider}/${cat.current.model}`;
        }
      }
    } catch { /* ignore */ }

    // Session count
    try {
      const ws = typeof bridgeCtx.harness.currentWorkspace === 'function'
        ? bridgeCtx.harness.currentWorkspace()
        : null;
      if (ws) {
        const listed = await bridgeCtx.harness.listWorkspaceSessions(ws, { signal });
        if (Array.isArray(listed?.sessions)) info.sessionCount = listed.sessions.length;
      }
    } catch { /* ignore */ }

    await bridgeSendCard(bridgeCtx, chatId, statusCard(info), { key, updateMessageId });
  } catch (error) {
    await bridgeSendFailure(bridgeCtx, chatId, error, { logLabel: 'status card', replyTo: updateMessageId });
  }
}

/**
 * Show the help card with all command descriptions.
 */
export async function bridgeShowHelpCard(bridgeCtx, key, chatId, { updateMessageId = null } = {}) {
  await bridgeSendCard(bridgeCtx,
    chatId,
    helpCard(WORKSPACE_HELP_LINES.map((line) => t(line))),
    { key, updateMessageId },
  );
}

/**
 * Run the /compact command and show the result.
 */
export async function bridgeHandleCompact(bridgeCtx, key, chatId, replyTo = null) {
  try {
    const result = await runCompactCommand(
      '/compact', bridgeCtx.harness, bridgeCtx.state, key, { signal: bridgeCtx.signal },
    );
    await bridgeSend(bridgeCtx, chatId, result?.message || t('上下文压缩失败。'), { replyTo });
  } catch (error) {
    await bridgeSendFailure(bridgeCtx, chatId, error, { logLabel: 'compact', replyTo });
  }
}

/** Run /clear while retaining the current Session binding. */
export async function bridgeHandleClear(bridgeCtx, key, chatId, replyTo = null) {
  try {
    const result = await runClearCommand(
      '/clear', bridgeCtx.harness, bridgeCtx.state, key, {
        signal: bridgeCtx.signal,
        pendingInteraction: bridgeHasPendingInteraction(bridgeCtx, key),
        busy: bridgeCtx.queues.has(key),
      },
    );
    await bridgeSend(bridgeCtx, chatId, result?.message || t('清空当前会话上下文失败，当前会话未修改，请稍后重试。'), { replyTo });
  } catch (error) {
    await bridgeSendFailure(bridgeCtx, chatId, error, { logLabel: 'clear', replyTo });
  }
}

/**
 * Stop the running task in the bound session (mirrors `/stop`).
 */
export async function bridgeHandleStop(bridgeCtx, key, chatId, replyTo = null) {
  try {
    if (isCodexEngine(bridgeCtx.engineMode)) {
      const stopped = abortCodexRun(bridgeCtx, key);
      if (stopped) {
        bridgeMarkStepStopRequested(bridgeCtx, key);
        await Promise.allSettled([
          bridgeCancelPendingInteraction(bridgeCtx, key),
          bridgeCtx.approvals.closeRoute(key),
        ]);
      }
      await bridgeSend(
        bridgeCtx,
        chatId,
        stopped ? t('已请求停止当前任务。') : t('当前聊天没有正在运行的任务。'),
        { replyTo },
      );
      return;
    }
    let result = await runControlCommand(
      '/stop', bridgeCtx.harness, bridgeCtx.state, key, {
        signal: bridgeCtx.signal,
        control: { owner: bridgeCtx.owner, key },
      },
    );
    if (result?.stopped) {
      bridgeMarkStepStopRequested(bridgeCtx, key);
      await Promise.allSettled([
        bridgeCancelPendingInteraction(bridgeCtx, key),
        bridgeCtx.approvals.closeRoute(key),
      ]);
    }
    await bridgeSend(bridgeCtx, chatId, result?.message || t('/stop 执行完成。'), { replyTo });
  } catch (error) {
    await bridgeSendFailure(bridgeCtx, chatId, error, { logLabel: 'stop', replyTo });
  }
}

/**
 * Show the steer card (quick-select dropdown + free-text input).
 */
export async function bridgeShowSteerCard(bridgeCtx, key, chatId, { updateMessageId = null } = {}) {
  const hasSession = Boolean(bridgeCtx.state.sessionFor?.(key));
  bridgeRememberMenu(bridgeCtx, key, { kind: 'steer' });
  await bridgeSendCard(bridgeCtx, chatId, steerCard({ hasSession }), { key, updateMessageId });
}

/**
 * Send a steer instruction to the bound session (mirrors `/steer <text>`).
 */
export async function bridgeSendSteer(bridgeCtx, entry, text) {
  const { key, chatId } = entry;
  // Card routes carry the conversation key, not the raw event, so the topic
  // id is recovered from the key the channel itself minted.
  const threadId = typeof key === 'string'
    ? /(?:^|:)thread:(.+)$/u.exec(key)?.[1]
    : undefined;
  const result = await runControlCommand(
    `/steer ${text}`, bridgeCtx.harness, bridgeCtx.state, key, {
      signal: bridgeCtx.signal,
      pendingInteraction: bridgeHasPendingInteraction(bridgeCtx, key),
      control: { owner: bridgeCtx.owner, key },
      enhancement: captureContextEnhancementSource(
        bridgeCtx.contextEnhancement,
        typeof key === 'string' && key.startsWith('p2p:') ? 'direct' : 'group',
        () => ({
          channel: 'feishu',
          senderId: entry.actor ?? entry.operatorOpenId,
          chatId,
          threadId,
        }),
      ),
    },
  );
  await bridgeSend(bridgeCtx, chatId, result?.message || t('已提交补充指令。'), { replyTo: entry.messageId ?? null });
}

/**
 * Reset the preset to follow the Host default.
 */
export async function bridgeHandlePresetDefault(bridgeCtx, key, chatId, { updateMessageId = null, replyTo = null } = {}) {
  try {
    const result = await runPresetCommand(
      '/preset --default', bridgeCtx.harness, bridgeCtx.state, key, { signal: bridgeCtx.signal },
    );
    for (const reply of result?.messages ?? [result?.message]) {
      if (reply) await bridgeSend(bridgeCtx, chatId, reply, { replyTo });
    }
  } catch (error) {
    await bridgeSendFailure(bridgeCtx, chatId, error, { logLabel: 'preset reset', replyTo: updateMessageId });
    return;
  }
  try {
    await bridgeSendMenuCard(bridgeCtx, key, chatId, { updateMessageId, replyTo });
  } catch (error) {
    bridgeCtx.logger.warn?.('[dsh-feishu] menu refresh failed after preset reset:', error.message);
  }
}

/**
 * Handle preset selection from the preset dropdown.
 */
export async function bridgeHandlePresetSelect(bridgeCtx, key, chatId, presetId, { updateMessageId = null, replyTo = null } = {}) {
  try {
    const selector = /^\d+$/u.test(presetId) ? `id:${presetId}` : presetId;
    const result = await runPresetCommand(
      `/preset ${selector}`, bridgeCtx.harness, bridgeCtx.state, key, { signal: bridgeCtx.signal },
    );
    for (const reply of result?.messages ?? [result?.message]) {
      if (reply) await bridgeSend(bridgeCtx, chatId, reply, { replyTo });
    }
  } catch (error) {
    await bridgeSendFailure(bridgeCtx, chatId, error, { logLabel: 'preset selection', replyTo: updateMessageId });
    return;
  }
  try {
    await bridgeSendMenuCard(bridgeCtx, key, chatId, { updateMessageId, replyTo });
  } catch (error) {
    bridgeCtx.logger.warn?.('[dsh-feishu] menu refresh failed after preset select:', error.message);
  }
}

/**
 * Handle model selection from the model dropdown.
 *
 * Reuses `runModelCommand` (the same path as the `/model <id>` text
 * command) so model IDs containing `/` (e.g.
 * `openrouter/anthropic/claude-sonnet-4`) keep working, and all the
 * catalog validation, busy checks, pending-interaction checks and the
 * session binding lock stay in one place.
 */
export async function bridgeHandleReasoningSelect(bridgeCtx, key, chatId, effort, { updateMessageId = null, replyTo = null, page = 0 } = {}) {
  try {
    const command = effort === REASONING_DEFAULT_SENTINEL ? '/reasoning --default' : `/reasoning ${effort}`;
    const result = await runModelCommand(command, bridgeCtx.harness, bridgeCtx.state, key, {
      signal: bridgeCtx.signal,
      pendingInteraction: bridgeHasPendingInteraction(bridgeCtx, key),
      control: { owner: bridgeCtx.owner, key },
    });
    for (const reply of result?.messages ?? [result?.message]) {
      if (reply) await bridgeSend(bridgeCtx, chatId, reply, { replyTo });
    }
  } catch (error) {
    await bridgeSendFailure(bridgeCtx, chatId, error, { logLabel: 'reasoning selection', replyTo: updateMessageId });
    return;
  }
  try {
    await bridgeShowModelCard(bridgeCtx, key, chatId, { updateMessageId, page });
  } catch (error) {
    bridgeCtx.logger.warn?.('[dsh-feishu] model card refresh failed after reasoning select:', error.message);
  }
}

export async function bridgeHandleModelSelect(bridgeCtx, key, chatId, modelId, { updateMessageId = null, replyTo = null, page = 0 } = {}) {
  try {
    const result = await runModelCommand(
      `/model ${modelId}`, bridgeCtx.harness, bridgeCtx.state, key, {
        signal: bridgeCtx.signal,
        pendingInteraction: bridgeHasPendingInteraction(bridgeCtx, key),
        control: { owner: bridgeCtx.owner, key },
      },
    );
    for (const reply of result?.messages ?? [result?.message]) {
      if (reply) await bridgeSend(bridgeCtx, chatId, reply, { replyTo });
    }
  } catch (error) {
    await bridgeSendFailure(bridgeCtx, chatId, error, { logLabel: 'model selection', replyTo: updateMessageId });
    return;
  }
  try {
    await bridgeShowModelCard(bridgeCtx, key, chatId, { updateMessageId, page });
  } catch (error) {
    bridgeCtx.logger.warn?.('[dsh-feishu] model card refresh failed after model select:', error.message);
  }
}
