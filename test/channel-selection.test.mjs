import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CHANNEL_KEYS,
  channelSelectionArgument,
  describeSelection,
  disabledChannelStubs,
  findChannel,
  parseChannelSelection,
} from '../plugin-src/host/channel-selection.mjs';

test('no selection keeps every channel', () => {
  for (const raw of [undefined, null, '', '   ', 'all']) {
    const selection = parseChannelSelection(raw);
    assert.deepEqual(selection.selected, [...CHANNEL_KEYS]);
    assert.deepEqual(selection.disabled, []);
  }
});

test('feishu selection keeps only feishu', () => {
  const selection = parseChannelSelection('feishu');
  assert.deepEqual(selection.selected, ['feishu']);
  assert.deepEqual(selection.disabled, []);
});

test('an unknown channel fails the build instead of shipping a surprise', () => {
  assert.throws(() => parseChannelSelection('feishu,wechat'), /unknown channel\(s\) wechat/u);
  assert.throws(() => parseChannelSelection('telegram'), /unknown channel\(s\) telegram/u);
});

test('the flag wins over the environment variable', () => {
  const env = { DSH_IM_CHANNELS: 'feishu' };
  assert.equal(channelSelectionArgument([], env), 'feishu');
  assert.equal(channelSelectionArgument(['--channels=feishu'], env), 'feishu');
  assert.equal(channelSelectionArgument(['--minify'], {}), undefined);
});

test('every channel has a distinct key and directory', () => {
  const keys = new Set();
  const dirs = new Set();
  for (const key of CHANNEL_KEYS) {
    const channel = findChannel(key);
    assert.ok(channel, `${key} resolves`);
    assert.ok(!keys.has(channel.key), `${channel.key} is unique`);
    assert.ok(!dirs.has(channel.dir), `${channel.dir} is unique`);
    keys.add(channel.key);
    dirs.add(channel.dir);
  }
  assert.equal(findChannel('feishu').key, 'feishu');
  assert.equal(findChannel('nope'), null);
});

test('the stub plugin only intercepts dropped channel entries', async () => {
  const plugin = disabledChannelStubs(['feishu']);
  const resolved = [];
  const loaded = [];
  plugin.setup({
    onResolve(_options, callback) {
      for (const path of [
        './channels/feishu/index.mjs',
        './channels/feishu/rpc.mjs',
      ]) {
        resolved.push([path, callback({ path }, {})]);
      }
    },
    onLoad(_options, callback) {
      loaded.push(callback({ path: './channels/feishu/index.mjs', namespace: 'dsh-im-disabled-channel' }));
    },
  });
  const byPath = new Map(resolved);
  assert.deepEqual(byPath.get('./channels/feishu/index.mjs'), {
    path: './channels/feishu/index.mjs',
    namespace: 'dsh-im-disabled-channel',
  });
  assert.equal(byPath.get('./channels/feishu/rpc.mjs'), null);
  assert.match(loaded[0].contents, /export async function apply/u);
});

test('the build log names what went in', () => {
  assert.equal(describeSelection(parseChannelSelection(undefined)), `channels: all ${CHANNEL_KEYS.length}`);
  assert.equal(describeSelection(parseChannelSelection('feishu')), `channels: all ${CHANNEL_KEYS.length}`);
});
