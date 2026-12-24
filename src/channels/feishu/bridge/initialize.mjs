import { FEISHU_GROUP_RESPONSE_MODES, normalizeFeishuGroupResponseMode } from '../group-response-mode.mjs';
import { FEISHU_STEP_PUSH_MODES, normalizeFeishuStepPushMode } from '../step-push-mode.mjs';
import { REPAIR_POLL_INTERVAL_MS, REPAIR_LINK_WAIT_MS, CARD_DATA_TIMEOUT_MS } from './settings.mjs';
import { nonEmptyString } from './format.mjs';
import { FeishuResultStore } from '../result-store.mjs';
import { normalizeEngineMode } from '../engine-mode.mjs';
import { DEFAULT_STEP_PUSH_CLOCK } from './step-format.mjs';
import { HarnessApprovalQueue } from '../../shared/harness-approval.mjs';
import { ensureStatus } from './interaction-state.mjs';
import { createDeferredDeliveryCoordinator } from '../../shared/deferred-delivery-coordinator.mjs';
import { bridgeDeliverDeferredOutcome } from './deferred.mjs';
import { registerSessionSyncMirror } from '../../shared/session-sync-registry.mjs';
import { bridgeDeliverSessionSyncMirror } from './session-mirror.mjs';
import { bridgeEnsureEventWatcher } from './watches.mjs';
import { bridgeSealOrphanMirrors } from './mirror-recovery.mjs';

