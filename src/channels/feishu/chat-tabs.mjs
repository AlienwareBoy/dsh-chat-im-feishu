/** Default Feishu chat tab that opens this bot's local workbench. */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const WORKBENCH_TAB_NAME = '工作台';

const seenChats = new Map();
const loadedBots = new Set();
let chatDirFor = null;

export function workbenchTabUrl(origin, botId) {
  const base = String(origin || '').replace(/\/$/, '');
  return base + '/alien-buddy?bot=' + encodeURIComponent(botId);
}

export function workbenchTabName(botName, mode) {
  if (mode === 'p2p') return WORKBENCH_TAB_NAME;
  const label = String(botName || '').trim();
  return label ? ('工作台·' + label).slice(0, 30) : WORKBENCH_TAB_NAME;
}

export function bindWorkbenchChatMemory(dirForBot) {
  chatDirFor = typeof dirForBot === 'function' ? dirForBot : null;
  loadedBots.clear();
}

function memoryFile(botId) {
  const dir = chatDirFor?.(botId);
  return dir ? join(dir, 'workbench-chats.json') : null;
}

function loadRemembered(botId) {
  if (!botId || loadedBots.has(botId)) return;
  loadedBots.add(botId);
  const file = memoryFile(botId);
  if (!file) return;
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    for (const chatId of saved?.chats || []) rememberBotChat(botId, chatId, false);
  } catch {
    // Missing or unreadable memory just means this bot has not stored a chat yet.
  }
}

function saveRemembered(botId) {
  const file = memoryFile(botId);
  if (!file) return;
  try {
    mkdirSync(chatDirFor(botId), { recursive: true });
    writeFileSync(file, JSON.stringify({ chats: rememberedBotChats(botId) }) + '\n');
  } catch {
    // Tab sync can continue from memory if the local chat file cannot be written.
  }
}

export function rememberBotChat(botId, chatId, persist = true) {
  if (!botId || !chatId) return;
  if (persist) loadRemembered(botId);
  if (!seenChats.has(botId)) seenChats.set(botId, new Set());
  const before = seenChats.get(botId).size;
  seenChats.get(botId).add(chatId);
  if (persist && seenChats.get(botId).size !== before) saveRemembered(botId);
}

export function rememberedBotChats(botId) {
  loadRemembered(botId);
  return [...(seenChats.get(botId) || [])];
}

function tabUrl(tab) {
  return tab?.tab_content?.url || '';
}

export async function ensureWorkbenchTab(client, chatId, url, tabName = WORKBENCH_TAB_NAME) {
  const listed = await client.im.v1.chatTab.listTabs({ path: { chat_id: chatId } });
  if (listed?.code && listed.code !== 0) {
    const error = new Error(listed.msg || 'list chat tabs failed');
    error.code = listed.code;
    throw error;
  }
  const tabs = listed?.data?.chat_tabs || [];
  const existing = tabs.find((tab) => tab.tab_name === tabName && tab.tab_type === 'url');
  if (existing && tabUrl(existing) === url) return 'kept';
  if (existing?.tab_id) {
    const updated = await client.im.v1.chatTab.updateTabs({
      path: { chat_id: chatId },
      data: { chat_tabs: [{ tab_id: existing.tab_id, tab_name: tabName, tab_type: 'url', tab_content: { url }, tab_config: { is_built_in: true } }] },
    });
    if (updated?.code && updated.code !== 0) {
      const error = new Error(updated.msg || 'update chat tab failed');
      error.code = updated.code;
      throw error;
    }
    return 'updated';
  }
  const created = await client.im.v1.chatTab.create({
    path: { chat_id: chatId },
    data: { chat_tabs: [{ tab_name: tabName, tab_type: 'url', tab_content: { url }, tab_config: { is_built_in: true } }] },
  });
  if (created?.code && created.code !== 0) {
    const error = new Error(created.msg || 'create chat tab failed');
    error.code = created.code;
    throw error;
  }
  return 'created';
}

export async function listBotGroupChats(client) {
  const chats = [];
  let pageToken;
  for (let page = 0; page < 10; page += 1) {
    const response = await client.im.v1.chat.list({
      params: { page_size: 50, ...(pageToken ? { page_token: pageToken } : {}) },
    });
    if (response?.code && response.code !== 0) {
      const error = new Error(response.msg || 'list chats failed');
      error.code = response.code;
      throw error;
    }
    for (const item of response?.data?.items || []) {
      if (item?.chat_id) chats.push({ id: item.chat_id, name: item.name || item.chat_id, mode: item.chat_mode || 'group' });
    }
    pageToken = response?.data?.page_token;
    if (!response?.data?.has_more || !pageToken) break;
  }
  return chats;
}

export async function syncWorkbenchTabs({ client, botId, botName, origin, chatIds = [], logger = console }) {
  const url = workbenchTabUrl(origin, botId);
  const modes = new Map();
  for (const chatId of [...chatIds, ...rememberedBotChats(botId)]) {
    if (chatId) modes.set(chatId, 'p2p');
  }
  try {
    for (const chat of await listBotGroupChats(client)) modes.set(chat.id, chat.mode || 'group');
  } catch (error) {
    logger.warn?.('[dsh-feishu] workbench group list failed:', error?.message ?? error);
  }
  const result = { created: 0, updated: 0, kept: 0, failed: 0 };
  for (const [chatId, mode] of modes) {
    rememberBotChat(botId, chatId);
    try {
      result[await ensureWorkbenchTab(client, chatId, url, workbenchTabName(botName, mode))] += 1;
    } catch (error) {
      result.failed += 1;
      logger.warn?.('[dsh-feishu] workbench tab skipped:', chatId, error?.message ?? error);
    }
  }
  return result;
}
