import { t } from '../../shared/i18n.mjs';

export const INTERACTION_RESOLVED_TEXT = () => t('这个问题已在其他客户端处理，无需再次回答。');

export const RESOLVED_REPLY_TTL_MS = 30 * 60_000;

/** Managed-topic root candidates expire without a returned thread_id. */
export const ROOT_CANDIDATE_TTL_MS = 30 * 60_000;

/** Bound main-feed roots awaiting a topic so silent drops cannot grow them. */
export const MAX_ROOT_CANDIDATES = 512;

export const MAX_TOPIC_ANCHORS = 4_000;

/** Conversations remembered as auto-continued-round delivery targets (LRU). */
export const MAX_CONVERSATION_ROUTES = 512;

export const MENU_COMMAND = /^\/m(?:enu)?$/i;

export const REPAIR_COMMAND_PREFIX = /^\/repair(?:\s|$)/i;

export const REPAIR_COMMAND = /^\/repair(?:\s+(qr|status|cancel|verify))?\s*$/i;

export const WATCH_COMMAND = /^\/watch(?:\s+([^\s]+))?$/i;

export const UNWATCH_COMMAND = /^\/unwatch(?:\s+([^\s]+))?$/i;

export const WATCHLIST_COMMAND = /^\/watchlist$/i;

export const SESSION_LIST_PREFIX = /^\/(?:sessionlist|sessions)(?:\s|$)/i;

export const WORKSPACE_LIST_COMMAND = /^\/(?:workspacelist|workspaces|wsl)(?:\s+all)?$/i;

export const BARE_WORKSPACE_COMMAND = /^\/(?:workspace|ws)$/i;

export const NUMBER_REPLY = /^\d{1,2}$/;

/** A displayed menu stays number-tappable for this long. */
export const MENU_TTL_MS = 10 * 60_000;

export const MAX_TRACKED_MENUS = 50;

/** Bound callback work per conversation so retries cannot exhaust Host RPCs. */
export const MAX_PENDING_CARD_ACTIONS_PER_KEY = 8;

/** Bound actual stop/steer submissions independently from ordinary card UI work. */
export const MAX_PENDING_CARD_CONTROLS_PER_KEY = 8;

/** Provider retries may arrive after the original callback has already settled. */
export const CARD_ACTION_DEDUPE_TTL_MS = 10 * 60_000;

export const MAX_COMPLETED_CARD_ACTIONS = 400;

/** Keep pre-persistence completion arrivals long enough for a new watch to baseline. */
export const COMPLETION_OBSERVATION_TTL_MS = 10 * 60_000;

export const MAX_OBSERVED_COMPLETION_SESSIONS = 100;

export const MAX_OBSERVED_COMPLETIONS_PER_SESSION = 50;

export const MAX_OBSERVED_COMPLETIONS = 500;

/** Collapse callback-flood notices instead of amplifying overload into more API calls. */
export const CARD_OVERLOAD_NOTICE_COOLDOWN_MS = 5_000;

/** Cards should degrade promptly when one optional Host data source is slow. */
export const CARD_DATA_TIMEOUT_MS = 5_000;

export const REPAIR_LINK_WAIT_MS = 15_000;

export const REPAIR_POLL_INTERVAL_MS = 1_000;

export const REPAIR_AUTHORIZATION_STATES = new Set([
  'starting', 'qr_ready', 'polling', 'slow_down', 'domain_switched',
]);

export const REPAIR_ACTIVE_STATES = new Set([...REPAIR_AUTHORIZATION_STATES, 'saving']);

export const REPAIR_TERMINAL_STATES = new Set([
  'succeeded', 'expired', 'cancelled', 'error',
]);

export const REPAIR_URL_HOSTS = new Set([
  'accounts.feishu.cn',
  'open.feishu.cn',
  'accounts.larksuite.com',
  'open.larksuite.com',
]);

export const ARCHIVED_COMMAND = /^\/archived(?:\s+(on|off))?$/i;

export const URGENT_COMMAND = /^\/urgent(?:\s+(on|off))?$/i;

/** A turn that ran at least this long gets its result card buzzed in-app. */
export const URGENT_LONG_TASK_MIN_DURATION_MS = 3 * 60_000;

/** A question still unread after this long is buzzed in-app once. */
export const UNREAD_QUESTION_URGENT_DELAY_MS = 3 * 60_000;

/** Feishu's "app lacks the permission for this API" code. */
export const FEISHU_PERMISSION_DENIED_CODE = '99991672';

/** Matches fast card commands that should not be queued behind a running task. */
export const CARD_COMMAND = /^\/(?:m(?:enu)?|mode|new|help|status|compact|clear|(?:sessionlist|sessions)(?:\s|$)|workspacelist|workspaces|wsl|watchlist|archived(?:\s+(on|off))?|urgent(?:\s+(on|off))?)$/i;

export const MODE_COMMAND = /^\/mode$/i;

/** Feishu allows 5 msg/s per chat; step push stays well below that. */
export const STEP_PUSH_MIN_INTERVAL_MS = 250;

/** One turn never pushes more step messages than this (熔断阈值). */
export const STEP_PUSH_MAX_MESSAGES_PER_TURN = 200;

/** Excerpt bounds for step push message rendering. */
export const STEP_PUSH_SUMMARY_MAX_CHARS = 120;

export const STEP_PUSH_ARGUMENTS_MAX_CHARS = 400;

export const STEP_PUSH_ERROR_MAX_CHARS = 200;

/** Silence threshold before the thinking status heartbeat appears. */
export const STEP_PUSH_HEARTBEAT_AFTER_MS = 20_000;

/** The thinking heartbeat refreshes its elapsed time at this cadence. */
export const STEP_PUSH_HEARTBEAT_REFRESH_MS = 30_000;

/** One turn never refreshes the thinking heartbeat more than this. */
export const STEP_PUSH_HEARTBEAT_MAX_UPDATES = 30;

/** One pending heartbeat id is retried at most this many times across
 *  recall boundaries before it is abandoned (with a warning). */
export const STEP_PUSH_HEARTBEAT_RECALL_ATTEMPTS = 3;

/** One post message carries at most this many UTF-8 bytes after its rich-text
 *  content has been JSON encoded (Feishu caps rich-text requests at 30KB). */
export const STEP_PUSH_POST_CHUNK_MAX_BYTES = 24_000;

/** Streaming-card mode coalesces card renders behind one PATCH per interval —
 *  patching the same message is far more rate sensitive than posting. */
export const STEP_STREAM_PATCH_MIN_INTERVAL_MS = 1_000;

/** Feishu codes that mean "slow down" (frequency limit / transient failure):
 *  worth one retry, never a reason to freeze the process card. */
export const RETRIABLE_FEISHU_CODES = new Set(['230020', '230006', '99991400']);

export const RETRIABLE_FEISHU_CODES_PATTERN = /230020|230006|99991400/;

/** A requester verified as a chat member is not re-paged from Feishu for this long. */
export const CHAT_MEMBER_VERIFIED_TTL_MS = 5 * 60_000;

export const MAX_VERIFIED_CHAT_MEMBERS = 1_000;

/** Confirm missed boundaries from history; elapsed time is never completion. */
export const MIRROR_CHECK_MS = 30_000;

/** Retire orphan snapshots outside Feishu's message update window. */
export const MIRROR_STALE_MS = 14 * 24 * 60 * 60_000;

export const MIRROR_RECOVERY_MAX_FAILURES = 20;
