import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  alienBuddyCard, formatTaskDuration, resultRequester, resultDetailPages, resultSummary,
} from '../src/channels/feishu/alien-buddy.mjs';
import { FeishuResultStore, saveFeishuResult } from '../src/channels/feishu/result-store.mjs';
import { localCardKnowledge } from '../plugin-src/host/bot-cli/card-knowledge.mjs';
import { openStore } from '../plugin-src/host/bot-cli/store.mjs';
import { team } from '../plugin-src/host/bot-cli/team.mjs';
import { VerifiedFeishuChannel } from '../src/channels/feishu/feishu-channel.mjs';
import { FeishuHarnessBridge } from '../src/channels/feishu/bridge.mjs';
import { setImHostLanguage } from '../src/channels/shared/i18n.mjs';
import { createImHostPlugin } from '../plugin-src/host/index.mjs';
import { buildList } from '../plugin-src/host/channel-list-rpc.mjs';
import { hasConfiguredChannel } from '../plugin-src/host/sidebar-settings.mjs';
import { mkdir, writeFile } from 'node:fs/promises';

setImHostLanguage('zh');
const record = () => ({
  id: 'round-1', key: 'p2p:oc_chat', chatId: 'oc_chat', sessionId: 'session-1',
  question: '第一轮的问题', answer: '第一轮的结论\n\n**来源**\n原始来源',
  summary: '第一轮的结论', messages: [{ messageId: 'om_result' }], detailPage: 0,
  recipient:{id:'ou_owner',type:'user'},
});
function buttons(card) {
  return card.body.elements.flatMap((element) => element.columns ?? [])
    .flatMap((column) => column.elements).filter((element) => element.tag === 'button');
}
function footerMention(card) {
  const row = card.body.elements.at(-1);
  const left = row?.columns?.[0]?.elements?.[0];
  return left?.tag === 'markdown' ? left.content : '';
}

test('requester is whoever @ the bot; answer at-tags never become the recipient', () => {
  assert.equal(resultRequester({}), null);
  assert.equal(resultRequester({ sender: { sender_id: { open_id: 'bad' } } }), null);
  for (const type of ['bot', 'user']) {
    const senderType = type === 'bot' ? 'app' : 'user';
    const recipient = resultRequester({
      sender: { sender_type: senderType, sender_id: { open_id: 'ou_a' } },
    });
    assert.deepEqual(recipient, { id: 'ou_a', name: '', type });
    const card = alienBuddyCard({
      ...record(),
      recipient: { ...recipient, name: 'A' },
      durationMs: 3 * 60 * 1000 + 42 * 1000,
    });
    assert.equal(buttons(card).length, 2);
    assert.match(footerMention(card), /@A/);
    const timer = card.body.elements[0].columns.at(-1).elements[0];
    assert.deepEqual(timer, { tag: 'markdown', content: '3m', text_align: 'right' });
    assert.equal(JSON.stringify(card).includes('ou_b'), false);
  }
  for (const [ms, expected] of [[0,'0s'],[18000,'18s'],[59999,'59s'],[60000,'1m'],
    [3599999,'59m'],[3600000,'1h'],[3661000,'1h1m'],[7199999,'1h59m'],[7200000,'2h']]) assert.equal(formatTaskDuration(ms), expected);
  const privateCard = alienBuddyCard({ ...record(), recipient: { type: 'user', id: 'ou_a', name: '' } });
  assert.deepEqual(privateCard.body.elements.at(-1).columns[0].elements, [
    { tag: 'person', user_id: 'ou_a', show_name: true, show_avatar: false },
  ]);
  const card = alienBuddyCard(record());
  assert.deepEqual(buttons(card).map((button) => button.text.content), ['沉淀', '详情']);
  assert.equal(buttons(card).every((button) => button.type === 'text'), true);
  assert.equal(card.header?.title?.content, 'Alien Buddy');
  assert.equal(card.header?.text_tag_list, undefined);
  assert.equal(card.body.elements.some((element) => element.element_id === 'stream_md'), false);
});

