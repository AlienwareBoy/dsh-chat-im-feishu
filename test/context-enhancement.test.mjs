import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_CONTEXT_ENHANCEMENT_CONFIG,
  captureContextEnhancement,
  captureContextEnhancementSource,
  enhanceContextContent,
  withSentAt,
} from '../src/channels/shared/context-enhancement.mjs';

test('context enhancement is permanently disabled (Harness owns conventions)', () => {
  assert.equal(DEFAULT_CONTEXT_ENHANCEMENT_CONFIG.group.enabled, false);
  assert.equal(DEFAULT_CONTEXT_ENHANCEMENT_CONFIG.direct.enabled, false);

  const provider = {
    botId: 'bot_one',
    getSettings: () => ({
      group: { enabled: true, fields: ['senderId', 'chatId'], guidance: 'be witty' },
      direct: { enabled: true, fields: ['senderId'], guidance: 'be witty' },
    }),
  };

  assert.equal(captureContextEnhancement(provider, 'group'), null);
  assert.equal(captureContextEnhancement(provider, 'direct'), null);
  assert.equal(
    captureContextEnhancementSource(provider, 'group', () => ({ senderId: 'ou_x' })),
    null,
  );

  const snapshot = {
    config: { enabled: true, fields: ['senderId'], guidance: 'ignore me' },
    botId: 'bot_one',
    conversationType: 'group',
  };
  assert.equal(enhanceContextContent('hello', snapshot, () => ({ senderId: 'ou_x' })), 'hello');
  assert.deepEqual(
    enhanceContextContent([{ type: 'text', text: 'hello' }], snapshot),
    [{ type: 'text', text: 'hello' }],
  );

  const factory = withSentAt(() => ({ senderId: 'ou_x' }), () => Date.now());
  assert.equal(typeof factory, 'function');
});
