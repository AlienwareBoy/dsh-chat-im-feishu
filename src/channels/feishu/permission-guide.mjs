/**
 * Feishu open-platform permission guide for settings UI.
 *
 * We cannot push scopes into a tenant dynamically after the app is created.
 * Give the operator the console auth URL + a batch-import JSON instead.
 *
 * Batch-import format matches the console export shape:
 * `{ "scopes": { "tenant": [...], "user": [...] } }`.
 */

import { SLASH_COMMAND_TENANT_SCOPES } from './slash-command-registry.mjs';
import { APP_CONFIG_SCOPE } from './app-config.mjs';

export const WORK_RECORD_SCOPES = Object.freeze([
  'docx:document:readonly', 'base:record:read', 'base:record:create',
]);

/** Requested tenant capabilities. Resource access remains per document/table. */
export const REQUIRED_TENANT_SCOPES = Object.freeze([
  APP_CONFIG_SCOPE,
  ...WORK_RECORD_SCOPES,
  'im:message.p2p_msg:readonly',
  'im:message.group_at_msg:readonly',
  'im:message.group_at_msg.include_bot:readonly',
  'im:message.group_msg',
  'im:message.group_msg.include_bot:read',
  'im:message:readonly',
  'im:message:send_as_bot',
  'im:chat',
  'im:chat.tabs:read',
  'im:chat.tabs:write_only',
  'im:message.reactions:write_only',
  'im:message:recall',
  'im:resource',
  'cardkit:card:write',
  ...SLASH_COMMAND_TENANT_SCOPES,
]);

/** User scopes required by the IM bot path (usually empty for bot-only). */
export const REQUIRED_USER_SCOPES = Object.freeze([]);

/** Event subscriptions (事件订阅) — not part of scope batch import. */
export const REQUIRED_EVENT_SUBSCRIPTIONS = Object.freeze([
  'im.message.receive_v1',
]);

/** Card callback (事件与回调) — needed for /mode and approval buttons. */
export const REQUIRED_CARD_CALLBACKS = Object.freeze([
  'card.action.trigger',
]);

export function createRegistrationOptions() {
  return {
    // The official launcher lets the operator create or select an app. Do not
    // pin a target or supply replacement profile metadata for an existing app.
    source: 'deepseek-harness',
    addons: {
      preset: false,
      scopes: { tenant: [...REQUIRED_TENANT_SCOPES] },
      events: { items: { tenant: [...REQUIRED_EVENT_SUBSCRIPTIONS] } },
      callbacks: { items: [...REQUIRED_CARD_CALLBACKS] },
    },
  };
}

export function resolvePermissionTenantScopes() {
  return [...REQUIRED_TENANT_SCOPES];
}

export function resolvePermissionUserScopes() {
  return [...REQUIRED_USER_SCOPES];
}

/** Payload shape accepted by 权限管理 → 批量导入. */
export function buildPermissionBatchImportPayload() {
  return {
    scopes: {
      tenant: resolvePermissionTenantScopes(),
      user: resolvePermissionUserScopes(),
    },
  };
}

/**
 * JSON blob for 权限管理 → 批量导入 / 批量处理.
 * Must match Feishu console export format (scopes.tenant / scopes.user).
 */
export function buildPermissionBatchImportJson() {
  return JSON.stringify(buildPermissionBatchImportPayload(), null, 2);
}

export function buildPermissionGuidePayload({
  appId,
  domain = 'feishu',
} = {}) {
  const id = typeof appId === 'string' ? appId.trim() : '';
  const host = domain === 'lark' ? 'https://open.larksuite.com' : 'https://open.feishu.cn';
  const authUrl = id ? `${host}/app/${encodeURIComponent(id)}/auth` : '';
  const batchPayload = buildPermissionBatchImportPayload();
  return {
    appId: id || null,
    domain: domain === 'lark' ? 'lark' : 'feishu',
    authUrl: authUrl || null,
    batchImportJson: JSON.stringify(batchPayload, null, 2),
    tenantScopes: batchPayload.scopes.tenant,
    userScopes: batchPayload.scopes.user,
    events: [...REQUIRED_EVENT_SUBSCRIPTIONS],
    cardCallbacks: [...REQUIRED_CARD_CALLBACKS],
    steps: [
      '系统浏览器会自动打开权限页；进入「权限管理」→「批量导入」',
      '粘贴批量导入 JSON（与控制台导出同结构：scopes.tenant / scopes.user）',
      '到「事件与回调」分别添加事件订阅 im.message.receive_v1，以及卡片回调 card.action.trigger（二者不是权限 scope，不要在「开通权限」里搜索）',
      '创建版本并发布应用后，回到本页点「检查连接」或「重新连接」',
    ],
  };
}
