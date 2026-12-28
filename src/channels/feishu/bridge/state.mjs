import { BusyMessageDispatcher } from '../../shared/busy-message-dispatcher.mjs';
import { BatchInputManager } from '../../shared/batch-input.mjs';
import { FEISHU_STEP_PUSH_MODES } from '../step-push-mode.mjs';
import { normalizeEngineMode } from '../engine-mode.mjs';
import { createCursorAgentStore } from '../cursor-engine-runtime.mjs';
import { createCodexThreadStore } from '../codex-engine-runtime.mjs';

export function createState(owner) {
  return {
    owner,
    client: undefined,
    channel: undefined,
    harness: undefined,
    state: undefined,
    contextEnhancement: undefined,
    groupHistory: undefined,
    groupHistoryScope: undefined,
    accessPolicy: undefined,
    queues: new Map(),
    busyMessages: new BusyMessageDispatcher(),
    batchInputs: new BatchInputManager(),
    pendingInteractions: new Map(),
    interactionKeys: new Map(),
    resolvedQuestionReplies: new Map(),
    answeredInteractionIds: new Map(),
    acceptedMessageIds: new Map(),
    interactionTasks: new Set(),
    commandTasks: new Set(),
    /** All accepted card work, including tasks waiting behind an earlier click. */
    cardActionTasks: new Set(),
    /** Per-conversation navigation/configuration serialization tails. */
    cardActionTails: new Map(),
    /** Per-conversation serialization for actual stop/steer side effects. */
    cardControlTails: new Map(),
    /** Pending callback count per conversation, used for bounded backpressure. */
    cardActionCounts: new Map(),
    /** Pending control count per conversation, isolated from ordinary UI work. */
    cardControlCounts: new Map(),
    /** Same callback retry joins the original task instead of repeating side effects. */
    cardActionInFlight: new Map(),
    /** Stop is idempotent per conversation; coalesce floods while one stop is pending. */
    cardStopInFlight: new Map(),
    /** Stable ids coalesced into a stop move to the completed cache when it settles. */
    cardStopFollowers: new Map(),
    /** Settled provider event ids stay deduplicated for a bounded retry window. */
    completedCardActions: new Map(),
    /** Last overload notice time per conversation. */
    cardOverloadNoticeAt: new Map(),
    approvals: undefined,
    status: undefined,
    allowedSenderOpenIds: undefined,
    replyTimeoutMs: undefined,
    logger: undefined,
    signal: undefined,
    botId: undefined,
    /** Optional voice capability (语音输入/语音回复); null disables all voice paths. */
    voice: null,
    /**
     * Pending voice turns: session key → { replyTo }, consumed when the full
     * answer lands. Keyed by the same session key as the message queue so
     * concurrent topics of one group chat never share a voice slot.
     */
    voiceTurns: new Map(),
    appId: undefined,
    botOpenId: undefined,
    groupResponseMode: undefined,
    /**
     * When true (the default), a question addressed to the bot opens a Feishu
     * topic of its own — in groups and in direct chats alike — and the answer
     * stays inside it. Turning it off keeps every question in the chat's main
     * session and answers it in the main feed.
     */
    mentionTopicReply: true,
    /**
     * When true (the default), `/new` opens the assistant-center menu after the
     * receipt, so the fresh session can pick its session, workspace, preset and
     * model in one place. Turning it off keeps `/new` a plain text receipt, as on
     * the other channels.
     */
    menuOnNew: false,
    /** Always on: light streaming process card + Alien Buddy result. */
    stepPush: true,
    /** Fixed product mode; legacy post / live_cot settings are ignored. */
    stepPushMode: FEISHU_STEP_PUSH_MODES.STREAMING_CARD,
    /** Bot engine preference: DeepSeek (Harness), Cursor, or Codex. */
    engineMode: normalizeEngineMode(null),
    /** Persist engine preference through the Host config store. */
    onEngineModeSave: null,
    /** Durable Cursor agent ids per conversation (Grok Build path). */
    cursorAgents: createCursorAgentStore(),
    /** Durable Codex thread ids per conversation (local CLI path). */
    codexThreads: createCodexThreadStore(),
    /** In-flight Codex AbortControllers: conversation key → controller. */
    codexRuns: new Map(),
    /** Optional async () => ({ key } | null) for Cursor API key resolution. */
    getCursorApiKey: null,
    /** Per-conversation step push state: key → { lastSentAt, count, breakerLogged }. */
    stepPushSendState: new Map(),
    /** Live streaming step cards: key → per-turn card state (streaming_card mode). */
    stepCards: new Map(),
    /** `${chatId}\0${open_id}` → the verified member entry, with the time it was verified. */
    verifiedChatMembers: new Map(),
    /** Set once Feishu reports the app cannot urgent messages; cleared only by a restart. */
    urgentAppUnavailable: false,
    /** In-flight turn stop markers: key → { requested } for 已停止 sealing. */
    stepStopFlags: new Map(),
    /** Injectable clock for step push throttling (tests pass a fake one). */
    stepPushClock: undefined,
    /** Group chats this bot has seen; only these may use topic replies. */
    groupChatIds: new Set(),
    /** Anchor message id → whether its replies should stay in a Feishu topic. */
    anchorTopicReply: new Map(),
    /** Main-feed roots this bot intends to auto-open as topics, awaiting thread_id. */
    rootCandidates: new Map(),
    /** Last successfully injected topic root per conversation and AI session. */
    topicAnchors: new Map(),
    repair: undefined,
    repairAttempt: null,
    repairMonitorVersion: 0,
    repairPollIntervalMs: undefined,
    repairLinkWaitMs: undefined,
    /** Number-tappable menus: conversation key → menu state. */
    menus: new Map(),
    /** Interactive-card message id → route context for button callbacks. */
    cardKeys: new Map(),
    cliCards: new Map(),
    alienBuddy: undefined,
    results: undefined,
    draftBusy: new Set(),
    /** The global event-mux watcher (one per bridge). */
    eventWatcher: null,
    deferred: undefined,
    /** Serializes completion work per session without blocking unrelated sessions. */
    eventTails: new Map(),
    /** Coalesces baseline compensation and records whether a trailing pass is needed. */
    pendingCompensations: new Map(),
    /** Bounded live arrivals bridge target-list, persistence, and history-projection races. */
    observedCompletionEvents: new Map(),
    /** Earliest completion that still needs delivery for each watch. */
    failedWatchSeqs: new Map(),
    /** Host resolver: sessionId -> synced DM targets [{ openId, botId }]. */
    sessionSyncTargetsFor: null,
    /** Per-turn mirrors and recent delivery receipts, scoped to this bot. */
    sessionSyncTurns: new Map(),
    sessionSyncCurrentTurns: new Map(),
    sessionSyncIdleTimers: new Map(),
    /** Conversation keys with an IM ask in flight (set BEFORE the turn starts). */
    imTurnKeys: new Set(),
    /** Where each conversation posts: { chatId, replyToMessageId } (last inbound). */
    conversationRoutes: new Map(),
    /** Goal rounds currently rendering into a bound conversation, by key. */
    goalRounds: new Map(),
    goalTurnStarts: new Map(),
    cardDataTimeoutMs: undefined,
    requestTimeoutMs: undefined,
    /** When true, approval/question interactions render as Feishu cards (buttons). */
    interactionCards: true,
  };
}
