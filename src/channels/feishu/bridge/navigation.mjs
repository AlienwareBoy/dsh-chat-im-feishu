import { bridgePatchCardMessage, bridgeSendCard } from './card-transport.mjs';
import { menuCard, MENU_PAGE_SIZE, sessionListCard, workspaceListCard } from '../feishu-cards.mjs';
import { bridgeCardDataSignal, bridgeHasPendingInteraction } from './fast-command.mjs';
import { randomUUID } from 'node:crypto';
import { bridgeSend } from './outbound.mjs';
import { t } from '../../shared/i18n.mjs';
import { bridgeStartEngineConversation } from './engine.mjs';
import { safeErrorText } from './format.mjs';
import { MAX_TRACKED_MENUS, MENU_TTL_MS } from './settings.mjs';
import { bridgeHandleRepairCommand } from './repair.mjs';
import { bridgeHandleCardAction } from './card-actions.mjs';
import { resolveSessionListWorkspace, boundSessionIdFor, workspacePathSnapshot } from '../../shared/workspace-command.mjs';
import { bridgeSendFailure } from './message-queue.mjs';
import { bridgeSendMenuCard } from './menu.mjs';

export async function bridgeHandleNewSessionMenu(bridgeCtx, { key, chatId, messageId, menuContext, newSessionActionId }) {
  // The generation belongs to this rendered menu, not the whole conversation.
  // Check inside the queue as well as consuming the action before any await:
  // distinct provider events and late callbacks must not clear a later session.
  const action = menuContext?.newSessionAction;
  if (!action || bridgeCtx.cardKeys.get(messageId)?.menuContext !== menuContext
    || action.id !== newSessionActionId
    || !['idle', 'failed'].includes(action.status)) return;

  action.status = 'processing';
  delete action.message;
  await bridgePatchCardMessage(bridgeCtx, chatId, messageId, menuCard(menuContext));

  const finish = async (status, message = null) => {
    if (menuContext.currentSession && !bridgeCtx.state.sessionFor(key)) {
      menuContext.currentSession = null;
      // The old menu may show a session-specific model. After unbinding,
      // refresh the bot default just as opening a fresh menu would.
      try {
        menuContext.modelCatalog = await bridgeCtx.harness.listModels({ signal: bridgeCardDataSignal(bridgeCtx) });
      } catch {
        menuContext.modelCatalog = null;
      }
    }
    menuContext.newSessionAction = {
      id: status === 'failed' ? randomUUID() : action.id,
      status,
      message,
    };
    const patched = await bridgePatchCardMessage(bridgeCtx, chatId, messageId, menuCard(menuContext));
    if (!patched) {
      await bridgeSend(bridgeCtx, chatId, t('新会话操作的卡片状态未能更新，请发送 /m 重新打开菜单。'), { replyTo: messageId })
        .catch((error) => bridgeCtx.logger.warn?.('[dsh-feishu] menu state notice failed:', error?.message));
    }
  };
  // A task can start while Feishu is updating the processing card.
  if (bridgeCtx.queues.has(key) || bridgeHasPendingInteraction(bridgeCtx, key)) {
    const message = t('当前任务仍在运行，请先停止任务或等待任务完成后再开启新会话。');
    await finish('failed', message);
    await bridgeSend(bridgeCtx, chatId, message, { replyTo: messageId });
    return;
  }
  let receipt;
  try {
    receipt = await bridgeStartEngineConversation(bridgeCtx, key);
  } catch (error) {
    // A persistence error can still leave the in-memory binding cleared.
    await finish('failed', safeErrorText(error));
    throw error;
  }
  await finish('success');
  // A receipt delivery failure must not turn a completed reset into a retry.
  await bridgeSend(bridgeCtx, chatId, receipt, { replyTo: messageId })
    .catch((error) => bridgeCtx.logger.warn?.('[dsh-feishu] new session receipt failed:', error?.message));
}

export function bridgeRememberMenu(bridgeCtx, key, menu) {
  if (bridgeCtx.menus.size >= MAX_TRACKED_MENUS) {
    const oldest = bridgeCtx.menus.keys().next().value;
    if (oldest !== undefined) bridgeCtx.menus.delete(oldest);
  }
  bridgeCtx.menus.delete(key);
  bridgeCtx.menus.set(key, { ...menu, expiresAt: Date.now() + MENU_TTL_MS });
}

