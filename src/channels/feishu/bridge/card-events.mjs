import { nonEmptyString, callbackObject, callbackSingleOption, callbackMultiOptionValues } from './format.mjs';
import { evaluateInboundAccess, COMMAND_PERMISSION_DENIED_MESSAGE } from '../../shared/inbound-access.mjs';
import { bridgeSend } from './outbound.mjs';
import { t } from '../../shared/i18n.mjs';
import { bridgeLogAccessDenied, bridgeSendFailure } from './message-queue.mjs';
import { STEER_CUSTOM_SENTINEL, customSteerCard } from '../feishu-cards.mjs';
import { bridgeSendCard } from './card-transport.mjs';
import { bridgeSendSteer } from './controls.mjs';
import { bridgeHandleCardAction } from './card-actions.mjs';
import { MAX_COMPLETED_CARD_ACTIONS, CARD_ACTION_DEDUPE_TTL_MS, CARD_OVERLOAD_NOTICE_COOLDOWN_MS, MAX_PENDING_CARD_CONTROLS_PER_KEY, MAX_PENDING_CARD_ACTIONS_PER_KEY } from './settings.mjs';

/**
 * Card button callback (card.action.trigger). The operator must be an
 * allowed sender: group members outside the allowlist must never drive
 * session binding, workspace switches or other card actions.
 */