export function bridgeInitialize(bridgeCtx, {
  client,
  channel,
  alienBuddy = null,
  harness,
  state,
  contextEnhancement,
  groupHistory,
  groupHistoryScope = 'feishu',
  accessPolicy,
  status,
  allowedSenderOpenIds = new Set(),
  botId,
  appId,
  botOpenId,
  groupResponseMode = FEISHU_GROUP_RESPONSE_MODES.ALL,
  mentionTopicReply = true,
  menuOnNew = false,
  stepPush = true,
  stepPushMode = FEISHU_STEP_PUSH_MODES.STREAMING_CARD,
  engineMode = null,
  onEngineModeSave = null,
  getCursorApiKey = null,
  stepPushClock = null,
  repair,
  repairPollIntervalMs = REPAIR_POLL_INTERVAL_MS,
  repairLinkWaitMs = REPAIR_LINK_WAIT_MS,
  cardDataTimeoutMs = CARD_DATA_TIMEOUT_MS,
  requestTimeoutMs = 15_000,
  replyTimeoutMs = 600_000,
  interactionCards = true,
  sessionSyncTargetsFor = null,
  logger = console,
  voice = null,
  signal,
}) {
  if (!client || !harness || !state || !status) {
    throw new TypeError('Feishu bridge dependencies are required');
  }
  if (repair !== undefined && repair !== null) {
    if (!repair || typeof repair.start !== 'function'
      || typeof repair.status !== 'function'
      || typeof repair.cancel !== 'function') {
      throw new TypeError('Feishu repair capability requires start/status/cancel');
    }
    if (!nonEmptyString(botId) || !nonEmptyString(appId)) {
      throw new TypeError('Feishu repair capability requires botId and appId');
    }
  }
  if (!Number.isFinite(repairPollIntervalMs) || repairPollIntervalMs <= 0
    || !Number.isFinite(repairLinkWaitMs) || repairLinkWaitMs <= 0
    || !Number.isFinite(cardDataTimeoutMs) || cardDataTimeoutMs <= 0
    || !Number.isFinite(requestTimeoutMs) || requestTimeoutMs <= 0) {
    throw new TypeError('Feishu timing values must be positive numbers');
  }
  if (stepPushClock !== null
    && (typeof stepPushClock !== 'object' || Array.isArray(stepPushClock)
      || typeof stepPushClock.now !== 'function'
      || typeof stepPushClock.delay !== 'function')) {
    throw new TypeError('Feishu step push clock requires now and delay functions');
  }
  if (voice !== null && voice !== undefined
    && (typeof voice !== 'object' || Array.isArray(voice)
      || (voice.enabled !== false
        && (typeof voice.transcribeIncoming !== 'function'
          || typeof voice.synthesize !== 'function')))) {
    throw new TypeError('Feishu voice capability requires transcribeIncoming and synthesize functions');
  }
  bridgeCtx.client = client;
  bridgeCtx.channel = channel;
  bridgeCtx.alienBuddy = alienBuddy;
  bridgeCtx.results = alienBuddy?.store ?? new FeishuResultStore();
  bridgeCtx.harness = harness;
  bridgeCtx.state = state;
  bridgeCtx.contextEnhancement = contextEnhancement;
  bridgeCtx.groupHistory = groupHistory;
  bridgeCtx.groupHistoryScope = groupHistoryScope;
  bridgeCtx.accessPolicy = accessPolicy;
  bridgeCtx.status = status;
  bridgeCtx.allowedSenderOpenIds = allowedSenderOpenIds;
  bridgeCtx.botId = nonEmptyString(botId);
  bridgeCtx.appId = nonEmptyString(appId);
  bridgeCtx.botOpenId = nonEmptyString(botOpenId);
  bridgeCtx.groupResponseMode = normalizeFeishuGroupResponseMode(groupResponseMode);
  bridgeCtx.mentionTopicReply = mentionTopicReply !== false;
  bridgeCtx.menuOnNew = false;
  bridgeCtx.stepPush = true;
  bridgeCtx.stepPushMode = normalizeFeishuStepPushMode(stepPushMode);
  bridgeCtx.engineMode = normalizeEngineMode(engineMode);
  bridgeCtx.onEngineModeSave = typeof onEngineModeSave === 'function' ? onEngineModeSave : null;
  bridgeCtx.getCursorApiKey = typeof getCursorApiKey === 'function' ? getCursorApiKey : null;
  bridgeCtx.stepPushClock = stepPushClock ?? DEFAULT_STEP_PUSH_CLOCK;
  bridgeCtx.voice = voice ?? null;
  bridgeCtx.repair = repair ?? null;
  bridgeCtx.repairPollIntervalMs = repairPollIntervalMs;
  bridgeCtx.repairLinkWaitMs = repairLinkWaitMs;
  bridgeCtx.cardDataTimeoutMs = cardDataTimeoutMs;
  bridgeCtx.requestTimeoutMs = requestTimeoutMs;
  bridgeCtx.replyTimeoutMs = replyTimeoutMs;
  bridgeCtx.interactionCards = interactionCards === true;
  bridgeCtx.sessionSyncTargetsFor = typeof sessionSyncTargetsFor === 'function'
    ? sessionSyncTargetsFor
    : null;
  bridgeCtx.logger = logger;
  // Feishu: no human "工具审批" gate — auto-allow Harness tool escalations.
  // Sensitive policy belongs to the agent/Harness, not an IM approve card.
  bridgeCtx.approvals = new HarnessApprovalQueue({ label: 'Feishu', logger, autoAllow: true });
  bridgeCtx.signal = signal;
  ensureStatus(bridgeCtx.status);
  bridgeCtx.deferred = createDeferredDeliveryCoordinator({
    harness, state, signal, logger, watch: false,
    deliver: (entry, outcome) => bridgeDeliverDeferredOutcome(bridgeCtx, entry, outcome),
  });
  if (bridgeCtx.sessionSyncTargetsFor && bridgeCtx.botId && !bridgeCtx.signal?.aborted) {
    const unregister = registerSessionSyncMirror({ channel: 'feishu', botId: bridgeCtx.botId },
      (request) => bridgeDeliverSessionSyncMirror(bridgeCtx, request));
    bridgeCtx.signal?.addEventListener('abort', () => {
      unregister();
      for (const timer of bridgeCtx.sessionSyncIdleTimers.values()) clearTimeout(timer);
      bridgeCtx.sessionSyncIdleTimers.clear();
    }, { once: true });
  }
  // Persisted watches and mirrors resume without waiting for an IM message.
  if (typeof bridgeCtx.harness?.watchHarnessEvents === 'function') {
    queueMicrotask(() => {
      bridgeEnsureEventWatcher(bridgeCtx);
      void bridgeSealOrphanMirrors(bridgeCtx);
    });
  }
}
