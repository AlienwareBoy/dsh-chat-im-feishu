import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { stableCallback } from '../plugin-src/host/view-callback.mjs';
import { workspaceMemory } from '../plugin-src/host/bot-cli/workspace-memory.mjs';
import { installView } from '../plugin-src/host/session-view.mjs';
import { sideLink, webText, cardLinks } from '../src/channels/feishu/web-links.mjs';
import { FeishuResultStore, saveFeishuResult } from '../src/channels/feishu/result-store.mjs';
import { alienBuddyCard } from '../src/channels/feishu/alien-buddy.mjs';
import {renderDocument} from '../browser/pages.mjs';

const record = {id:'round',chatId:'oc_a',key:'k',sessionId:'session-a',createdAt:'2026-12-24T05:00:00Z',question:'一个问题',answer:'**具体回答**',summary:'可复用结论',messages:[{messageId:'om_result'}]};
test('only navigable web targets are wrapped; mobile detail remains in the original chat',()=>{
  const link=sideLink('https://example.org/a?tab=1#x');
  assert.equal(new URL(link).searchParams.get('url'),'https://example.org/a?tab=1#x');
  assert.equal(sideLink(link),link);
  const md='[原文](https://example.org/a?tab=1#x) 和 '+String.fromCharCode(96)+'https://example.org'+String.fromCharCode(96);
  assert.equal(webText(md,'feishu',true),md.replace('](https://example.org/a?tab=1#x)',']('+link+')'));
  assert.deepEqual(cardLinks({type:'callback',value:{url:'https://example.org'}}),{type:'callback',value:{url:'https://example.org'}});
  const action=alienBuddyCard({...record,detailUrl:'http://127.0.0.1:3080/view'}).body.elements.at(-1).columns.at(-1).elements[0].behaviors[0];
  assert.equal(new URL(action.pc_url).searchParams.get('url'),'http://127.0.0.1:3080/view');
  assert.equal(new URL(action.default_url).searchParams.get('openChatId'),'oc_a');
});
test('workspace memory is readable from a new session, deduplicated after restart and isolated by bot',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'alien-memory-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const roots={a:join(dir,'a'),b:join(dir,'b')};for(const p of Object.values(roots))await mkdir(join(p,'memory'),{recursive:true});
  const adapter=()=>workspaceMemory('a',{workspaceFor:b=>roots[b]},()=>[{id:'a'},{id:'b'}]);
  const save=()=>saveFeishuResult({...record,saved:{id:'card:old-sqlite'}},adapter(),{actor:'ou_a'});
  const [a,b]=await Promise.all([save(),save()]);assert.equal(a.saved.id,b.saved.id);
  assert.match(a.saved.id,/^memory\/2026-12.md#/);const disk=await readFile(join(roots.a,'memory/2026-12.md'),'utf8');
  assert.equal(disk.split('可复用结论').length,2);assert.match(disk,/om_result/);
  await assert.rejects(readFile(join(roots.b,'memory/2026-12.md')),{code:'ENOENT'});
  roots.b=roots.a;await assert.rejects(save(),{code:'result-save-unconfigured'});
});
test('Feishu OAuth resumes the original round and reuses only the verified browser identity',async()=>{
  const store=new FeishuResultStore();const actor='ou_me';
  for(const [id,who] of [['first',actor],['second',actor],['other','ou_other']])
    await store.put({...record,id,recipient:{id:who},answer:id==='other'?'PRIVATE OTHER':record.answer});
  const routes=new Map(),origin='http://127.0.0.1:3080';let bound=record.sessionId;
  const authCalls=[];
  const view=installView({inject(_,fn){return fn({webServer:{getOrigin:()=>origin,register(x){routes.set(x.path,x.handler);return()=>{};}}});}},
    async bot=>bot==='a'&&{store,state:{sessionFor:()=>bound},name:'测试机器人',appId:'cli_test',secret:async()=>'fixture'},
    async(url,init)=>{authCalls.push(url);if(url.endsWith('/token')){assert.equal(JSON.parse(init.body).code,'fixture-code');return Response.json({access_token:'fixture-token',expires_in:600});}
      assert.equal(init.headers.Authorization,'Bearer fixture-token');return Response.json({code:0,data:{open_id:actor}});});
  const target=view.url('a','second');
  async function request(raw,cookie='',host='127.0.0.1:3080'){const u=new URL(raw);
    const req={method:'GET',url:u.pathname+u.search,headers:{host,cookie},socket:{remoteAddress:'127.0.0.1'}};
    const out={writeHead(status,headers){this.status=status;this.headers=headers;},end(html){this.html=html;}};
    await routes.get(u.pathname)(req,out);return out;}
  const first=await request(target);assert.equal(first.status,303);
  const authorize=new URL(first.headers.Location);assert.equal(authorize.origin,'https://accounts.feishu.cn');
  const callback=new URL(authorize.searchParams.get('redirect_uri'));callback.searchParams.set('state',authorize.searchParams.get('state'));callback.searchParams.set('code','fixture-code');
  const flow=first.headers['Set-Cookie'][0].split(';')[0];
  assert.equal((await request(callback.href)).status,403);
  const back=await request(callback.href,flow);assert.equal(back.headers.Location,target);
  assert.equal((await request(callback.href,flow)).status,403);
  const identity=back.headers['Set-Cookie'][0].split(';')[0];const answer=await request(back.headers.Location,identity);
  assert.match(answer.html,/<section id="current">/);assert.match(answer.html,/<strong>具体回答<\/strong>/);
  const docPage=renderDocument({title:'docs/test.md',body:'文档正文'},'feishu',new URL(target+'&doc=1'));
  for(const html of [answer.html,docPage]){
    const escaped=html.match(/class="ab-action" href="([^"]+)">产品首页/)?.[1];
    assert.ok(escaped,'both readers expose a visible home action');
    const home=new URL(escaped.replaceAll('&amp;','&'),origin);
    assert.equal(home.pathname,'/alien-buddy');assert.equal(home.searchParams.get('bot'),'a');
    assert.equal(home.searchParams.get('round'),'second');
    const landing=await request(home.href);assert.equal(landing.status,200);
    assert.ok(landing.html.includes('/alien-buddy/conversation?bot=a&amp;round=second#current'));
  }
  assert.doesNotMatch(answer.html,/PRIVATE OTHER|配对码/);
  assert.equal((await request(view.url('a','other'),identity)).status,403);
  assert.equal((await request(target,identity,'remote.example')).status,403);
  bound=null;assert.equal((await request(target,identity)).status,404);assert.equal(authCalls.length,2);view.close();
});

test('stable loopback redirect is one-time and only returns to the originating host',async t=>{
  const relay=stableCallback({port:0});t.after(()=>relay.close());
  const callback=await relay.reserve('test-state','http://127.0.0.1:39876');
  await relay.bindView(()=>'http://127.0.0.1:39876');
  const home=await fetch(relay.origin+'/alien-buddy',{redirect:'manual'});
  assert.equal(home.status,200);
  assert.match(await home.text(),/Alien Buddy/);
  const redirected=await fetch(relay.origin+'/alien-buddy/conversation?doc=2',{redirect:'manual'});
  assert.equal(redirected.headers.get('Location'),'http://127.0.0.1:39876/alien-buddy/conversation?doc=2#current');
  const url=new URL(callback);url.search=new URLSearchParams({state:'test-state',code:'sample',next:'https://example.com'}).toString();
  const response=await fetch(url,{redirect:'manual'});
  assert.equal(response.status,303);assert.equal(response.headers.get('Location'),'http://127.0.0.1:39876/alien-buddy/conversation/oauth/callback?state=test-state&code=sample');
  assert.equal((await fetch(url,{redirect:'manual'})).status,400);
});
