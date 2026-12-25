import { connect } from 'node:net';
import { repositorySelection } from './repo-selection.mjs';
import { makeRepositoryAdmin } from './repo-admin.mjs';
import { lstat,realpath } from 'node:fs/promises';
import { dirname,isAbsolute } from 'node:path';
import { repositoryRegistry } from './repo-registry.mjs';
import { fail } from '../../../cli/catalog.mjs';

async function trustedSocket(path, uid) {
  if (!isAbsolute(path ?? '') || !Number.isSafeInteger(uid) || uid <= 0 ||
      uid === process.getuid() || await realpath(path) !== path) fail('REPO_ISOLATION_REQUIRED');
  const socket = await lstat(path);
  if (!socket.isSocket() || socket.uid !== uid || socket.mode & 0o007) fail('REPO_ISOLATION_REQUIRED');
  for (let p=dirname(path);;p=dirname(p)) {
    const st = await lstat(p);
    if (!st.isDirectory() || ![0,uid].includes(st.uid) || st.mode & 0o022) fail('REPO_ISOLATION_REQUIRED');
    if (p === dirname(p)) break;
  }
}
export async function requestReader(config, body, signal) {
  await trustedSocket(config.socket,config.workerUid);
  return new Promise((resolve,reject) => {
    const s = connect({path:config.socket,signal});
    const chunks=[]; let size=0;
    s.setTimeout(26000,()=>s.destroy(Error('timeout')));
    s.on('connect',()=>s.write(JSON.stringify(body)+'\n'));
    s.on('error',()=>reject(Object.assign(Error(),{code:'REPO_READER_UNAVAILABLE'})));
    s.on('data',b=>{ if ((size+=b.length)>512*1024) s.destroy(Error('limit')); else chunks.push(b); });
    s.on('end',()=>{
      try {
        const v=JSON.parse(Buffer.concat(chunks));
        if (!v.ok) fail(/^REPO_[A-Z_]{1,48}$/.test(v.error)?v.error:'REPO_READER_UNAVAILABLE');
        resolve(v.data);
      } catch(e) { reject(e); }
    });
    s.on('close',()=>reject(Object.assign(Error(),{code:'REPO_READER_UNAVAILABLE'})));
  });
}
export function repositoryService(policy, credentials, lookup, request=requestReader, store, verifyAccount) {
  const deny=()=>fail('REPO_ACCESS_DENIED');
  const binding=async (id,grant) => {
    const bound=await lookup?.(id);
    if (!grant || !bound || !grant.appId || bound.appId!==grant.appId ||
        !/^DSH_REPO_READER_[A-Z0-9_]+$/.test(grant.credentialRef ?? '')) deny();
    const registry=await repositoryRegistry(bound.workspace);
    if (!registry.agent || registry.agent!==grant.agent || registry.state==='invalid') deny();
    return {registry, workspace:bound.workspace, app:grant.appId, agent:grant.agent, id};
  };
  const grantFor=id=>policy?.bots && Object.hasOwn(policy.bots,id) ? policy.bots[id] : null;
  async function reader(grant,who,actor,name,args,extra,signal) {
    const token=(await credentials.resolve(grant.credentialRef))?.value;
    if (!token) fail('REPO_CREDENTIAL_MISSING');
    return request(policy,{bot:who.id,agent:who.agent,app:who.app,actor,token,name,args,...extra},signal);
  }
  const verifyTurn=(item,grant,signal) => {
    const actor=item.route.info.actorId;
    if (!item.valid() || signal.aborted || item.route.allowCommands!==true ||
        item.route.repositoryIdentity?.direct!==true || !grant?.appId || grant.appId!==item.route.repositoryIdentity.appId ||
        !Array.isArray(grant.actors) || !/^ou_[a-zA-Z0-9_-]+$/.test(actor ?? '') || !grant.actors.includes(actor)) deny();
    return actor;
  };
  const own = async (id,name,args,item,signal) => {
    const grant=grantFor(id);
    const actor=item ? verifyTurn(item,grant,signal) : null;
    const first=await binding(id,grant);
    const {read,save}=repositorySelection(store(),first);
    const before=read();
    const recheck=async (slug) => {
      if (item) verifyTurn(item,grant,signal);
      if (signal.aborted) deny();
      const now=await binding(id,grant);
      if (now.workspace!==first.workspace || (slug && !now.registry.projects.includes(slug))) deny();
      if (item) verifyTurn(item,grant,signal);
      return now;
    };
    if (name==='repo-clear') {
      await recheck(); save([],before.revision); return {selected:null,choices:[],hasSelection:false};
    }
    if (name==='repo-list') {
      let out;
      try { out=await reader(grant,first,actor,item ? name : 'settings-list',{}, {projects:first.registry.projects},signal); }
      catch(e) {
        if(item) throw e;
        await recheck();
        return {repositories:[],selected:null,hasSelection:!!read().choices.length,reason:/^REPO_[A-Z_]+$/.test(e.code)?e.code:'REPO_READER_UNAVAILABLE'};
      }
      const now=await recheck();
      const repositories=out.repositories.filter(r=>now.registry.projects.includes(r.repository))
        .map(({repository,branch})=>({repository,branch}));
      const current=read().choices;
      const choices=current.filter(c=>repositories.some(r=>r.repository===c.repository))
        .map(({repository,branch})=>({repository,branch}));
      return {repositories,choices,selected:choices.length===1?choices[0].repository:null,
        hasSelection:!!current.length,unchecked:Number(out.unchecked)||0};
    }
    if(!args.repository && before.choices.length>1)fail('REPO_SPECIFY_REPOSITORY');
    const slug=args.repository ?? before.choices[0]?.repository;
    if (!slug) fail('REPO_NOT_SELECTED');
    if (!first.registry.projects.includes(slug)) deny();
    if (name==='repo-select') {
      const checked=await reader(grant,first,actor,item?'repo-probe':'settings-probe',{repository:slug},{},signal);
      if (checked.repository!==slug) deny();
      await recheck(slug);
      const choices=before.choices.some(c=>c.repository===slug)?before.choices:
        [...before.choices,{repository:slug,branch:checked.branch}];
      if(choices.length>128)fail('REPO_SELECTION_LIMIT');
      save(choices,before.revision);return {selected:slug,hasSelection:true};
    }
    if (!['repo-read','repo-sync','repo-search'].includes(name)) deny();
    const matches=before.choices.filter(c=>c.repository===slug);
    if(!matches.length)fail('REPO_NOT_SELECTED');
    if(matches.length!==1)fail('REPO_AMBIGUOUS_SOURCE');
    const selected=matches[0];
    if(selected.host && !await verifyAccount?.(first,selected,signal))deny();
    await recheck(slug);
    const out=await reader(grant,first,actor,name,{...args,repository:slug},
      selected.host?{choice:{branch:selected.branch,host:selected.host}}:{},signal);
    if(selected.host && (out.branch!==selected.branch || out.host!==selected.host))deny();
    await recheck(slug);
    if (before.revision!==read().revision) fail('REPO_SELECTION_CHANGED');
    return out;
  };
  const admin=makeRepositoryAdmin({policy,binding,grantFor,reader,verifyTurn});
  const turn=(name,args,item,signal)=>name.startsWith('repo-admin-') ? admin(name,args,item,signal) :
    own(item.route.info.botId,name,args,item,signal);
  turn.canAdmin=item=>Boolean(policy?.supervisor && policy.supervisor.botId===item.route.info.botId &&
    policy.supervisor.agent==='control' && item.route.repositoryIdentity?.appId===policy.supervisor.appId &&
    Array.isArray(policy.supervisor.actors) && policy.supervisor.actors.includes(item.route.info.actorId));
  // Only the authenticated Desktop management channel can call this narrow surface.
  turn.settings=(id,value,signal)=>own(id,value===undefined?'repo-list':value===null?'repo-clear':'repo-select',
    value?{repository:value}:{},null,signal ?? AbortSignal.timeout(26000));
  return turn;
}
