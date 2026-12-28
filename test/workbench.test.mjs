import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { renderWorkbench } from '../app/shell.mjs';
import { loadWorkbench, readWorkspaceFile } from '../plugin-src/host/workbench-data.mjs';
import {
  bindWorkbenchChatMemory,
  ensureWorkbenchTab,
  rememberBotChat,
  rememberedBotChats,
  syncWorkbenchTabs,
  workbenchTabName,
  workbenchTabUrl,
} from '../src/channels/feishu/chat-tabs.mjs';
import { stableCallback } from '../plugin-src/host/view-callback.mjs';

test('workbench html keeps each bot on its own local link', () => {
  const html = renderWorkbench({
    bot: 'little-q',
    name: '小Q',
    section: 'overview',
    sessions: [{ title: '问仓库', meta: 'oc_1', href: '/alien-buddy/conversation?bot=little-q&round=r1#current' }],
    chats: [], files: [], skills: [], workflows: [], docs: [],
  });
  assert.match(html, /Alien Buddy/);
  assert.match(html, /小Q/);
  assert.match(html, /\/alien-buddy\?bot=little-q&amp;section=sessions/);
  assert.doesNotMatch(html, /bot=other/);
});

test('workspace file reads stay inside allowlisted roots', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'alien-files-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'memory'), { recursive: true });
  await writeFile(join(dir, 'memory', 'note.md'), '本机记忆');
  await writeFile(join(dir, 'secret.md'), '不该读到');
  assert.equal((await readWorkspaceFile(dir, 'memory/note.md')).body, '本机记忆');
  assert.equal(await readWorkspaceFile(dir, '../secret.md'), null);
  assert.equal(await readWorkspaceFile(dir, 'secret.md'), null);
});

test('workbench loader lists only the selected bot workspace', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'alien-bench-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'skills', 'lark'), { recursive: true });
  await mkdir(join(dir, 'workflows', 'mr-review'), { recursive: true });
  await writeFile(join(dir, 'skills', 'lark', 'SKILL.md'), 'skill');
  const data = await loadWorkbench({
    botId: 'a',
    bots: [{ id: 'a', botName: 'A' }, { id: 'b', botName: 'B' }],
    workspaceFor: (id) => id === 'a' ? dir : '',
    storeFor: () => ({ recent: async () => [] }),
    chatsFor: async () => [{ name: '群', meta: 'group' }],
    section: 'skills',
  });
  assert.equal(data.bot, 'a');
  assert.equal(data.skills[0].name, 'lark');
  assert.equal(data.workflows[0].name, 'mr-review');
  assert.equal(data.chats[0].name, '群');
});

test('workbench tab is created once and updated when the local url changes', async () => {
  const tabs = [];
  const client = {
    im: { v1: { chatTab: {
      listTabs: async () => ({ code: 0, data: { chat_tabs: tabs } }),
      create: async ({ data }) => {
        tabs.push({ tab_id: 't1', ...data.chat_tabs[0] });
        return { code: 0, data: { chat_tabs: tabs } };
      },
      updateTabs: async ({ data }) => {
        Object.assign(tabs[0], data.chat_tabs[0]);
        return { code: 0 };
      },
    } } },
  };
  const url = workbenchTabUrl('http://127.0.0.1:38971', 'bot-a');
  assert.equal(await ensureWorkbenchTab(client, 'oc_1', url), 'created');
  assert.equal(await ensureWorkbenchTab(client, 'oc_1', url), 'kept');
  assert.equal(await ensureWorkbenchTab(client, 'oc_1', url + '&v=2'), 'updated');
  assert.equal(tabs[0].tab_content.url, url + '&v=2');
});

test('tab sync includes remembered private chats and listed groups', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'alien-chats-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  bindWorkbenchChatMemory((id) => join(dir, id));
  rememberBotChat('bot-b', 'oc_p2p');
  const seen = [];
  const names = [];
  const client = {
    im: { v1: {
      chat: { list: async () => ({ code: 0, data: { items: [{ chat_id: 'oc_group', name: '群', chat_mode: 'group' }] } }) },
      chatTab: {
        listTabs: async () => ({ code: 0, data: { chat_tabs: [] } }),
        create: async ({ path, data }) => {
          seen.push(path.chat_id);
          names.push(data.chat_tabs[0].tab_name);
          return { code: 0 };
        },
        updateTabs: async () => ({ code: 0 }),
      },
    } },
  };
  const result = await syncWorkbenchTabs({
    client, botId: 'bot-b', botName: '小Q', origin: 'http://127.0.0.1:38971', chatIds: [], logger: { warn() {} },
  });
  assert.equal(result.created, 2);
  assert.deepEqual(seen.sort(), ['oc_group', 'oc_p2p']);
  assert.deepEqual(names.sort(), ['工作台', '工作台·小Q']);
  assert.deepEqual(rememberedBotChats('bot-b').sort(), ['oc_group', 'oc_p2p']);
  assert.equal(workbenchTabName('小Q', 'p2p'), '工作台');
  const saved = JSON.parse(await readFile(join(dir, 'bot-b', 'workbench-chats.json'), 'utf8'));
  assert.deepEqual(saved.chats.sort(), ['oc_group', 'oc_p2p']);
  bindWorkbenchChatMemory(null);
});

test('stable workbench home can load a bot section and still serves without a loader', async (t) => {
  const relay = stableCallback({
    port: 0,
    loadWorkbench: async ({ botId, section }) => ({ bot: botId, name: botId, section, sessions: [], chats: [], files: [], skills: [], workflows: [], docs: [] }),
  });
  t.after(() => relay.close());
  await relay.bindView(() => 'http://127.0.0.1:39876');
  const page = await fetch(relay.origin + '/alien-buddy?bot=a&section=files', { redirect: 'manual' });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /文件/);
  assert.match(html, /bot=a/);
  const csp = page.headers.get('content-security-policy') || '';
  assert.doesNotMatch(csp, /frame-ancestors/);
  assert.equal(page.headers.get('cross-origin-resource-policy'), 'cross-origin');
});
