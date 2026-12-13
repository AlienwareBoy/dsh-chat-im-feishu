import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { t } from '../shared/i18n.mjs';

export class FeishuResultStore {
  #path;
  #records = new Map();
  #tail = Promise.resolve();
  #loaded;

  constructor(path = null) { this.#path = path; }

  async #load() {
    if (!this.#loaded) this.#loaded = (async () => {
      if (!this.#path) return;
      try {
        const raw = JSON.parse(await readFile(this.#path, 'utf8'));
        if (raw.version !== 1 || !Array.isArray(raw.records)) throw new Error('Invalid result store');
        this.#records = new Map(raw.records.map((row) => [row.id, row]));
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    })();
    await this.#loaded;
  }

  async get(id) {
    await this.#load();
    return structuredClone(this.#records.get(id) ?? null);
  }

  async route(messageId) {
    await this.#load();
    const record = [...this.#records.values()].find((row) =>
      row.messages?.some((message) => message.messageId === messageId));
    return record ? { key: record.key, chatId: record.chatId, resultId: record.id } : null;
  }

  async put(record) {
    const run = this.#tail.catch(() => {}).then(async () => {
      await this.#load();
      const next = new Map(this.#records);
      next.set(record.id, structuredClone(record));
      if (next.size > 500) next.delete(next.keys().next().value);
      if (this.#path) {
        await mkdir(dirname(this.#path), { recursive: true, mode: 0o700 });
        const temporary = `${this.#path}.${randomUUID()}.tmp`;
        await writeFile(temporary, JSON.stringify({ version: 1, records: [...next.values()] }),
          { mode: 0o600, flag: 'wx' });
        await rename(temporary, this.#path);
      }
      this.#records = next;
      return structuredClone(record);
    });
    this.#tail = run;
    return run;
  }
}

// The configured adapter must return a verified durable record ID. The
// idempotency key stays stable across retries, crashes and double clicks.
export async function saveFeishuResult(record, adapter, { actor, signal } = {}) {
  if (record.saved) return record;
  if (typeof adapter !== 'function') {
    const error = new Error(t('未配置知识库入口，尚未沉淀。'));
    error.code = 'result-save-unconfigured';
    throw error;
  }
  const idempotencyKey = createHash('sha256').update(record.id).digest('hex');
  const receipt = await adapter({
    idempotencyKey, question: record.question, conclusion: record.summary,
    source: { resultId: record.id, sessionId: record.sessionId, chatId: record.chatId,
      messageIds: record.messages.map((message) => message.messageId) },
    actor, signal,
  });
  if (receipt?.verified !== true || typeof receipt.id !== 'string' || !receipt.id) {
    throw new Error(t('知识库未确认写入成功，尚未沉淀。'));
  }
  return { ...record, saved: { id: receipt.id, savedAt: new Date().toISOString() }, saveError: null };
}
