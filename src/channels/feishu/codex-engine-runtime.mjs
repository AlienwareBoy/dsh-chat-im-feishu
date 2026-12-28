/**
 * Codex CLI execution path for Feishu bots.
 * Preference lives in engineMode; this module owns catalog discovery,
 * thread persistence, and `codex exec` argv / JSON turn parsing.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

import {
  FEISHU_ENGINES,
  filterCodexModelCatalog,
  normalizeEngineMode,
} from './engine-mode.mjs';

export const CODEX_ENGINE_UNAVAILABLE = 'codex-engine-unavailable';
export const CODEX_ENGINE_RUN_FAILED = 'codex-engine-run-failed';
export const BUNDLED_CODEX_BIN = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const CATALOG_TTL_MS = 5 * 60 * 1000;
const CATALOG_HELP_FAIL = '未能读取本机 Codex 模型目录。当前只能跟随 CLI 默认模型；请确认已安装并登录 Codex CLI 后重试。';

let catalogCache = { at: 0, models: null, help: null, source: null };

export function isCodexEngine(mode) {
  return normalizeEngineMode(mode).engine === FEISHU_ENGINES.CODEX;
}

export function resolveCodexBin({
  env = process.env,
  exists = existsSync,
} = {}) {
  const fromEnv = typeof env?.DSH_FEISHU_CODEX_BIN === 'string'
    ? env.DSH_FEISHU_CODEX_BIN.trim()
    : '';
  if (fromEnv) return fromEnv;
  if (exists(BUNDLED_CODEX_BIN)) return BUNDLED_CODEX_BIN;
  return 'codex';
}

/** Never use --last: the desktop CLI also owns unrelated personal threads. */
export function buildCodexExecArgs({ threadId = null, model = 'auto' } = {}) {
  const args = ['exec', '--json', '--sandbox', 'read-only', '--skip-git-repo-check'];
  const slug = typeof model === 'string' ? model.trim() : '';
  if (slug && slug !== 'auto') args.push('--model', slug);
  if (typeof threadId === 'string' && threadId) args.push('resume', threadId);
  args.push('-');
  return args;
}

function engineError(code, message, cause) {
  const error = new Error(message);
  error.code = code;
  if (cause) error.cause = cause;
  return error;
}

export function codexEngineUserMessage(error) {
  if (error?.code === 'turn-stopped' || error?.code === 'aborted') {
    return '已请求停止当前 Codex 任务。';
  }
  if (error?.code === CODEX_ENGINE_UNAVAILABLE) {
    return error?.message || '本机 Codex CLI 不可用。请确认已安装并登录，或切回 DeepSeek。';
  }
  if (error?.code === CODEX_ENGINE_RUN_FAILED) {
    return error?.message || 'Codex 任务执行失败。';
  }
  return error?.message || 'Codex 引擎暂不可用。';
}

function defaultCatalogCachePath(dshHome) {
  const override = typeof process.env.DSH_FEISHU_CODEX_CACHE === 'string'
    ? process.env.DSH_FEISHU_CODEX_CACHE.trim()
    : '';
  if (override) return override;
  const root = typeof dshHome === 'string' && dshHome.trim()
    ? dshHome.trim()
    : join(homedir(), '.dsh');
  return join(root, 'integrations', 'dsh-feishu', 'codex-models-cache.json');
}

function defaultThreadsPath(dshHome) {
  const root = typeof dshHome === 'string' && dshHome.trim()
    ? dshHome.trim()
    : join(homedir(), '.dsh');
  return join(root, 'integrations', 'dsh-feishu', 'codex-threads.json');
}

function parseCatalogPayload(raw) {
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const models = Array.isArray(data?.models) ? data.models : (Array.isArray(data) ? data : []);
  return models
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => ({
      slug: typeof entry.slug === 'string' ? entry.slug : '',
      display_name: typeof entry.display_name === 'string' ? entry.display_name : '',
      visibility: entry.visibility === 'list' ? 'list' : 'hide',
    }))
    .filter((entry) => entry.slug);
}

