import { bridgeConversationWorkspace, bridgeVisibleSessions, bridgeRememberMenu } from './navigation.mjs';
import { nonEmptyString } from './format.mjs';
import { bridgeCardDataSignal } from './fast-command.mjs';
import { workspacePathSnapshot, resolveSessionListWorkspace } from '../../shared/workspace-command.mjs';
import { bridgeSend } from './outbound.mjs';
import { t } from '../../shared/i18n.mjs';
import { randomUUID } from 'node:crypto';
import { bridgeSendCard } from './card-transport.mjs';
import { menuCard } from '../feishu-cards.mjs';

export async function bridgeSendMenuCard(bridgeCtx, key, chatId, { updateMessageId = null, replyTo = null } = {}) {
  const conversationWorkspace = bridgeConversationWorkspace(bridgeCtx, key);
  let currentSessionId = null;
  let directSessionTitle = null;
  try {
    const sessionId = bridgeCtx.state.sessionFor(key);
    if (typeof sessionId === 'string' && sessionId) {
      currentSessionId = sessionId;
      const session = bridgeCtx.harness.workspaceSession?.(sessionId, key);
      directSessionTitle = nonEmptyString(session?.title)
        ?? nonEmptyString(session?.name)
        ?? nonEmptyString(session?.displayName);
    }
  } catch { /* render without a selected session */ }

  const dataSignal = bridgeCardDataSignal(bridgeCtx);
  // Independent sections start together. Each one degrades on its own so a
  // slow preset/model RPC cannot force redundant session-list scans.
  const workspaceTask = workspacePathSnapshot(bridgeCtx.harness, { signal: dataSignal, includeTitles: true })
    .catch(() => {
      const current = typeof bridgeCtx.harness.currentWorkspace === 'function'
        ? bridgeCtx.harness.currentWorkspace()
        : null;
      return { current, paths: current ? [current] : [] };
    });
  const sessionTask = (async () => {
    if (typeof bridgeCtx.harness.listWorkspaceSessions !== 'function') return [];
    try {
      const resolved = await resolveSessionListWorkspace('', bridgeCtx.harness, {
        signal: dataSignal, conversationKey: key,
      });
      if (resolved.error) return [];
      const listed = await bridgeCtx.harness.listWorkspaceSessions(resolved.workspace, { signal: dataSignal });
      return bridgeVisibleSessions(bridgeCtx, Array.isArray(listed?.sessions) ? listed.sessions : []);
    } catch {
      return [];
    }
  })();
  const presetTask = (async () => {
    try {
      const settings = await bridgeCtx.harness.agentPresetSettings({ signal: dataSignal });
      return { ...settings.agentPresetCatalog, _currentId: settings.agentPreset };
    } catch {
      return null;
    }
  })();
  const modelTask = (async () => {
    try {
      if (currentSessionId) {
        const session = bridgeCtx.harness.workspaceSession?.(currentSessionId, key);
        if (typeof session?.models === 'function') {
          return await session.models({ signal: dataSignal });
        }
      }
      return await bridgeCtx.harness.listModels({ signal: dataSignal });
    } catch {
      return null;
    }
  })();

  const [snapshot, listedSessions, presetCatalog, modelCatalog] = await Promise.all([
    workspaceTask,
    sessionTask,
    presetTask,
    modelTask,
  ]);
  if (conversationWorkspace !== undefined && conversationWorkspace !== bridgeConversationWorkspace(bridgeCtx, key)) {
    await bridgeSend(bridgeCtx, chatId, t('这个菜单已过期，请回复 /m 重新打开。'), { replyTo });
    return;
  }
  const workspaces = Array.isArray(snapshot.paths) ? snapshot.paths : [];
  const currentWorkspace = snapshot.current ?? null;
  const currentMatch = listedSessions.find((session) => session.sessionId === currentSessionId);
  const currentSessionTitle = currentSessionId
    ? nonEmptyString(currentMatch?.title)
      ?? nonEmptyString(currentMatch?.name)
      ?? directSessionTitle
      ?? currentSessionId
    : null;
  let sessions = listedSessions
    .map((session) => ({
      id: session.sessionId,
      title: session.title ?? session.name ?? session.sessionId,
    }))
    .slice(0, 20);
  // 确保当前绑定会话始终出现在下拉最前（它可能不在最近列表里），
  // 否则 initial_index 找不到默认展示项，下拉会显示占位文本。
  if (currentSessionId) {
    sessions = sessions.filter((s) => s.id !== currentSessionId);
    sessions.unshift({ id: currentSessionId, title: currentSessionTitle ?? currentSessionId });
    sessions = sessions.slice(0, 20);
  }
  const archiveVisible = bridgeCtx.state?.includesArchivedSessions?.() ?? false;
  bridgeRememberMenu(bridgeCtx, key, { kind: 'menu', chatId });
  const menuContext = {
    workspaces, currentWorkspace, workspaceTitles: snapshot.titles,
    currentSession: currentSessionId ? { id: currentSessionId, title: currentSessionTitle } : null,
    sessions, archiveVisible, presetCatalog, modelCatalog,
    newSessionAction: { id: randomUUID(), status: 'idle' },
  };
  await bridgeSendCard(bridgeCtx,
    chatId,
    menuCard(menuContext),
    { key, updateMessageId, replyTo, conversationWorkspace, menuContext },
  );
}

/**
 * Resolve a human-readable title for a bound session when available.
 * Attempts the workspace-session object first, then falls back to the
 * current workspace's session list. Returns null on any failure.
 */
export async function bridgeResolveSessionTitle(bridgeCtx, key, sessionId) {
  try {
    if (typeof bridgeCtx.harness.workspaceSession === 'function') {
      const session = bridgeCtx.harness.workspaceSession(sessionId, key);
      if (session && typeof session === 'object') {
        const direct = nonEmptyString(session.title)
          ?? nonEmptyString(session.name)
          ?? nonEmptyString(session.displayName);
        if (direct) return direct;
      }
    }
    // Fallback: scan the current workspace session list for this id
    const current = typeof bridgeCtx.harness.currentWorkspace === 'function'
      ? bridgeCtx.harness.currentWorkspace()
      : null;
    if (current && typeof bridgeCtx.harness.listWorkspaceSessions === 'function') {
      const listed = await bridgeCtx.harness.listWorkspaceSessions(current);
      const match = (Array.isArray(listed?.sessions) ? listed.sessions : [])
        .find((s) => s.sessionId === sessionId);
      if (match) {
        const title = nonEmptyString(match.title) ?? nonEmptyString(match.name);
        if (title) return title;
      }
    }
  } catch { /* best-effort */ }
  return null;
}
