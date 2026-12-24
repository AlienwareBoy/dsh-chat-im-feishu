import { bridgeMakeAlienResult, bridgeUpdateAlienResult, bridgeRememberAlienCard, bridgeNotifyAlienRecipient } from './result-memory.mjs';
import { splitStepPostMarkdown } from './step-format.mjs';
import { bridgeRememberCardRoute, bridgeSendCard, bridgeCardRequest } from './card-transport.mjs';
import { alienBuddyCard } from '../alien-buddy.mjs';
import { bridgeSend } from './outbound.mjs';
import { t } from '../../shared/i18n.mjs';
import { createDeliveryReceipt } from '../../shared/semantic/delivery.mjs';
import { URGENT_LONG_TASK_MIN_DURATION_MS, UNREAD_QUESTION_URGENT_DELAY_MS, FEISHU_PERMISSION_DENIED_CODE } from './settings.mjs';
import { mirrorErrorText } from './events-format.mjs';

export async function bridgeSendAlienResult(bridgeCtx, event, key, answer, sessionId, existingMessageId = null, processElements = []) {
  const record = await bridgeMakeAlienResult(bridgeCtx, event, key, answer, sessionId);
  record.processElements = processElements;
  const chunks=splitStepPostMarkdown(record.answer,20000);
  const first=chunks.length>1 ? {content:chunks[0]} : {};
  await bridgeCtx.results.put(record);
  let messageId = existingMessageId;
  if (messageId) {
    // Single-card path: patch the live Alien Buddy process card in place.
    record.messages.push({ messageId,...first });
    await bridgeCtx.results.put(record);
    try {
      await bridgeUpdateAlienResult(bridgeCtx, record);
      bridgeRememberCardRoute(bridgeCtx, messageId, record.chatId, { key, resultId: record.id });
    } catch (error) {
      bridgeCtx.logger.warn?.(
        '[dsh-feishu] Alien Buddy in-place patch failed; creating one result card:',
        error?.message ?? String(error),
      );
      record.messages = record.messages.filter((entry) => entry.messageId !== messageId);
      await bridgeCtx.results.put(record);
      messageId = null;
    }
  }
  if (!messageId) {
    const iconKey = bridgeCtx.alienBuddy.iconKey;
    const attempts = [
      { iconKey },
      ...(iconKey ? [{ iconKey: null }] : []),
    ];
    let lastError = null;
    for (const attempt of attempts) {
      try {
        messageId = await bridgeSendCard(bridgeCtx,
          record.chatId,
          JSON.stringify(alienBuddyCard(record, {...attempt,...first})),
          {
            key,
            resultId: record.id,
            replyTo: event.message.message_id,
            // Keep Alien Buddy inside the same topic as the question.
            replyInThread: true,
          },
        );
        if (!messageId) throw new Error('Feishu card send returned no message_id');
        break;
      } catch (error) {
        lastError = error;
        bridgeCtx.logger.warn?.(
          '[dsh-feishu] Alien Buddy card send failed:',
          error?.message ?? String(error),
          attempt.iconKey ? '(with icon)' : '(without icon)',
        );
      }
    }
    if (!messageId) {
      record.sendError = lastError?.message ?? String(lastError);
      await bridgeCtx.results.put(record);
      throw lastError ?? new Error('Alien Buddy card send failed');
    }
    await bridgeRememberAlienCard(bridgeCtx, { messageId,...first }, record);
  }
  const ids=[messageId];
  for(const content of chunks.slice(1)){
    const extra=await bridgeSendCard(bridgeCtx, record.chatId,JSON.stringify(alienBuddyCard({...record,processElements:[]},
      {iconKey:bridgeCtx.alienBuddy.iconKey,content})),{key,resultId:record.id,replyTo:event.message.message_id,replyInThread:true});
    if(!extra)throw Error('Feishu did not confirm continuation card');
    ids.push(extra);await bridgeRememberAlienCard(bridgeCtx, {messageId:extra,content},record);
  }
  // A notification failure must not resend a successfully delivered answer.
  try {
    await bridgeNotifyAlienRecipient(bridgeCtx, await bridgeCtx.results.get(record.id), messageId);
  } catch (error) {
    bridgeCtx.logger.warn?.('[dsh-feishu] recipient handoff not confirmed:', error.message);
    await bridgeSend(bridgeCtx, record.chatId, t('未能确认本次 @ 交接，请检查对象和群权限。'),
      { replyTo: messageId }).catch(() => undefined);
  }
  await bridgeUrgentLongTaskResult(bridgeCtx, await bridgeCtx.results.get(record.id), messageId);
  return createDeliveryReceipt({
    deliveryId: event.message.message_id, presentation: 'alien-buddy', providerMessageIds: ids,
  });
}

