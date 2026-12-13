/**
 * Cursor (Grok Build) execution path for Feishu bots.
 * Preference lives in engineMode; this module owns Agent.create / resume / send.
 */

import { realpathSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  FEISHU_ENGINES,
  normalizeEngineMode,
} from './engine-mode.mjs';

export const CURSOR_ENGINE_UNAVAILABLE = 'cursor-engine-unavailable';
export const CURSOR_ENGINE_AUTH = 'cursor-engine-auth';
export const CURSOR_ENGINE_RUN_FAILED = 'cursor-engine-run-failed';

/** Map settings catalog ids onto @cursor/sdk model ids. */
export function resolveCursorSdkModelId(cursorModel) {
  const id = typeof cursorModel === 'string' ? cursorModel.trim() : '';
  if (!id || id === 'other') return 'auto';
  if (id === 'auto') return 'auto';
  return id;
}

export function isCursorEngine(mode) {
  return normalizeEngineMode(mode).engine === FEISHU_ENGINES.CURSOR;
}

function defaultAgentsPath(dshHome) {
  const root = typeof dshHome === 'string' && dshHome.trim()
    ? dshHome.trim()
    : join(homedir(), '.dsh');
  return join(root, 'integrations', 'dsh-feishu', 'cursor-agents.json');
}

function emptyStore() {
  return { version: 1, agents: {} };
}

function bindingKey(botId, conversationKey) {
  return `${String(botId ?? '')}::${String(conversationKey ?? '')}`;
}

/**
 * Durable map: botId+conversationKey → { agentId, model, cwd, updatedAt }.
 */
