import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build} from 'esbuild';
import {desktopRepositorySettings} from '../plugin-src/host/bot-cli/repo-detection.mjs';
import {primaryAccount} from '../plugin-src/host/bot-cli/repo-account.mjs';
import {repositoryKey} from '../plugin-src/host/bot-cli/repo-selection.mjs';
import {DatabaseSync} from 'node:sqlite';
import {openStore} from '../plugin-src/host/bot-cli/store.mjs';
import {repositorySelection} from '../plugin-src/host/bot-cli/repo-selection.mjs';
import {workspaceIdentity} from '../plugin-src/host/bot-cli/repo-account.mjs';

const [workspace,id,appId,profileDir]=process.argv.slice(2);
if(!profileDir)throw Error('需要 workspace、botId、appId、当前 profile 的 feishu-im-cli 目录');
const temp=await mkdtemp(join(tmpdir(),'repo-preview-'));
try{
  const settings=desktopRepositorySettings({lookup:()=>({workspace,appId}),dir:temp,
    primary:(_,who)=>primaryAccount(profileDir,who)});
  const who=await workspaceIdentity(id,()=>({workspace,appId}));
  const original=new DatabaseSync(join(profileDir,'cli.sqlite'),{readOnly:true});
  try{
    const source=repositorySelection({get:key=>{
      const r=original.prepare('SELECT value FROM records WHERE id=?').get(key);
      return r?{value:JSON.parse(r.value)}:null;
    }},who).read();
    const local=openStore(temp);
    try{repositorySelection(local,who).save(source.choices,null);}finally{local.close();}
  }finally{original.close();}
  const model=await settings(id);
  if(!model.rows.length)throw Error('当前账号清单不可用');
  const branches={};
  const page2=model.nextPage?await settings(id,{page:model.nextPage,snapshot:model.snapshot}):{rows:[]};
  const available=new Map([...model.rows,...page2.rows,...model.choices].map(r=>[repositoryKey(r),r]));
  for(const [key,row] of available)branches[key]={branches:[row.branch].filter(Boolean)};
  for(const row of (model.choices.length?model.choices:model.rows).slice(0,2)){
    const key=repositoryKey(row);
    branches[key]=await settings(id,{key,snapshot:model.snapshot});
  }

  const client=await build({stdin:{resolveDir:process.cwd(),contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {RepositoryField} from './plugin-src/client/channels/feishu/repositories.js';
    import {installImStyles} from './plugin-src/client/styles.js';
    installImStyles();
    const {model,page2,branches}=JSON.parse(document.getElementById('data').textContent);
    const load=async key=>branches[key];
    function Preview(){
      const [choices,set]=React.useState(model.choices);
      return React.createElement(RepositoryField,{model:{...model,choices,storedCount:choices.length},
        loadPage:async()=>({rows:page2.rows,nextPage:null}),loadBranches:load,onSave:async rows=>{set(rows);return true;}});
    }
    createRoot(document.getElementById('field')).render(React.createElement(Preview));
    `},bundle:true,write:false,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
  const data=JSON.stringify({model,page2,branches}).replaceAll('<','\\u003c');
  const script=client.outputFiles[0].text.replace(/<\/script/gi,'<\\/script');
  const out=new URL('../docs/预览/本机-仓库权限.html',import.meta.url);
  const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>代码仓库 · 本机预览</title><style>'+
    'body{margin:8vh auto;padding:0 20px;max-width:660px;font:14px/1.55 system-ui;color:CanvasText;background:Canvas;color-scheme:light dark}h1{font-size:22px}p{color:#838795}section{border:1px solid #969ca355;border-radius:12px;padding:16px}</style><h1>机器人设置</h1><p>本机账号快照，展示前两页和已有选择；其他仓库仅预览默认分支。试选不会修改机器人设置。</p><div id="field" class="dim-panel"></div><script type="application/json" id="data">'+data+'</script><script>'+script+'</script></html>';
  await writeFile(out,html,{mode:0o600});console.log(out.pathname,model.rows.length,page2.rows.length,'rows; preselected:',model.choices.length);
}finally{await rm(temp,{recursive:true,force:true});}