export function bridgeOnCardAction(bridgeCtx, event) {
  const operatorOpenId = nonEmptyString(event?.operator?.open_id)
    ?? nonEmptyString(event?.operator?.user_id)
    // Keep accepting the legacy nested shape while preferring the current
    // card.action.trigger v2 payload used by the official SDK.
    ?? nonEmptyString(event?.operator?.operator_id?.open_id)
    ?? nonEmptyString(event?.operator?.operator_id?.user_id)
    ?? nonEmptyString(event?.open_id)
    ?? nonEmptyString(event?.user_id);
  if (!operatorOpenId) return Promise.resolve();
  if (!bridgeCtx.accessPolicy
    && !bridgeCtx.allowedSenderOpenIds.has('*')
    && !bridgeCtx.allowedSenderOpenIds.has(operatorOpenId)) {
    bridgeCtx.logger.warn?.('[dsh-feishu] ignoring card action from an unallowed legacy sender');
    return Promise.resolve();
  }
  const cliCard = bridgeCtx.cliCards.get(event?.context?.open_message_id);
  if (cliCard) {
    if (cliCard.actorId === operatorOpenId && cliCard.conversationId === event?.context?.open_chat_id
      && evaluateInboundAccess(bridgeCtx.accessPolicy, { conversationType: cliCard.key.startsWith('p2p:') ? 'direct' : 'group', senderIds: operatorOpenId, isCommand: true }).allowed) {
      cliCard.callback = { operatorOpenId, value: event.action?.value, form: event.action?.form_value, receivedAt: new Date().toISOString() };
    }
    return Promise.resolve();
  }
  const actionValue = callbackObject(event?.action?.value);
  const formValue = callbackObject(event?.action?.form_value);
  const action = nonEmptyString(actionValue.action)
    ?? nonEmptyString(event?.action?.action);
  if (!action) return Promise.resolve();
  // select_static dropdown: resolve pickers to their target actions
  const option = callbackSingleOption(event?.action?.option)
    ?? (action.endsWith('_pick') ? callbackMultiOptionValues(event?.action?.options)[0] : null);
  // The official Card 2.0 callback currently uses a comma-separated string
  // for multi-select values; older SDKs emitted arrays or value objects.
  const multiValues = [...new Set([
    ...callbackMultiOptionValues(actionValue.options),
    ...callbackMultiOptionValues(event?.action?.options),
    ...callbackMultiOptionValues(formValue[action]),
    ...(action === 'watch_add' || action === 'watch_remove'
      ? callbackMultiOptionValues(event?.action?.option)
      : []),
  ])];
  const resolvedAction = action === 'workspace_pick' && typeof option === 'string'
    ? `workspace:${option}`
    : action === 'session_pick' && typeof option === 'string'
      ? `use:${option}`
      : action === 'preset_pick' && typeof option === 'string'
        ? `preset:select:${option}`
        : action === 'model_pick' && typeof option === 'string'
          ? `model:select:${option}`
          : action === 'reasoning_pick' && typeof option === 'string'
            ? `reasoning:select:${option}`
            : action === 'mode_engine_pick' && typeof option === 'string'
              ? `mode:engine:${option}`
              : action === 'mode_model_pick' && typeof option === 'string'
                ? `mode:model:${option}`
                : action === 'mode_reasoning_pick' && typeof option === 'string'
                  ? `mode:reasoning:${option}`
                  : action === 'archive_pick' && typeof option === 'string'
            ? `archive:${option}`
            : action === 'steer_pick' && typeof option === 'string'
              ? `steer:${option}`
              : action;
  const messageId = nonEmptyString(event?.context?.open_message_id)
    ?? nonEmptyString(event?.open_message_id)
    ?? nonEmptyString(event?.message_id);
  let route = messageId ? bridgeCtx.cardKeys.get(messageId) : null;
  if (!route && bridgeCtx.alienBuddy && action.startsWith('result:') && messageId) {
    return bridgeCtx.results.route(messageId).then((savedRoute) => {
      if (!savedRoute) return;
      bridgeCtx.cardKeys.set(messageId, savedRoute);
      return bridgeCtx.owner.onCardAction(event);
    }).catch(() => undefined);
  }
  const modelPage = route?.modelPage ?? 0;
  if (!route) {
    // A route is also the trusted direct/group scope for the unified policy.
    // Without it, fail closed instead of producing an unauthorised side effect.
    if (bridgeCtx.accessPolicy) return Promise.resolve();
    // Legacy callers without a unified policy still receive the current
    // expired-card guidance introduced by the upstream thread-reply fix.
    // The card predates this process (the in-memory mapping resets on
    // restart) or never came from us: nudge instead of staying silent.
    const chatId = nonEmptyString(event?.context?.open_chat_id)
      ?? nonEmptyString(event?.open_chat_id)
      ?? nonEmptyString(event?.chat_id);
    if (chatId) {
      bridgeSend(bridgeCtx, chatId, t('这个菜单已过期，请回复 /m 重新打开。'), { replyTo: messageId }).catch(() => undefined);
    }
    return Promise.resolve();
  }
  const conversationType = route.key.startsWith('p2p:') ? 'direct'
    : route.key.startsWith('group:') ? 'group' : null;
  const isInteractionResponse = resolvedAction.startsWith('approve:')
    || resolvedAction.startsWith('reject:')
    || resolvedAction.startsWith('answer:');
  const access = evaluateInboundAccess(bridgeCtx.accessPolicy, {
    conversationType,
    senderIds: operatorOpenId,
    // These buttons are the card equivalent of an ordinary approval or
    // question reply. Every other card action remains command-gated.
    isCommand: !isInteractionResponse,
  });
  if (!access.allowed) {
    bridgeLogAccessDenied(bridgeCtx, conversationType, access.reason);
    if (access.reason === 'command-not-allowed') {
      return bridgeSend(bridgeCtx, route.chatId, t(COMMAND_PERMISSION_DENIED_MESSAGE))
        .catch(() => undefined);
    }
    return Promise.resolve();
  }
  // A used card is recent even if it was first created long ago.
  bridgeCtx.cardKeys.delete(messageId);
  bridgeCtx.cardKeys.set(messageId, route);
  const newSessionActionId = nonEmptyString(actionValue.newSessionActionId);
  if (resolvedAction === 'new' && (!route.menuContext || !newSessionActionId)) return Promise.resolve();
  const entry = { ...route, messageId, selections: multiValues, operatorOpenId, newSessionActionId, modelPage };
  const source = nonEmptyString(actionValue.source);
  const formText = nonEmptyString(formValue.steer_text);
  const eventId = nonEmptyString(event?.event_id)
    ?? nonEmptyString(event?.header?.event_id)
    ?? nonEmptyString(event?.uuid)
    ?? nonEmptyString(event?.header?.uuid);
  const identity = JSON.stringify({
    messageId,
    newSessionActionId,
    resolvedAction,
    option,
    multiValues,
    source,
    formText,
  });
  const isStop = resolvedAction === 'stop';
  const rawSteer = resolvedAction.startsWith('steer:')
    ? resolvedAction.slice('steer:'.length)
    : null;
  const isCustomSteer = rawSteer === 'custom' || rawSteer === STEER_CUSTOM_SENTINEL;
  const isRealSteer = (action === 'steer'
    && source === 'quick'
    && option !== null
    && option !== STEER_CUSTOM_SENTINEL)
    || (action === 'steer' && source === 'form' && formText !== null)
    || (rawSteer !== null && rawSteer !== '' && !isCustomSteer);

  return bridgeQueueCardAction(bridgeCtx, entry, identity, async () => {
    // 补充指令卡片：快捷下拉(source=quick, option=指令) / 表单提交(source=form)
    if (action === 'steer') {
      if (source === 'quick' && option) {
        if (option === STEER_CUSTOM_SENTINEL) {
          await bridgeSendCard(bridgeCtx, entry.chatId, customSteerCard(), {
            key: entry.key,
            updateMessageId: entry.messageId,
          });
          return;
        }
        await bridgeSendSteer(bridgeCtx, entry, option);
        return;
      }
      if (source === 'form') {
        if (formText) {
          await bridgeSendSteer(bridgeCtx, entry, formText);
          return;
        }
        await bridgeSend(bridgeCtx, entry.chatId, t('请输入补充指令后再提交。'), { replyTo: entry.messageId ?? null });
        return;
      }
    }
    await bridgeHandleCardAction(bridgeCtx, resolvedAction, { ...entry, actor: entry.operatorOpenId });
  }, {
    lane: isStop || isRealSteer ? 'control' : 'regular',
    coalesceStop: isStop,
    eventId,
    operatorOpenId,
  });
}

