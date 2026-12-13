export const FEISHU_STEP_PUSH_MODES = Object.freeze({
  POST: 'post',
  STREAMING_CARD: 'streaming_card',
  LIVE_COT: 'live_cot',
});

/**
 * Product default: always use the light streaming process card + Alien Buddy
 * result. UI / RPC no longer expose this; stored legacy values are ignored.
 * Process-card expand switches (thinking/tools) were removed — collapsible
 * panels follow running/completed state only.
 */
export const DEFAULT_FEISHU_STEP_PUSH_MODE = FEISHU_STEP_PUSH_MODES.STREAMING_CARD;
export const DEFAULT_FEISHU_STEP_PUSH_ENABLED = true;

export function normalizeFeishuStepPushMode(_value) {
  return DEFAULT_FEISHU_STEP_PUSH_MODE;
}

export function isFeishuStepPushMode(value) {
  return value === FEISHU_STEP_PUSH_MODES.POST
    || value === FEISHU_STEP_PUSH_MODES.STREAMING_CARD
    || value === FEISHU_STEP_PUSH_MODES.LIVE_COT;
}
