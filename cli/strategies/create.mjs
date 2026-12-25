import http from 'node:http';
import { createInterface } from 'node:readline';
import { readFile, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { EXISTING_APP_NOTICE } from '../hooks/registration-notice.mjs';
import { officialLink } from '../hooks/official-link.mjs';
import { fail } from '../catalog.mjs';

const messages = {
  expired: '确认链接已过期，请重新运行 bot-connect。',
  cancelled: '本次接入已取消。', denied: '飞书未批准本次接入。',
  timeout: '等待飞书超时，请重新运行 bot-connect。',
  submitted: '飞书已确认，请在 Desktop 查看接入结果后再决定是否重试。',
  error: '未能完成接入，请在 Desktop 查看机器人状态。',
};
const offline = () => fail('HOST_UNAVAILABLE', '无法连接本机 Harness；请确认已安装新版插件并完全退出再打开。');
async function openBrowser(url) {
  const executable = process.platform === 'darwin' ? 'open' : 'xdg-open';
  await promisify(execFile)(executable, [url], { timeout: 5000 });
}

export async function botCreate(argv, { env = process.env, open = openBrowser,
  notice = text => process.stderr.write(text + '\n'), tty = process.stdin.isTTY } = {}) {
  if (env.DSH_FEISHU_CLI_TICKET) fail('LOCAL_ONLY', '请在本机终端接入机器人。');
  if (argv.length && (argv.length !== 1 || argv[0] !== '--no-open')) fail('INVALID_ARGUMENT', '用法：alien-bot-cli bot-connect [--no-open]');
  const profile = env.DSH_PROFILE ?? 'desktop';
  if (!/^[a-zA-Z0-9_-]+$/.test(profile)) fail('INVALID_PROFILE');
  const path = join(env.DSH_HOME ?? join(homedir(), '.dsh'), 'profiles', profile, 'feishu-im-cli', 'create.local.json');
  let address;
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size > 4096 || (stat.mode & 0o077) || stat.uid !== process.getuid()) return offline();
    address = JSON.parse(await readFile(path, 'utf8'));
    if (typeof address.socket !== 'string' || !/^[a-f0-9]{64}$/.test(address.key)) return offline();
  } catch { return offline(); }
  const res = await new Promise((resolve, reject) => {
    const req = http.request({ method: 'POST', path: '/v1/bot-connect', socketPath: address.socket,
      headers: { authorization: 'Bearer ' + address.key }, signal: AbortSignal.timeout(16 * 60_000) }, resolve);
    req.once('error', reject); req.end();
  }).catch(offline);
  try {
    if (res.statusCode === 409) fail('CREATE_BUSY', '已有终端正在接入机器人。');
    if (res.statusCode !== 200) return offline();
    for await (const line of createInterface({ input: res, crlfDelay: Infinity })) {
      const event = JSON.parse(line);
      if (event.status === 'confirm') {
        const url = officialLink(event.url);
        if (!url) fail('INVALID_CONFIRMATION_LINK');
        notice(EXISTING_APP_NOTICE);
        if (argv.length || !tty || env.SSH_CONNECTION || (process.platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY)) notice(url);
        else {
          try { await open(url); notice('等待飞书确认…'); } catch { notice(url); }
        }
      } else if (event.status === 'bound' && typeof event.botId === 'string') {
        return { status: 'bound', botId: event.botId, connected: event.connected === true, permissions: 'requested_unverified' };
      } else if (Object.hasOwn(messages, event.status)) {
        fail('CREATE_' + event.status.toUpperCase(), messages[event.status]);
      } else fail('INVALID_HOST_RESPONSE');
    }
    return offline();
  } finally { res.destroy(); }
}
