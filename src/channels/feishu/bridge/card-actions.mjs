import { bridgeRememberTopicReply } from './topic-binding.mjs';
import { bridgeSend } from './outbound.mjs';
import { t } from '../../shared/i18n.mjs';
import { resultDetailPages } from '../alien-buddy.mjs';
import { bridgeMemoryAction, bridgeUpdateAlienResult } from './result-memory.mjs';
import { bridgeSubmitQuestionAnswer } from './question-reply.mjs';
import { INTERACTION_RESOLVED_TEXT } from './settings.mjs';
import { bridgeIsAnsweredInteraction } from './interactions.mjs';
import { bridgeShowSessions, bridgeShowWorkspaces, bridgeHandleNewSessionMenu, bridgeConversationWorkspace, bridgeBindSession, bridgeSwitchWorkspace } from './navigation.mjs';
import { bridgeShowWatchList, bridgeFreshWatchTargets, bridgeRunWatch, bridgeRunUnwatch } from './watches.mjs';
import { bridgeHasPendingInteraction } from './fast-command.mjs';
import { bridgeStartEngineConversation } from './engine.mjs';
import { bridgeSendMenuCard } from './menu.mjs';
import { bridgeHandleCompact, bridgeHandleClear, bridgeHandleStop, bridgeShowSteerCard, bridgeSendSteer, bridgeShowStatusCard, bridgeShowHelpCard, bridgeHandlePresetDefault, bridgeHandlePresetSelect, bridgeHandleModelSelect, bridgeHandleReasoningSelect } from './controls.mjs';
import { bridgeSendCard } from './card-transport.mjs';
import { customSteerCard, PRESET_FOLLOW_DEFAULT_SENTINEL } from '../feishu-cards.mjs';
import { bridgeShowPresetCard, bridgeShowModelCard, bridgeHandleModeDraft, bridgeConfirmModeCard, bridgeCloseModeCard } from './model-settings.mjs';