export function bridgeTakeMenu(bridgeCtx, key) {
  const menu = bridgeCtx.menus.get(key);
  if (!menu) return null;
  if (menu.expiresAt < Date.now()) {
    bridgeCtx.menus.delete(key);
    return null;
  }
  return menu;
}

export async function bridgeHandleMenuPick(bridgeCtx, menu, number, { chatId, key, event }) {
  const replyTo = event?.message?.message_id ?? null;
  const reply = (text) => bridgeSend(bridgeCtx, chatId, text, { replyTo });
  if (menu.kind === 'menu') {
    // Number fallback for the total menu:
    // 1=工作区列表 2=新会话 3=会话列表 4=状态 5=修复 6=帮助
    const actions = ['workspaces', 'new', 'sessions', 'status', 'repair', 'help'];
    const action = actions[number - 1];
    if (!action) {
      await reply(t('菜单没有这个编号，回复 /m 重新打开。'));
      return;
    }
    if (action === 'repair') {
      await bridgeHandleRepairCommand(bridgeCtx, event, '/repair');
      return;
    }
    await bridgeHandleCardAction(bridgeCtx, action, {
      chatId, key, messageId: replyTo, fromMessageQueue: action === 'new',
    });
    return;
  }
  if (menu.kind === 'sessions') {
    const session = menu.sessions[number - 1];
    if (!session?.sessionId) {
      await reply(t('本页只有 {count} 个会话，回复 /sessionlist 重新查看。', { count: menu.sessions.length }));
      return;
    }
    // The number label sits on the session (bind) button of the row.
    await bridgeHandleCardAction(bridgeCtx, `use:${session.sessionId}`, {
      chatId, key, messageId: replyTo, conversationWorkspace: menu.conversationWorkspace,
    });
    return;
  }
  if (menu.kind === 'workspaces') {
    const workspace = menu.paths[number - 1];
    if (!workspace) {
      await reply(t('只有 {count} 个工作区，回复 /workspacelist 重新查看。', { count: menu.paths.length }));
      return;
    }
    await bridgeHandleCardAction(bridgeCtx, `workspace:${workspace}`, { chatId, key, messageId: replyTo });
    return;
  }
  if (menu.kind === 'watches') {
    const entry = menu.entries[number - 1];
    if (!entry?.sessionId) {
      await reply(t('关注列表只有 {count} 个会话。', { count: menu.entries.length }));
      return;
    }
    await bridgeHandleCardAction(bridgeCtx, `unwatch:${entry.sessionId}`, { chatId, key, messageId: replyTo });
  }
}

/** The sessions visible under the bot's archived policy. */
export function bridgeVisibleSessions(bridgeCtx, sessions) {
  if (bridgeCtx.state?.includesArchivedSessions?.() === false) {
    return sessions.filter((session) => session.archived !== true);
  }
  return sessions;
}

export function bridgeConversationWorkspace(bridgeCtx, key) {
  return typeof bridgeCtx.harness.currentConversationWorkspace === 'function'
    ? bridgeCtx.harness.currentConversationWorkspace(key)
    : bridgeCtx.harness.currentWorkspace?.();
}

