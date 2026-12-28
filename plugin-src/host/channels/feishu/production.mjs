import { getGroupHistoryStore } from '../../group-history-runtime.mjs';
import { workspaceMemory } from '../../bot-cli/workspace-memory.mjs';
import { installView } from '../../session-view.mjs';
import { stableCallback } from '../../view-callback.mjs';
import { createWorkbenchHost } from '../../workbench-sync.mjs';
import { bindWorkbenchChatMemory } from '../../../../src/channels/feishu/chat-tabs.mjs';
import { ensureAppConfig } from '../../../../src/channels/feishu/app-config.mjs';
import { getImageInputSettingsStore } from '../../../../src/channels/shared/image-input-settings-store.mjs';
import { t } from '../../../../src/channels/shared/i18n.mjs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { unlink } from 'node:fs/promises';
import * as Lark from '@larksuiteoapi/node-sdk';
import HttpsProxyAgent from 'https-proxy-agent';
import { createConnectionSupervisor } from './connection-supervisor.mjs';
import { createHarnessCommandExecutor } from '../../harness-command-executor.mjs';
import { harnessConnection } from '../../harness-connection.mjs';
import { createHarnessSessionExecutors } from '../../harness-session-coordinator.mjs';
import {
  getInboundTtlRuntime,
  registerInboundTtlWorkspaces,
} from '../../inbound-ttl-runtime.mjs';
import { verifyFeishuApp } from '../../../../src/channels/feishu/feishu-app.mjs';
import { FeishuRuntime } from '../../../../src/channels/feishu/feishu-runtime.mjs';
import { normalizeEngineMode } from '../../../../src/channels/feishu/engine-mode.mjs';
import { resolveCursorApiKey } from '../../../../src/channels/feishu/cursor-api-key.mjs';
import { FeishuResultStore } from '../../../../src/channels/feishu/result-store.mjs';
import { HarnessClient } from '../../../../src/channels/feishu/harness-client.mjs';
import {
  LEGACY_FEISHU_SECRET_REF,
  PluginConfigStore,
} from '../../../../src/channels/feishu/plugin-config-store.mjs';
import { MultiBotDshFeishuController } from '../../../../src/channels/feishu/multi-bot-controller.mjs';
import { StateStore } from '../../../../src/channels/feishu/state-store.mjs';
import {
  BotWorkspaceStore,
  createBotWorkspaceScope,
  createWorkspaceAwareController,
  observeBotWorkspaceRemovals,
} from '../../../../src/channels/shared/bot-workspace-store.mjs';
import { prepareBotWorkspace } from '../../../../src/channels/shared/default-workspace.mjs';
import { listAgentPresetCatalog } from '../../../../src/channels/shared/agent-preset.mjs';
import { listModelCatalog } from '../../../../src/channels/shared/model-setting.mjs';
import { createDeliveryAdapter } from '../../delivery-adapter.mjs';
import { createAnnouncedStateStore, createBindingAnnouncer } from '../shared/binding-events.mjs';
import { createSessionSyncTargetsFor } from '../../session-sync-targets.mjs';
import {
  accessPolicyProvider,
  initialAccessPolicyFor,
  newBotAccessPolicyFor,
} from '../shared/access-policy-production.mjs';

// The WebSocket agent built here is only used for the Feishu long connection,
// whose endpoint is open.feishu.cn (Feishu) or open.larksuite.com (Lark).
// Honor NO_PROXY/no_proxy for those hosts so users with blanket proxy
// environments exported in their shell (Clash/V2Ray etc.) keep a direct
// connection to Feishu instead of routing the WSS handshake through the proxy.
const LONG_CONNECTION_HOSTS = ['open.feishu.cn', 'open.larksuite.com'];

function hostExcludedByNoProxyEntry(host, entry) {
  if (entry === '*') return true;
  const bare = entry.startsWith('.') ? entry.slice(1) : entry;
  if (!bare) return false;
  return host === bare || host.endsWith(`.${bare}`);
}

function longConnectionExcludedByNoProxy(env) {
  for (const key of ['no_proxy', 'NO_PROXY']) {
    const value = env?.[key];
    if (typeof value !== 'string' || !value.trim()) continue;
    const entries = value.split(',').map((entry) => entry.trim().toLowerCase()).filter(Boolean);
    if (LONG_CONNECTION_HOSTS.some((host) => entries.some((entry) => hostExcludedByNoProxyEntry(host, entry)))) {
      return true;
    }
  }
  return false;
}

