import * as React from 'react';

import { AccessPolicySettingsPage } from './access-policy-settings.js';
import { BotGeneralSettingsPage } from './bot-general-settings.js';
import { BotSettingsTabs } from './bot-settings-tabs.js';
import { FeishuGroupSettingsPage } from './channels/feishu/group-settings.js';
import { FeishuSlashPanelSettingsPage } from './channels/feishu/slash-panel-settings.js';
import { FeishuConversationDirectorySettingsPage } from './channels/feishu/conversation-directory-settings.js';
import { h, localizeTemplate } from './i18n.js';

export const DELIVERY_RPC_CHANNEL = '/dsh-im-delivery';

export const DELIVERY_ENDPOINTS = Object.freeze({
  list: 'target.list',
  listSuggestions: 'target.suggestion.list',
  create: 'target.create',
  update: 'target.update',
  delete: 'target.delete',
  sessionSync: 'target.session-sync.set',
  test: 'target.test',
});

/** Bot「更多设置」页签：已去掉投递设置 / 绑定 DS Bot / 语音交互。 */
export const BOT_SETTINGS_TABS = Object.freeze([
  Object.freeze({ id: 'general', label: '通用' }),
  Object.freeze({ id: 'access', label: '访问设置' }),
]);

export const FEISHU_BOT_SETTINGS_TABS = Object.freeze([
  ...BOT_SETTINGS_TABS,
  Object.freeze({ id: 'conversation-directory', label: '会话目录' }),
  Object.freeze({ id: 'group', label: '群聊' }),
  Object.freeze({ id: 'slash', label: '指令面板' }),
]);

export function botSettingsTabsForChannel(channel) {
  if (channel === 'feishu') return FEISHU_BOT_SETTINGS_TABS;
  return BOT_SETTINGS_TABS;
}

const CHANNEL_DEFINITIONS = Object.freeze({
  feishu: {
    label: '飞书',
    kinds: [{ value: 'user', label: '私聊' }, { value: 'group', label: '群聊' }],
    fields: {
      user: [{ key: 'openId', label: 'Open ID', placeholder: 'ou_xxx' }],
      group: [{ key: 'chatId', label: '群 Chat ID', placeholder: 'oc_xxx' }],
    },
  },
});

export const DELIVERY_CHANNEL_DEFINITIONS = CHANNEL_DEFINITIONS;

function DeliveryButton({ children, kind = 'secondary', className = '', ...props }) {
  return h('button', {
    ...props,
    type: props.type ?? 'button',
    className: `dim-deliveryButton ${className}`.trim(),
    'data-kind': kind,
  }, children);
}

export function DeliveryTargetSettingsPage({
  channel,
  account,
  accessRpcCall,
  onBack,
}) {
  const definition = CHANNEL_DEFINITIONS[channel];
  const [activeTabId, setActiveTabId] = React.useState(BOT_SETTINGS_TABS[0].id);
  const [accessPolicy, setAccessPolicy] = React.useState(account.accessPolicy);
  // The slash panel page re-reads its baseline from this snapshot after a save,
  // so the saved panel has to land here — a stale account would put the
  // pre-save list back on screen and into the next "copy to other bots" payload.
  const [slashPanel, setSlashPanel] = React.useState(account.slashPanel);

  React.useEffect(() => {
    setAccessPolicy(account.accessPolicy);
  }, [account.botId, account.accessPolicy]);

  React.useEffect(() => {
    setSlashPanel(account.slashPanel);
  }, [account.botId, account.slashPanel]);

  if (!definition) {
    return h('section', { className: 'dim-deliveryPage' },
      h(DeliveryButton, { className: 'dim-deliveryBack', onClick: onBack }, '← 返回机器人列表'),
      h('p', { role: 'alert' }, '当前渠道暂不支持机器人更多设置。'));
  }

  const settingsTabs = botSettingsTabsForChannel(channel);
  const activeTab = settingsTabs.find((tab) => tab.id === activeTabId)
    ?? settingsTabs[0];
  const activeTabDomId = `dim-bot-settings-${activeTab.id}-tab`;
  const activePanelId = `dim-bot-settings-${activeTab.id}-panel`;

  return h('section', {
    className: 'dim-deliveryPage',
    'aria-label': localizeTemplate('{name}机器人设置', { name: account.botName || definition.label }),
  },
  h('header', { className: 'dim-deliveryHeader' },
    h(DeliveryButton, { className: 'dim-deliveryBack', onClick: onBack }, '← 返回机器人列表')),
  h(BotSettingsTabs, { tabs: settingsTabs, activeTabId: activeTab.id, onChange: setActiveTabId }),
  h('div', {
    id: activePanelId,
    className: 'dim-botSettingsTabPanel',
    role: 'tabpanel',
    'aria-labelledby': activeTabDomId,
  },
  activeTab.id === 'general'
    ? h(BotGeneralSettingsPage, { key: `${channel}:${account.botId}`, account, rpcCall: accessRpcCall })
    : activeTab.id === 'access'
    ? h(AccessPolicySettingsPage, {
        channel,
        account: { ...account, accessPolicy },
        rpcCall: accessRpcCall,
        onSaved: setAccessPolicy,
      })
    : activeTab.id === 'conversation-directory' && channel === 'feishu'
      ? h(FeishuConversationDirectorySettingsPage, { account, rpcCall: accessRpcCall })
    : activeTab.id === 'group' && channel === 'feishu'
      ? h(FeishuGroupSettingsPage, {
          account,
          rpcCall: accessRpcCall,
        })
    : activeTab.id === 'slash' && channel === 'feishu'
      ? h(FeishuSlashPanelSettingsPage, {
          account: { ...account, slashPanel },
          rpcCall: accessRpcCall,
          onSaved: setSlashPanel,
        })
    : null));
}
