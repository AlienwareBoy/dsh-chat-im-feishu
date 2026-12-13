/**
 * Browser-safe Cursor API key presentation helpers (no Node / SDK imports).
 */

/** Must match /^[A-Za-z_][A-Za-z0-9_]*$/ — DSH credentials reject `/` and `-`. */
export const CURSOR_API_KEY_SECRET_REF = 'DSH_FEISHU_CURSOR_API_KEY';

export const CURSOR_API_KEY_DASHBOARD_URL = 'https://cursor.com/dashboard?tab=integrations';

export function maskCursorApiKey(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim();
  if (!key) return null;
  if (key.length <= 4) return '••••';
  return `…${key.slice(-4)}`;
}

export function normalizeCursorApiKeyStatus(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return Object.freeze({
      configured: false,
      expired: false,
      hint: null,
      source: null,
      email: null,
    });
  }
  const expired = value.expired === true;
  const configured = value.configured === true && !expired;
  const hint = typeof value.hint === 'string' && value.hint.trim()
    ? value.hint.trim().slice(0, 16)
    : null;
  const source = ['plugin', 'env', 'sdk-store'].includes(value.source) ? value.source : null;
  const email = typeof value.email === 'string' && value.email.trim()
    ? value.email.trim().slice(0, 200)
    : null;
  return Object.freeze({
    configured,
    expired,
    hint: (configured || expired) ? hint : null,
    source: (configured || expired) ? source : null,
    email: configured ? email : null,
  });
}
