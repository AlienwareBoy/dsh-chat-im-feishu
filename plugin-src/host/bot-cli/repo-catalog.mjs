import {lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

export const CATALOG_TTL=30*60_000;
export async function credentialStamp(who,primary,origin){
  const host=new URL(origin||'https://gitlab.com').hostname;
  const paths=[primary?'gitee.token':'gitee-sub.token',host==='gitlab.com'?'gitlab.com.token':'gitlab.'+host+'.token'];
  const stats=await Promise.all(['.',...paths].map(async file=>{
    try{const s=await lstat(join(who.workspace,'.secrets',file),{bigint:true});
      return [s.ino,s.ctimeNs,s.mode,s.size].map(String);}
    catch(e){return [e.code];}
  }));
  return JSON.stringify([primary,host,...stats]);
}
export const platformRows=providers=>providers.filter(p=>p.status==='ok'&&p.accountId).flatMap(
  ({provider,host,accountId,repositories})=>repositories.map(({repository,branch})=>({provider,host,accountId,repository,branch})));
export function firstPage(providers,identity,stamp,now){
  const healthy=providers.every(p=>['ok','not_configured'].includes(p.status));
  return {identity,stamp,until:now+(healthy?CATALOG_TTL:30_000),providers:providers.filter(p=>p.status!=='not_configured')
    .map(({provider,host,account,accountId,status})=>({provider,host,account,accountId,status})),
    pages:[platformRows(providers)],next:providers.filter(p=>p.hasMore&&p.status==='ok').map(p=>p.provider),token:randomUUID()};
}
export function catalogChoices(catalog,state){
  const rows=catalog.pages.flat();
  return state.choices.flatMap(c=>{
    if(c.host)return catalog.providers.some(p=>p.status==='ok'&&p.host===c.host&&p.accountId===c.accountId&&p.provider===c.provider)?[c]:[];
    const matches=rows.filter(r=>r.repository===c.repository);
    return matches.length===1?[{...matches[0],branch:c.branch||matches[0].branch}]:[];
  });
}
