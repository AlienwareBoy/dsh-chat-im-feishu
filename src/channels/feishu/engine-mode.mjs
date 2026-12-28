/**
 * Bot execution engine + model preference for `/mode`.
 * DeepSeek stays on Harness models; Cursor and Codex are alternate engines.
 */

export const FEISHU_ENGINES = Object.freeze({
  DEEPSEEK: 'deepseek',
  CURSOR: 'cursor',
  CODEX: 'codex',
});

export const CURSOR_MODEL_CATALOG = Object.freeze([
  Object.freeze({ id: 'auto', name: 'Auto' }),
  Object.freeze({ id: 'grok-4.7', name: 'Grok 4.7' }),
  Object.freeze({ id: 'grok-4.6', name: 'Grok 4.6' }),
  Object.freeze({ id: 'composer-2.5', name: 'Composer 2.5' }),
  Object.freeze({ id: 'other', name: 'Other' }),
]);

export const CODEX_AUTO_MODEL = Object.freeze({ id: 'auto', name: '跟随 CLI 默认' });

export const DEFAULT_ENGINE_MODE = Object.freeze({
  engine: FEISHU_ENGINES.DEEPSEEK,
  cursorModel: 'auto',
  codexModel: 'auto',
});

const CURSOR_IDS = new Set(CURSOR_MODEL_CATALOG.map((entry) => entry.id));
const CODEX_SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function cleanId(value, max = 128) {
  if (typeof value !== 'string') return '';
  const id = value.trim();
  if (!id || id.length > max) return '';
  return id;
}

export function isFeishuEngine(value) {
  return value === FEISHU_ENGINES.DEEPSEEK
    || value === FEISHU_ENGINES.CURSOR
    || value === FEISHU_ENGINES.CODEX;
}

export function isCodexModelId(value) {
  const id = cleanId(value);
  return id === 'auto' || CODEX_SLUG.test(id);
}

export function normalizeEngineMode(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...DEFAULT_ENGINE_MODE };
  }
  const engine = isFeishuEngine(value.engine) ? value.engine : DEFAULT_ENGINE_MODE.engine;
  const cursorModel = CURSOR_IDS.has(cleanId(value.cursorModel))
    ? cleanId(value.cursorModel)
    : DEFAULT_ENGINE_MODE.cursorModel;
  const rawCodex = cleanId(value.codexModel);
  const codexModel = isCodexModelId(rawCodex) ? rawCodex : DEFAULT_ENGINE_MODE.codexModel;
  return Object.freeze({ engine, cursorModel, codexModel });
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

/**
 * Keep only CLI catalog rows marked `visibility: list`, and always prepend auto.
 * Hidden slugs such as gpt-reserve stay out unless a later CLI marks them list.
 */
export function filterCodexModelCatalog(rawModels) {
  const rows = Array.isArray(rawModels) ? rawModels : [];
  const seen = new Set(['auto']);
  const visible = [];
  for (const entry of rows) {
    const slug = cleanId(entry?.slug ?? entry?.id);
    if (!slug || seen.has(slug) || entry?.visibility !== 'list') continue;
    seen.add(slug);
    const name = typeof entry.display_name === 'string' && entry.display_name.trim()
      ? entry.display_name.trim()
      : (typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : slug);
    visible.push({ id: slug, name });
  }
  return [{ ...CODEX_AUTO_MODEL }, ...visible];
}

export function normalizeCodexModelOptions(value) {
  if (!Array.isArray(value) || value.length === 0) return [{ ...CODEX_AUTO_MODEL }];
  const mapped = value.map((entry) => ({
    slug: entry?.id ?? entry?.slug,
    display_name: entry?.name ?? entry?.display_name,
    visibility: entry?.visibility ?? 'list',
    name: entry?.name,
    id: entry?.id ?? entry?.slug,
  }));
  return filterCodexModelCatalog(mapped);
}

export function engineModeSummary(mode, {
  deepseekModelId = null,
  reasoningEffort = null,
  codexCatalog = null,
} = {}) {
  const normalized = normalizeEngineMode(mode);
  if (normalized.engine === FEISHU_ENGINES.CODEX) {
    const options = Array.isArray(codexCatalog) && codexCatalog.length
      ? normalizeCodexModelOptions(codexCatalog)
      : [{ ...CODEX_AUTO_MODEL }];
    const label = options.find((entry) => entry.id === normalized.codexModel)?.name
      ?? (normalized.codexModel === 'auto' ? CODEX_AUTO_MODEL.name : normalized.codexModel);
    return `Codex · ${label}`;
  }
  if (normalized.engine === FEISHU_ENGINES.CURSOR) {
    const label = CURSOR_MODEL_CATALOG.find((entry) => entry.id === normalized.cursorModel)?.name
      ?? normalized.cursorModel;
    return `Cursor · ${label}`;
  }
  const model = deepseekModelId || '当前 DeepSeek 模型';
  const effort = reasoningEffort ? ` · 思考 ${reasoningEffort}` : '';
  return `DeepSeek · ${model}${effort}`;
}