function webSocketProxyUrl(env) {
  if (longConnectionExcludedByNoProxy(env)) return undefined;
  for (const key of ['https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY']) {
    const value = env?.[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

export function createFeishuWebSocketAgent(
  env,
  createAgent = (url) => new HttpsProxyAgent(url),
) {
  const proxyUrl = webSocketProxyUrl(env);
  return proxyUrl ? createAgent(proxyUrl) : undefined;
}

function pluginPaths(config) {
  const dshHome = resolve(config.dshHome
    ?? process.env.DSH_HOME
    ?? join(homedir(), '.dsh'));
  const root = resolve(config.dataDir ?? join(dshHome, 'integrations', 'dsh-feishu'));
  return {
    root,
    config: resolve(config.configPath ?? join(root, 'config.json')),
    legacyState: resolve(config.statePath ?? join(root, 'state.json')),
    bots: resolve(config.botsDir ?? join(root, 'bots')),
    workspaces: resolve(config.workspacesPath ?? join(root, 'workspaces.json')),
  };
}

/**
 * Assemble the production controller from DSH Host services and local plugin
 * classes. No bridge process or environment App credentials are required.
 */
export async function createProductionController(ctx, config = {}, internals = {}) {
  if (!ctx?.credentials) throw new TypeError('dsh-feishu requires ctx.credentials');
  const connection = harnessConnection(ctx, config, { competitiveApprovals: true });

  const lark = internals.lark ?? Lark;
  const Controller = internals.Controller ?? MultiBotDshFeishuController;
  const ConfigStore = internals.ConfigStore ?? PluginConfigStore;
  const SessionStateStore = internals.StateStore ?? StateStore;
  const Harness = internals.HarnessClient ?? HarnessClient;
  const Runtime = internals.FeishuRuntime ?? FeishuRuntime;
  const verify = internals.verifyFeishuApp ?? verifyFeishuApp;
  const verifyApp = (options) => verify({
    ...options,
    httpInstance: lark.defaultHttpInstance,
  });
  const createSupervisor = internals.createConnectionSupervisor ?? createConnectionSupervisor;
  const logger = typeof ctx.logger === 'function'
    ? ctx.logger('dsh-feishu')
    : (ctx.logger ?? console);
  const agentPresetCatalog = () => listAgentPresetCatalog(ctx);
  const paths = pluginPaths(config);
  const configStore = await new ConfigStore(paths.config).load();
  const { defaultWorkspace, ungroupedWorkspace } = await prepareBotWorkspace(config);
  const WorkspaceStore = internals.WorkspaceStore ?? BotWorkspaceStore;
  const workspaces = internals.workspaces
    ?? await new WorkspaceStore(paths.workspaces, { defaultWorkspace, ungroupedWorkspace, groupByAgentPreset: config.groupByAgentPreset }).load();
  const canListConfiguredBots = typeof configStore.list === 'function';
  const listConfiguredBots = () => canListConfiguredBots ? configStore.list() : [];
  const configuredBots = listConfiguredBots();
  if (canListConfiguredBots) {
    await workspaces.reconcile(configuredBots.map((bot) => bot.id));
  }
  await Promise.all(configuredBots.map((bot) => workspaces.ensure(bot.id, {
    defaultAgentPreset: config.agentPreset,
    initialAccessPolicy: initialAccessPolicyFor('feishu', bot),
  })));
  const observedConfigStore = typeof configStore.removeBot === 'function'
    ? observeBotWorkspaceRemovals(configStore, {
        workspaces,
        method: 'removeBot',
        botIdFromRemoved: (removed) => removed.id,
        saveMethod: 'saveBot',
        botIdFromSave: (bot) => bot?.id,
      })
    : configStore;
  // State is lazy per bot. A corrupt legacy file can therefore fail only the
  // migrated bot and cannot prevent healthy v2 bots from starting.
  const stateStores = new Map();
  const statePathFor = (botConfig) => !botConfig.id
    || !botConfig.secretRef
    || botConfig.secretRef === LEGACY_FEISHU_SECRET_REF
    ? paths.legacyState
    : resolve(paths.bots, botConfig.id, 'state.json');
  /**
   * Every binding change is announced the moment it is written: a bind before the
   * Session exists, an unbind when the conversation moves to another session or
   * its binding is cleared. Listeners run synchronously.
   */
  const announcer = createBindingAnnouncer({
    channel: 'feishu',
    emit: (event, payload) => ctx.emit(event, payload),
    authorsOf: (botId) => (typeof stateStores.get(botId)?.snapshot === 'function'
      ? stateStores.get(botId).snapshot()?.authors ?? null
      : null),
  });
  // The memo key is the bot id, and it is also the id the announcer puts into the
  // event, so a subject without one has to fail loudly: keying it as something
  // else would announce a bot no rule can match and answer `stateForSync` with
  // null. `normalizeBot` always assigns an id - the pre-v2 bot gets a derived one
  // - so this only fires on a programming mistake.
  const { stateFor, stateForSync, prime, forget } = createAnnouncedStateStore({
    announcer,
    StateStore: SessionStateStore,
    statePath: statePathFor,
    keyOf: (subject) => {
      const id = typeof subject === 'string' ? subject : subject?.id;
      if (typeof id !== 'string' || id === '') {
        throw new TypeError('a Feishu bot subject needs an id');
      }
      return id;
    },
    states: stateStores,
    logger,
  });
  // Warm the per-bot state memo now: the synchronous identity lookup can only
  // answer from state that is already loaded in this process, and the first prompt
  // of a session arrives long before any delivery call would load it.
  await prime(configuredBots);
  const stateForBotId = async (botId) => {
    const botConfig = listConfiguredBots().find((bot) => bot.id === botId);
    if (!botConfig) throw new Error('Unknown Feishu bot');
    return stateFor(botConfig);
  };
  // Session-sync mirror targets: which synced DMs (openId) belong to a
  // Session. Resolved lazily per turn start so rebinding a delivery target
  // takes effect without a restart. The resolver also reads the global delivery
  // switches, so the card mirror is silenced by the same predicate as the
  // coordinator's target path.
  const sessionSyncTargetsFor = createSessionSyncTargetsFor({
    channel: 'feishu',
    workspaces,
    config,
    stateForBotId,
  });
  const commandExecutor = createHarnessCommandExecutor(ctx, internals.commandExecutor);
  const inboundTtl = internals.inboundTtl ?? getInboundTtlRuntime(ctx, config);
  const inboundTtlService = inboundTtl?.service ?? inboundTtl;
  registerInboundTtlWorkspaces(ctx, inboundTtlService, {
    workspaces,
    configStore: observedConfigStore,
    defaultWorkspace,
    botIdFrom: (bot) => bot?.id,
  });
  const { controlExecutor, sessionMaintenanceExecutor, fileIngressExecutor } = createHarnessSessionExecutors(ctx, {
    controlExecutor: internals.controlExecutor,
    sessionMaintenanceExecutor: internals.sessionMaintenanceExecutor,
    fileIngressExecutor: internals.fileIngressExecutor,
    inboundTtlService,
  });
  const harness = new Harness({
    ...connection,
    workspace: defaultWorkspace,
    ungroupedWorkspace,
    // This plugin is already hosted by a running DSH process. Starting a
    // second DSH would create a competing server and lifecycle.
    autostart: false,
    dshBin: config.dshBin ?? 'dsh',
    ...(commandExecutor ? { commandExecutor } : {}),
    ...(controlExecutor ? { controlExecutor } : {}),
    ...(sessionMaintenanceExecutor ? { sessionMaintenanceExecutor } : {}),
    ...(fileIngressExecutor ? { fileIngressExecutor } : {}),
    imageInputPolicy: () => getImageInputSettingsStore(config).get(),
  });
  const proxyEnv = internals.proxyEnv ?? process.env;
  const wsAgent = createFeishuWebSocketAgent(proxyEnv, internals.createProxyAgent);

  const modelCatalog = (options) => listModelCatalog(harness, options);
  const resultStores=new Map();
  const storeFor=id=>{if(!resultStores.has(id))resultStores.set(id,new FeishuResultStore(join(paths.bots,id,'alien-buddy-results.json')));return resultStores.get(id);};
  const relay=stableCallback();
  bindWorkbenchChatMemory((id) => join(paths.bots, id));
  const workbench=createWorkbenchHost({
    listBots:listConfiguredBots,
    workspaceFor:(id)=>workspaces.workspaceFor(id),
    storeFor,
    resolveSecret:async(bot)=>(await ctx.credentials.resolve(bot.secretRef))?.value,
    originFor:()=>relay.origin||'http://127.0.0.1:38971',
    lark:Lark,
    logger,
  });
  relay.loadWorkbench=workbench.loadWorkbench;
  const view=installView(ctx,async id=>{
    const bot=listConfiguredBots().find(b=>b.id===id);
    return bot && {store:storeFor(id),state:await stateFor(bot),name:bot.botName||'机器人',domain:bot.domain,
      workspace:workspaces.workspaceFor(id),appId:bot.appId,secret:async()=>(await ctx.credentials.resolve(bot.secretRef))?.value,
      prepareLogin:async()=>scheduleConfig(bot,(await ctx.credentials.resolve(bot.secretRef))?.value)};
  },fetch,relay,workbench.loadWorkbench);
  workbench.start();
  const coreController = new Controller({
    logger,
    registerApp: (options) => lark.registerApp(options),
    verifyApp,
    credentials: ctx.credentials,
    configStore: observedConfigStore,
    createRuntime: async ({ botId, config: botConfig, appSecret, repair, acceptExternal }) => {
      scheduleConfig(botConfig,appSecret);
      const state = await stateFor(botConfig);
      const id = botId ?? botConfig.id ?? botConfig.appId;
      await workspaces.ensure(id, {
        defaultAgentPreset: config.agentPreset,
        initialAccessPolicy: newBotAccessPolicyFor('feishu', botConfig),
      });
      const workspaceScope = createBotWorkspaceScope(harness, {
        dsBot: config.deliveryService?.dsBot,
        botId: id, workspaces, state, agentPresetCatalog,
      });
      // 语音是可选渠道能力:凭据读取失败时静默禁用,不阻断机器人连接。
      let voiceSource = null;
      if (botConfig.voice) {
        try {
          const resolved = await ctx.credentials.resolve(botConfig.voice.secretRef);
          if (resolved?.value) voiceSource = { config: botConfig.voice, secret: resolved.value };
        } catch (error) {
          logger.warn?.('[dsh-feishu-voice] 语音凭据读取失败,语音已禁用:', error?.message ?? String(error));
        }
      }
      return new Runtime({
        lark,
        alienBuddy: {
          ...config.alienBuddy,
          domain: botConfig.domain,
          detailUrl: resultId=>view.url(id,resultId),
          summarize:async(prompt,signal)=>{
            const opts={workspace:workspaces.workspaceFor(id),signal};
            const session=await harness.createSession(opts);
            try{return await harness.ask(session,prompt,{...opts,timeoutMs:90000});}
            finally{await harness.archiveWorkspaceSession(session,{workspace:opts.workspace,stopActivity:true}).catch(()=>{});}
          },
          saveResult: config.alienBuddy?.saveResult ?? workspaceMemory(id,workspaces,listConfiguredBots),
          store: storeFor(id),
          resolveRecipient: config.alienBuddy?.resolveRecipient ?? (async ({ id: recipientId, chatId }) => {
            const bot = listConfiguredBots().find((item) => item.botOpenId === recipientId);
            if (!bot) return null;
            const secret = await ctx.credentials.resolve(bot.secretRef);
            if (!secret?.value) return null;
            const peer = new lark.Client({ appId: bot.appId, appSecret: secret.value,
              domain: bot.domain === 'lark' ? lark.Domain.Lark : lark.Domain.Feishu });
            const response = await peer.im.v1.chatMembers.isInChat({ path: { chat_id: chatId } });
            return response?.code === 0 && response?.data?.is_in_chat === true
              ? { id: recipientId, name: bot.botName, type: 'bot', verified: true } : null;
          }),
        },
        consumerMode: botConfig.consumerMode,
        acceptExternal,
        botId: id,
        repair,
        appId: botConfig.appId,
        appSecret,
        domain: botConfig.domain,
        botOpenId: botConfig.botOpenId,
        groupResponseMode: botConfig.groupResponseMode,
        mentionTopicReply: botConfig.mentionTopicReply,
        menuOnNew: botConfig.menuOnNew,
        stepPush: botConfig.stepPush,
        stepPushMode: botConfig.stepPushMode,
        engineMode: botConfig.engineMode,
        onEngineModeSave: async (next) => {
          const current = observedConfigStore.getBot(id);
          if (!current) throw new Error('Feishu bot is no longer configured');
          const saved = await observedConfigStore.saveBot({
            ...current,
            engineMode: normalizeEngineMode(next),
          });
          return saved.engineMode;
        },
        getCursorApiKey: async () => {
          const resolved = await resolveCursorApiKey({ credentials: ctx.credentials });
          if (!resolved || resolved.expired) return null;
          return resolved;
        },
        voice: voiceSource,
        sessionSyncTargetsFor: sessionSyncTargetsFor,
        ownerOpenIds: botConfig.ownerOpenIds ?? [botConfig.ownerOpenId],
        harness: workspaceScope.harness,
        state: workspaceScope.state,
        groupHistory: internals.groupHistory ?? getGroupHistoryStore(ctx, config),
        contextEnhancement: { botId: id, getSettings: () => workspaces.contextEnhancementFor(id) },
        accessPolicy: accessPolicyProvider(workspaces, id, {
          channel: 'feishu', config: botConfig,
        }),
        replyTimeoutMs: config.replyTimeoutMs ?? 600_000,
        slashCommands: config.slashCommands !== false,
        slashPanel: botConfig.slashPanel,
        ...(wsAgent ? { wsAgent } : {}),
        logger: {
          error: (...args) => logger.error?.(`[${botId ?? botConfig.id}]`, ...args),
          warn: (...args) => logger.warn?.(`[${botId ?? botConfig.id}]`, ...args),
          info: (...args) => logger.info?.(`[${botId ?? botConfig.id}]`, ...args),
          debug: (...args) => logger.debug?.(`[${botId ?? botConfig.id}]`, ...args),
        },
      });
    },
    deleteState: async ({ botId, config: botConfig }) => {
      forget(botId);
      try {
        await unlink(statePathFor(botConfig));
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
    },
  });
  const controller = createWorkspaceAwareController(coreController, {
    harness,
    workspaces,
    stateFor: stateForBotId,
    agentPresetCatalog,
    modelCatalog,
    validateAccessPolicyForBot(botId, policy) {
      const botOpenId = configStore.getBot(botId)?.botOpenId;
      if (!botOpenId) return;
      if ([policy.direct, policy.group].some((scope) => scope.mode === 'allowlist'
        && scope.allowlist.users.some((user) => user.id === botOpenId))) {
        const error = new TypeError(t('这里需要填写用户的 Open ID，不能填写机器人自己的 Open ID。'));
        error.code = 'access-policy-invalid';
        throw error;
      }
    },
  });

  const attempted=new Map();
  let configQueue=Promise.resolve(),closing=false;
  function scheduleConfig(bot,secret){
    const key=bot.domain+':'+bot.appId;
    if(!bot.appId||!secret||closing)return;
    const previous=attempted.get(key);
    if(previous && previous.until>Date.now())return previous.task;
    const entry={until:Infinity,task:null};attempted.set(key,entry);
    configQueue=configQueue.then(async()=>{
      if(closing||!listConfiguredBots().some(b=>b.appId===bot.appId&&!b.deletionPending))return;
      if(!lark.Client)return;
      const client=new lark.Client({appId:bot.appId,appSecret:secret,
        domain:bot.domain==='lark'?lark.Domain.Lark:lark.Domain.Feishu,
        logger:Object.fromEntries(['info','warn','error','debug','trace','fatal'].map(k=>[k,()=>{}]))});
      const result=await ensureAppConfig(client,bot.appId,bot.domain);
      if(!['verified','already_configured'].includes(result.status)){
        entry.until=Date.now()+60000;
        logger.warn?.('[dsh-feishu] OAuth callback configuration:',bot.appId,result);
      }
    }).catch(()=>{entry.until=Date.now()+60000;logger.warn?.('[dsh-feishu] OAuth callback configuration unavailable:',bot.appId);});
    entry.task=configQueue;return configQueue;
  }
  const supervisor = createSupervisor({
    controller,
    harness,
    logger,
    retryDelaysMs: config.retryDelaysMs,
    healthyIntervalMs: config.healthyIntervalMs,
  }).start();
  if (config.registrationManagement) {
    config.registrationManagement.current = coreController;
    config.registrationManagement.repositoryLookup = id => {
      const bot=configStore.getBot(id);
      return bot && !bot.deletionPending && {appId:bot.appId,workspace:workspaces.workspaceFor(id),ownerOpenIds:bot.ownerOpenIds};
    };
  }
  return {
    controller,
    deliveryAdapter: createDeliveryAdapter({ dsBot: config.deliveryService?.dsBot,
      channel: 'feishu', workspaces, coreController, stateFor: stateForBotId,
      // The same store, without the await: it is a memo of already loaded bots.
      stateForSync,
    }),
    ready: supervisor.ready,
    async close() {
      if (config.registrationManagement?.current === coreController) {
        config.registrationManagement.current = null;
        config.registrationManagement.repositoryLookup = null;
      }
      closing=true;
      workbench.stop();
      view.close();
      await supervisor.close();
      await controller.close();
      harness.stopManagedProcess();
      wsAgent?.destroy?.();
    },
  };
}