export function createCursorAgentStore({
  path = defaultAgentsPath(),
  now = () => new Date().toISOString(),
} = {}) {
  let cache = null;
  let writeChain = Promise.resolve();

  async function load() {
    if (cache) return cache;
    try {
      const raw = JSON.parse(await readFile(path, 'utf8'));
      cache = raw && typeof raw === 'object' && !Array.isArray(raw)
        ? { version: 1, agents: raw.agents && typeof raw.agents === 'object' ? raw.agents : {} }
        : emptyStore();
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        console.warn('[dsh-im-feishu] unable to read cursor agent store:', error?.message ?? error);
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
      const entry = store.agents[bindingKey(botId, conversationKey)];
      if (!entry || typeof entry.agentId !== 'string' || !entry.agentId) return null;
      return {
        agentId: entry.agentId,
        model: typeof entry.model === 'string' ? entry.model : 'auto',
        cwd: typeof entry.cwd === 'string' ? entry.cwd : null,
        updatedAt: entry.updatedAt ?? null,
      };
    },
    async set(botId, conversationKey, { agentId, model, cwd }) {
      if (typeof agentId !== 'string' || !agentId) {
        throw new TypeError('cursor agentId is required');
      }
      return enqueue(async () => {
        const store = await load();
        store.agents[bindingKey(botId, conversationKey)] = {
          agentId,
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
        delete store.agents[bindingKey(botId, conversationKey)];
        await persist();
      });
    },
    async clearBot(botId) {
      const prefix = `${String(botId ?? '')}::`;
      return enqueue(async () => {
        const store = await load();
        for (const key of Object.keys(store.agents)) {
          if (key.startsWith(prefix)) delete store.agents[key];
        }
        await persist();
      });
    },
  };
}

function engineError(code, message, cause) {
  const error = new Error(message);
  error.code = code;
  if (cause) error.cause = cause;
  return error;
}

export function cursorEngineUserMessage(error) {
  const code = error?.code;
  if (code === CURSOR_ENGINE_AUTH) {
    return 'Cursor 引擎需要 CURSOR_API_KEY（或先在本机完成 Cursor.auth.login）。当前无法创建 Grok Build 会话，请配置后重试，或切回 DeepSeek。';
  }
  if (code === CURSOR_ENGINE_UNAVAILABLE) {
    return '本机未安装 @cursor/sdk，无法使用 Cursor 引擎。请更新插件依赖后重试，或切回 DeepSeek。';
  }
  if (code === CURSOR_ENGINE_RUN_FAILED) {
    return `Cursor 任务执行失败：${error?.message || '未知错误'}`;
  }
  return error?.message || 'Cursor 引擎暂不可用。';
}

function requireFromRealpath(specifier) {
  // pnpm keeps @cursor/sdk as a sibling of this package under the virtual
  // store. Resolving from the symlink path under node_modules/@alien/...
  // misses it; realpath lands next to the linked dependency.
  let base = fileURLToPath(import.meta.url);
  try {
    base = realpathSync(base);
  } catch {
    // keep the original path
  }
  const require = createRequire(pathToFileURL(base));
  return require(specifier);
}

async function loadCursorSdk() {
  try {
    return requireFromRealpath('@cursor/sdk');
  } catch (cause) {
    try {
      return await import('@cursor/sdk');
    } catch (fallback) {
      throw engineError(
        CURSOR_ENGINE_UNAVAILABLE,
        'Unable to load @cursor/sdk',
        cause ?? fallback,
      );
    }
  }
}

function extractAssistantText(result) {
  if (typeof result?.result === 'string' && result.result.trim()) return result.result.trim();
  if (typeof result === 'string' && result.trim()) return result.trim();
  return '';
}

/**
 * Create or resume a local Cursor agent and send one prompt.
 * Returns `{ agentId, answer, status, created }`.
 */
export async function askWithCursorAgent({
  agentId = null,
  model = 'auto',
  cwd,
  prompt,
  signal,
  apiKey = null,
  forceNew = false,
  createAgent = null,
  resumeAgent = null,
} = {}) {
  if (signal?.aborted) {
    const error = new Error('aborted');
    error.code = 'aborted';
    throw error;
  }
  if (typeof cwd !== 'string' || !cwd.trim()) {
    throw engineError(CURSOR_ENGINE_UNAVAILABLE, 'Cursor agent requires a local workspace path');
  }
  if (typeof prompt !== 'string' || !prompt.trim()) {
    throw engineError(CURSOR_ENGINE_RUN_FAILED, 'Cursor agent prompt is empty');
  }

  const sdk = (createAgent || resumeAgent) ? null : await loadCursorSdk();
  const Agent = sdk?.Agent;
  const modelId = resolveCursorSdkModelId(model);
  let agent = null;
  let created = false;

  const auth = typeof apiKey === 'string' && apiKey.trim()
    ? { apiKey: apiKey.trim() }
    : {};

  if (!forceNew && typeof agentId === 'string' && agentId) {
    try {
      agent = resumeAgent
        ? await resumeAgent(agentId)
        : await Agent.resume(agentId, { ...auth });
    } catch {
      agent = null;
    }
  }

  if (!agent) {
    try {
      agent = createAgent
        ? await createAgent({ modelId, cwd, apiKey: auth.apiKey ?? null })
        : await Agent.create({
            model: { id: modelId },
            local: { cwd },
            ...auth,
          });
      created = true;
    } catch (cause) {
      const message = String(cause?.message ?? cause ?? '');
      const authLike = /api.?key|auth|unauthor|login|credential/i.test(message)
        || cause?.name === 'AuthenticationError'
        || cause?.code === 'auth_failed';
      throw engineError(
        authLike ? CURSOR_ENGINE_AUTH : CURSOR_ENGINE_UNAVAILABLE,
        authLike
          ? 'Cursor authentication failed'
          : (message || 'Unable to create Cursor agent'),
        cause,
      );
    }
  }

  const nextAgentId = agent?.agentId
    ?? agent?.id
    ?? (typeof agentId === 'string' ? agentId : null);
  if (typeof nextAgentId !== 'string' || !nextAgentId) {
    throw engineError(CURSOR_ENGINE_UNAVAILABLE, 'Cursor agent did not return an id');
  }

  try {
    const run = await agent.send(prompt);
    if (signal && typeof run?.cancel === 'function') {
      const onAbort = () => {
        try { run.cancel(); } catch { /* ignore */ }
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener?.('abort', onAbort, { once: true });
    }
    const result = await run.wait();
    if (result?.status === 'error') {
      throw engineError(
        CURSOR_ENGINE_RUN_FAILED,
        result?.result || 'Cursor run ended with error',
      );
    }
    const answer = extractAssistantText(result);
    if (!answer) {
      throw engineError(CURSOR_ENGINE_RUN_FAILED, 'Cursor run finished without a text answer');
    }
    return {
      agentId: nextAgentId,
      answer,
      status: result?.status ?? 'finished',
      created,
      model: modelId,
    };
  } catch (cause) {
    if (cause?.code === CURSOR_ENGINE_RUN_FAILED
      || cause?.code === CURSOR_ENGINE_AUTH
      || cause?.code === CURSOR_ENGINE_UNAVAILABLE
      || cause?.code === 'aborted') {
      throw cause;
    }
    throw engineError(
      CURSOR_ENGINE_RUN_FAILED,
      cause?.message || 'Cursor run failed',
      cause,
    );
  }
}
