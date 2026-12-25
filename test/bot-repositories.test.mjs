import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,mkdir,rm,writeFile,symlink,realpath } from 'node:fs/promises';
import { openStore } from '../plugin-src/host/bot-cli/store.mjs';
import { primaryAccount } from '../plugin-src/host/bot-cli/repo-account.mjs';
import { repositoryKey } from '../plugin-src/host/bot-cli/repo-selection.mjs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { repositoryService,requestReader } from '../plugin-src/host/bot-cli/repositories.mjs';
import { repositoryRegistry } from '../plugin-src/host/bot-cli/repo-registry.mjs';
import { desktopRepositorySettings } from '../plugin-src/host/bot-cli/repo-detection.mjs';
import { validate } from '../cli/catalog.mjs';
async function fixture(t) {
  const workspace=await realpath(await mkdtemp(join(tmpdir(),'repo-')));t.after(()=>rm(workspace,{recursive:true,force:true}));
  const dir=join(workspace,'.dsh');await mkdir(dir);
  await writeFile(join(dir,'binding.json'),JSON.stringify({schema:'dsh-agent-binding/1',agent:'agent-a'}));
  const registry=projects=>writeFile(join(dir,'projects.json'),JSON.stringify({schema:'dsh-agent-projects/1',agent:'agent-a',projects}));
  await registry(['group/one']);
  const item={valid:()=>true,route:{allowCommands:true,info:{botId:'bot_1',actorId:'ou_current'},repositoryIdentity:{direct:true,appId:'cli_1'}}};
  const cfg={bots:{bot_1:{actors:['ou_current'],agent:'agent-a',appId:'cli_1',credentialRef:'DSH_REPO_READER_ONE'}}};
  const signal=new AbortController().signal;
  const db=new Map(); const store=()=>({get:k=>db.get(k),set:(k,_o,_t,value)=>db.set(k,{value})});
  const run=(request,lookup=()=>({appId:'cli_1',workspace}))=>repositoryService(cfg,{resolve:async ref=>({value:ref})},lookup,request,store);
  return {workspace,dir,registry,item,run,signal,cfg};
}
test('registered projects and reader grants intersect and identities cannot be supplied by the bot',async t=>{
  const f=await fixture(t);
  const run=f.run(async(_,body)=>{assert.equal(body.actor,'ou_current');return {repositories:[{repository:'group/one'},{repository:'group/other'}]};});
  assert.deepEqual(await run('repo-list',{},f.item,f.signal),{repositories:[{repository:'group/one',branch:undefined}],choices:[],selected:null,hasSelection:false,unchecked:0});
  assert.throws(()=>validate('repo-read',{bot:'other',repository:'group/one',path:'a'}));
  await assert.rejects(run('repo-read',{repository:'group/other',path:'a'},f.item,f.signal),{code:'REPO_ACCESS_DENIED'});
});
test('unknown bot, actor, group, workspace identity and revoked in-flight registration fail closed',async t=>{
  const f=await fixture(t), args={repository:'group/one',path:'readme'};
  const run=f.run(async()=>{throw Error('unexpected network')});
  for(const [obj,key,value] of [[f.item.route.info,'botId','other'],[f.item.route.info,'actorId','ou_other'],[f.item.route.repositoryIdentity,'direct',false],[f.item.route,'allowCommands',false],[f.item.route.repositoryIdentity,'appId','other'],[f.cfg.bots.bot_1,'agent','other']]){
    const orig=obj[key];obj[key]=value;await assert.rejects(run('repo-read',args,f.item,f.signal),{code:'REPO_ACCESS_DENIED'});obj[key]=orig;
  }
  await f.run(async()=>({repository:'group/one'}))('repo-select',args,f.item,f.signal);
  await assert.rejects(f.run(async()=>{await f.registry([]);return {text:'private'}})('repo-read',args,f.item,f.signal),{code:'REPO_ACCESS_DENIED'});
});
test('selection is optional, shared by Desktop and CLI, and clearing fences an in-flight read',async t=>{
  const f=await fixture(t);let entered,finish;
  const pending=new Promise(r=>entered=r), release=new Promise(r=>finish=r);
  const run=f.run(async(_,b)=>{
    if(b.name.endsWith('-probe'))return {repository:b.args.repository};
    if(b.name.endsWith('-list'))return {repositories:[{repository:'group/one',branch:'main'}]};
    entered();await release;return {text:'private'};
  });
  await assert.rejects(run('repo-read',{path:'x'},f.item,f.signal),{code:'REPO_NOT_SELECTED'});
  assert.equal((await run.settings('bot_1','group/one',f.signal)).selected,'group/one');
  assert.equal((await run('repo-list',{},f.item,f.signal)).selected,'group/one');
  const p=run('repo-read',{path:'x'},f.item,f.signal);await pending;
  await run('repo-clear',{},f.item,f.signal);finish();
  await assert.rejects(p,{code:'REPO_SELECTION_CHANGED'});
  assert.equal((await run.settings('bot_1',undefined,f.signal)).selected,null);
});

