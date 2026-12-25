import React from 'react';
import { act, create } from 'react-test-renderer';
import assert from 'node:assert/strict';
import test from 'node:test';
import { FeishuSettingsTab } from '../../../plugin-src/client/channels/feishu/index.js';
import { openConfirmation } from '../../../plugin-src/client/channels/feishu/create-bot.js';

test('Desktop creates directly, reopens the same blocked link, retries an expired attempt, and clears cancellation', async t => {
  let counter = 0, attempt = 0;
  const opened = [], cancelled = [], timers = new Map();
  const previous = globalThis.window;
  globalThis.window = {
    open: (...args) => { opened.push(args); return null; },
    setInterval: () => ++counter, clearInterval() {},
    setTimeout(fn, ms) { timers.set(++counter, { fn, ms }); return counter; },
    clearTimeout: id => timers.delete(id),
    requestAnimationFrame(fn) { fn(); return ++counter; }, cancelAnimationFrame() {},
  };
  const urls = ['first','second','third'].map(code => 'https://open.feishu.cn/page/launcher?user_code=' + code);
  const rpcCall = async (endpoint, args) => {
    let value;
    if (endpoint === 'connection.status') value = { schemaVersion: 2, revision: 1, state: 'disconnected', bots: [] };
    else if (endpoint === 'provision.begin') value = { verificationUrl: urls[attempt], attemptId: String(++attempt), expiresAt: Date.now()+60000, pollIntervalMs: 800 };
    else if (endpoint === 'provision.poll') value = { status: 'expired', operation: 'provision' };
    else if (endpoint === 'provision.cancel') { cancelled.push(args.attemptId); value = { status: 'failed', operation: 'provision' }; }
    else throw Error(endpoint);
    return { ok: true, value };
  };
  let page;
  t.after(async () => { if (page) await act(() => page.unmount()); if (previous) globalThis.window = previous; else delete globalThis.window; });
  await act(async () => { page = create(React.createElement(FeishuSettingsTab, { rpcCall })); });
  const click = async node => act(async () => { node.props.onClick(); });
  const tree = () => JSON.stringify(page.toJSON());
  const action = text => page.root.findAllByType('button').find(node => node.children.includes(text));
  const start = () => click(page.root.findAllByType('button').find(node => node.props['aria-label'] === '接入机器人'));
  assert.equal(page.root.findAllByType('button').length, 1);
  assert.match(tree(), /可能改变原有事件回调/);
  await start();
  assert.deepEqual(opened, [[urls[0], '_blank', 'noopener,noreferrer']]);
  assert.match(tree(), /等待飞书确认/); assert.doesNotMatch(tree(), /二维码|在飞书中打开|倒计时/);
  assert.equal(page.root.findByType('a').props.href, urls[0]);
  await act(async () => { await [...timers.values()].find(x => x.ms === 800).fn(); });
  assert.match(tree(), /确认链接已过期/); assert.equal(page.root.findAllByType('a').length, 0);
  await click(action('重新接入'));
  assert.deepEqual(opened.map(x => x[0]), urls.slice(0,2));
  await click(action('取消'));
  assert.deepEqual(cancelled, ['1','2']);
  assert.doesNotMatch(tree(), /等待飞书确认|已取消添加|重新打开|确认链接已过期/);
  assert.doesNotMatch(tree(), /手动接入|改用应用凭据/);
  await start();
  await click(action('改用应用凭据'));
  assert.deepEqual(cancelled, ['1','2','3']);
  assert.equal(page.root.findByProps({ type: 'password' }).props.value, '');
  assert.doesNotMatch(tree(), /等待飞书确认/);
});

test('Desktop rejects unofficial links and does not open twice when launch cannot be confirmed', () => {
  let opens = 0;
  assert.throws(() => openConfirmation('https://example.org/', () => opens++));
  assert.equal(opens, 0);
  assert.equal(openConfirmation('https://open.feishu.cn/page/launcher', () => { opens++; throw Error(); }), false);
  assert.equal(opens, 1);
});
