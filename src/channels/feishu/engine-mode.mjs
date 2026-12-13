/**
 * Bot execution engine + model preference for `/mode`.
 * DeepSeek stays on Harness models; Cursor (and later Codex) are alternate engines.
 */

export const FEISHU_ENGINES = Object.freeze({
  DEEPSEEK: 'deepseek',
  CURSOR: 'cursor',
});

export const CURSOR_MODEL_CATALOG = Object.freeze([
  Object.freeze({ id: 'auto', name: 'Auto' }),
  Object.freeze({ id: 'grok-4.7', name: 'Grok 4.7' }),
  Object.freeze({ id: 'grok-4.6', name: 'Grok 4.6' }),
  Object.freeze({ id: 'composer-2.5', name: 'Composer 2.5' }),
  Object.freeze({ id: 'other', name: 'Other' }),
]);

export const DEFAULT_ENGINE_MODE = Object.freeze({
  engine: FEISHU_ENGINES.DEEPSEEK,
  cursorModel: 'auto',
});

const CURSOR_IDS = new Set(CURSOR_MODEL_CATALOG.map((entry) => entry.id));

function cleanId(value, max = 128) {
  if (typeof value !== 'string') return '';
  const id = value.trim();
  if (!id || id.length > max) return '';
  return id;
}

export function isFeishuEngine(value) {
  return value === FEISHU_ENGINES.DEEPSEEK || value === FEISHU_ENGINES.CURSOR;
}

export function normalizeEngineMode(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...DEFAULT_ENGINE_MODE };
  }
  const engine = isFeishuEngine(value.engine) ? value.engine : DEFAULT_ENGINE_MODE.engine;
  const cursorModel = CURSOR_IDS.has(cleanId(value.cursorModel))
    ? cleanId(value.cursorModel)
    : DEFAULT_ENGINE_MODE.cursorModel;
  return Object.freeze({ engine, cursorModel });
}

/**
 * Flatten a Harness model catalog into selectable `provider/model` rows.
 * Prefer flash / pro / deepseek-labelled entries when present; otherwise keep all.
 */
export function deepseekModelOptionsFromCatalog(catalog) {
  const groups = Array.isArray(catalog?.groups) ? catalog.groups : [];
  const all = [];
  for (const group of groups) {
    for (const model of group?.models ?? []) {
      if (typeof model?.id !== 'string' || !model.id) continue;
      const id = `${group.id}/${model.id}`;
      const name = typeof model.name === 'string' && model.name
        ? `${group.name} · ${model.name}`
        : id;
      all.push({
        id,
        name,
        reasoning: model.reasoning,
        provider: group.id,
        model: model.id,
      });
    }
  }
  const preferred = all.filter((entry) => /flash|pro/i.test(`${entry.model} ${entry.name}`));
  return preferred.length > 0 ? preferred : all;
}

export function cursorModelOptions() {
  return CURSOR_MODEL_CATALOG.map((entry) => ({ id: entry.id, name: entry.name }));
}

export function engineModeSummary(mode, { deepseekModelId = null, reasoningEffort = null } = {}) {
  const normalized = normalizeEngineMode(mode);
  if (normalized.engine === FEISHU_ENGINES.CURSOR) {
    const label = CURSOR_MODEL_CATALOG.find((entry) => entry.id === normalized.cursorModel)?.name
      ?? normalized.cursorModel;
    return `Cursor · ${label}`;
  }
  const model = deepseekModelId || '当前 DeepSeek 模型';
  const effort = reasoningEffort ? ` · 思考 ${reasoningEffort}` : '';
  return `DeepSeek · ${model}${effort}`;
}