test('only the pinned supervisor in its own verified DM may inspect other registrations',async t=>{
  const f=await fixture(t);
  const home=await mkdtemp(join(tmpdir(),'repo-control-'));t.after(()=>rm(home,{recursive:true,force:true}));
  await mkdir(join(home,'.dsh'));
  await writeFile(join(home,'.dsh/binding.json'),JSON.stringify({schema:'dsh-agent-binding/1',agent:'control'}));
  f.cfg.supervisor={botId:'ctl',appId:'cli_ctl',agent:'control',actors:['ou_admin'],credentialRef:'DSH_REPO_READER_CONTROL'};
  const admin={valid:()=>true,route:{allowCommands:true,info:{botId:'ctl',actorId:'ou_admin'},repositoryIdentity:{appId:'cli_ctl',direct:true}}};
  const run=f.run(async(_,body)=>{
    assert.equal(body.token,'DSH_REPO_READER_CONTROL');assert.equal(body.bot,'ctl');
    if(body.name==='repo-admin-list')return {bots:[{bot:'bot_1',agent:'agent-a',app:'cli_1',repositories:[{repository:'group/one',branch:'main'},{repository:'other/secret'}]}]};
    assert.equal(body.targetApp,'cli_1');return {text:'visible'};
  },id=>id==='ctl'?{appId:'cli_ctl',workspace:home}:{appId:'cli_1',workspace:f.workspace});
  assert.equal((await run('repo-admin-list',{},admin,f.signal)).bots[0].repositories.length,1);
  const args={target:'bot_1',repository:'group/one',path:'x'};
  assert.equal((await run('repo-admin-read',args,admin,f.signal)).text,'visible');
  for(const x of [f.item,{...admin,route:{...admin.route,info:{botId:'ctl',actorId:'ou_other'}}},
    {...admin,route:{...admin.route,repositoryIdentity:{appId:'cli_ctl',direct:false}}}])
    await assert.rejects(run('repo-admin-read',args,x,f.signal),{code:'REPO_ACCESS_DENIED'});
  assert.throws(()=>validate('repo-select',{target:'bot_1',repository:'group/one'}));
  assert.throws(()=>validate('repo-admin-select',args));
});

test('invalid, missing and symbolic registrations cannot turn into access; same-uid cache is rejected',async t=>{
  const f=await fixture(t);await rm(join(f.dir,'projects.json'));assert.equal((await repositoryRegistry(f.workspace)).state,'unregistered');
  await symlink(join(f.dir,'binding.json'),join(f.dir,'projects.json'));assert.equal((await repositoryRegistry(f.workspace)).state,'invalid');
  await assert.rejects(requestReader({socket:'/any',workerUid:process.getuid()},{},f.signal),{code:'REPO_ISOLATION_REQUIRED'});
});