export function bridgePruneCompletedCardActions(bridgeCtx, now = Date.now()) {
  for (const [key, expiresAt] of bridgeCtx.completedCardActions) {
    if (expiresAt <= now) bridgeCtx.completedCardActions.delete(key);
  }
  while (bridgeCtx.completedCardActions.size > MAX_COMPLETED_CARD_ACTIONS) {
    const oldest = bridgeCtx.completedCardActions.keys().next().value;
    if (oldest === undefined) break;
    bridgeCtx.completedCardActions.delete(oldest);
  }
}

export function bridgeRememberCompletedCardAction(bridgeCtx, key, now = Date.now()) {
  if (!key) return;
  bridgeCtx.completedCardActions.delete(key);
  bridgeCtx.completedCardActions.set(key, now + CARD_ACTION_DEDUPE_TTL_MS);
  bridgePruneCompletedCardActions(bridgeCtx, now);
}

export function bridgeNotifyCardOverflow(bridgeCtx, entry) {
  const conversation = entry.key;
  const now = Date.now();
  const existing = bridgeCtx.cardOverloadNoticeAt.get(conversation);
  if (existing?.task || (existing && now - existing.at < CARD_OVERLOAD_NOTICE_COOLDOWN_MS)) {
    return existing?.task ?? Promise.resolve();
  }
  bridgeCtx.logger.warn?.('[dsh-feishu] card action queue is full; dropping callbacks');
  let tracked;
  tracked = bridgeSend(bridgeCtx, entry.chatId, t('操作过于频繁，请稍后再试。'), { replyTo: entry.messageId ?? null })
    .catch(() => undefined)
    .finally(() => {
      bridgeCtx.cardActionTasks.delete(tracked);
      const current = bridgeCtx.cardOverloadNoticeAt.get(conversation);
      if (current?.task === tracked) bridgeCtx.cardOverloadNoticeAt.set(conversation, { at: current.at, task: null });
    });
  bridgeCtx.cardOverloadNoticeAt.delete(conversation);
  bridgeCtx.cardOverloadNoticeAt.set(conversation, { at: now, task: tracked });
  bridgeCtx.cardActionTasks.add(tracked);
  while (bridgeCtx.cardOverloadNoticeAt.size > 200) {
    const oldest = bridgeCtx.cardOverloadNoticeAt.keys().next().value;
    if (oldest === undefined) break;
    bridgeCtx.cardOverloadNoticeAt.delete(oldest);
  }
  return tracked;
}

