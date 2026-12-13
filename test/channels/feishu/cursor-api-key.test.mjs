import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CURSOR_API_KEY_SECRET_REF,
  maskCursorApiKey,
  normalizeCursorApiKeyStatus,
  verifyCursorApiKey,
} from '../../../src/channels/feishu/cursor-api-key.mjs';

test('maskCursorApiKey keeps only a short hint', () => {
  assert.equal(maskCursorApiKey('key_abcdefghijklmnopqrstuvwxyz'), '…wxyz');
  assert.equal(maskCursorApiKey(''), null);
});

test('normalizeCursorApiKeyStatus defaults and redacts', () => {
  assert.deepEqual(normalizeCursorApiKeyStatus(null), {
    configured: false,
    expired: false,
    hint: null,
    source: null,
    email: null,
  });
  assert.equal(
    normalizeCursorApiKeyStatus({ configured: true, hint: '…abcd', source: 'plugin' }).configured,
    true,
  );
  const expired = normalizeCursorApiKeyStatus({
    configured: true,
    expired: true,
    hint: '…zzzz',
    source: 'sdk-store',
  });
  assert.equal(expired.configured, false);
  assert.equal(expired.expired, true);
  assert.equal(expired.hint, '…zzzz');
  assert.equal(expired.source, 'sdk-store');
});

test('verifyCursorApiKey rejects empty and accepts mocked Cursor.me', async () => {
  await assert.rejects(() => verifyCursorApiKey(''), (error) => error.code === 'cursor-api-key-empty');
  const result = await verifyCursorApiKey('key_live_test_value_123456', {
    loadSdk: async () => ({
      Cursor: {
        me: async ({ apiKey }) => {
          assert.match(apiKey, /^key_live_/);
          return { userEmail: 'a@example.com', apiKeyName: 'test' };
        },
      },
    }),
  });
  assert.equal(result.email, 'a@example.com');
  assert.equal(CURSOR_API_KEY_SECRET_REF, 'DSH_FEISHU_CURSOR_API_KEY');
});