export async function bridgeHandleCardAction(bridgeCtx, action, {
  chatId,
  key,
  messageId = null,
  conversationWorkspace,
  sessionWorkspace = null,
  sessionPage = 0,
  sessionLimit = null,
  modelPage = 0,
  selections = [],
  actor = null,
  menuContext = null,
  newSessionActionId = null,
  fromMessageQueue = false,
  resultId = null,
}) {
  // Confirmations triggered by a card interaction stay anchored to the
  // card's message so they land inside the same Feishu topic.
  bridgeRememberTopicReply(bridgeCtx, messageId, key);
  const reply = (text) => bridgeSend(bridgeCtx, chatId, text, { replyTo: messageId });
  if (action.startsWith('result:') && bridgeCtx.alienBuddy) {
    const match = /^result:(details|save|confirm):([A-Za-z0-9_-]+)(?::(\d+))?$/.exec(action);
    if (!match || match[2] !== resultId) return;
    let record;
    try { record = await bridgeCtx.results.get(resultId); }
    catch { await reply(t('这条结果已过期或无法读取。')); return; }
    if (!record || record.key !== key || record.chatId !== chatId
      || !(match[1]==='confirm'?record.draft?.messageId===messageId:record.messages.some((message) => message.messageId === messageId))) return;
    record.detailUrl=bridgeCtx.alienBuddy.detailUrl?.(record.id) ?? null;
    if (match[1] === 'details') {
      record.detailPage = ((record.detailPage ?? 0) + 1) % (resultDetailPages(record).length + 1);
    } else {
      await bridgeMemoryAction(bridgeCtx, record.id,match[1],actor,messageId,null,Number(match[3]));
      return;
    }
    await bridgeCtx.results.put(record);
    try { await bridgeUpdateAlienResult(bridgeCtx, record); }
    catch { await reply(t('结果卡暂时无法更新，请稍后重试。')); }
    return;
  }
  // Legacy approve/reject cards from older builds: ignore silently.
  // Feishu now auto-allows Harness escalations; do not revive the old gate UX.
  if (action.startsWith('approve:') || action.startsWith('reject:')) {
    const sep = action.indexOf(':');
    const approvalId = action.slice(sep + 1);
    const outcome = action.startsWith('approve:') ? 'allowed-once' : 'rejected';
    await bridgeCtx.approvals.submitByApprovalId(approvalId, outcome, { actor }).catch(() => undefined);
    return;
  }
  // Question option buttons: answer:<interactionId>:<index>:<optionLabel>
  if (action.startsWith('answer:')) {
    const rest = action.slice('answer:'.length);
    const firstSep = rest.indexOf(':');
    if (firstSep !== -1) {
      const interactionId = rest.slice(0, firstSep);
      const afterId = rest.slice(firstSep + 1);
      const indexSep = afterId.indexOf(':');
      const indexText = indexSep === -1 ? afterId : afterId.slice(0, indexSep);
      const optionLabel = indexSep === -1 ? '' : afterId.slice(indexSep + 1);
      const qKey = bridgeCtx.interactionKeys.get(interactionId);
      const pending = qKey ? bridgeCtx.pendingInteractions.get(qKey) : null;
      // Only the actor who started the interaction may answer it, and the
      // card must still target the current question (a stale card from an
      // earlier question in a multi-question interaction must not submit).
      if (pending && pending.kind === 'question' && !pending.submitting
        && pending.actor === actor
        && Number(indexText) === pending.index) {
        await bridgeSubmitQuestionAnswer(bridgeCtx, pending, optionLabel, { chatId, questionMessageId: messageId });
      } else {
        // issue #162：pending 已清除时区分「已答过」与「其他客户端处理」，
        // 避免对同一张提问卡的重复点击弹出误导提示。
        const staleNotice = pending
          ? INTERACTION_RESOLVED_TEXT()
          : bridgeIsAnsweredInteraction(bridgeCtx, interactionId)
            ? t('这个问题已经回答过了。')
            : INTERACTION_RESOLVED_TEXT();
        await reply(staleNotice).catch(() => undefined);
      }
    }
    return;
  }
  // issue #162：自定义答案入口——与 answer: 同构校验；通过后引导用户直接
  // 发送文字消息（canClaimInteractionReply 语义：同 actor 的文本即答案）。
  if (action.startsWith('answerCustom:')) {
    const rest = action.slice('answerCustom:'.length);
    const sep = rest.indexOf(':');
    if (sep !== -1) {
      const interactionId = rest.slice(0, sep);
      const indexText = rest.slice(sep + 1);
      const qKey = bridgeCtx.interactionKeys.get(interactionId);
      const pending = qKey ? bridgeCtx.pendingInteractions.get(qKey) : null;
      if (pending && pending.kind === 'question' && !pending.submitting
        && pending.actor === actor && Number(indexText) === pending.index) {
        await reply(t('想自定义答案？直接发送文字消息即可，将作为本题答案提交。')).catch(() => undefined);
      } else if (!pending && bridgeIsAnsweredInteraction(bridgeCtx, interactionId)) {
        await reply(t('这个问题已经回答过了。')).catch(() => undefined);
      } else {
        await reply(INTERACTION_RESOLVED_TEXT()).catch(() => undefined);
      }
    }
    return;
  }
  if (action === 'sessions' || /^sessions:\d+$/.test(action)) {
    const page = action === 'sessions' ? 0 : Number(action.slice('sessions:'.length));
    await bridgeShowSessions(bridgeCtx,
      { chatId, key, replyTo: messageId },
      sessionWorkspace,
      page,
      { updateMessageId: messageId, limit: sessionLimit },
    );
    return;
  }
  if (action === 'workspaces') {
    await bridgeShowWorkspaces(bridgeCtx, { chatId, key, replyTo: messageId }, { updateMessageId: messageId });
    return;
  }
  if (action === 'watchlist') {
    await bridgeShowWatchList(bridgeCtx, key, chatId, { updateMessageId: messageId, replyTo: messageId });
    return;
  }
  // 多选关注下拉：action=watch_add / watch_remove，选中项在 selections 数组
  if (action === 'watch_add' || action === 'watch_remove') {
    if (selections.length === 0) {
      await reply(t('请先选择至少一个会话。'));
      return;
    }
    let changed = 0;
    let failed = 0;
    if (action === 'watch_add') {
      let freshTargets = new Map();
      try {
        freshTargets = await bridgeFreshWatchTargets(bridgeCtx, sessionWorkspace);
      } catch (error) {
        bridgeCtx.logger.warn?.('[dsh-feishu] batch watch validation failed:', error.message);
      }
      for (const sessionId of selections) {
        const validatedTarget = freshTargets.get(sessionId);
        if (!validatedTarget) {
          failed += 1;
          continue;
        }
        const result = await bridgeRunWatch(bridgeCtx, key, chatId, sessionId, {
          notify: false,
          validatedTarget,
          replyTo: messageId,
        });
        if (result.changed) changed += 1;
        else if (!result.ok) failed += 1;
      }
    } else {
      for (const sessionId of selections) {
        const result = await bridgeRunUnwatch(bridgeCtx, key, chatId, sessionId, { notify: false });
        if (result.changed) changed += 1;
        else if (!result.ok) failed += 1;
      }
    }
    const summary = changed > 0 && failed > 0
      ? action === 'watch_add'
        ? t('已批量关注 {count} 个会话，另有 {failed} 个未成功。', { count: changed, failed })
        : t('已取消关注 {count} 个会话，另有 {failed} 个未成功。', { count: changed, failed })
      : changed > 0
        ? action === 'watch_add'
          ? t('已批量关注 {count} 个会话。', { count: changed })
          : t('已取消关注 {count} 个会话。', { count: changed })
        : failed > 0
          ? t('所选会话均未处理成功，请稍后重试。')
          : action === 'watch_add'
            ? t('所选会话已在关注列表中。')
            : t('所选会话已不在关注列表中。');
    try {
      await bridgeShowWatchList(bridgeCtx, key, chatId, { updateMessageId: messageId, replyTo: messageId });
    } catch (error) {
      bridgeCtx.logger.warn?.('[dsh-feishu] watch list refresh failed:', error.message);
    }
    await reply(summary).catch((error) => {
      bridgeCtx.logger.warn?.('[dsh-feishu] watch batch summary failed:', error.message);
    });
    return;
  }
  if (action === 'new') {
    if (menuContext || newSessionActionId) {
      await bridgeHandleNewSessionMenu(bridgeCtx, { key, chatId, messageId, menuContext, newSessionActionId });
      return;
    }
    // A queued menu pick runs after earlier messages; its own unfinished
    // queue (including later messages) must not prevent the reset.
    if ((!fromMessageQueue && bridgeCtx.queues.has(key)) || bridgeHasPendingInteraction(bridgeCtx, key)) {
      await reply(t('当前任务仍在运行，请先停止任务或等待任务完成后再开启新会话。'));
      return;
    }
    await reply(await bridgeStartEngineConversation(bridgeCtx, key));
    await bridgeSendMenuCard(bridgeCtx, key, chatId, { updateMessageId: messageId, replyTo: messageId });
    return;
  }
  if (action === 'use:current') {
    const sessionId = bridgeCtx.state.sessionFor(key);
    if (typeof sessionId !== 'string' || !sessionId) {
      await reply(t('当前没有绑定的会话，请先从会话列表选择。'));
      return;
    }
    await reply(t('已就绪，直接发消息即可继续当前会话。'));
    return;
  }
  if (action === 'archive_toggle' || action === 'archive:on' || action === 'archive:off') {
    const next = action === 'archive:on' ? true : action === 'archive:off' ? false : !(bridgeCtx.state?.includesArchivedSessions?.() ?? false);
    await bridgeCtx.state?.setIncludeArchivedSessions?.(next);
    await reply(
      next ? t('已开启：会话列表包含归档会话。') : t('已关闭：会话列表隐藏归档会话。'),
    );
    await bridgeSendMenuCard(bridgeCtx, key, chatId, { updateMessageId: messageId, replyTo: messageId });
    return;
  }
  if (action === 'repair') {
    await reply(t('修复需在私聊中验证接入者身份，请直接发送 /repair 开始。'));
    return;
  }
  if (action === 'compact') {
    await bridgeHandleCompact(bridgeCtx, key, chatId, messageId);
    return;
  }
  if (action === 'clear') {
    await bridgeHandleClear(bridgeCtx, key, chatId, messageId);
    return;
  }
  if (action === 'stop') {
    await bridgeHandleStop(bridgeCtx, key, chatId, messageId);
    return;
  }
  if (action === 'steer') {
    await bridgeShowSteerCard(bridgeCtx, key, chatId, { updateMessageId: messageId });
    return;
  }
  // 主菜单「补充指令」下拉：option = steer:<指令> / steer:custom
  if (action.startsWith('steer:')) {
    const raw = action.slice('steer:'.length);
    if (raw === 'custom') {
      await bridgeSendCard(bridgeCtx, chatId, customSteerCard(), { key, updateMessageId: messageId, replyTo: messageId });
      return;
    }
    await bridgeSendSteer(bridgeCtx, { key, chatId, messageId, actor }, raw);
    return;
  }
  if (action === 'presets') {
    await bridgeShowPresetCard(bridgeCtx, key, chatId, { updateMessageId: messageId });
    return;
  }
  if (action === 'models' || /^models:\d+$/.test(action)) {
    const page = action === 'models' ? 0 : Number(action.slice('models:'.length));
    await bridgeShowModelCard(bridgeCtx, key, chatId, { updateMessageId: messageId, page: Math.max(0, page) });
    return;
  }
  if (action === 'status') {
    await bridgeShowStatusCard(bridgeCtx, key, chatId, { updateMessageId: messageId });
    return;
  }
  if (action === 'help') {
    await bridgeShowHelpCard(bridgeCtx, key, chatId, { updateMessageId: messageId });
    return;
  }
  if (action === 'back_to_menu') {
    await bridgeSendMenuCard(bridgeCtx, key, chatId, { updateMessageId: messageId, replyTo: messageId });
    return;
  }
  if (action === 'preset_default') {
    await bridgeHandlePresetDefault(bridgeCtx, key, chatId, { updateMessageId: messageId });
    return;
  }
  if (action.startsWith('preset:select:')) {
    const presetId = action.slice('preset:select:'.length);
    // 哨兵值 = 用户在预设下拉里选了「跟随默认」
    if (presetId === PRESET_FOLLOW_DEFAULT_SENTINEL) {
      await bridgeHandlePresetDefault(bridgeCtx, key, chatId, { updateMessageId: messageId });
      return;
    }
    await bridgeHandlePresetSelect(bridgeCtx, key, chatId, presetId, { updateMessageId: messageId });
    return;
  }
  if (action.startsWith('model:select:')) {
    const modelId = action.slice('model:select:'.length);
    await bridgeHandleModelSelect(bridgeCtx, key, chatId, modelId, { updateMessageId: messageId, page: modelPage });
    return;
  }
  if (action.startsWith('reasoning:select:')) {
    const effort = action.slice('reasoning:select:'.length);
    await bridgeHandleReasoningSelect(bridgeCtx, key, chatId, effort, { updateMessageId: messageId, page: modelPage });
    return;
  }
  if (action.startsWith('mode:engine:')) {
    await bridgeHandleModeDraft(bridgeCtx, key, chatId, messageId, route, {
      engine: action.slice('mode:engine:'.length),
    });
    return;
  }
  if (action.startsWith('mode:model:')) {
    await bridgeHandleModeDraft(bridgeCtx, key, chatId, messageId, route, {
      modelId: action.slice('mode:model:'.length),
    });
    return;
  }
  if (action.startsWith('mode:reasoning:')) {
    await bridgeHandleModeDraft(bridgeCtx, key, chatId, messageId, route, {
      reasoningEffort: action.slice('mode:reasoning:'.length),
    });
    return;
  }
  if (action === 'mode:confirm') {
    await bridgeConfirmModeCard(bridgeCtx, key, chatId, messageId, route);
    return;
  }
  if (action === 'mode:close') {
    await bridgeCloseModeCard(bridgeCtx, chatId, messageId, key);
    return;
  }
  if (action.startsWith('use:')) {
    if (conversationWorkspace !== undefined && conversationWorkspace !== bridgeConversationWorkspace(bridgeCtx, key)) {
      await reply(t('这个菜单已过期，请回复 /m 重新打开。'));
      return;
    }
    await bridgeBindSession(bridgeCtx, key, chatId, action.slice('use:'.length), { updateMessageId: messageId, replyTo: messageId });
    return;
  }
  if (action.startsWith('workspace:')) {
    await bridgeSwitchWorkspace(bridgeCtx, key, chatId, action.slice('workspace:'.length), { updateMessageId: messageId, replyTo: messageId });
    return;
  }
  if (action.startsWith('unwatch:')) {
    const result = await bridgeRunUnwatch(bridgeCtx, key, chatId, action.slice('unwatch:'.length), { replyTo: messageId });
    if (result.ok && messageId) {
      await bridgeShowSessions(bridgeCtx,
        { chatId, key, replyTo: messageId },
        sessionWorkspace,
        sessionPage,
        { updateMessageId: messageId, limit: sessionLimit },
      );
    }
    return;
  }
  if (action.startsWith('watch:')) {
    const sessionId = action.slice('watch:'.length);
    const result = await bridgeRunWatch(bridgeCtx, key, chatId, sessionId, {
      workspaceHint: sessionWorkspace,
      replyTo: messageId,
    });
    if (result.ok && messageId) {
      await bridgeShowSessions(bridgeCtx,
        { chatId, key, replyTo: messageId },
        sessionWorkspace,
        sessionPage,
        { updateMessageId: messageId, limit: sessionLimit },
      );
    }
  }
}
