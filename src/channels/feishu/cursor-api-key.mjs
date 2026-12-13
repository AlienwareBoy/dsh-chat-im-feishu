/**
 * Cursor / Grok Build API key for the Feishu Cursor engine.
 * Stored in the DSH credential vault; never returned raw to the client UI.
 */

import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  CURSOR_API_KEY_SECRET_REF,
  maskCursorApiKey,
  normalizeCursorApiKeyStatus,
} from './cursor-api-key-shared.mjs';

export {
  CURSOR_API_KEY_SECRET_REF,
  CURSOR_API_KEY_DASHBOARD_URL,
  maskCursorApiKey,
  normalizeCursorApiKeyStatus,
} from './cursor-api-key-shared.mjs';

function cleanKey(value) {
  if (typeof value !== 'string') return '';
  const key = value.trim();
  if (!key || key.length > 512) return '';
  return key;
}

async function readSdkStoreKey() {
  const path = join(homedir(), '.cursor', 'sdk', 'auth.json');
  try {
    const raw = JSON.parse(await readFile(path, 'utf8'));
    const key = cleanKey(raw?.apiKey);
    if (!key) return null;
    const expires = Number(raw?.apiKeyExpiresAtMs);
    const expired = Number.isFinite(expires) && expires > 0 && expires <= Date.now();
    return {
      key,
      email: typeof raw?.email === 'string' ? raw.email : null,
      source: 'sdk-store',
      expired,
    };
  } catch {
    return null;
  }
}

function readEnvKey(env = process.env) {
  const direct = cleanKey(env.CURSOR_API_KEY || env.GROK_BUILD_API_KEY);
  if (direct) return { key: direct, email: null, source: 'env' };
  return null;
}

/**
 * Resolve the effective Cursor API key without exposing it to the UI.
 * Preference: plugin vault → env → ~/.cursor/sdk/auth.json.
 */
export async function resolveCursorApiKey({
  credentials = null,
  env = process.env,
} = {}) {
  if (credentials && typeof credentials.resolve === 'function') {
    try {
      const resolved = await credentials.resolve(CURSOR_API_KEY_SECRET_REF);
      const key = cleanKey(resolved?.value);
      if (key) {
        return {
          key,
          email: null,
          source: 'plugin',
          hint: maskCursorApiKey(key),
          expired: false,
        };
      }
    } catch {
      // fall through
    }
  }
  const fromEnv = readEnvKey(env);
  if (fromEnv) {
    return { ...fromEnv, hint: maskCursorApiKey(fromEnv.key), expired: false };
  }
  const fromStore = await readSdkStoreKey();
  if (fromStore) {
    return {
      ...fromStore,
      hint: maskCursorApiKey(fromStore.key),
      expired: fromStore.expired === true,
    };
  }
  return null;
}

export async function cursorApiKeyStatus({
  credentials = null,
  env = process.env,
  verify = false,
} = {}) {
  const resolved = await resolveCursorApiKey({ credentials, env });
  if (!resolved) return normalizeCursorApiKeyStatus(null);
  if (resolved.expired) {
    return normalizeCursorApiKeyStatus({
      configured: false,
      expired: true,
      hint: resolved.hint,
      source: resolved.source,
      email: resolved.email,
    });
  }
  if (verify) {
    try {
      const profile = await verifyCursorApiKey(resolved.key);
      return normalizeCursorApiKeyStatus({
        configured: true,
        expired: false,
        hint: resolved.hint,
        source: resolved.source,
        email: profile?.email ?? resolved.email,
      });
    } catch (error) {
      if (error?.code === 'cursor-api-key-invalid'
        || error?.code === 'cursor-api-key-empty'
        || /api.?key|auth|unauthor|401|403|expired/i.test(String(error?.message ?? ''))) {
        return normalizeCursorApiKeyStatus({
          configured: false,
          expired: true,
          hint: resolved.hint,
          source: resolved.source,
          email: null,
        });
      }
      // Network / SDK missing: keep configured based on local presence.
    }
  }
  return normalizeCursorApiKeyStatus({
    configured: true,
    expired: false,
    hint: resolved.hint,
    source: resolved.source,
    email: resolved.email,
  });
}

/**
 * Best-effort live check. Uses Cursor.me when @cursor/sdk is available.
 */
export async function verifyCursorApiKey(apiKey, { loadSdk } = {}) {
  const key = cleanKey(apiKey);
  if (!key) {
    const error = new Error('请输入 Cursor API Key。');
    error.code = 'cursor-api-key-empty';
    throw error;
  }
  let sdk;
  try {
    if (loadSdk) {
      sdk = await loadSdk();
    } else {
      let base = fileURLToPath(import.meta.url);
      try { base = realpathSync(base); } catch { /* keep */ }
      sdk = createRequire(pathToFileURL(base))('@cursor/sdk');
    }
  } catch (cause) {
    try {
      sdk = await import('@cursor/sdk');
    } catch (fallback) {
      const error = new Error('本机未安装 @cursor/sdk，无法校验密钥。');
      error.code = 'cursor-engine-unavailable';
      error.cause = cause ?? fallback;
      throw error;
    }
  }
  const me = sdk?.Cursor?.me;
  if (typeof me !== 'function') {
    return { ok: true, email: null, apiKeyName: null };
  }
  try {
    const profile = await me({ apiKey: key });
    return {
      ok: true,
      email: typeof profile?.userEmail === 'string' ? profile.userEmail : null,
      apiKeyName: typeof profile?.apiKeyName === 'string' ? profile.apiKeyName : null,
    };
  } catch (cause) {
    const message = String(cause?.message ?? cause ?? '');
    const authish = /api.?key|auth|unauthor|401|403|service token|invalid/i.test(message);
    const error = new Error(
      authish
        ? '密钥校验未通过（Cursor.me）。仍可保存到本机；若发送失败请到控制台核对密钥。'
        : (message || '无法连接 Cursor，请稍后重试。'),
    );
    error.code = 'cursor-api-key-invalid';
    error.cause = cause;
    throw error;
  }
}
