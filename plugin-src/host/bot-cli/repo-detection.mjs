import {execFile} from 'node:child_process';
import {createRequire} from 'node:module';
import {dirname,join} from 'node:path';
import {promisify} from 'node:util';
import {platformRows,firstPage,catalogChoices,credentialStamp} from './repo-catalog.mjs';
import {workspaceIdentity,primaryAccount} from './repo-account.mjs';
import {repositorySelection,repositoryKey} from './repo-selection.mjs';
import {openStore} from './store.mjs';
import {fail} from '../../../cli/catalog.mjs';

const exec=promisify(execFile);
export async function detectPlatform(workspace, gitlabOrigin, signal, options={}) {
  const pkg=createRequire(import.meta.url).resolve('@alien/dsh-im-feishu/package.json');
  const args=['-I',join(dirname(pkg),'repo-reader/check-access.py'),'--workspace',workspace];
  if(gitlabOrigin)args.push('--gitlab-origin',gitlabOrigin);
  if(options.primary)args.push('--primary-gitee');
  if(options.page)args.push('--page',String(options.page));
  if(options.identityOnly)args.push('--identity-only');
  if(options.provider)args.push('--provider',options.provider);
  if(options.repository)args.push('--repository',options.repository,'--account-id',options.accountId);
  const {stdout}=await exec('/usr/bin/python3',args,{signal,timeout:19000,maxBuffer:2*1024*1024,
    env:{PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8'}});
  return JSON.parse(stdout).providers;
}
export {platformRows};
export function desktopRepositorySettings({lookup,dir,gitlabOrigin,detect=detectPlatform,db=()=>openStore(dir),primary=primaryAccount,now=Date.now}){
  const cache=new Map(),pending=new Map();
  return async(id,op,signal)=>{
    const who=await workspaceIdentity(id,lookup),identity=JSON.stringify(who);
    const main=await primary(dir,who),stamp=await credentialStamp(who,main,gitlabOrigin);
    const check=async()=>{
      if(signal?.aborted || JSON.stringify(await workspaceIdentity(id,lookup))!==identity ||
        await credentialStamp(who,await primary(dir,who),gitlabOrigin)!==stamp)fail('REPO_SELECTION_CHANGED');
    };
    const store=fn=>{const conn=db();try{return fn(conn);}finally{conn.close?.();}};
    const state=()=>store(conn=>repositorySelection(conn,who).read());
    const scan=(opts,s=signal)=>detect(who.workspace,gitlabOrigin,s,{...opts,primary:main});
    const diskKey='repo-catalog-v2:'+identity;
    const valid=c=>c&&c.identity===identity&&c.stamp===stamp&&c.until>now();
    let snap=cache.get(id);
    if(!op || op.refresh){
      if(!valid(snap)||op?.refresh){
        const saved=!op?.refresh&&store(conn=>conn.get(diskKey)?.value);
        if(valid(saved))snap={...saved,branches:new Map()};
        else{
          const k=JSON.stringify([identity,stamp]);
          if(!pending.has(k)){
            const job=scan({page:1},AbortSignal.timeout(20000)).then(out=>{
              const cat=firstPage(out,identity,stamp,now());
              return {...cat,branches:new Map()};
            }).finally(()=>pending.delete(k));pending.set(k,job);
          }
          snap=await pending.get(k);
          await check();
          const {branches,...persist}=snap;
          store(conn=>conn.set(diskKey,id,'repo-catalog',persist));
        }
        cache.set(id,snap);
      }
      await check();
      const stored=state(),choices=catalogChoices(snap,stored);
      return {providers:snap.providers,rows:snap.pages[0],choices,revision:stored.revision,storedCount:stored.choices.length,
        nextPage:snap.pages.length>1||snap.next.length?2:null,snapshot:snap.token};
    }
    const guard=()=>{if(!valid(snap)||cache.get(id)!==snap||snap.token!==op.snapshot)fail('REPO_SELECTION_CHANGED');};
    guard();
    if(op.page){
      const i=op.page-1;
      if(i>snap.pages.length || i<1)fail('REPO_SELECTION_CHANGED');
      if(!snap.pages[i]){
        if(!snap.next.length) return {rows:[],nextPage:null};
        if(!snap.loading){
          const sources=[...snap.next];
          snap.loading=Promise.all(sources.map(provider=>scan({page:op.page,provider},AbortSignal.timeout(20000))))
            .then(results=>{
              const out=results.flat();
              if(out.length!==sources.length || out.some(p=>p.status!=='ok'||!snap.providers.some(a=>a.provider===p.provider&&a.host===p.host&&a.accountId===p.accountId)))
                fail('REPO_PAGE_UNAVAILABLE');
              guard();snap.pages.push(platformRows(out));snap.next=out.filter(p=>p.hasMore).map(p=>p.provider);
            }).finally(()=>{delete snap.loading;});
        }
        await snap.loading;
      }
      await check();guard();
      return {rows:snap.pages[i],nextPage:snap.pages.length>op.page||snap.next.length?op.page+1:null};
    }
    const previous=state(),prior=catalogChoices(snap,previous),rows=[...snap.pages.flat(),...prior];
    if(op.key){
      const row=rows.find(r=>repositoryKey(r)===op.key);
      if(!row)fail('REPO_ACCESS_DENIED');
      if(!snap.branches.has(op.key)){
        const [out]=await scan(row);await check();guard();
        if(out?.status!=='ok'||out.accountId!==row.accountId||out.host!==row.host||!Array.isArray(out.branches))fail('REPO_BRANCH_UNAVAILABLE');
        snap.branches.set(op.key,{branches:out.branches,limited:!!out.limited});
      }
      return snap.branches.get(op.key);
    }
    if(previous.revision!==op.revision)fail('REPO_SELECTION_CHANGED');
    const keys=new Set();
    const choices=op.choices.map(({key,branch})=>{
      const row=rows.find(r=>repositoryKey(r)===key);
      if(!row||keys.has(key)||!branch||!(branch===row.branch||prior.some(c=>repositoryKey(c)===key&&c.branch===branch)||
        snap.branches.get(key)?.branches.includes(branch)))fail('REPO_ACCESS_DENIED');
      keys.add(key);return {...row,branch};
    });
    if(choices.length){
      // Verify current account on explicit save, without re-enumerating the catalog.
      const accounts=await scan({identityOnly:true});
      if(choices.some(c=>!accounts.some(a=>a.status==='ok'&&a.host===c.host&&a.provider===c.provider&&a.accountId===c.accountId))){
        snap.until=0;store(conn=>conn.remove(diskKey,id));fail('REPO_ACCESS_DENIED');
      }
    }
    await check();guard();
    const result=store(conn=>repositorySelection(conn,who).save(choices,op.revision));
    return {...result,storedCount:choices.length};
  };
}