test('streaming Alien Buddy cards keep stream_md; message cards reject invalid icons', () => {
  const streaming = alienBuddyCard(record(), { streaming: true, iconKey: 'img_ok' });
  assert.equal(streaming.body.elements.some((element) => element.element_id === 'stream_md'), true);
  assert.equal(streaming.header?.icon?.tag, 'custom_icon');
  assert.equal(streaming.header?.icon?.img_key, 'img_ok');
  assert.equal(JSON.stringify(alienBuddyCard(record(), { iconKey: 'not-an-img' })).includes('img_key'), false);
});

test('long results stay compact and details preserve all pages of the original round', () => {
  const answer = Array.from({ length: 100 }, (_, index) => `段落 ${index}：${'说明'.repeat(50)}`).join('\n\n');
  const row = { ...record(), answer };
  assert.equal(resultSummary(answer), answer);
  assert.match(JSON.stringify(alienBuddyCard(row)), /段落 99/);
  const pages = resultDetailPages(row);
  assert.ok(pages.length > 1);
  assert.match(pages.at(-1), /段落 99/);
  assert.match(JSON.stringify(alienBuddyCard({ ...row, detailPage: pages.length })), /段落 99/);
});

test('result routes and original answers survive a fresh store instance', async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'alien-buddy-')), 'results.json');
  const store = new FeishuResultStore(path);
  await store.put(record());
  await store.put({ ...record(), id: 'round-2', answer: '第二轮的结论', messages: [{ messageId: 'om_next' }] });
  const restored = new FeishuResultStore(path);
  assert.equal((await restored.get('round-1')).answer, record().answer);
  assert.equal((await restored.route('om_result')).resultId, 'round-1');
  assert.equal((await restored.route('om_next')).resultId, 'round-2');
});

test('saving requires verification and uses a stable idempotency key across retries', async () => {
  await assert.rejects(saveFeishuResult(record(), null), { code: 'result-save-unconfigured' });
  await assert.rejects(saveFeishuResult(record(), async () => ({ id: 'unverified' })), /未确认/);
  const keys = [];
  const adapter = async (payload) => {
    keys.push(payload.idempotencyKey);
    assert.equal(payload.question, record().question);
    assert.equal(payload.conclusion, record().summary);
    return { id: 'knowledge-1', verified: true };
  };
  const saved = await saveFeishuResult(record(), adapter);
  await saveFeishuResult(record(), adapter);
  await saveFeishuResult(saved, adapter);
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
});

function callback(action, eventId, operator = 'ou_owner') {
  return { event_id: eventId, operator: { open_id: operator }, context: {
    open_message_id: 'om_result', open_chat_id: 'oc_chat',
  }, action: { value: { action } } };
}
function bridgeFixture(store, saveResult) {
  const patches = [];
  const notices = [];
  const client = { im: { v1: { message: {
    patch: async (request) => { patches.push(JSON.parse(request.data.content)); return { code: 0 }; },
    reply: async (request) => {
      notices.push(JSON.parse(request.data.content)); return { code: 0, data: { message_id: 'om_notice' } };
    },
  } } } };
  const bridge = new FeishuHarnessBridge({
    client, channel: {}, harness: {}, state: { sessionFor: () => 'session-2',hasSeen:()=>false,markSeen:async()=>{} },
    status: {}, allowedSenderOpenIds: new Set(['ou_owner']),
    alienBuddy: { store, saveResult, summarize:async p=>p.includes('只保留决定')?'修订后的决定':'第一轮的结论', iconKey: 'img_cat' }, logger: { warn() {} },
  });
  return { bridge, patches, notices };
}

test('restored callbacks show the original round and reject a forged result or another actor', async () => {
  const store = new FeishuResultStore();
  await store.put(record());
  const { bridge, patches } = bridgeFixture(store);
  await bridge.onCardAction(callback('result:details:round-1', 'event-1'));
  assert.equal(patches.length, 1);
  assert.match(JSON.stringify(patches[0]), /第一轮的问题/);
  assert.match(JSON.stringify(patches[0]), /第一轮的结论/);
  assert.equal(patches[0].header?.icon?.tag, 'custom_icon');
  assert.equal(patches[0].header?.icon?.img_key, 'img_cat');
  assert.equal(patches[0].header?.title?.content, 'Alien Buddy');
  await bridge.onCardAction(callback('result:details:round-other', 'event-2'));
  await bridge.onCardAction(callback('result:details:round-1', 'event-3', 'ou_outsider'));
  assert.equal(patches.length, 1);
});

