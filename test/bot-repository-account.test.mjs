import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,realpath,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {accountRepositories} from '../plugin-src/host/bot-cli/repo-platform.mjs';
import {validate} from '../cli/catalog.mjs';

test('owner DM selects with its platform account without a reader; denies changes in bot/app/actor, selection, or platform',async t=>{
  const workspace=await realpath(await mkdtemp(join(tmpdir(),'account-repo-')));
  t.after(()=>rm(workspace,{force:true,recursive:true}));
  await mkdir(join(workspace,'.dsh'));
  await writeFile(join(workspace,'.dsh/binding.json'),JSON.stringify({schema:'dsh-agent-binding/1',agent:'writer'}));
  const data=new Map(),jobs=[],signal=AbortSignal.timeout(8000);
  const run=accountRepositories({dir:workspace,lookup:id=>id==='bot-a'?{workspace,appId:'app',ownerOpenIds:['ou_alice']}:null,
    store:()=>({get:k=>data.get(k),set:(k,o,t,value)=>data.set(k,{value})}),
    detect:async()=>[{provider:'GitLab',host:'gitlab.com',accountId:'42',status:'ok'}],
    execute:async job=>{jobs.push(job);if(job.name==='repo-mr-merge')throw Object.assign(Error(),{code:'REPO_FORBIDDEN'});
      return {result:{default_branch:'main'}};}});
  const item={valid:()=>true,route:{allowCommands:true,info:{actorId:'ou_alice',botId:'bot-a'},repositoryIdentity:{direct:true,appId:'app'}}};
  const act=(name,args={})=>run(name,args,item,signal);
  await act('repo-select',{repository:'team/a',provider:'GitLab'});
  await act('repo-file-create',{path:'a',content:'',message:'init'});
  assert.equal(jobs.at(-1).workspace,workspace);assert.equal(jobs.at(-1).accountId,'42');assert.equal(jobs.at(-1).args.branch,'main');
  for(const [obj,key,value] of [[item.route.info,'actorId','ou_else'],[item.route.info,'botId','bot-b'],
    [item.route.repositoryIdentity,'direct',false],[item.route.repositoryIdentity,'appId','app-b'],[item.route,'allowCommands',false]]){
    const old=obj[key];obj[key]=value;await assert.rejects(act('repo-get'),{code:'REPO_ACCESS_DENIED'});obj[key]=old;
  }
  await assert.rejects(act('repo-get',{repository:'team/b'}),{code:'REPO_NOT_SELECTED'});
  assert.equal(jobs.length,2);
  await assert.rejects(act('repo-mr-merge',{number:'1'}),{code:'REPO_FORBIDDEN'});assert.equal(jobs.length,3);
  assert.throws(()=>validate('repo-file-create',{target:'bot-b',path:'a',content:'x',message:'x'}),{code:'INVALID_ARGUMENT'});
  await act('repo-select',{repository:'team/b',provider:'GitLab'});
  await assert.rejects(act('repo-get'),{code:'REPO_SPECIFY_REPOSITORY'});
  await act('repo-clear');await assert.rejects(act('repo-read',{path:'a'}),{code:'REPO_NOT_SELECTED'});
});
