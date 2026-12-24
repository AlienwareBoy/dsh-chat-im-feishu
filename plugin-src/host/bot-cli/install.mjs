import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { eventHandler, hookPath } from './events.mjs';
import { openStore, profileKnowledgeDir } from './store.mjs';
import { gitlabHooks } from './gitlab.mjs';
import { openBroker } from './broker.mjs';
export async function installBotCli(ctx, config = {}) {
  const bin = join(
    dirname(
      createRequire(import.meta.url).resolve(
        '@alien/dsh-im-feishu/package.json',
      ),
    ),
    'cli/main.mjs',
  );
  const dir = profileKnowledgeDir(ctx, config);
  let db, web;
  const services = {
    bin,
    store: () => (db ??= openStore(dir)),
    schedule: () => ctx.get('schedule'),
    gitHook: gitlabHooks(config.botCli?.gitlab, ctx.credentials),
    callerToken: async ({ botId, actorId }) => {
      const ref = config.botCli?.callerGrants?.[botId]?.[actorId];
      if (typeof ref !== 'string' || !ref.startsWith('DSH_FEISHU_CALLER_'))
        return null;
      return (await ctx.credentials.resolve(ref))?.value;
    },
    knowledgeTeams: config.botCli?.knowledgeTeams ?? {},
    gateways: config.botCli?.previewGateways ?? {},
    origin: () => web && (config.botCli?.webhookOrigin ?? web.getOrigin()),
    enqueue: (sessionId, text, signal) =>
      ctx.sessionController.prompt(
        {
          requestId: 'feishu-cli-' + randomUUID(),
          sessionId,
          mode: 'queue',
          content: [{ type: 'text', text }],
        },
        signal,
      ),
  };
  const broker = await openBroker(services);
  ctx.effect(
    () => () => {
      void broker
        .close()
        .finally(() => db?.close())
        .catch(() => {});
    },
    'alien-bot-cli transport',
  );
  ctx.inject(['webServer'], (httpCtx) => {
    httpCtx.effect(() => {
      const remove = httpCtx.webServer.register({
        kind: 'exact',
        path: hookPath,
        handler: eventHandler(services),
      });
      web = httpCtx.webServer;
      return () => {
        web = undefined;
        remove();
      };
    }, 'alien-bot-cli callback ingress');
  });
  ctx.on('agent/inbox/claimed', broker.claim, { global: true });
  ctx.on('agent/turn-stopping', ({ agent }) => broker.revoke(agent), {
    global: true,
  });
  ctx.on('agent/disposed', ({ agent }) => broker.revoke(agent), {
    global: true,
  });
  const variables = Object.fromEntries(
    ['SOCKET', 'TICKET', ''].map((key) => [
      key ? 'DSH_FEISHU_CLI_' + key : 'DSH_FEISHU_CLI',
      {
        description: key
          ? 'Managed Feishu CLI transport; do not print.'
          : 'alien-bot-cli executable for this turn. Run "$DSH_FEISHU_CLI" help.',
      },
    ]),
  );
  ctx.shellEnv.register({
    name: 'alien-bot-cli',
    variables,
    resolve: broker.resolve,
  });
  ctx.inject(['systemPrompt'], (promptCtx) => {
    promptCtx.systemPrompt.context({
      name: 'alien-bot-cli',
      order: 100,
      text: ({ agent }) =>
        broker.resolve({ agent }).DSH_FEISHU_CLI
          ? '当前飞书回合优先使用 alien-bot-cli，可在 Shell 运行 "$DSH_FEISHU_CLI" help；消息、卡片和定时任务优先使用该 CLI。按当前用户请求执行，不输出环境变量或票据。'
          : '',
    });
  });
}