export async function bridgeShowSessions(bridgeCtx,
  { chatId, key, replyTo = null },
  selector,
  page = 0,
  { updateMessageId = null, limit = null } = {},
) {
  try {
    const conversationWorkspace = bridgeConversationWorkspace(bridgeCtx, key);
    const signal = bridgeCardDataSignal(bridgeCtx);
    const resolved = await resolveSessionListWorkspace(selector ?? '', bridgeCtx.harness, {
      signal, conversationKey: key,
    });
    if (resolved.error) {
      await bridgeSend(bridgeCtx, chatId, resolved.error, { replyTo });
      return;
    }
    const listed = await bridgeCtx.harness.listWorkspaceSessions(resolved.workspace, { signal });
    if (conversationWorkspace !== undefined && conversationWorkspace !== bridgeConversationWorkspace(bridgeCtx, key)) {
      await bridgeSend(bridgeCtx, chatId, t('这个菜单已过期，请回复 /m 重新打开。'), { replyTo });
      return;
    }
    const visibleSessions = bridgeVisibleSessions(bridgeCtx, Array.isArray(listed?.sessions) ? listed.sessions : []);
    const sessionLimit = Number.isSafeInteger(limit) && limit > 0 ? limit : null;
    const sessions = sessionLimit === null
      ? visibleSessions
      : visibleSessions.slice(0, sessionLimit);
    const workspace = listed?.workspace ?? resolved.workspace;
    if (sessions.length === 0) {
      await bridgeSend(bridgeCtx, chatId, t('工作区：{workspace}\n该工作区暂无会话。', { workspace }), { replyTo });
      return;
    }
    const pageCount = Math.ceil(sessions.length / MENU_PAGE_SIZE);
    const safePage = Number.isSafeInteger(page) && page > 0 ? Math.min(page, pageCount - 1) : 0;
    const watchedSet = new Set(
      (bridgeCtx.state.watchEntries?.(key) ?? []).map((entry) => entry.sessionId),
    );
    const pageSlice = sessions.slice(safePage * MENU_PAGE_SIZE, (safePage + 1) * MENU_PAGE_SIZE);
    bridgeRememberMenu(bridgeCtx, key, {
      kind: 'sessions',
      conversationWorkspace,
      sessions: pageSlice.map((session) => ({ ...session, watched: watchedSet.has(session.sessionId) })),
    });
    await bridgeSendCard(bridgeCtx,
      chatId,
      sessionListCard(workspace, sessions, safePage, sessions.length, watchedSet, boundSessionIdFor(bridgeCtx.state, key)),
      {
        key,
        updateMessageId,
        replyTo,
        // The effective conversation workspace is separate from an explicit
        // list selector, which may intentionally point at another workspace.
        conversationWorkspace,
        // Keep the canonical selector result for later page callbacks. The
        // list response's workspace is display data and is not authoritative.
        sessionWorkspace: resolved.workspace,
        sessionPage: safePage,
        sessionLimit,
      },
    );
  } catch (error) {
    await bridgeSendFailure(bridgeCtx, chatId, error, { logLabel: 'session list', replyTo });
  }
}

export async function bridgeShowWorkspaces(bridgeCtx, { chatId, key, replyTo = null }, { updateMessageId = null, includeConversationDirectories = false } = {}) {
  try {
    const { current, paths, titles } = await workspacePathSnapshot(
      bridgeCtx.harness,
      { signal: bridgeCardDataSignal(bridgeCtx), includeTitles: true, includeConversationDirectories },
    );
    bridgeRememberMenu(bridgeCtx, key, { kind: 'workspaces', paths });
    await bridgeSendCard(bridgeCtx,
      chatId,
      workspaceListCard(paths, current, titles),
      { key, updateMessageId, replyTo },
    );
  } catch (error) {
    await bridgeSendFailure(bridgeCtx, chatId, error, { logLabel: 'workspace list', replyTo });
  }
}

export async function bridgeBindSession(bridgeCtx, key, chatId, sessionId, { updateMessageId = null, replyTo = null } = {}) {
  try {
    const bound = await bridgeCtx.harness.bindWorkspaceSession(key, sessionId);
    const title = String(bound?.title ?? '').replace(/\s+/gu, ' ').trim() || t('暂无标题');
    await bridgeSend(bridgeCtx, chatId, [
      t('已绑定会话「{title}」\nID：{id}', { title, id: bound?.sessionId ?? sessionId }),
      t('发送 /history 查看最近对话。'),
    ].join('\n'), { replyTo });
    await bridgeSendMenuCard(bridgeCtx, key, chatId, { updateMessageId, replyTo });
  } catch (error) {
    await bridgeSendFailure(bridgeCtx, chatId, error, {
      logLabel: 'session binding',
      replyTo,
      userMessage: t('绑定失败：{message}', { message: safeErrorText(error) }),
    });
  }
}

export async function bridgeSwitchWorkspace(bridgeCtx, key, chatId, workspace, { updateMessageId = null, replyTo = null } = {}) {
  try {
    const current = await bridgeCtx.harness.switchWorkspace(workspace);
    await bridgeSend(bridgeCtx, chatId, t('工作区已切换为：{workspace}', { workspace: current }), { replyTo });
    await bridgeSendMenuCard(bridgeCtx, key, chatId, { updateMessageId, replyTo });
  } catch (error) {
    await bridgeSendFailure(bridgeCtx, chatId, error, {
      logLabel: 'workspace switch',
      replyTo,
      userMessage: t('切换失败：{message}', { message: safeErrorText(error) }),
    });
  }
}