test('two save clicks and a restarted bridge write once; unconfigured saving remains explicit', async () => {
  const store = new FeishuResultStore();
  await store.put(record());
  let writes = 0;
  const saveResult = async () => { writes += 1; return { id: 'kb-1', verified: true }; };
  const fixture = bridgeFixture(store, saveResult);
  await fixture.bridge.onCardAction(callback('result:save:round-1', 'save-1'));
  await fixture.bridge.onCardAction(callback('result:save:round-1', 'save-2'));
  assert.equal(writes,0);
  const confirm=callback('result:confirm:round-1:1','save-3');
  confirm.context.open_message_id='om_notice';
  await bridgeFixture(store, saveResult).bridge.onCardAction(confirm);
  await fixture.bridge.onCardAction({...confirm,event_id:'duplicate'});
  assert.equal(writes, 1);
  assert.equal((await store.get('round-1')).saved.id, 'kb-1');
  await store.put(record());
  const missing = bridgeFixture(store);
  await missing.bridge.onCardAction(callback('result:save:round-1', 'save-4'));
  assert.equal((await store.get('round-1')).saved, undefined);
  assert.match(JSON.stringify(missing.notices), /未配置知识库/);
});

test('reply revises the draft; stale confirmation cannot write the previous version',async()=>{
  const store=new FeishuResultStore();await store.put(record());const writes=[];
  const {bridge}=bridgeFixture(store,async p=>{writes.push(p.conclusion);return {id:'verified',verified:true};});
  await bridge.onCardAction(callback('result:save:round-1','prepare'));
  await bridge.accept({sender:{sender_type:'user',sender_id:{open_id:'ou_owner'}},message:{chat_type:'p2p',chat_id:'oc_chat',
    message_id:'om_edit',parent_id:'om_notice',message_type:'text',content:JSON.stringify({text:'只保留决定'})}});
  const confirm=n=>{const e=callback('result:confirm:round-1:'+n,'confirm'+n);e.context.open_message_id='om_notice';return bridge.onCardAction(e);};
  await confirm(1);assert.equal(writes.length,0);await confirm(2);assert.deepEqual(writes,['修订后的决定']);
});

test('card click survives restart, CLI reads the same private knowledge, retry cannot duplicate it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-knowledge-'));
  const store = new FeishuResultStore(join(dir, 'results.json'));
  await store.put(record());
  const adapter = localCardKnowledge(dir, 'bot-1');
  const fixture = bridgeFixture(store, adapter);
  await fixture.bridge.onCardAction(callback('result:save:round-1', 'first'));
  const confirm=callback('result:confirm:round-1:1','confirmed');confirm.context.open_message_id='om_notice';
  await fixture.bridge.onCardAction(confirm);
  const saved = await new FeishuResultStore(join(dir, 'results.json')).get('round-1');
  assert.ok(saved.saved?.id);
  // Simulate a crash between committing knowledge and recording the card receipt.
  const replay = await saveFeishuResult(record(), localCardKnowledge(dir, 'bot-1'), { actor: 'ou_owner' });
  assert.equal(replay.saved.id, saved.saved.id);
  const db = openStore(dir);
  try {
    const list = actorId => team('knowledge', { action: 'list' },
      { route: { info: { botId: 'bot-1', actorId } }, sessionId: record().sessionId }, { store: () => db });
    assert.equal(list('ou_owner').length, 1);
    assert.deepEqual(list('ou_owner')[0].source.messageIds, ['om_result']);
    assert.equal(list('ou_owner')[0].conclusion, record().summary);
    assert.deepEqual(list('ou_other'), []);
  } finally { db.close(); }
});

