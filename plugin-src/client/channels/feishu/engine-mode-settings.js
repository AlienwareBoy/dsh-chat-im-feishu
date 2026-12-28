import * as React from 'react';

import {
  CURSOR_MODEL_CATALOG,
  FEISHU_ENGINES,
  deepseekModelOptionsFromCatalog,
  normalizeCodexModelOptions,
  normalizeEngineMode,
} from '../../../../src/channels/feishu/engine-mode.mjs';
import {
  CURSOR_API_KEY_DASHBOARD_URL,
  normalizeCursorApiKeyStatus,
} from '../../../../src/channels/feishu/cursor-api-key-shared.mjs';
import {
  EMPTY_MODEL_CATALOG,
  ModelCatalogContext,
  modelSelectionId,
  normalizeModelCatalog,
  normalizeModelSelection,
  sameModelSelection,
} from '../../model-setting.js';
import { h } from '../../i18n.js';

export const SET_ENGINE_MODE_ENDPOINT = 'bot.engine-mode.set';

function openExternalUrl(url) {
  const href = typeof url === 'string' ? url.trim() : '';
  if (!href) return false;
  try {
    const opened = window.open(href, '_blank', 'noopener,noreferrer');
    if (opened) return true;
  } catch {
    // fall through
  }
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.target = '_blank';
  anchor.rel = 'noreferrer noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  return true;
}

function parseDeepseekOptionId(value) {
  if (typeof value !== 'string' || !value.includes('/')) return null;
  const slash = value.indexOf('/');
  const provider = value.slice(0, slash);
  const model = value.slice(slash + 1);
  if (!provider || !model) return null;
  return { provider, model };
}

const CODEX_HELP = 'Codex 使用本机已登录 CLI 与所选模型，只读访问当前 Harness 仓库，独立于 Harness 会话。Desktop 左侧与 DSH 看不到思考/工具过程；飞书仍有轻量过程卡和最终答案。';

