import * as React from 'react';
import manifest from '../../package.json' with { type: 'json' };
import { callManagementRpc } from '../management-rpc.mjs';
import { FeishuSettingsTab } from './channels/feishu/index.js';
import { FEISHU_RPC_CHANNEL } from './channels/feishu/api.js';
import { installFeishuStyles } from './channels/feishu/styles.js';
import { h, zh, en, IM_LOCALE_NAMESPACE, setImTranslator, installImRussianLocale } from './i18n.js';
import { installImStyles } from './styles.js';
import { installImPluginPage } from './plugin-page.js';
import { installChannelSessionsPage, CHANNEL_LIST_RPC_CHANNEL } from './im-channels.js';
import { installSidebarVisibilitySync, SIDEBAR_SETTINGS_RPC_CHANNEL, SIDEBAR_SETTINGS_ENDPOINTS } from './sidebar-settings.js';
import { GlobalSettingsPanel, GLOBAL_SETTINGS_RPC_CHANNEL } from './global-settings.js';
import { DELIVERY_SYNC_SETTINGS_RPC_CHANNEL } from './delivery-sync-settings.js';
import { DeliveryTargetSettingsPage, DELIVERY_RPC_CHANNEL } from './delivery-settings.js';
import { BotSettingsContext } from './channel-card-meta.js';
import { WorkspaceDirectoryPickerContext } from './workspace-editor.js';
import { IMPanelErrorBoundary } from './panel-error-boundary.js';
import { installInterfaceLanguageMirror, HOST_LANGUAGE_RPC_CHANNEL } from './interface-language.js';
import { installSessionChannelLogos } from './session-channel-logos.js';
import { installDsBotSessionAvatars } from './ds-bot-session-avatars.js';

export const name = 'alien-dsh-im-feishu-settings';
export const inject = ['slots', 'connection', 'locale', 'workspaces'];

function FeishuPanel({ calls, workspaceDirectoryPicker, history, preferredSectionId }) {
  const [selected, setSelected] = React.useState(preferredSectionId === 'global-settings' ? 'global-settings' : 'feishu');
  const [account, setAccount] = React.useState(null);
  const botSettings = React.useMemo(() => ({ openBotSettings: setAccount }), []);
  const historyAvailable = React.useSyncExternalStore(history.subscribe, history.available, history.available);
  const showGlobal = selected === 'global-settings';

  return h(WorkspaceDirectoryPickerContext.Provider, { value: workspaceDirectoryPicker },
    h(BotSettingsContext.Provider, { value: botSettings },
      h('section', { className: 'dim-page', 'aria-label': '飞书机器人设置' },
        h('header', { className: 'dim-title' },
          h('div', { className: 'dim-brand' },
            h('div', { className: 'dim-brandHeading' },
              h('strong', { className: 'dim-brandName' }, 'Alien Buddy'),
              h('span', { className: 'dim-brandVersion' }, `v${manifest.version}`)),
            h('p', null, showGlobal?'工作站 / 通用设置':account?'工作站 / 机器人配置':'工作站 / 飞书机器人')),
          h('div', { className: 'dim-titleActions' },
            h('a',{className:'ab-site-link',href:'http://127.0.0.1:38971/alien-buddy',target:'_blank',rel:'noopener noreferrer'},'产品首页 ↗'),
            h('button', {
              type: 'button',
              className: 'dim-deliveryButton',
              'aria-pressed': showGlobal ? 'true' : 'false',
              'data-kind': showGlobal ? 'primary' : 'secondary',
              onClick: () => {
                setAccount(null);
                setSelected((current) => (current === 'global-settings' ? 'feishu' : 'global-settings'));
              },
            }, showGlobal ? '返回机器人' : '通用设置'),
            historyAvailable
              ? h('button', {
                  type: 'button',
                  className: 'dim-deliveryButton',
                  onClick: history.open,
                }, '会话记录')
              : null)),
        h('main', { className: 'dim-panel dim-panelSolo', id: 'dim-custom-panel', role: 'tabpanel' },
          showGlobal
            ? h(GlobalSettingsPanel, {
                rpcCall: calls.settings,
                deliverySyncRpcCall: calls.deliverySync,
                languageRpcCall: calls.language,
              })
            : account
              ? h(DeliveryTargetSettingsPage, {
                  channel: 'feishu',
                  account,
                  rpcCall: calls.delivery,
                  accessRpcCall: calls.feishu,
                  onBack: () => setAccount(null),
                })
              : h(FeishuSettingsTab, { rpcCall: calls.feishu })))));
}

