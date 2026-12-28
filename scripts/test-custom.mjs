import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

// Suites that still import deleted non-Feishu channel modules.
const crossChannelImports = new Set([
  'busy-message-bridges.test.mjs',
  'context-enhancement-bridges.test.mjs',
  'context-enhancement-production.test.mjs',
  'default-workspace-production.test.mjs',
  'delivery-message-ids.test.mjs',
  'production.test.mjs',
  'session-nav-command.test.mjs',
  'session-sync-markdown.test.mjs',
  'startup.test.mjs',
  'i18n-coverage.test.mjs',
]);
const files = ['test/workbench.test.mjs','test/alien-session-view.test.mjs','test/alien-buddy.test.mjs', 'test/bot-cli.test.mjs',
  'test/bot-repositories.test.mjs', 'test/bot-repository-ui.test.mjs','test/bot-repository-account.test.mjs',
  ...readdirSync('test/channels/feishu').filter((name) => name.endsWith('.test.mjs'))
    .map((name) => `test/channels/feishu/${name}`),
  ...readdirSync('test/channels/shared').filter((name) => name.endsWith('.test.mjs')
    && !crossChannelImports.has(name)).map((name) => `test/channels/shared/${name}`),
  'test/channel-selection.test.mjs', 'test/update-rpc.test.mjs',
];
const run = spawnSync(process.execPath, [
  '--test',
  '--test-skip-pattern=\\b(?:qq|wecom|wecom-app|whatsapp|email|dingtalk|discord|telegram|matrix|office|weixin|slack|imessage)\\b|Host update initialization failure leaves all channel activations available',
  ...files,
], { stdio: 'inherit' });
process.exitCode = run.status ?? 1;
