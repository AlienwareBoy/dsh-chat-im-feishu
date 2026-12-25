import {execFile} from 'node:child_process';
import {createRequire} from 'node:module';
import {join,dirname} from 'node:path';
import {fail} from '../../../cli/catalog.mjs';
import {platformCommands} from '../../../cli/repo-commands.mjs';
import {detectPlatform} from './repo-detection.mjs';
import {workspaceIdentity,primaryAccount} from './repo-account.mjs';
import {repositorySelection,repositoryKey} from './repo-selection.mjs';

const readNames=new Set(['repo-get','repo-read','repo-branch-list','repo-mr-list','repo-mr-get']);
const legacyOnly=name=>name.startsWith('repo-admin-')||['repo-sync','repo-search'].includes(name);
const providerName=s=>({gitee:'Gitee',gitlab:'GitLab'})[String(s).toLowerCase()];
const denied=()=>fail('REPO_ACCESS_DENIED');

export function platformWorker(job,signal){
  const root=dirname(createRequire(import.meta.url).resolve('@alien/dsh-im-feishu/package.json'));
  return new Promise((resolve,reject)=>{
    const child=execFile('/usr/bin/python3',['-I','-B',join(root,'repo-reader/platform_worker.py')],{
      signal,timeout:22000,maxBuffer:5*1024*1024,env:{PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8'}
    },(error,stdout)=>{
      try{
        if(error)fail(readNames.has(job.name)?'REPO_PLATFORM_UNAVAILABLE':'REPO_WRITE_OUTCOME_UNKNOWN');
        const v=JSON.parse(stdout);
        if(!v.ok)fail(/^REPO_[A-Z_]+$/.test(v.error)?v.error:'REPO_PLATFORM_UNAVAILABLE');
        resolve(v.data);
      }catch(e){reject(e);}
    });
    child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(job));
  });
}

// Caller access and code-host privileges are independent. Never borrow the reader token.
export function accountRepositories({lookup,dir,store,origin='https://gitlab.com',legacy,
  grants,detect=detectPlatform,execute=platformWorker,primary=primaryAccount}){
  async function run(name,args,item,signal){
    if(legacyOnly(name)){
      if(!legacy)fail('REPO_READER_NOT_CONFIGURED');
      return legacy(name,args,item,signal);
    }
    const {info,repositoryIdentity}=item.route;
    const id=info.botId,actor=info.actorId;
    const checkTurn=()=>{if(!item.valid()||signal.aborted||item.route.allowCommands!==true||
      repositoryIdentity?.direct!==true||!/^ou_[a-zA-Z0-9_-]+$/.test(actor??''))denied();};
    const current=async()=>{
      checkTurn();
      const bound=await lookup?.(id);
      if(!bound||bound.appId!==repositoryIdentity.appId)denied();
      const who=await workspaceIdentity(id,()=>bound);
      const grant=grants?.[id];
      if(!bound.ownerOpenIds?.includes(actor)&&!(grant?.appId===who.app&&grant.agent===who.agent&&grant.actors?.includes(actor)))denied();
      return who;
    };
    const who=await current(),main=await primary(dir,who);
    const selection=repositorySelection(store(),who),state=selection.read();
    const check=async()=>{
      const next=await current();
      if(next.workspace!==who.workspace||next.agent!==who.agent||await primary(dir,next)!==main||
        selection.read().revision!==state.revision)fail('REPO_SELECTION_CHANGED');
      checkTurn();
    };
    const requested=args.provider&&providerName(args.provider);
    if(args.provider&&!['Gitee','GitLab'].includes(requested))fail('REPO_INVALID_PROVIDER');
    const scan=async opts=>{const out=await detect(who.workspace,origin,signal,{...opts,primary:main});
      await check();return out;};
    if(name==='repo-clear'){await check();selection.save([],state.revision);return {selected:null,choices:[],hasSelection:false};}
    if(name==='repo-list'){
      const page=Number(args.page||1);
      if(!Number.isSafeInteger(page)||page<1||page>10000)fail('REPO_INVALID_PAGE');
      const accounts=await scan({page,provider:requested});
      const choices=state.choices.filter(c=>accounts.some(p=>p.status==='ok'&&p.host===c.host&&p.accountId===c.accountId&&p.provider===c.provider));
      const repositories=accounts.filter(p=>p.status==='ok').flatMap(p=>(p.repositories||[]).map(r=>({...r,
        provider:p.provider,host:p.host,accountId:p.accountId})));
      return {repositories,providers:accounts,choices,page,selected:choices.length===1?choices[0].repository:null,
        hasSelection:state.choices.length>0,hasMore:accounts.some(p=>p.hasMore)};
    }
    let choice;
    if(name==='repo-create'||name==='repo-select'){
      const accounts=await scan({identityOnly:true,provider:requested});
      const ok=accounts.filter(p=>p.status==='ok'&&(!requested||p.provider===requested));
      if(ok.length!==1)fail(ok.length?'REPO_SPECIFY_PROVIDER':'REPO_ACCOUNT_UNAVAILABLE');
      const {provider,host,accountId}=ok[0];
      choice={provider,host,accountId,repository:args.repository};
    }else{
      const matches=state.choices.filter(c=>(!args.repository||c.repository===args.repository)&&(!requested||c.provider===requested));
      if(!matches.length)fail('REPO_NOT_SELECTED');
      if(matches.length!==1)fail('REPO_SPECIFY_REPOSITORY');
      choice=matches[0];
      if(!choice.accountId||!choice.provider||!choice.host)fail('REPO_RESELECT_ACCOUNT');
    }
    const invoke=(op,flags)=>execute({name:op,args:{...flags,repository:choice.repository},
      provider:choice.provider,host:choice.host,accountId:choice.accountId,origin,primary:main,workspace:who.workspace},signal);
    await check();
    if(name==='repo-select'){
      const meta=await invoke('repo-get',{}),branch=args.branch||meta.result.default_branch;
      if(!branch)fail('REPO_BRANCH_UNAVAILABLE');
      if(args.branch&&branch!==meta.result.default_branch){
        const [p]=await scan({...choice});
        if(p?.status!=='ok'||p.accountId!==choice.accountId||p.host!==choice.host||!p.branches?.includes(branch))fail('REPO_BRANCH_UNAVAILABLE');
      }
      const choices=state.choices.filter(c=>repositoryKey(c)!==repositoryKey(choice)&&!(c.repository===choice.repository&&!c.host));
      if(choices.length>=128)fail('REPO_SELECTION_LIMIT');
      await check();selection.save([...choices,{...choice,branch}],state.revision);
      return {selected:choice.repository,hasSelection:true,repository:choice.repository,provider:choice.provider,branch};
    }
    if(!Object.hasOwn(platformCommands,name)&&name!=='repo-read')fail('REPO_INVALID_OPERATION');
    const out=await invoke(name,{...args,branch:args.branch||choice.branch});
    try{await check();}catch(e){if(!readNames.has(name))fail('REPO_WRITE_OUTCOME_UNKNOWN');throw e;}
    return out;
  }
  run.settings=legacy?.settings;
  run.canAdmin=item=>legacy?.canAdmin?.(item)===true;
  run.supports=name=>!legacyOnly(name)||!!legacy;
  return run;
}
