import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CURSOR_MODEL_CATALOG,
  DEFAULT_ENGINE_MODE,
  FEISHU_ENGINES,
  deepseekModelOptionsFromCatalog,
  engineModeSummary,
  normalizeEngineMode,
} from '../src/channels/feishu/engine-mode.mjs';
import { modeCard } from '../src/channels/feishu/feishu-cards.mjs';

test('engine mode defaults to deepseek', () => {
  assert.deepEqual(normalizeEngineMode(null), DEFAULT_ENGINE_MODE);
  assert.equal(normalizeEngineMode({ engine: 'nope' }).engine, FEISHU_ENGINES.DEEPSEEK);
  assert.equal(normalizeEngineMode({ engine: 'cursor', cursorModel: 'grok-4.7' }).cursorModel, 'grok-4.7');
  assert.ok(CURSOR_MODEL_CATALOG.some((entry) => entry.id === 'auto'));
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
