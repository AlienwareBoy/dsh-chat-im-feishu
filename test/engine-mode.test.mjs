import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CURSOR_MODEL_CATALOG,
  DEFAULT_ENGINE_MODE,
  FEISHU_ENGINES,
  deepseekModelOptionsFromCatalog,
  engineModeSummary,
  filterCodexModelCatalog,
  normalizeEngineMode,
} from '../src/channels/feishu/engine-mode.mjs';
import { modeCard } from '../src/channels/feishu/feishu-cards.mjs';

test('engine mode defaults to deepseek', () => {
  assert.deepEqual(normalizeEngineMode(null), DEFAULT_ENGINE_MODE);
  assert.equal(normalizeEngineMode({ engine: 'nope' }).engine, FEISHU_ENGINES.DEEPSEEK);
  assert.equal(normalizeEngineMode({ engine: 'cursor', cursorModel: 'grok-4.7' }).cursorModel, 'grok-4.7');
  assert.ok(CURSOR_MODEL_CATALOG.some((entry) => entry.id === 'auto'));
});

test('normalizeEngineMode accepts Codex and falls back invalid models to auto', () => {
  assert.equal(normalizeEngineMode({ engine: 'codex', codexModel: 'gpt-6.3-astra' }).engine, 'codex');
  assert.equal(normalizeEngineMode({ engine: 'codex', codexModel: 'gpt-6.3-astra' }).codexModel, 'gpt-6.3-astra');
  assert.equal(normalizeEngineMode({ engine: 'codex', codexModel: 'auto' }).codexModel, 'auto');
  assert.equal(normalizeEngineMode({ engine: 'codex', codexModel: '../etc/passwd' }).codexModel, 'auto');
  assert.equal(normalizeEngineMode({ engine: 'codex', codexModel: '' }).codexModel, 'auto');
  assert.equal(normalizeEngineMode({ engine: 'codex' }).codexModel, 'auto');
});

test('Codex catalog keeps visibility=list models and always includes auto', () => {
  const options = filterCodexModelCatalog([
    { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra', visibility: 'list' },
    { slug: 'gpt-reserve', display_name: 'GPT-Reserve', visibility: 'hide' },
    { slug: 'gpt-5.6-sol', display_name: 'GPT-5.6-Sol', visibility: 'hide' },
    { slug: 'gpt-5.6-terra', display_name: 'GPT-5.6-Terra', visibility: 'hide' },
    { slug: 'codex-auto-review', display_name: 'Codex Auto Review', visibility: 'hide' },
    { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list' },
  ]);
  assert.deepEqual(options.map((entry) => entry.id), [
    'auto',
    'gpt-6.3-astra',
    'gpt-6.2-sol',
  ]);
  assert.equal(options[0].name, '跟随 CLI 默认');
});

test('deepseek catalog prefers flash/pro labels when present', () => {
  const preferred = deepseekModelOptionsFromCatalog({
    groups: [{
      id: 'deepseek',
      name: 'DeepSeek',
      models: [
        { id: 'other', name: 'Other' },
        { id: 'flash', name: 'Flash' },
        { id: 'pro', name: 'Pro', reasoning: { efforts: [{ id: 'high', name: 'High' }], defaultEffort: 'high' } },
      ],
    }],
  });
  assert.deepEqual(preferred.map((entry) => entry.id), [
    'deepseek/flash',
    'deepseek/pro',
  ]);
});

test('mode card renders engine + model dropdowns and confirm/close', () => {
  const json = modeCard({
    draft: { engine: 'cursor', cursorModel: 'grok-4.7' },
    catalog: { groups: [], current: null },
  });
  const card = JSON.parse(json);
  const names = card.body.elements
    .filter((el) => el.tag === 'select_static' || el.tag === 'column_set')
    .map((el) => el.name || el.tag);
  assert.ok(names.includes('mode_engine_pick'));
  assert.ok(names.includes('mode_model_pick'));
  const buttons = JSON.stringify(card);
  assert.match(buttons, /mode:confirm/);
  assert.match(buttons, /mode:close/);
  assert.match(engineModeSummary({ engine: 'cursor', cursorModel: 'grok-4.7' }), /Cursor/);
});

test('mode card includes Codex engine and Codex model dropdown', () => {
  const json = modeCard({
    draft: { engine: 'codex', cursorModel: 'auto', codexModel: 'gpt-6.3-astra' },
    catalog: { groups: [], current: null },
    codexCatalog: [
      { id: 'auto', name: '跟随 CLI 默认' },
      { id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' },
      { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol' },
    ],
  });
  const card = JSON.parse(json);
  const engine = card.body.elements.find((el) => el.name === 'mode_engine_pick');
  const model = card.body.elements.find((el) => el.name === 'mode_model_pick');
  assert.ok(engine.options.some((option) => option.value === 'codex'));
  assert.ok(model.options.some((option) => option.value === 'auto'));
  assert.ok(model.options.some((option) => option.value === 'gpt-6.3-astra'));
  assert.match(JSON.stringify(card), /Codex/);
  assert.match(engineModeSummary({ engine: 'codex', codexModel: 'auto' }), /Codex/);
});