test('CardKit closes streaming before installing result actions and retains increasing sequences', async () => {
  const operations = [];
  let final;
  const client = {
    im: { v1: { message: { create: async () => ({ code: 0, data: { message_id: 'om_stream' } }) } } },
    cardkit: { v1: {
      card: {
        create: async () => ({ code: 0, data: { card_id: 'card-1' } }),
        settings: async (request) => { operations.push(['settings', request]); return { code: 0 }; },
        update: async (request) => { operations.push(['update', request]); return { code: 0 }; },
      },
      cardElement: { content: async (request) => { operations.push(['content', request]); return { code: 0 }; } },
    } },
  };
  const channel = new VerifiedFeishuChannel({ client });
  await channel.stream('oc_chat', { markdown: async (controller) => {
    controller.setResult(record());
    await controller.setContent(record().summary, { final: true });
  } }, { iconKey: 'img_cat', onFinalCard: async (message) => { final = message; } });
  assert.deepEqual(operations.map(([name]) => name), ['content', 'settings', 'update']);
  assert.deepEqual(operations.map(([, request]) => request.data.sequence), [1, 2, 3]);
  assert.equal(JSON.parse(operations[1][1].data.settings).config.streaming_mode, false);
  const card = JSON.parse(operations[2][1].data.card.data);
  assert.equal(buttons(card).length, 2);
  assert.equal(card.header?.icon?.tag, 'custom_icon');
  assert.equal(card.header?.icon?.img_key, 'img_cat');
  assert.deepEqual(buttons(card).map((button) => button.text.content), ['沉淀', '详情']);
  assert.equal(final.sequence, 3);
  assert.equal(final.cardId, 'card-1');
});

for (const type of ['bot', 'user']) {
  test(`a ${type} requester is verified before one native mention; detail updates never send another mention`, async () => {
    const sends = [];
    const checks = [];
    const store = new FeishuResultStore();
    const seen = new Set();
    const requesterId = 'ou_peer';
    const patches = [];
    const client = { im: { v1: {
      chatMembers: { get: async () => {
        checks.push('user-check');
        return { code: 0, data: { items: [{ member_id: requesterId, name: 'Peer' }], has_more: false } };
      } },
      message: {
        reply: async (request) => {
          sends.push(request.data); return { code: 0, data: { message_id: `om_sent_${sends.length}` } };
        },
        patch: async (request) => {
          patches.push(JSON.parse(request.data.content));
          return { code: 0 };
        },
      },
    } } };
    const bridge = new FeishuHarnessBridge({
      client, channel: {}, harness: {
        ensureRunning: async () => true,
        workspaceSession: () => ({ sessionExists: async () => true,
          // Answer at-tags must not replace the requester ping-back.
          ask: async () => '<at id="ou_other"></at> 已准备好本轮结论。',
          steerActiveTurn: async () => false }),
      },
      state: { sessionFor: () => 'session-existing', hasSeen: (id) => seen.has(id),
        markSeen: async (id) => seen.add(id) },
      status: { messagesReceived: 0, messagesReplied: 0, messagesRejected: 0 },
      allowedSenderOpenIds: new Set([requesterId]), botOpenId: 'ou_self',
      alienBuddy: { store, iconKey: 'img_cat', resolveRecipient: type === 'bot' ? async () => {
        checks.push('bot-check'); return { id: requesterId, name: 'Peer', type: 'bot', verified: true };
      } : undefined },
      logger: { warn() {}, error() {} },
    });
    await bridge.accept({
      sender: {
        sender_type: type === 'bot' ? 'app' : 'user',
        sender_id: { open_id: requesterId },
      },
      message: { message_id: 'om_question', message_type: 'text', chat_type: 'group',
        chat_id: 'oc_chat', mentions: [{ id: { open_id: 'ou_self' } }],
        content: JSON.stringify({ text: '准备本轮结论' }) },
    });
    assert.deepEqual(checks, [type === 'bot' ? 'bot-check' : 'user-check']);
    const nativeMentions = () => sends.filter((send) => send.msg_type === 'text'
      && JSON.parse(send.content).text.includes(`<at user_id="${requesterId}">`));
    assert.equal(nativeMentions().length, type === 'bot' ? 1 : 0);
    if (type === 'bot') assert.match(JSON.parse(nativeMentions()[0].content).text, /任务已完成/);
    const resultMessageId = `om_sent_${sends.findIndex((send) => send.msg_type === 'interactive') + 1}`;
    const resultCard = JSON.parse(sends.find((send) => send.msg_type === 'interactive').content);
    const title = resultCard.body.elements[0].columns[0].elements[0];
    assert.deepEqual(title.icon, { tag: 'custom_icon', img_key: 'img_cat' });
    assert.equal(title.content, '<font color="purple">**Alien Buddy**</font>');
    assert.equal(footerMention(resultCard).includes('@ou_'), false);
    assert.equal(patches.length >= 1, true);
    assert.match(footerMention(patches.at(-1)), /@Peer/);
    assert.equal(JSON.stringify(resultCard).includes('ou_other'), false);
    const route = await store.route(resultMessageId);
    assert.ok(route);
    const row = await store.get(route.resultId);
    assert.equal(row.recipient.id, requesterId);
    assert.equal(row.recipient.type, type);
    assert.ok(Number.isFinite(row.durationMs));
    assert.equal(resultCard.body.elements[0].columns.at(-1).elements[0].content, formatTaskDuration(row.durationMs));
    const action = callback(`result:details:${route.resultId}`, 'detail-after-notice');
    action.context.open_message_id = resultMessageId;
    await bridge.onCardAction(action);
    assert.equal(nativeMentions().length, type === 'bot' ? 1 : 0);
  });
}

