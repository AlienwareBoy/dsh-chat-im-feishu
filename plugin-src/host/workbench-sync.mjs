import { listBotGroupChats, rememberedBotChats, syncWorkbenchTabs } from '../../src/channels/feishu/chat-tabs.mjs';
import { loadWorkbench } from './workbench-data.mjs';

export function createWorkbenchHost({
  listBots,
  workspaceFor,
  storeFor,
  resolveSecret,
  originFor,
  lark,
  logger = console,
}) {
  const chatCache = new Map();

  async function clientFor(bot) {
    const secret = await resolveSecret(bot);
    if (!secret || !lark?.Client) return null;
    return new lark.Client({
      appId: bot.appId,
      appSecret: secret,
      domain: bot.domain === 'lark' ? lark.Domain.Lark : lark.Domain.Feishu,
      logger: Object.fromEntries(['info', 'warn', 'error', 'debug', 'trace', 'fatal'].map((k) => [k, () => {}])),
    });
  }

  async function chatsFor(botId) {
    const groups = chatCache.get(botId) || [];
    const extra = rememberedBotChats(botId)
      .filter((id) => !groups.some((chat) => chat.id === id))
      .map((id) => ({ id, name: id, meta: '已见会话' }));
    return [...groups, ...extra];
  }

  async function syncBot(bot) {
    const client = await clientFor(bot);
    const origin = originFor();
    if (!client || !origin) return;
    try {
      const groups = await listBotGroupChats(client);
      chatCache.set(bot.id, groups.map((chat) => ({
        id: chat.id,
        name: chat.name,
        meta: (chat.mode === 'p2p' ? '私聊' : '群聊') + ' · ' + chat.id,
      })));
    } catch (error) {
      logger.warn?.('[dsh-feishu] workbench chat cache failed:', bot.id, error?.message ?? error);
    }
    const chatIds = [
      ...rememberedBotChats(bot.id),
      ...((await storeFor(bot.id).recent?.(80)) || []).map((row) => row.chatId).filter(Boolean),
    ];
    await syncWorkbenchTabs({ client, botId: bot.id, botName: bot.botName || bot.name, origin, chatIds, logger });
  }

  let timer = null;
  async function syncAll() {
    for (const bot of listBots()) {
      if (!bot?.id || bot.deletionPending) continue;
      try { await syncBot(bot); } catch (error) {
        logger.warn?.('[dsh-feishu] workbench tab sync failed:', bot.id, error?.message ?? error);
      }
    }
  }

  return {
    loadWorkbench: (query) => loadWorkbench({
      ...query,
      bots: listBots(),
      workspaceFor,
      storeFor,
      chatsFor,
    }),
    start() {
      void syncAll();
      timer = setInterval(() => { void syncAll(); }, 5 * 60 * 1000);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
