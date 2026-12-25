import {open,realpath} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join} from 'node:path';
import {workspaceAgent} from './repo-registry.mjs';
import {fail} from '../../../cli/catalog.mjs';

export async function workspaceIdentity(id,lookup) {
  const who=await lookup(id);
  if(!who?.workspace || !who.appId)fail('REPO_WORKSPACE_UNBOUND');
  const workspace=await realpath(who.workspace);
  if(workspace!==who.workspace)fail('REPO_WORKSPACE_UNBOUND');
  try{
    const {agent}=await workspaceAgent(workspace);
    return {id,app:who.appId,workspace,agent};
  }catch{fail('REPO_WORKSPACE_UNBOUND');}
}

// Optional operator pin lives with profile settings, never inside the agent repository.
export async function primaryAccount(dir,who) {
  if(who.agent!=='control')return false;
  let file;
  try{
    file=await open(join(dir,'repository-account.json'),constants.O_NOFOLLOW|constants.O_RDONLY|constants.O_NONBLOCK);
    const st=await file.stat();
    if(!st.isFile() || st.uid!==process.getuid() || (st.mode&0o022) || st.size>8192)fail('REPO_ACCOUNT_CONFIG_INVALID');
    const pin=JSON.parse(await file.readFile('utf8'));
    return pin.botId===who.id && pin.appId===who.app && pin.workspace===who.workspace;
  }catch(e){if(e.code==='ENOENT')return false;throw e;}finally{await file?.close();}
}