export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(IM_LOCALE_NAMESPACE, { zh, en }), 'custom: locales');
  ctx.effect(() => installImRussianLocale(ctx.locale), 'custom: Russian locale');
  setImTranslator(ctx.locale.bind(IM_LOCALE_NAMESPACE));
  ctx.effect(() => {
    const disposers = [installImStyles(), installFeishuStyles(), installSessionChannelLogos()];
    return () => disposers.reverse().forEach((dispose) => dispose());
  }, 'custom: Feishu styles');
  let sidebarSync;
  let avatars;
  const rpc = (channel) => async (endpoint, payload, signal) => {
    const result = await callManagementRpc(ctx.connection, channel, endpoint, payload, signal);
    if (result?.ok) {
      if (endpoint === SIDEBAR_SETTINGS_ENDPOINTS.set) sidebarSync?.apply(result);
      else sidebarSync?.refresh();
      if (['ds-bot.bind', 'ds-bot.unbind'].includes(endpoint)) avatars?.refresh();
    }
    return result;
  };
  const calls = {
    feishu: rpc(FEISHU_RPC_CHANNEL), delivery: rpc(DELIVERY_RPC_CHANNEL),
    deliverySync: rpc(DELIVERY_SYNC_SETTINGS_RPC_CHANNEL), language: rpc(HOST_LANGUAGE_RPC_CHANNEL),
    settings: (endpoint, payload, signal) => rpc(Object.values(SIDEBAR_SETTINGS_ENDPOINTS).includes(endpoint)
      ? SIDEBAR_SETTINGS_RPC_CHANNEL : GLOBAL_SETTINGS_RPC_CHANNEL)(endpoint, payload, signal),
  };
  const workspaceDirectoryPicker = {
    listDirectory: (path, signal) => {
      const workspace = typeof ctx.get === 'function' ? ctx.get('uiWorkspace') : null;
      return (workspace?.listDirectory ? workspace : ctx.workspaces).listDirectory(path, signal);
    },
    pickDirectory: () => {
      const workspace = typeof ctx.get === 'function' ? ctx.get('uiWorkspace') : null;
      return (workspace?.pickDirectory ? workspace : ctx.workspaces).pickDirectory();
    },
  };
  ctx.effect(() => installInterfaceLanguageMirror(ctx, { rpcCall: calls.language }), 'custom: language mirror');
  ctx.effect(() => {
    avatars = installDsBotSessionAvatars(ctx, { rpcCall: calls.delivery });
    return () => { avatars?.dispose(); avatars = null; };
  }, 'custom: session avatars');
  const history = installChannelSessionsPage(ctx, { channelListRpcCall: rpc(CHANNEL_LIST_RPC_CHANNEL) });
  function Panel(props) {
    React.useSyncExternalStore((listener) => ctx.on?.('locale/change', listener) ?? (() => {}),
      () => ctx.locale.getLocale?.()?.active ?? '', () => '');
    return h(IMPanelErrorBoundary, null, h(FeishuPanel, { ...props, calls, workspaceDirectoryPicker, history }));
  }
  const renderPanel = (props = {}) => h(Panel, props);
  const page = installImPluginPage(ctx, { packageName: manifest.name, renderPanel });
  ctx.effect(() => {
    sidebarSync = installSidebarVisibilitySync({ rpcCall: rpc(SIDEBAR_SETTINGS_RPC_CHANNEL),
      setVisible: (visible) => page.setSidebarVisible(visible) });
    return () => { sidebarSync.dispose(); sidebarSync = null; };
  }, 'custom: sidebar');
  ctx.effect(() => {
    let stop;
    let disposed = false;
    const setSettingsVisible = (visible) => {
      if (disposed || visible === Boolean(stop)) return;
      if (!visible) { stop?.(); stop = null; return; }
      stop = ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section', id: manifest.name, order: 21, label: () => '飞书机器人',
        locale: IM_LOCALE_NAMESPACE, inject: () => ({}),
      }, renderPanel));
    };
    setSettingsVisible(true);
    ctx.provide?.('dshImClient', Object.freeze({ version: 1, render: renderPanel, setSettingsVisible,
      settingsVisible: () => !disposed && Boolean(stop) }));
    return () => { disposed = true; stop?.(); };
  }, 'custom: settings service');
}
