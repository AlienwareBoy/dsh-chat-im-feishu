import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureAppConfig, REDIRECT_URI } from '../src/channels/feishu/app-config.mjs';
function client(read,patch){return {application:{v6:{application:{get:read}},v7:{applicationConfig:{patch}}}};}
test('incremental config preserves unrelated URLs; coalesces callers and verifies remote state',async()=>{
  const urls=['https://example.org/previous'];let writes=0;
  const c=client(async()=>({code:0,data:{app:{redirect_urls:urls}}}),async({path,data})=>{
    assert.equal(path.app_id,'cli_test');assert.deepEqual(data,{security:{add:{redirect_urls:[REDIRECT_URI]}}});
    writes++;urls.push(REDIRECT_URI);return {code:0};});
  const both=await Promise.all([ensureAppConfig(c,'cli_test'),ensureAppConfig(c,'cli_test')]);
  assert.deepEqual(both.map(r=>r.status),['verified','verified']);assert.equal((await ensureAppConfig(c,'cli_test')).status,'already_configured');assert.equal(writes,1);
});
test('missing read access permits additive write without claiming verification; denied writes stay explicit',async()=>{
  const read=async()=>{throw Error();};
  assert.equal((await ensureAppConfig(client(read,async()=>({code:0})),'x')).status,'accepted_unverified');
  const denied=await ensureAppConfig(client(read,async()=>{throw {response:{data:{code:99991672}}};}),'y');
  assert.equal(denied.status,'not_applied');assert.equal(denied.requiredScope,'application:application:patch');
});