test('a requester verified in a chat is not re-paged from Feishu on the next turn', async () => {
  const checks = [];
  const store = new FeishuResultStore();
  const seen = new Set();
  const requesterId = 'ou_peer';
  let sent = 0;
  const client = { im: { v1: {
    chatMembers: { get: async () => {
      checks.push('user-check');
      return { code: 0, data: { items: [{ member_id: requesterId, name: 'Peer' }], has_more: false } };
    } },
    message: {
      reply: async () => ({ code: 0, data: { message_id: `om_sent_${++sent}` } }),
      patch: async () => ({ code: 0 }),
    },
  } } };
  const bridge = new FeishuHarnessBridge({
    client, channel: {}, harness: {
      ensureRunning: async () => true,
      workspaceSession: () => ({ sessionExists: async () => true, ask: async () => '结论已准备好。',
        steerActiveTurn: async () => false }),
    },
    state: { sessionFor: () => 'session-existing', hasSeen: (id) => seen.has(id),
      markSeen: async (id) => seen.add(id) },
    status: { messagesReceived: 0, messagesReplied: 0, messagesRejected: 0 },
    allowedSenderOpenIds: new Set([requesterId]), botOpenId: 'ou_self',
    alienBuddy: { store, iconKey: 'img_cat' },
    logger: { warn() {}, error() {} },
  });
  const incoming = (messageId) => ({
    sender: { sender_type: 'user', sender_id: { open_id: requesterId } },
    message: { message_id: messageId, message_type: 'text', chat_type: 'group',
      chat_id: 'oc_chat', mentions: [{ id: { open_id: 'ou_self' } }],
      content: JSON.stringify({ text: '准备本轮结论' }) },
  });
  await bridge.accept(incoming('om_question_1'));
  await bridge.accept(incoming('om_question_2'));
  assert.deepEqual(checks, ['user-check'], 'the second turn reuses the verified membership');
});

