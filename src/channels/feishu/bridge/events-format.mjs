import { t } from '../../shared/i18n.mjs';

/**
 * The one-line label an auto-continued round shows in the conversation. The
 * Harness goal driver feeds the round a `<goal_round>` prompt that must never
 * reach the chat, so both the goal-round card and the session-sync mirror
 * announce the round by number instead of echoing that text.
 */
export function goalRoundLabel(round) {
  return Number.isSafeInteger(round) && round > 0
    ? t('🔄 目标自动续跑（第 {round} 轮）', { round })
    : t('🔄 目标自动续跑');
}

export function mirrorErrorText(error) {
  return [error?.response?.data?.msg, error?.msg, error?.message]
    .filter((value) => typeof value === 'string' && value.trim()).join('; ') || String(error);
}

export function isExpiredMirrorError(error) {
  return /Message has expired when updating message|Message can only be updated within fourteen days/i
    .test(mirrorErrorText(error));
}