async function readCachedCatalog(path) {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8'));
    const models = parseCatalogPayload(parsed);
    return models.length ? models : null;
  } catch {
    return null;
  }
}

async function writeCachedCatalog(path, models) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify({ version: 1, models }, null, 2)}\n`, { mode: 0o600 });
}

function runCli(executable, args, { timeoutMs = 15_000, spawnImpl = spawn } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(executable, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(engineError(CODEX_ENGINE_UNAVAILABLE, 'Codex catalog command timed out'));
    }, timeoutMs);
    child.stdout?.on('data', (chunk) => { stdout += chunk; });
    child.stderr?.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (cause) => {
      clearTimeout(timer);
      reject(engineError(CODEX_ENGINE_UNAVAILABLE, 'Unable to start Codex CLI', cause));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(engineError(CODEX_ENGINE_UNAVAILABLE, 'Codex catalog command failed'));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

/**
 * Discover selectable Codex models from the local CLI.
 * On failure, fall back to auto plus the last cached list-visible models.
 */
export async function loadCodexModelCatalog({
  executable = resolveCodexBin(),
  cachePath = defaultCatalogCachePath(),
  spawnImpl = spawn,
  now = Date.now,
  force = false,
} = {}) {
  const ts = now();
  if (!force && catalogCache.models && (ts - catalogCache.at) < CATALOG_TTL_MS) {
    return { models: catalogCache.models, help: catalogCache.help, source: catalogCache.source };
  }
  try {
    const { stdout } = await runCli(executable, ['debug', 'models'], { spawnImpl });
    const parsed = parseCatalogPayload(stdout);
    const models = filterCodexModelCatalog(parsed);
    catalogCache = { at: ts, models, help: null, source: 'cli' };
    await writeCachedCatalog(cachePath, parsed.filter((entry) => entry.visibility === 'list'))
      .catch(() => undefined);
    return { models, help: null, source: 'cli' };
  } catch {
    const cached = await readCachedCatalog(cachePath);
    const models = filterCodexModelCatalog(cached ?? []);
    const help = models.length > 1
      ? `${CATALOG_HELP_FAIL} 已显示上次成功读取的可选模型。`
      : CATALOG_HELP_FAIL;
    catalogCache = { at: ts, models, help, source: cached ? 'cache' : 'fallback' };
    return { models, help, source: catalogCache.source };
  }
}

export function resetCodexModelCatalogCache() {
  catalogCache = { at: 0, models: null, help: null, source: null };
}

function emptyStore() {
  return { version: 1, threads: {} };
}

function bindingKey(botId, conversationKey) {
  return `${String(botId ?? '')}::${String(conversationKey ?? '')}`;
}

export function createCodexThreadStore({
  path = defaultThreadsPath(),
  now = () => new Date().toISOString(),
} = {}) {
  let cache = null;
  let writeChain = Promise.resolve();

  async function load() {
    if (cache) return cache;
    try {
      const raw = JSON.parse(await readFile(path, 'utf8'));
      cache = raw && typeof raw === 'object' && !Array.isArray(raw)
        ? { version: 1, threads: raw.threads && typeof raw.threads === 'object' ? raw.threads : {} }
        : emptyStore();
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        console.warn('[dsh-im-feishu] unable to read codex thread store:', error?.message ?? error);
      }
      cache = emptyStore();
    }
    return cache;
  }

  async function persist() {
    const data = cache ?? emptyStore();
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  }

  function enqueue(work) {
    const next = writeChain.then(work, work);
    writeChain = next.catch(() => undefined);
    return next;
  }

  return {
    path,
    async get(botId, conversationKey) {
      const store = await load();
      const entry = store.threads[bindingKey(botId, conversationKey)];
      if (!entry || typeof entry.threadId !== 'string' || !UUID.test(entry.threadId)) return null;
      return {
        threadId: entry.threadId,
        model: typeof entry.model === 'string' ? entry.model : 'auto',
        cwd: typeof entry.cwd === 'string' ? entry.cwd : null,
        updatedAt: entry.updatedAt ?? null,
      };
    },
    async set(botId, conversationKey, { threadId, model, cwd }) {
      if (typeof threadId !== 'string' || !UUID.test(threadId)) {
        throw new TypeError('codex threadId is required');
      }
      return enqueue(async () => {
        const store = await load();
        store.threads[bindingKey(botId, conversationKey)] = {
          threadId,
          model: typeof model === 'string' && model ? model : 'auto',
          cwd: typeof cwd === 'string' && cwd ? cwd : null,
          updatedAt: now(),
        };
        await persist();
      });
    },
    async clear(botId, conversationKey) {
      return enqueue(async () => {
        const store = await load();
        delete store.threads[bindingKey(botId, conversationKey)];
        await persist();
      });
    },
    async clearBot(botId) {
      const prefix = `${String(botId ?? '')}::`;
      return enqueue(async () => {
        const store = await load();
        for (const key of Object.keys(store.threads)) {
          if (key.startsWith(prefix)) delete store.threads[key];
        }
        await persist();
      });
    },
  };
}

export function abortCodexRun(bridgeCtx, key) {
  const run = bridgeCtx?.codexRuns?.get?.(key);
  if (!run) return false;
  run.abort(Object.assign(new Error('Codex stopped'), { code: 'turn-stopped' }));
  return true;
}

/**
 * Run one Codex turn. Resume uses the stored thread UUID; auto omits --model.
 */
export async function askCodex({
  cwd,
  prompt,
  threadId = null,
  model = 'auto',
  signal,
  timeoutMs,
  executable = resolveCodexBin(),
  spawnImpl = spawn,
} = {}) {
  if (typeof cwd !== 'string' || !cwd.trim()) {
    throw engineError(CODEX_ENGINE_UNAVAILABLE, '请先为 Codex 设置 Harness 仓库目录。');
  }
  if (typeof prompt !== 'string' || !prompt.trim()) {
    throw engineError(CODEX_ENGINE_RUN_FAILED, '请向 Codex 发送文字消息。');
  }
  if (threadId != null && !UUID.test(threadId)) {
    throw engineError(CODEX_ENGINE_RUN_FAILED, 'Codex 会话无效，请发送 /new。');
  }
  signal?.throwIfAborted?.();
  const args = buildCodexExecArgs({ threadId, model });
  const child = spawnImpl(executable, args, {
    cwd,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const exit = new Promise((resolve) => {
    child.on('error', () => resolve(-1));
    child.once('close', resolve);
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill('SIGKILL');
  }, timeoutMs > 0 ? timeoutMs : 600_000);
  const onAbort = () => {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
  };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener?.('abort', onAbort, { once: true });
  }
  let id;
  let answer;
  let completed = false;
  let failed = false;
  try {
    child.stdin?.on?.('error', () => { failed = true; });
    child.stdin?.end?.(prompt);
    for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      if (!line.trim()) continue;
      let event;
      try { event = JSON.parse(line); } catch { failed = true; continue; }
      if (event.type === 'thread.started') id = event.thread_id;
      if (event.type === 'item.completed' && event.item?.type === 'agent_message') {
        answer = event.item.text;
      }
      if (event.type === 'turn.failed') failed = true;
      if (event.type === 'turn.completed') completed = true;
    }
    const code = await exit;
    if (signal?.aborted) {
      const reason = signal.reason;
      const error = reason instanceof Error ? reason : new Error('aborted');
      error.code = reason?.code === 'turn-stopped' ? 'turn-stopped' : (error.code || 'aborted');
      throw error;
    }
    if (timedOut) throw engineError(CODEX_ENGINE_RUN_FAILED, 'Codex 执行超时，已停止。');
    if (code !== 0 || failed || !completed || !UUID.test(id) || (threadId && threadId !== id)
      || typeof answer !== 'string' || !answer.trim()) {
      throw engineError(
        CODEX_ENGINE_RUN_FAILED,
        'Codex 未完成。请检查本机 CLI、登录状态和仓库目录。会话失效时可发 /new。',
      );
    }
    return { sessionId: id, answer: answer.trim(), artifacts: [], created: !threadId };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onAbort);
    if (child.exitCode === null && !child.signalCode) {
      try { child.kill(); } catch { /* ignore */ }
    }
  }
}