/**
 * Buzz the requester in-app when a long task finishes, so a multi-minute
 * answer is not missed. Feishu only urgents the bot's own message to a chat
 * member, and only while the app holds the urgent permission: a permission
 * loss is reported once and the feature stays off until a restart.
 */
export async function bridgeUrgentLongTaskResult(bridgeCtx, record, messageId) {
  if (bridgeCtx.urgentAppUnavailable || messageId === null) return;
  if (!(bridgeCtx.state?.longTaskUrgentEnabled?.() ?? true)) return;
  if (!(record?.durationMs >= URGENT_LONG_TASK_MIN_DURATION_MS)) return;
  const recipientId = record.recipient?.id;
  if (record.recipient?.type === 'bot' || typeof recipientId !== 'string' || !recipientId) return;
  if (typeof bridgeCtx.client?.im?.v1?.message?.urgentApp !== 'function') return;
  try {
    await bridgeUrgentAppMessage(bridgeCtx, messageId, recipientId, 'result urgent');
  } catch (error) {
    bridgeReportUrgentFailure(bridgeCtx, error);
  }
}

/**
 * A question nobody has read three minutes later is buzzed in-app once.
 * Feishu's read-status API decides: the requester is buzzed only when it
 * confirms the message is still unread. Any failure means no reminder, and
 * the question flow is never affected.
 */
export function bridgeScheduleUnreadQuestionUrgent(bridgeCtx, pending, messageId) {
  const actor = pending.actor;
  if (bridgeCtx.urgentAppUnavailable || typeof actor !== 'string' || !actor
    || typeof bridgeCtx.client?.im?.v1?.message?.readUsers !== 'function'
    || typeof bridgeCtx.client.im.v1.message.urgentApp !== 'function') return;
  const questionIndex = pending.index;
  pending.unreadUrgentTimer = setTimeout(async () => {
    if (pending.inactive || pending.index !== questionIndex || bridgeCtx.signal?.aborted) return;
    try {
      const read = await bridgeCardRequest(bridgeCtx, 'question read check', () => bridgeCtx.client.im.v1.message.readUsers({
        path: { message_id: messageId },
        params: { user_id_type: 'open_id' },
      }));
      if ((read?.code && read.code !== 0) || pending.inactive) return;
      // The API lists readers only; an absent requester has not seen the question.
      if ((read?.data?.items ?? []).some((reader) => reader.user_id === actor)) return;
      await bridgeUrgentAppMessage(bridgeCtx, messageId, actor, 'question urgent');
    } catch (error) {
      bridgeReportUrgentFailure(bridgeCtx, error);
    }
  }, UNREAD_QUESTION_URGENT_DELAY_MS);
  pending.unreadUrgentTimer.unref?.();
}

/** One in-app buzz for `userId` on a message the bot itself sent. */
export async function bridgeUrgentAppMessage(bridgeCtx, messageId, userId, stage) {
  const response = await bridgeCardRequest(bridgeCtx, stage, () => bridgeCtx.client.im.v1.message.urgentApp({
    path: { message_id: messageId },
    data: { user_id_list: [userId] },
    params: { user_id_type: 'open_id' },
  }));
  if (response?.code && response.code !== 0) {
    throw Object.assign(new Error(`Feishu urgent failed: ${response.msg || response.code}`), {
      code: response.code,
    });
  }
}

export function bridgeReportUrgentFailure(bridgeCtx, error) {
  if (String(error?.code ?? '') === FEISHU_PERMISSION_DENIED_CODE) {
    bridgeCtx.urgentAppUnavailable = true;
    bridgeCtx.logger.warn?.('[dsh-feishu] 应用内加急被飞书拒绝（99991672，权限不足），本次运行内不再尝试；开通加急权限并发布后重启生效。');
    return;
  }
  bridgeCtx.logger.warn?.('[dsh-feishu] in-app urgent was not delivered:', mirrorErrorText(error));
}
