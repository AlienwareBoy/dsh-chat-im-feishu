import { open, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';

const part = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
const slug = s => typeof s === 'string' && s.split('/').length >= 2 &&
  s.split('/').length <= 8 && s.split('/').every(p => part.test(p));
async function smallJson(parent, name) {
  const fd = await open(join(parent,name),constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await fd.stat();
    if (!st.isFile() || st.size > 65536) throw Error();
    const buf = Buffer.alloc(65537);
    const {bytesRead} = await fd.read(buf,0,buf.length,0);
    if (bytesRead !== st.size) throw Error();
    return JSON.parse(buf.subarray(0,bytesRead).toString('utf8'));
  } finally { await fd.close(); }
}

export async function workspaceAgent(workspace) {
  const dir=join(await realpath(workspace),'.dsh');
  if(await realpath(dir)!==dir)throw Error('invalid workspace');
  const identity=await smallJson(dir,'binding.json');
  if(identity?.schema!=='dsh-agent-binding/1' || typeof identity.agent!=='string' || !part.test(identity.agent))throw Error('invalid binding');
  return {dir,agent:identity.agent};
}

// Registration is discovery only. Never consume credentials, URLs or paths from this manifest.
export async function repositoryRegistry(workspace) {
  if (!workspace) return {state:'unregistered',projects:[]};
  try {
    const identity=await workspaceAgent(workspace),dir=identity.dir;
    let doc;
    try { doc=await smallJson(dir,'projects.json'); } catch(e) {
      if (e.code==='ENOENT') return {state:'unregistered',agent:identity.agent,projects:[]};
      throw e;
    }
    if (doc?.schema !== 'dsh-agent-projects/1' || doc.agent !== identity.agent ||
        !Array.isArray(doc.projects) || doc.projects.length > 128 || !doc.projects.every(slug)) throw Error();
    return {state:'registered',agent:doc.agent,projects:[...new Set(doc.projects)].sort()};
  } catch(e) { return {state:e.code === 'ENOENT' ? 'unregistered' : 'invalid',projects:[]}; }
}