export function bridgeQueueCardAction(bridgeCtx, entry, identity, task, {
  lane = 'regular',
  coalesceStop = false,
  eventId = null,
  operatorOpenId = null,
} = {}) {
  const conversation = entry.key;
  const completedKey = eventId
    ? `${conversation}\0${operatorOpenId ?? ''}\0event:${eventId}`
    : null;
  const dedupeKey = completedKey
    ?? `${conversation}\0${operatorOpenId ?? ''}\0action:${identity}`;
  const now = Date.now();
  bridgePruneCompletedCardActions(bridgeCtx, now);
  if (completedKey && (bridgeCtx.completedCardActions.get(completedKey) ?? 0) > now) {
    return Promise.resolve();
  }
  const duplicate = bridgeCtx.cardActionInFlight.get(dedupeKey);
  if (duplicate) return duplicate;
  if (coalesceStop) {
    const pendingStop = bridgeCtx.cardStopInFlight.get(conversation);
    if (pendingStop) {
      if (completedKey) {
        // Remember only a bounded LRU of provider ids while the shared stop
        // is unresolved. They become completed only after that stop settles.
        bridgeCtx.cardStopFollowers.delete(completedKey);
        bridgeCtx.cardStopFollowers.set(completedKey, pendingStop);
        while (bridgeCtx.cardStopFollowers.size > MAX_COMPLETED_CARD_ACTIONS) {
          const oldest = bridgeCtx.cardStopFollowers.keys().next().value;
          if (oldest === undefined) break;
          bridgeCtx.cardStopFollowers.delete(oldest);
        }
      }
      return pendingStop;
    }
  }

  const control = lane === 'control';
  const tails = control ? bridgeCtx.cardControlTails : bridgeCtx.cardActionTails;
  const counts = control ? bridgeCtx.cardControlCounts : bridgeCtx.cardActionCounts;
  const limit = control ? MAX_PENDING_CARD_CONTROLS_PER_KEY : MAX_PENDING_CARD_ACTIONS_PER_KEY;
  const pending = counts.get(conversation) ?? 0;
  // Reserve one bounded control slot for stop. All further stop clicks join
  // that task, so a flood cannot grow the queue beyond limit + 1.
  const pendingLimit = coalesceStop ? limit + 1 : limit;
  if (pending >= pendingLimit) {
    return bridgeNotifyCardOverflow(bridgeCtx, entry);
  }

  const previous = tails.get(conversation) ?? Promise.resolve();
  counts.set(conversation, pending + 1);

  let tracked;
  let started = false;
  tracked = previous
    .catch(() => undefined)
    .then(async () => {
      bridgeCtx.signal?.throwIfAborted();
      started = true;
      await task();
    })
    .catch(async (error) => {
      if (bridgeCtx.signal?.aborted) return;
      await bridgeSendFailure(bridgeCtx, entry.chatId, error, { logLabel: 'card action', replyTo: entry.messageId });
    })
    .finally(() => {
      if (bridgeCtx.cardActionInFlight.get(dedupeKey) === tracked) {
        bridgeCtx.cardActionInFlight.delete(dedupeKey);
      }
      if (started && completedKey) {
        bridgeRememberCompletedCardAction(bridgeCtx, completedKey);
      }
      if (coalesceStop && bridgeCtx.cardStopInFlight.get(conversation) === tracked) {
        bridgeCtx.cardStopInFlight.delete(conversation);
      }
      if (coalesceStop) {
        const settledAt = Date.now();
        for (const [followerKey, pendingStop] of bridgeCtx.cardStopFollowers) {
          if (pendingStop !== tracked) continue;
          bridgeCtx.cardStopFollowers.delete(followerKey);
          bridgeRememberCompletedCardAction(bridgeCtx, followerKey, settledAt);
        }
      }
      if (tails.get(conversation) === tracked) tails.delete(conversation);
      const remaining = (counts.get(conversation) ?? 1) - 1;
      if (remaining > 0) counts.set(conversation, remaining);
      else counts.delete(conversation);
      bridgeCtx.cardActionTasks.delete(tracked);
    });
  bridgeCtx.cardActionInFlight.set(dedupeKey, tracked);
  if (coalesceStop) bridgeCtx.cardStopInFlight.set(conversation, tracked);
  bridgeCtx.cardActionTasks.add(tracked);
  tails.set(conversation, tracked);
  return tracked;
}
