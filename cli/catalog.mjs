// Public command map: domain, accepted arguments. Only registered strategies may run.
import {platformCommands} from './repo-commands.mjs';
export const groups = {
  local: {
    'runtime-status': '',
    'git-context': '',
    'command-map': '',
  },
  management: { 'bot-connect': 'no-open', 'bot-create': 'no-open' },
  repositories: { ...platformCommands, 'repo-list':'provider page', 'repo-select':'repository! provider branch', 'repo-clear':'', 'repo-sync':'repository',
    'repo-search':'repository query!', 'repo-read':'repository provider branch path!', 'repo-admin-list':'target',
    'repo-admin-read':'target! repository! path!', 'repo-admin-search':'target! repository! query!' },
  context: {
    'aiden-run-context': '',
    'permission-context': '',
    'security-policy-get': '',
    'turn-enqueue': 'text!',
  },
  feishu: {
    'app-config-ensure': '',
    'document-read': 'document!',
    'base-records-get': 'base! table! ids!',
    'base-records-add': 'base! table! records! idempotency-key!',
    'referenced-message': '',
    'chat-history': 'scope limit cursor',
    'download-attachment': 'file-key! type! output!',
    'send-message': 'text! idempotency-key',
    'send-file': 'file! idempotency-key',
    'send-image': 'file! idempotency-key',
    'send-card': 'card! idempotency-key',
    'patch-card': 'message-id! card!',
    'card-update': 'message-id! card!',
    'card-callback-get': 'message-id!',
    'document-comment': 'token! type! text!',
    'document-comment-reply': 'token! type! comment-id! text!',
  },
  timers: {
    'timer-create': 'title! prompt! at cron timezone',
    'timer-list': '',
    'timer-get': 'id!',
    'timer-update': 'id! title prompt at cron timezone',
    'timer-pause': 'id!',
    'timer-resume': 'id!',
    'timer-delete': 'id!',
  },
  events: {
    'codebase-subscription-create': 'repository! events!',
    'codebase-subscription-list': '',
    'codebase-subscription-get': 'id!',
    'codebase-subscription-update': 'id! events!',
    'codebase-subscription-delete': 'id!',
    'session-callback-create': 'ttl',
    'session-callback-list': '',
    'session-callback-get': 'id!',
    'session-callback-delete': 'id!',
  },
  team: {
    'buddy-collaboration': 'action! id peer text capabilities',
    'permission-admin': 'action! command',
    knowledge: 'action! text id',
    'gateway-url': 'port!',
  },
  process: { 'context-run': '' },
  caller: { 'run-as-caller': 'command! token! type! text! comment-id' },
};
const location = {
  local: 'cli/strategies/local.mjs#local',
  management: 'cli/strategies/create.mjs#botCreate',
  repositories: 'plugin-src/host/bot-cli/repositories.mjs#repositoryService',
  context: 'plugin-src/host/bot-cli/dispatch.mjs#hostStrategies.context',
  feishu: 'plugin-src/host/bot-cli/feishu.mjs#makeFeishuRoute',
  timers: 'plugin-src/host/bot-cli/timers.mjs#timers',
  events: 'plugin-src/host/bot-cli/events.mjs#manageEvent',
  team: 'plugin-src/host/bot-cli/team.mjs#team',
  process: 'cli/strategies/process.mjs#contextRun',
  caller: 'plugin-src/host/bot-cli/caller.mjs#callerRequest',
};
export const catalog = Object.fromEntries(
  Object.entries(groups).flatMap(([domain, commands]) =>
    Object.entries(commands).map(([name, flags]) => [
      name,
      { domain, flags, handler: domain==='repositories' && !name.startsWith('repo-admin-') && !['repo-sync','repo-search'].includes(name)
        ? 'plugin-src/host/bot-cli/repo-platform.mjs#accountRepositories' : location[domain] },
    ]),
  ),
);
export function fail(code, message = code) {
  throw Object.assign(new Error(message), { code });
}
export function validate(name, args) {
  if (!Object.hasOwn(catalog, name)) fail('UNKNOWN_COMMAND');
  if (!args || typeof args !== 'object' || Array.isArray(args))
    fail('INVALID_ARGUMENT');
  const spec = catalog[name].flags.split(' ').filter(Boolean);
  for (const key of Object.keys(args)) {
    if (!spec.includes(key) && !spec.includes(key + '!'))
      fail('INVALID_ARGUMENT', 'Unexpected argument: ' + key);
    if (typeof args[key] !== 'string' || (!args[key].trim() && !(key==='content'&&name.startsWith('repo-file-'))))
      fail('INVALID_ARGUMENT', key);
  }
  for (const key of spec
    .filter((k) => k.endsWith('!'))
    .map((k) => k.slice(0, -1))) {
    if (!Object.hasOwn(args, key)) fail('INVALID_ARGUMENT', 'Missing --' + key);
  }
}