test('Desktop persists two branches without a reader, isolates bots and fences stale revisions and account changes',async t=>{
  const f=await fixture(t);let accountId='1',who={appId:'cli_1',workspace:f.workspace};
  const detect=async(w,_origin,_signal,op)=>{
    assert.equal(w,f.workspace);
    return [{provider:'Gitee',host:'gitee.com',status:'ok',account:'alice',accountId,
      ...(op.repository?{branches:['main','release']}:{repositories:['group/one','other/two'].map(repository=>({repository,branch:'main'}))})}];
  };
  const settings=desktopRepositorySettings({lookup:()=>who,dir:f.dir,detect});
  const get=(id='bot_1')=>settings(id,undefined,f.signal),call=op=>settings('bot_1',op,f.signal);
  const first=await get();const keys=first.rows.map(repositoryKey);
  const opts={revision:first.revision,snapshot:first.snapshot,choices:keys.map((key,i)=>({key,branch:i?'main':'release'}))};
  await assert.rejects(call(opts),{code:'REPO_ACCESS_DENIED'});
  await call({key:keys[0],snapshot:first.snapshot});
  const saved=await call(opts);assert.equal(saved.choices.length,2);
  await assert.rejects(call(opts),{code:'REPO_SELECTION_CHANGED'});
  assert.equal((await get('bot_other')).choices.length,0);
  const same=await get();assert.deepEqual(same.choices.map(r=>r.branch),['release','main']);
  const db=openStore(f.dir);t.after(()=>db.close());
  const run=repositoryService(f.cfg,{resolve:async()=>({value:'unit'})},()=>who,async(_,body)=>{
    assert.deepEqual(body.choice,{host:'gitee.com',branch:'release'});
    return {...body.choice,text:'branch content'};
  },()=>db,async()=>true);
  await assert.rejects(run('repo-read',{path:'README.md'},f.item,f.signal),{code:'REPO_SPECIFY_REPOSITORY'});
  assert.equal((await run('repo-read',{repository:'group/one',path:'README.md'},f.item,f.signal)).text,'branch content');
  await assert.rejects(run('repo-read',{repository:'other/two',path:'README.md'},f.item,f.signal),{code:'REPO_ACCESS_DENIED'});
  accountId='2';await assert.rejects(call({...opts,revision:same.revision,snapshot:same.snapshot}),{code:'REPO_ACCESS_DENIED'});
  const changed=await get();assert.deepEqual(changed.choices,[]);assert.equal(changed.storedCount,2);
  await call({snapshot:changed.snapshot,revision:changed.revision,choices:[]});assert.equal((await get()).storedCount,0);
  const racing=desktopRepositorySettings({dir:f.dir,lookup:()=>who,detect:async()=>{who={...who,appId:'other'};return [];}});
  // A cached open must not call detect; force the remote path to exercise a rebind in flight.
  await assert.rejects(racing('bot_1',{refresh:true},f.signal),{code:'REPO_SELECTION_CHANGED'});
});
test('primary platform account requires exact Desktop bot, app and workspace pin',async t=>{
  const f=await fixture(t),who={id:'ctl',app:'cli_control',workspace:f.workspace,agent:'control'};
  await writeFile(join(f.dir,'repository-account.json'),JSON.stringify({botId:who.id,appId:who.app,workspace:who.workspace}),{mode:0o600});
  assert.equal(await primaryAccount(f.dir,who),true);
  for(const alternate of [{id:'other'},{agent:'other'},{app:'other'},{workspace:'/tmp/other'}])
    assert.equal(await primaryAccount(f.dir,{...who,...alternate}),false);
});

test('catalog reuses a bounded page across expansion and host restart; refresh, expiry and credential rotation invalidate it',async t=>{
  const f=await fixture(t),calls=[];let clock=1;
  const provider={provider:'Gitee',host:'gitee.com',accountId:'1',account:'alice',status:'ok'};
  const opts={dir:f.dir,lookup:()=>({appId:'app',workspace:f.workspace}),now:()=>clock,detect:async(_w,_o,_s,op)=>{
    calls.push(op.page);
    return [{...provider,hasMore:op.page===1,repositories:Array.from({length:op.page===1?10:2},
      (_,i)=>({repository:'a/r'+((op.page-1)*10+i),branch:'main'}))}];
  }};
  let read=desktopRepositorySettings(opts);
  const first=await read('b');assert.equal(first.rows.length,10);assert.equal(first.nextPage,2);
  assert.deepEqual(calls,[1]);assert.equal((await read('b')).snapshot,first.snapshot);
  read=desktopRepositorySettings(opts);assert.equal((await read('b')).snapshot,first.snapshot);
  assert.deepEqual(calls,[1]);const p={snapshot:first.snapshot,page:2};
  const second=await read('b',p);assert.equal(second.rows.length,2);assert.equal(second.nextPage,null);
  await read('b',p);assert.deepEqual(calls,[1,2]);
  assert.notEqual((await read('b',{refresh:true})).snapshot,first.snapshot);
  clock+=31*60000;await read('b');
  await mkdir(join(f.workspace,'.secrets'));await writeFile(join(f.workspace,'.secrets','gitee-sub.token'),'fixture');
  await read('b');assert.deepEqual(calls,[1,2,1,1,1]);
  await assert.rejects(read('b',p),{code:'REPO_SELECTION_CHANGED'});
});
