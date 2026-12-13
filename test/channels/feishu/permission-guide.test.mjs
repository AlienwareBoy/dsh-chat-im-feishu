import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  REQUIRED_TENANT_SCOPES,
  buildPermissionBatchImportJson,
  buildPermissionGuidePayload,
} from '../../../src/channels/feishu/permission-guide.mjs';

describe('permission-guide', () => {
  it('builds an open-platform auth URL from appId', () => {
    const guide = buildPermissionGuidePayload({
      appId: 'cli_a94c882a82f91bb3',
      domain: 'feishu',
    });
    assert.equal(
      guide.authUrl,
      'https://open.feishu.cn/app/cli_a94c882a82f91bb3/auth',
    );
    assert.ok(guide.batchImportJson.includes('im:message.group_msg'));
    assert.ok(guide.batchImportJson.includes('cardkit:card:write'));
    assert.ok(guide.batchImportJson.includes('"scopes"'));
    assert.ok(guide.batchImportJson.includes('"tenant"'));
    assert.deepEqual(guide.events, ['im.message.receive_v1']);
    assert.deepEqual(guide.cardCallbacks, ['card.action.trigger']);
    assert.ok(Array.isArray(guide.tenantScopes));
    assert.ok(guide.tenantScopes.includes('im:message.group_msg'));
    assert.ok(
      guide.steps.some((step) => step.includes('im.message.receive_v1') && step.includes('card.action.trigger')),
    );
  });

  it('uses larksuite host for lark domain', () => {
    const guide = buildPermissionGuidePayload({
      appId: 'cli_demo',
      domain: 'lark',
    });
    assert.equal(guide.authUrl, 'https://open.larksuite.com/app/cli_demo/auth');
  });

  it('exports Feishu console scopes object for batch import', () => {
    const parsed = JSON.parse(buildPermissionBatchImportJson());
    assert.deepEqual(Object.keys(parsed), ['scopes']);
    assert.deepEqual(Object.keys(parsed.scopes).sort(), ['tenant', 'user']);
    assert.deepEqual(parsed.scopes.tenant, [...REQUIRED_TENANT_SCOPES]);
    assert.deepEqual(parsed.scopes.user, []);
  });
});

