import { extractInboundMessage } from '../message-utils.mjs';
import { nonEmptyString } from './format.mjs';
import { hasInboundImages } from '../../shared/image-prompt.mjs';
import { hasInboundFiles } from '../../shared/inbound-file.mjs';
import { hasReplyReference } from '../../shared/semantic/reply-reference.mjs';
import { senderOpenId } from './history.mjs';
import { bridgeMemoryAction } from './result-memory.mjs';
import { evaluateInboundAccess, COMMAND_PERMISSION_DENIED_MESSAGE } from '../../shared/inbound-access.mjs';
import { isSharedLocalCommand } from '../../shared/command-permission.mjs';
import { isFeishuLocalCommand, isBareMentionMenuRequest } from './command-format.mjs';
import { NUMBER_REPLY, REPAIR_COMMAND_PREFIX, MENU_COMMAND, MODE_COMMAND, SESSION_LIST_PREFIX, BARE_WORKSPACE_COMMAND, WORKSPACE_LIST_COMMAND, WATCH_COMMAND, UNWATCH_COMMAND, WATCHLIST_COMMAND, ARCHIVED_COMMAND, URGENT_COMMAND } from './settings.mjs';
import { bridgeLogAccessDenied, bridgeEnqueueMessage } from './message-queue.mjs';
import { bridgeSend } from './outbound.mjs';
import { t } from '../../shared/i18n.mjs';
import { bridgeSendMenuCard } from './menu.mjs';
import { bridgeHandleRepairCommand } from './repair.mjs';
import { isPermissionCommand, runPermissionCommand } from '../../shared/permission-command.mjs';
import { menuHelpText } from '../feishu-cards.mjs';
import { bridgeShowModeCard } from './model-settings.mjs';
import { isNewCommand, newCommandTitle } from '../../shared/new-command.mjs';
import { bridgeHasPendingInteraction } from './fast-command.mjs';
import { bridgeStartEngineConversation } from './engine.mjs';
import { bridgeShowStatusText } from './controls.mjs';
import { isSessionNavCommand, runSessionNavTextCommand } from '../../shared/session-nav-command.mjs';
import { runCompactCommand } from '../../shared/compact-command.mjs';
import { isClearCommand, runClearCommand } from '../../shared/clear-command.mjs';
import { isResetCommand, runResetCommand } from '../../shared/reset-command.mjs';
import { parseSessionListArgument, runWorkspaceCommand } from '../../shared/workspace-command.mjs';
import { bridgeShowSessions, bridgeShowWorkspaces, bridgeTakeMenu, bridgeHandleMenuPick } from './navigation.mjs';
import { bridgeRunWatch, bridgeRunUnwatch, bridgeShowWatchList } from './watches.mjs';
import { bridgeAnswerWithStream } from './stream-turn.mjs';
import { clearLastMessageFailure } from '../../shared/message-failure.mjs';
import { bridgeCancelPendingInteraction } from './interactions.mjs';

