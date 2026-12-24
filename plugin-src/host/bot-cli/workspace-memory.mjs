import { constants } from 'node:fs';
import { realpath, open } from 'node:fs/promises';
import { join } from 'node:path';
import lockfile from 'proper-lockfile';

export function workspaceMemory(botId, workspaces, listBots) {
  return async ({idempotencyKey, conclusion, source, signal}) => {
    const missing = () => Object.assign(new Error('机器人未配置独立记忆目录'), {code:'result-save-unconfigured'});
    if (!/^[a-f0-9]{64}$/.test(idempotencyKey) || !conclusion?.trim()) throw Error('无有效结论');
    const root=await realpath(workspaces.workspaceFor(botId)).catch(()=>null);
    if(!root)throw missing();
    for(const other of listBots()) if(other.id!==botId && await realpath(workspaces.workspaceFor(other.id)).catch(()=>null)===root)throw missing();
    const dir=join(root,'memory');
    if(await realpath(dir).catch(()=>null)!==dir)throw missing();
    const when=new Date(source.createdAt);if(!Number.isFinite(when.getTime()))throw Error('缺少原轮次时间');
    const date=[when.getFullYear(),String(when.getMonth()+1).padStart(2,'0'),String(when.getDate()).padStart(2,'0')].join('-');
    const name=date.slice(0,7)+'.md', lock=join(dir,'.alien-card-write.lock');
    signal?.throwIfAborted();
    const release=await lockfile.lock(dir,{lockfilePath:lock,stale:10000,retries:{retries:8,minTimeout:40,maxTimeout:250}});
    try {
      const file=await open(join(dir,name),constants.O_RDWR|constants.O_APPEND|constants.O_CREAT|constants.O_NOFOLLOW,0o600);
      try {
        const stat=await file.stat();if(!stat.isFile()||stat.nlink!==1)throw Error('不支持的记忆文件');
        const mark='<!-- alien-result:'+idempotencyKey+' -->';
        const entry='\n\n### '+date+' · 飞书沉淀\n\n结论：'+conclusion.trim()+'\n\n依据：飞书结果 '+source.resultId+'；会话 '+source.sessionId+'；消息 '+source.messageIds.join('、')+'。\n\n待办：无。\n'+mark+'\n';
        const before=await file.readFile('utf8');
        if(!before.includes(mark)){await file.writeFile(entry);await file.sync();}
        const size=Buffer.byteLength(entry), bytes=Buffer.alloc(size);
        if(!before.includes(mark)){const got=await file.read(bytes,0,size,(await file.stat()).size-size);if(got.bytesRead!==size||bytes.toString()!==entry)throw Error('记忆写后校验失败');}
        return {verified:true,id:'memory/'+name+'#'+idempotencyKey};
      }finally{await file.close();}
    }finally{await release();}
  };
}