for (const outcome of ['buzzed', 'switched off', 'permission denied']) {
  test(`a task longer than three minutes is ${outcome} in-app`, async () => {
    const store = new FeishuResultStore();
    const seen = new Set();
    const requesterId = 'ou_peer';
    const warnings = [];
    const replies = [];
    const urgents = [];
    let now = 1_700_000_000_000;
    let urgentEnabled = true;
    const client = { im: { v1: {
      chatMembers: { get: async () => ({ code: 0,
        data: { items: [{ member_id: requesterId, name: 'Peer' }], has_more: false } }) },
      message: {
        reply: async (request) => {
          replies.push(request.data);
          return { code: 0, data: { message_id: `om_sent_${replies.length}` } };
        },
        patch: async () => ({ code: 0 }),
        urgentApp: async (request) => {
          urgents.push(request);
          return { code: outcome === 'permission denied' ? 99991672 : 0 };
        },
      },
    } } };
    const bridge = new FeishuHarnessBridge({
      client, channel: {}, harness: {
        ensureRunning: async () => true,
        workspaceSession: () => ({ sessionExists: async () => true,
          ask: async () => { now += 4 * 60_000; return '结论已准备好。'; },
          steerActiveTurn: async () => false }),
      },
      state: { sessionFor: () => 'session-existing', hasSeen: (id) => seen.has(id),
        markSeen: async (id) => seen.add(id),
        longTaskUrgentEnabled: () => urgentEnabled,
        setLongTaskUrgent: async (value) => { urgentEnabled = value; } },
      status: { messagesReceived: 0, messagesReplied: 0, messagesRejected: 0 },
      allowedSenderOpenIds: new Set([requesterId]), botOpenId: 'ou_self',
      alienBuddy: { store, iconKey: 'img_cat' },
      stepPushClock: { now: () => now, delay: async () => {} },
      logger: { warn: (message) => warnings.push(message), error() {} },
    });
    const incoming = (messageId, text) => ({
      sender: { sender_type: 'user', sender_id: { open_id: requesterId } },
      message: { message_id: messageId, message_type: 'text', chat_type: 'group',
        chat_id: 'oc_chat', mentions: [{ id: { open_id: 'ou_self' } }],
        content: JSON.stringify({ text }) },
    });
    await bridge.accept(incoming('om_long_1', '准备本轮结论'));
    const resultMessageId = `om_sent_${replies.findIndex((send) => send.msg_type === 'interactive') + 1}`;
    if (outcome === 'switched off') {
      await bridge.accept(incoming('om_urgent_off', '/urgent off'));
      assert.equal(urgentEnabled, false);
      assert.match(replies.at(-1).content, /已关闭/);
    }
    await bridge.accept(incoming('om_long_2', '准备本轮结论'));
    await bridge.accept(incoming('om_long_3', '准备本轮结论'));

    if (outcome === 'buzzed') {
      assert.equal(urgents.length, 3, 'every long task buzzes once');
      assert.deepEqual(urgents[0], {
        path: { message_id: resultMessageId },
        data: { user_id_list: [requesterId] },
        params: { user_id_type: 'open_id' },
      });
      assert.deepEqual(warnings, []);
    } else if (outcome === 'switched off') {
      assert.equal(urgents.length, 1, 'nothing is buzzed after /urgent off');
      assert.deepEqual(warnings, []);
    } else {
      assert.equal(urgents.length, 1, 'a permission loss is reported once and not retried');
      assert.equal(warnings.filter((message) => message.includes('99991672')).length, 1);
    }
  });
}

test('custom host activates only the Feishu handler even if update management fails', async () => {
  const calls = [];
  const errors = [];
  await createImHostPlugin({
    applyFeishu: async () => calls.push('feishu'), applyQq: async () => calls.push('qq'),
    installUpdateRpc: () => { throw new Error('updater unavailable'); },
    installDeliveryRpc() {}, installInboundTtlRpc() {}, installDeliverySyncRpc() {},
    installSidebarSettingsRpc() {}, installHostLanguage() {}, installHostLanguageRpc() {},
  }).apply({ connection: { fetch: { register: () => () => {} } },
    logger: { error: (...args) => errors.push(args) } });
  assert.deepEqual(calls, ['feishu']);
  assert.equal(errors.length, 1);
});

test('the custom channel directory and sidebar ignore other saved integrations', async () => {
  const root = await mkdtemp(join(tmpdir(), 'alien-directory-'));
  for (const channel of ['feishu', 'qq']) {
    const path = join(root, 'integrations', `dsh-${channel}`, 'bots', 'bot_a');
    await mkdir(path, { recursive: true });
    await writeFile(join(path, 'state.json'), JSON.stringify({ sessions: { 'group:a': 'session-a' } }));
  }
  const list = await buildList({ dshHome: root });
  assert.deepEqual(list.channels.map((item) => item.channel), ['feishu']);
  assert.equal(list.scannedFiles, 1);
  assert.equal(await hasConfiguredChannel({ dshHome: root }), false);
});