export async function bridgeHandle(bridgeCtx, event, key, { alreadyRecorded = false } = {}) {
  bridgeCtx.signal?.throwIfAborted();
  const messageId = event.message.message_id;
  if (!alreadyRecorded) {
    if (bridgeCtx.state.hasSeen(messageId)) return;
    await bridgeCtx.state.markSeen(messageId);
    bridgeCtx.status.lastMessageAt = new Date().toISOString();
    bridgeCtx.status.messagesReceived += 1;
  }

  const message = extractInboundMessage(event, bridgeCtx.client);
  let text = message.content;
  let voiceTurnReplyTo = null;
  // 入站卡片(interactive)在事件里只带卡片标题,正文要靠 raw_card_content
  // 再读一次——与引用卡片走同一条路径(feishuReplyReference)。把读到的正文
  // 并回 message.content 后,后续命令识别、访问判定与 #answerWithStream
  // 都从 content 取文本,与文字消息完全一致。
  if (message.card) {
    try {
      const loaded = await message.card.load({ signal: bridgeCtx.signal });
      const cardBody = nonEmptyString(loaded?.content);
      if (cardBody && cardBody.length > (text?.length ?? 0)) {
        text = cardBody;
        message.content = cardBody;
      }
    } catch (error) {
      bridgeCtx.logger.warn?.('[dsh-feishu-card] 卡片正文读取失败:', error?.message ?? String(error));
    }
  }
  // 语音输入(渠道能力):音频消息先转写成文字并写回 message.content——
  // 下方命令识别与 #answerWithStream 都从 content 取文本。转写失败(或返回
  // 空文本)时保持原语义,走"仅支持文字、图片和文件"的明确降级提示。
  if (event.message.message_type === 'audio' && bridgeCtx.voice?.enabled) {
    try {
      const transcript = await bridgeCtx.voice.transcribeIncoming(event, bridgeCtx.client);
      if (transcript) {
        text = transcript;
        message.content = transcript;
        voiceTurnReplyTo = event.message.message_id;
      }
    } catch (error) {
      bridgeCtx.logger.warn?.('[dsh-feishu-voice] 语音转写失败:', error?.message ?? String(error));
    }
  }
  const hasImages = hasInboundImages(message);
  const hasFiles = hasInboundFiles(message);
  const hasReply = hasReplyReference(message);
  if(text?.trim() && event.message.parent_id && bridgeCtx.alienBuddy){
    const route=await bridgeCtx.results.route(event.message.parent_id),row=route&&await bridgeCtx.results.get(route.resultId);
    if(row?.draft?.messageId===event.message.parent_id && row.chatId===event.message.chat_id){
      if(row.draft.actor===senderOpenId(event))await bridgeMemoryAction(bridgeCtx, row.id,'revise',row.draft.actor,row.draft.messageId,text);
      return;
    }
  }
  // 语音转写后的命令权限复检:accept() 的访问判定发生在转写前,音频消息
  // 没有命令文本,按普通消息放行;转写得到的文本可能包含命令,须用与
  // accept() 相同的命令识别与权限规则再校验一次,防止"允许聊天、禁止命令"
  // 的用户经语音入口绕过 canExecuteCommands——文字与语音入口行为一致。
  // 仅"命令不允许"给用户提示(与文字路径同文案),其余拒绝原因静默丢弃。
  if (voiceTurnReplyTo) {
    const transcribedAccess = evaluateInboundAccess(bridgeCtx.accessPolicy, {
      conversationType: event.message.chat_type === 'p2p' ? 'direct'
        : event.message.chat_type === 'group' ? 'group' : null,
      senderIds: senderOpenId(event),
      text,
      hasImages,
      hasFiles,
      isCommand: isSharedLocalCommand(text, { hasImages, hasFiles })
        || isFeishuLocalCommand(text, { hasImages, hasFiles })
        || (!hasImages && !hasFiles && NUMBER_REPLY.test(text) && bridgeCtx.menus.has(key)),
    });
    if (!transcribedAccess.allowed) {
      bridgeLogAccessDenied(bridgeCtx, event.message.chat_type === 'p2p' ? 'direct' : 'group', transcribedAccess.reason);
      if (transcribedAccess.reason === 'command-not-allowed') {
        await bridgeSend(bridgeCtx,
          event.message.chat_id,
          t(COMMAND_PERMISSION_DENIED_MESSAGE),
          { replyTo: event.message.message_id },
        );
        bridgeCtx.status.messagesReplied += 1;
        bridgeCtx.status.lastReplyAt = new Date().toISOString();
      }
      bridgeCtx.status.lastError = null;
      return;
    }
  }
  // 命令识别对 text 与纯文本 post 一视同仁：post 富文本若仅含单个
  // 文本段落（如复制粘贴的 /new），同样按命令处理；带图片/文件不认。
  // accept() 侧已用 nonEmptyString(content) 判定，两侧保持一致。
  const rawCommandText = text ? text.trim() : '';
  const commandText = !hasImages && !hasFiles && text ? rawCommandText : null;
  if (!text && !hasImages && !hasFiles && !hasReply) {
    // An "@bot" with nothing else carries no instruction to parse, and the
    // menu card is what the reader is reaching for — answer it the way `/m`
    // does rather than with a "text only" notice. Kept to plain p2p text so a
    // voice note, video or forwarded card still gets its own notice.
    if (isBareMentionMenuRequest(event, text, { hasImages, hasFiles, hasReply })) {
      await bridgeSendMenuCard(bridgeCtx, key, event.message.chat_id, { replyTo: event.message.message_id });
      return;
    }
    await bridgeSend(bridgeCtx, event.message.chat_id, t('目前支持文字、图片和文件消息。'), { replyTo: event.message.message_id });
    return;
  }

  if (commandText !== null && REPAIR_COMMAND_PREFIX.test(commandText)) {
    await bridgeHandleRepairCommand(bridgeCtx, event, commandText);
    return;
  }
  if (isPermissionCommand(text)) {
    const result = await runPermissionCommand(text, bridgeCtx.harness, bridgeCtx.state, key, {
      signal: bridgeCtx.signal, hasImages, hasFiles,
    });
    for (const reply of result.messages) {
      await bridgeSend(bridgeCtx, event.message.chat_id, reply, { replyTo: event.message.message_id });
    }
    return;
  }
  if (commandText === '/help') {
    await bridgeSend(bridgeCtx, event.message.chat_id, menuHelpText(), { replyTo: event.message.message_id });
    return;
  }
  if (MENU_COMMAND.test(commandText)) {
    await bridgeSendMenuCard(bridgeCtx, key, event.message.chat_id, { replyTo: event.message.message_id });
    return;
  }
  if (MODE_COMMAND.test(commandText)) {
    await bridgeShowModeCard(bridgeCtx, key, event.message.chat_id, { replyTo: event.message.message_id });
    return;
  }
  if (isNewCommand(commandText)) {
    if (bridgeCtx.queues.has(key) || bridgeHasPendingInteraction(bridgeCtx, key)) {
      await bridgeSend(bridgeCtx,
        event.message.chat_id,
        t('当前任务仍在运行，请先停止任务或等待任务完成后再开启新会话。'),
        { replyTo: event.message.message_id },
      );
      return;
    }
    await bridgeSend(bridgeCtx, event.message.chat_id, await bridgeStartEngineConversation(bridgeCtx, key, {
      title: newCommandTitle(commandText),
    }), { replyTo: event.message.message_id });
    if (bridgeCtx.menuOnNew) {
      await bridgeSendMenuCard(bridgeCtx, key, event.message.chat_id, { replyTo: event.message.message_id });
    }
    return;
  }
  if (commandText === '/status') {
    await bridgeShowStatusText(bridgeCtx, key, event.message.chat_id, event.message.message_id);
    return;
  }
  if (isSessionNavCommand(commandText)) {
    const nav = await runSessionNavTextCommand(commandText, bridgeCtx.harness, bridgeCtx.state, key, {
      signal: bridgeCtx.signal,
    });
    if (nav) {
      for (const reply of nav.messages ?? [nav.message]) {
        await bridgeSend(bridgeCtx, event.message.chat_id, reply, { replyTo: event.message.message_id });
      }
      if (nav.askText) {
        const followUp = bridgeEnqueueMessage(bridgeCtx,
          {
            ...event,
            message: {
              ...event.message,
              message_type: 'text',
              content: JSON.stringify({ text: nav.askText }),
            },
          },
          `${messageId}-ask`,
          key,
          null,
        );
        followUp.catch((error) => {
          bridgeCtx.logger.warn?.(`[dsh-im:feishu] follow-up ask after a nav command failed:`, error?.message ?? error);
          bridgeSend(bridgeCtx, event.message.chat_id, t('切换后的提问发送失败，请重试。'), { replyTo: event.message.message_id }).catch(() => undefined);
        });
      }
    }
    return;
  }
  if (commandText === '/compact') {
    const compactCommand = await runCompactCommand(commandText, bridgeCtx.harness, bridgeCtx.state, key, { signal: bridgeCtx.signal });
    if (compactCommand) {
      await bridgeSend(bridgeCtx, event.message.chat_id, compactCommand.message, { replyTo: event.message.message_id });
    }
    return;
  }
  if (isClearCommand(rawCommandText)) {
    const clearCommand = await runClearCommand(rawCommandText, bridgeCtx.harness, bridgeCtx.state, key, {
      signal: bridgeCtx.signal,
      hasImages,
      hasFiles,
      pendingInteraction: bridgeHasPendingInteraction(bridgeCtx, key),
      busy: bridgeCtx.queues.has(key),
    });
    if (clearCommand) {
      await bridgeSend(bridgeCtx, event.message.chat_id, clearCommand.message, { replyTo: event.message.message_id });
    }
    return;
  }
  if (isResetCommand(rawCommandText)) {
    const resetCommand = await runResetCommand(rawCommandText, bridgeCtx.harness, bridgeCtx.state, key, {
      signal: bridgeCtx.signal,
      hasImages,
      hasFiles,
      pendingInteraction: bridgeHasPendingInteraction(bridgeCtx, key),
      busy: bridgeCtx.queues.has(key),
    });
    if (resetCommand) {
      await bridgeSend(bridgeCtx, event.message.chat_id, resetCommand.message, { replyTo: event.message.message_id });
    }
    return;
  }
  if (SESSION_LIST_PREFIX.test(commandText)) {
    const argument = commandText.replace(/^\/(?:sessionlist|sessions)/i, '').trim();
    const request = parseSessionListArgument(argument);
    if (request.error) {
      await bridgeSend(bridgeCtx, event.message.chat_id, request.error, { replyTo: event.message.message_id });
      return;
    }
    if (request.all) {
      const result = await runWorkspaceCommand(text, bridgeCtx.harness, key);
      for (const reply of result.messages ?? [result.message]) {
        await bridgeSend(bridgeCtx, event.message.chat_id, reply, { replyTo: event.message.message_id });
      }
      return;
    }
    await bridgeShowSessions(bridgeCtx,
      { chatId: event.message.chat_id, key, replyTo: event.message.message_id },
      request.selector || null,
      0,
      { limit: request.limit },
    );
    return;
  }
  if (BARE_WORKSPACE_COMMAND.test(commandText)
    && bridgeCtx.harness.conversationDirectoryConfig?.()?.enabled === true) return;
  if (BARE_WORKSPACE_COMMAND.test(commandText) || WORKSPACE_LIST_COMMAND.test(commandText)) {
    await bridgeShowWorkspaces(bridgeCtx, { chatId: event.message.chat_id, key, replyTo: event.message.message_id }, {
      includeConversationDirectories: /\s+all$/iu.test(commandText),
    });
    return;
  }
  if (WATCH_COMMAND.test(commandText)) {
    const target = (WATCH_COMMAND.exec(commandText)?.[1] ?? '').trim() || null;
    await bridgeRunWatch(bridgeCtx, key, event.message.chat_id, target, { replyTo: event.message.message_id });
    return;
  }
  if (UNWATCH_COMMAND.test(commandText)) {
    const target = (UNWATCH_COMMAND.exec(commandText)?.[1] ?? '').trim() || null;
    await bridgeRunUnwatch(bridgeCtx, key, event.message.chat_id, target, { replyTo: event.message.message_id });
    return;
  }
  if (WATCHLIST_COMMAND.test(commandText)) {
    await bridgeShowWatchList(bridgeCtx, key, event.message.chat_id, { replyTo: event.message.message_id });
    return;
  }
  if (ARCHIVED_COMMAND.test(commandText)) {
    const match = ARCHIVED_COMMAND.exec(commandText);
    const value = match[1]?.toLowerCase();
    if (value !== 'on' && value !== 'off') {
      await bridgeSend(bridgeCtx, event.message.chat_id, t('用法：/archived on（包含归档会话）或 /archived off（隐藏归档会话）'), { replyTo: event.message.message_id });
      return;
    }
    if (typeof bridgeCtx.state?.setIncludeArchivedSessions === 'function') {
      await bridgeCtx.state.setIncludeArchivedSessions(value === 'on');
    }
    await bridgeSend(bridgeCtx,
      event.message.chat_id,
      value === 'on' ? t('已开启：会话列表包含归档会话。') : t('已关闭：会话列表隐藏归档会话。'),
      { replyTo: event.message.message_id },
    );
    return;
  }
  if (URGENT_COMMAND.test(commandText)) {
    const value = URGENT_COMMAND.exec(commandText)?.[1]?.toLowerCase();
    if (value && typeof bridgeCtx.state?.setLongTaskUrgent === 'function') {
      await bridgeCtx.state.setLongTaskUrgent(value === 'on');
    }
    const enabled = bridgeCtx.state?.longTaskUrgentEnabled?.() ?? true;
    let reply;
    if (value === 'on') reply = t('已开启：超过 3 分钟的任务完成后会加急提醒你。');
    else if (value === 'off') reply = t('已关闭：任务完成后不再加急提醒。');
    else if (enabled) reply = t('长任务加急已开启：超过 3 分钟的任务完成后会加急提醒你。发送 /urgent off 可关闭。');
    else reply = t('长任务加急已关闭。发送 /urgent on 可开启。');
    await bridgeSend(bridgeCtx, event.message.chat_id, reply, { replyTo: event.message.message_id });
    return;
  }
  if (NUMBER_REPLY.test(commandText)) {
    const menu = bridgeTakeMenu(bridgeCtx, key);
    if (menu) {
      await bridgeHandleMenuPick(bridgeCtx, menu, Number(commandText), {
        chatId: event.message.chat_id,
        key,
        event,
      });
      return;
    }
  }
  const workspaceCommand = commandText === null
    ? null
    : await runWorkspaceCommand(text, bridgeCtx.harness, key);
  if (workspaceCommand) {
    for (const reply of workspaceCommand.messages ?? [workspaceCommand.message]) {
      await bridgeSend(bridgeCtx, event.message.chat_id, reply, { replyTo: event.message.message_id });
    }
    return;
  }
  const compactCommand = commandText === null
    ? null
    : await runCompactCommand(
        commandText,
        bridgeCtx.harness,
        bridgeCtx.state,
        key,
        { signal: bridgeCtx.signal },
      );
  if (compactCommand) {
    await bridgeSend(bridgeCtx, event.message.chat_id, compactCommand.message, { replyTo: event.message.message_id });
    return;
  }

  bridgeCtx.logger.info?.(`[dsh-feishu] processing ${event.message.chat_type} message ${messageId}`);
  // 语音回合状态在进入正常问答路径前才登记:上方命令分支(/help、菜单、
  // 会话列表等)与空内容分支均提前返回,提前登记会让状态遗留到下一回合,
  // 导致后续普通文字消息的答案被合成为音频并回复到旧的语音消息。
  // 本路径的 finally 统一清理回合状态。状态以会话 key 登记——与消息队列
  // 同粒度:同群不同话题的 key 不同、可并行处理,共用 chat_id 槽位会让
  // 后登记的回合覆盖先登记的,先完成的回合合成到后一条语音消息上。
  if (voiceTurnReplyTo) {
    bridgeCtx.voiceTurns.set(key, { replyTo: voiceTurnReplyTo });
  }
  const batchSubmission = event.batchSubmission ?? null;
  let batchAskCompleted = false;
  try {
    const {
      receipt,
      artifactSendErrors,
      textDeliveryErrors = 0,
    } = await bridgeAnswerWithStream(bridgeCtx, event, key, message, {
      onAskComplete: batchSubmission
        ? () => {
            batchAskCompleted = bridgeCtx.batchInputs.complete(
              key,
              batchSubmission.token,
            ).completed;
          }
        : undefined,
    });
    bridgeCtx.status.messagesReplied += 1;
    bridgeCtx.status.lastReplyAt = new Date().toISOString();
    bridgeCtx.status.lastError = null;
    if (textDeliveryErrors === 0 && artifactSendErrors === 0) {
      clearLastMessageFailure(bridgeCtx.status);
    }
    return receipt;
  } catch (error) {
    if (batchSubmission && !batchAskCompleted) {
      if (error?.code === 'turn-stopped') {
        bridgeCtx.batchInputs.complete(key, batchSubmission.token);
        throw error;
      }
      const failed = bridgeCtx.batchInputs.fail(key, batchSubmission.token);
      if (failed.retained) {
        const batchError = new Error(error?.message ?? String(error), { cause: error });
        batchError.code = error?.code;
        batchError.providerCode = error?.providerCode;
        batchError.method = error?.method;
        if (Number.isInteger(error?.status)) batchError.status = error.status;
        batchError.batchInputMessage = failed.message;
        throw batchError;
      }
    }
    throw error;
  } finally {
    // Synced questions (including DS Bot's ask_user) outlive the turn that
    // presented them. Only turn-owned questions belong to this cleanup;
    // their failed-delivery/error paths must still resolve by cancellation.
    if (bridgeCtx.pendingInteractions.get(key)?.lifecycle !== 'session-sync') {
      await bridgeCancelPendingInteraction(bridgeCtx, key);
    }
    await bridgeCtx.approvals.closeRoute(key);
    bridgeCtx.voiceTurns.delete(key);
  }
}
