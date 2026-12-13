import * as React from 'react';

import { h } from './i18n.js';
import { WorkspaceDirectoryPicker } from './workspace-directory-picker.js';

export const WorkspaceDirectoryPickerContext = React.createContext(null);

export function WorkspaceEditor({ workspace, directoryPicker, disabled = false, locked = false, onSave }) {
  const sharedDirectoryPicker = React.useContext(WorkspaceDirectoryPickerContext);
  const activeDirectoryPicker = directoryPicker ?? sharedDirectoryPicker;
  const [open, setOpen] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState(null);
  const editButtonRef = React.useRef(null);
  const savingRef = React.useRef(false);

  const close = React.useCallback(() => {
    setOpen(false);
    setError(null);
    queueMicrotask(() => editButtonRef.current?.focus?.());
  }, []);

  const pick = React.useCallback(async (value) => {
    if (!value || savingRef.current || disabled || locked) return;
    if (value === workspace) {
      close();
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      await onSave?.(value);
      close();
    } catch (cause) {
      setError(cause?.message ?? '工作区修改失败，请重试。');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [close, disabled, locked, onSave, workspace]);

  return h('section', {
    className: 'dim-harnessRepo',
    'aria-label': 'Harness 仓库',
  },
    h('div', { className: 'dim-harnessRepoHeader' },
      h('div', { className: 'dim-harnessRepoTitle' },
        h('h3', null, 'Harness 仓库'),
        h('p', null, locked
          ? '会话目录隔离已开启，仓库路径由对话自动分配。'
          : '本机器人执行任务时使用的本地仓库目录。')),
      h('button', {
        type: 'button',
        ref: editButtonRef,
        className: 'dim-harnessRepoPick',
        onClick: () => { setOpen(true); setError(null); },
        disabled: disabled || locked || !activeDirectoryPicker || saving,
      }, saving ? '保存中…' : '选择目录')),
    h('div', { className: 'dim-harnessRepoPathBox' },
      workspace
        ? React.createElement('code', {
            className: 'dim-harnessRepoPath',
            title: workspace,
          }, workspace)
        : h('span', { className: 'dim-harnessRepoEmpty' }, '尚未设置仓库路径')),
    error
      ? h('p', { className: 'dim-harnessRepoError', role: 'alert' }, error)
      : null,
    open ? h(WorkspaceDirectoryPicker, {
      open,
      startPath: workspace,
      picker: activeDirectoryPicker,
      busy: saving || disabled || locked,
      saveError: error,
      onPicked: pick,
      onCancel: close,
    }) : null,
  );
}
