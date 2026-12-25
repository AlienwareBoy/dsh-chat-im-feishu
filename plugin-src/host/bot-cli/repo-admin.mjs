import { fail } from '../../../cli/catalog.mjs';
export function makeRepositoryAdmin({policy,binding,grantFor,reader,verifyTurn}) {
  return async function admin(name,args,item,signal) {
    const control=policy?.supervisor;
    const id=item.route.info.botId;
    if (!['repo-admin-list','repo-admin-read','repo-admin-search'].includes(name) ||
        !control || control.botId!==id || control.agent!=='control') fail('REPO_ACCESS_DENIED');
    const verify=async()=>{
      verifyTurn(item,control,signal);
      const who=await binding(id,control);
      verifyTurn(item,control,signal);
      return who;
    };
    const who=await verify(), actor=item.route.info.actorId;
    const target=async bot=>{
      const grant=grantFor(bot);
      return binding(bot,grant);
    };
    if (name==='repo-admin-list') {
      const out=await reader(control,who,actor,name,{}, {},signal);
      const rows=[];
      for (const row of out.bots) {
        if (args.target && args.target!==row.bot) continue;
        if (!grantFor(row.bot)) continue;
        let scoped;
        try { scoped=await target(row.bot); } catch { continue; }
        if (row.app!==scoped.app || row.agent!==scoped.agent) continue;
        rows.push({bot:row.bot,agent:row.agent,repositories:row.repositories.filter(r=>scoped.registry.projects.includes(r.repository))
          .map(({repository,branch})=>({repository,branch}))});
      }
      await verify();
      return {bots:rows};
    }
    const other=await target(args.target);
    if (!other.registry.projects.includes(args.repository)) fail('REPO_ACCESS_DENIED');
    const result=await reader(control,who,actor,name,args,{targetApp:other.app,targetAgent:other.agent},signal);
    const current=await target(args.target);
    if (current.workspace!==other.workspace || !current.registry.projects.includes(args.repository)) fail('REPO_ACCESS_DENIED');
    await verify();
    return {...result,target:other.id,agent:other.agent};
  };
}
