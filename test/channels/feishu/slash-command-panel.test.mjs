import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_SLASH_PANEL_CONFIG,
  MAX_SLASH_PANEL_COMMANDS,
  SLASH_COMMAND_MANIFEST,
  SLASH_PANEL_MODES,
  feishuSlashManifest,
  isCustomSlashPanel,
  isSlashPanelConfig,
  normalizeSlashPanelConfig,
  resolveSlashPanelManifest,
} from '../../../src/channels/feishu/slash-command-panel.mjs';

const PRODUCT_COMMANDS = [
  'menu', 'new', 'reset', 'clear', 'help', 'status', 'ws', 'ls', 'go',
  'mode', 'stop', 'steer', 'version', 'repair',
];

test('shipped Feishu slash panel is the Alien Buddy product set', () => {
  assert.deepEqual(SLASH_COMMAND_MANIFEST.map((entry) => entry.command), PRODUCT_COMMANDS);
  assert.deepEqual(feishuSlashManifest().map((entry) => entry.command), PRODUCT_COMMANDS);
  for (const name of ['fork', 'model', 'batch', 'send', 'cancel', 'preset', 'watch', 'tail']) {
    assert.equal(SLASH_COMMAND_MANIFEST.some((entry) => entry.command === name), false);
  }
});

test('normalizeSlashPanelConfig falls back to the shipped manifest', () => {
  for (const damaged of [undefined, null, 'custom', 7, [], { mode: 'unknown' }, { order: ['new'] }]) {
    assert.deepEqual(normalizeSlashPanelConfig(damaged), DEFAULT_SLASH_PANEL_CONFIG);
  }
  assert.deepEqual(
    normalizeSlashPanelConfig({ mode: SLASH_PANEL_MODES.DEFAULT, order: ['new'] }),
    DEFAULT_SLASH_PANEL_CONFIG,
  );
  assert.equal(isCustomSlashPanel(undefined), false);
  assert.equal(isCustomSlashPanel({ mode: SLASH_PANEL_MODES.CUSTOM, order: [] }), true);
});

test('normalizeSlashPanelConfig keeps a custom order and drops what the code cannot serve', () => {
  const normalized = normalizeSlashPanelConfig({
    mode: SLASH_PANEL_MODES.CUSTOM,
    order: ['/new', 'stop', 'new', 'not_a_command', '', null, 7, 'MENU', 'fork'],
  });
  assert.deepEqual(normalized.order, ['new', 'stop', 'menu']);
  assert.equal(Object.isFrozen(normalized), true);
  assert.equal(normalized.mode, SLASH_PANEL_MODES.CUSTOM);
});

test('normalizeSlashPanelConfig caps how many commands a panel may pin', () => {
  const order = SLASH_COMMAND_MANIFEST.map((entry) => entry.command);
  const normalized = normalizeSlashPanelConfig({ mode: SLASH_PANEL_MODES.CUSTOM, order });
  assert.equal(normalized.order.length, order.length);
  assert.ok(MAX_SLASH_PANEL_COMMANDS >= order.length);
  assert.deepEqual(
    normalizeSlashPanelConfig({
      mode: SLASH_PANEL_MODES.CUSTOM,
      order: [...order, ...order],
    }).order,
    order,
  );
});

test('isSlashPanelConfig accepts exactly the two shapes and rejects damaged input', () => {
  assert.equal(isSlashPanelConfig({ mode: SLASH_PANEL_MODES.DEFAULT, order: [] }), true);
  assert.equal(isSlashPanelConfig({ mode: SLASH_PANEL_MODES.CUSTOM, order: ['new', 'stop'] }), true);
  assert.equal(isSlashPanelConfig({ mode: SLASH_PANEL_MODES.DEFAULT, order: ['new'] }), false);
  assert.equal(isSlashPanelConfig({ mode: SLASH_PANEL_MODES.CUSTOM, order: ['/new'] }), false);
  assert.equal(isSlashPanelConfig({ mode: SLASH_PANEL_MODES.CUSTOM, order: ['new', 'new'] }), false);
  assert.equal(isSlashPanelConfig({ mode: SLASH_PANEL_MODES.CUSTOM, order: ['nope'] }), false);
  assert.equal(isSlashPanelConfig({ mode: SLASH_PANEL_MODES.CUSTOM }), false);
  assert.equal(isSlashPanelConfig({ mode: SLASH_PANEL_MODES.CUSTOM, order: [], extra: 1 }), false);
  assert.equal(isSlashPanelConfig(null), false);
});

test('resolveSlashPanelManifest follows the manifest or the configured order', () => {
  assert.deepEqual(
    resolveSlashPanelManifest(undefined).map((entry) => entry.command),
    SLASH_COMMAND_MANIFEST.map((entry) => entry.command),
  );
  const custom = resolveSlashPanelManifest({ mode: SLASH_PANEL_MODES.CUSTOM, order: ['stop', 'new'] });
  assert.deepEqual(custom.map((entry) => entry.command), ['stop', 'new']);
  assert.equal(custom[0].default, '停止当前任务');
  assert.equal(custom[1].icon, 'ai-deepthink_outlined');
  assert.deepEqual(
    resolveSlashPanelManifest({ mode: SLASH_PANEL_MODES.CUSTOM, order: [] }),
    [],
  );
});