export function EngineModeEditor({
  value = null,
  model = null,
  cursorApiKey = null,
  codexModels = null,
  codexCatalogHelp = null,
  disabled = false,
  onSave,
  onModelSave,
  onCursorApiKeySave,
  onCursorApiKeyRefresh,
}) {
  const titleId = React.useId();
  const catalog = normalizeModelCatalog(React.useContext(ModelCatalogContext) ?? EMPTY_MODEL_CATALOG);
  const deepseekOptions = React.useMemo(
    () => deepseekModelOptionsFromCatalog(catalog),
    [catalog],
  );
  const current = normalizeEngineMode(value);
  const currentModel = normalizeModelSelection(model);
  const keyStatus = normalizeCursorApiKeyStatus(cursorApiKey);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState(null);
  const [draftKey, setDraftKey] = React.useState('');
  const keyBlocked = current.engine === FEISHU_ENGINES.CURSOR
    && (!keyStatus.configured || keyStatus.expired);
  const codexOptions = React.useMemo(() => {
    const options = normalizeCodexModelOptions(codexModels);
    if (current.codexModel && !options.some((entry) => entry.id === current.codexModel)) {
      return [...options, { id: current.codexModel, name: `${current.codexModel}（当前）` }];
    }
    return options;
  }, [codexModels, current.codexModel]);

  React.useEffect(() => {
    if (!keyBlocked) setDraftKey('');
  }, [keyBlocked]);

  const withBusy = async (work) => {
    if (saving || disabled) return;
    setSaving(true);
    setError(null);
    try {
      await work();
    } catch (cause) {
      setError(cause?.message ?? '保存失败，请重试。');
    } finally {
      setSaving(false);
    }
  };

  const persistMode = async (patch) => {
    const next = normalizeEngineMode({
      engine: current.engine,
      cursorModel: current.cursorModel,
      codexModel: current.codexModel,
      ...patch,
    });
    if (next.engine !== current.engine
      || next.cursorModel !== current.cursorModel
      || next.codexModel !== current.codexModel) {
      await onSave?.(next);
    }
    return next;
  };

  const changeEngine = (event) => {
    const engine = event.target.value;
    void withBusy(async () => {
      const next = await persistMode({ engine });
      if (next.engine === FEISHU_ENGINES.CURSOR) {
        await onCursorApiKeyRefresh?.();
      }
    });
  };

  const changeCursorModel = (event) => {
    void withBusy(async () => {
      await persistMode({
        engine: FEISHU_ENGINES.CURSOR,
        cursorModel: event.target.value,
      });
    });
  };

  const changeCodexModel = (event) => {
    void withBusy(async () => {
      await persistMode({
        engine: FEISHU_ENGINES.CODEX,
        codexModel: event.target.value,
      });
    });
  };

  const changeDeepseekModel = (event) => {
    const raw = event.target.value;
    const next = raw === '' ? null : parseDeepseekOptionId(raw);
    if (sameModelSelection(currentModel, next)) return;
    void withBusy(async () => {
      await onModelSave?.(next);
    });
  };

  const confirmKey = () => {
    const key = draftKey.trim();
    if (!key) {
      setError('请先输入 Cursor API Key。');
      return;
    }
    void withBusy(async () => {
      await onCursorApiKeySave?.(key);
      setDraftKey('');
    });
  };

  const deepseekValue = currentModel ? modelSelectionId(currentModel) : '';
  const deepseekKnown = !currentModel
    || deepseekOptions.some((entry) => entry.id === deepseekValue);

  return h('section', {
    className: 'dim-feishuGroupControl',
    'aria-labelledby': titleId,
  },
  h('div', { className: 'dim-feishuGroupControlHeader' },
    h('h3', { id: titleId }, '执行引擎'),
    saving
      ? h('span', { className: 'dim-feishuGroupControlStatus', role: 'status' }, '保存中…')
      : null),
  h('select', {
    className: 'dim-feishuGroupSelect',
    value: current.engine,
    disabled: disabled || saving,
    'aria-label': '执行引擎',
    onChange: changeEngine,
  },
  h('option', { value: FEISHU_ENGINES.DEEPSEEK }, 'DeepSeek'),
  h('option', { value: FEISHU_ENGINES.CURSOR }, 'Cursor'),
  h('option', { value: FEISHU_ENGINES.CODEX }, 'Codex')),
  current.engine === FEISHU_ENGINES.CODEX
    ? h(React.Fragment, null,
      h('p', {
        className: 'dim-feishuGroupHelp',
        id: `${titleId}-codex-help`,
      }, CODEX_HELP),
      h('select', {
        className: 'dim-feishuGroupSelect',
        value: current.codexModel,
        disabled: disabled || saving,
        'aria-label': 'Codex 模型',
        'aria-describedby': `${titleId}-codex-help`,
        onChange: changeCodexModel,
      },
      ...codexOptions.map((entry) => h('option', {
        key: entry.id,
        value: entry.id,
      }, entry.name))),
      codexCatalogHelp
        ? h('p', { className: 'dim-feishuGroupHelp' }, codexCatalogHelp)
        : null)
    : current.engine === FEISHU_ENGINES.CURSOR
    ? h(React.Fragment, null,
      h('p', {
        className: 'dim-feishuGroupHelp',
        id: `${titleId}-cursor-help`,
      },
      'Cursor 走本机 @cursor/sdk，不经过 DeepSeek Harness 会话：Desktop 左侧会话区与 DSH 里都看不到它的思考/工具过程；飞书侧会推轻量过程卡，最终答案仍回飞书。'),
      keyBlocked
        ? h('div', {
            className: keyStatus.expired
              ? 'dim-cursorApiKeyPanel dim-cursorApiKeyPanelExpired'
              : 'dim-cursorApiKeyPanel',
            role: 'group',
            'aria-label': '配置 Cursor API Key',
            'aria-describedby': `${titleId}-cursor-help`,
          },
          h('p', { className: 'dim-cursorApiKeyLead' },
            keyStatus.expired
              ? 'Cursor API Key 已过期，请重新输入并确认（保存在本机）。'
              : '请输入 Cursor API Key 并确认，密钥仅保存在本机，不会回显。'),
          h('label', { className: 'dim-cursorApiKeyField' },
            'API Key',
            h('input', {
              type: 'password',
              className: 'dim-cursorApiKeyInput',
              value: draftKey,
              disabled: disabled || saving,
              autoComplete: 'off',
              spellCheck: false,
              placeholder: 'key_…',
              onChange: (event) => {
                setDraftKey(event.target.value);
                if (error) setError(null);
              },
              onKeyDown: (event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  confirmKey();
                }
              },
            })),
          h('div', { className: 'dim-cursorApiKeyActions' },
            h('button', {
              type: 'button',
              className: 'dim-cursorApiKeyConfirm',
              disabled: disabled || saving || !draftKey.trim(),
              onClick: confirmKey,
            }, saving ? '保存中…' : '确认'),
            h('button', {
              type: 'button',
              className: 'dim-cursorApiKeyLink',
              disabled: disabled || saving,
              onClick: () => { openExternalUrl(CURSOR_API_KEY_DASHBOARD_URL); },
            }, '打开控制台获取')))
        : h('select', {
            className: 'dim-feishuGroupSelect',
            value: current.cursorModel,
            disabled: disabled || saving,
            'aria-label': 'Cursor 模型',
            'aria-describedby': `${titleId}-cursor-help`,
            onChange: changeCursorModel,
          },
          ...CURSOR_MODEL_CATALOG.map((entry) => h('option', {
            key: entry.id,
            value: entry.id,
          }, entry.name))))
    : h(React.Fragment, null,
      h('p', { className: 'dim-feishuGroupHelp' },
        'DeepSeek 走 Harness 模型与会话：左侧会话区与 DSH 可看到正常回合过程。'),
      h('select', {
        className: 'dim-feishuGroupSelect',
        value: deepseekValue,
        disabled: disabled || saving,
        'aria-label': 'DeepSeek 模型',
        onChange: changeDeepseekModel,
      },
      h('option', { value: '' }, '跟随默认模型'),
      !deepseekKnown && currentModel
        ? h('option', { value: deepseekValue }, `${deepseekValue}（当前）`)
        : null,
      ...deepseekOptions.map((entry) => h('option', {
        key: entry.id,
        value: entry.id,
      }, entry.name)))),
  error ? h('p', {
    className: 'dim-feishuGroupError',
    role: 'alert',
  }, error) : null);
}
