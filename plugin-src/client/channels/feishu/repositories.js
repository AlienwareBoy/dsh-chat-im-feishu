import * as React from 'react';
import {h} from '../../i18n.js';
import {FEISHU_ENDPOINTS as API} from './api.js';
import {RepositoryPicker,keyOf} from './repository-picker.js';
import {useRepositoryPopup} from './repository-popup.js';

const errors={REPO_SELECTION_CHANGED:'选择已变更或过期，请重新检测后再选。',REPO_WORKSPACE_UNBOUND:'未找到当前机器人的 Harness 工作区。',
  REPO_ACCESS_DENIED:'仓库或分支已不可选，请重新检测。',REPO_ACCOUNT_CONFIG_INVALID:'工作区账号配置无效。'};
const states={credential_invalid:'凭据不可用',unauthorized:'凭据已过期',forbidden:'平台拒绝访问',
  rate_limited:'请求受限，稍后再试',unavailable:'连接失败'};
export function RepositoryField({model,busy,error,onSave,onRetry,loadBranches,loadPage,active=true}){
  const {open,toggle,close}=useRepositoryPopup(active),anchor=React.useRef(null),id=React.useId();
  const providers=model?.providers??[],ok=providers.filter(p=>p.account);
  const choices=model?.choices??[],missing=(model?.storedCount??0)-choices.length;
  const header=ok.map(p=>p.provider+' · '+p.account).join(' / ');
  const failure=providers.filter(p=>p.status!=='ok').map(p=>p.provider+'：'+(states[p.status]??'检测失败')).join('；');
  const status=error || failure || (busy==='check'?'正在刷新仓库…':!model?'':!providers.length?'此工作区未配置 Gitee 或 GitLab 账号。':
    missing?'有 '+missing+' 个原选择不在当前账号清单中。':!model.rows.length?'该账号下没有可选仓库。':providers.some(p=>p.limited)?'仅显示每个账号的前 500 个仓库。':'');
  const label=choices.length>1?'已选 '+choices.length+' 个仓库':choices.length?choices[0].repository+' · '+choices[0].branch:'选择代码仓库';
  return h('section',{className:'dim-feishuGroupControl bxf-repositoryField','aria-label':'代码仓库'},
    h('div',{className:'dim-feishuGroupControlHeader rp-head'},h('h3',null,'代码仓库'),header&&h('small',null,header),
      onRetry&&h('button',{type:'button',onClick:onRetry,disabled:!!busy,'aria-label':'重新检测账号'},'↻')),
    h('button',{type:'button',ref:anchor,className:'dim-feishuGroupSelect rp-trigger','aria-haspopup':'dialog','aria-expanded':open,
      'aria-controls':open?id:undefined,disabled:!model||busy==='load'||(!model.rows.length&&!model.storedCount),
      onClick:toggle},h('span',null,label),h('i',{'aria-hidden':true},'⌄')),
    status&&h('small',{role:'status'},status),
    open&&model&&h(RepositoryPicker,{key:model.snapshot,id,model,anchor,close,onSave,loadBranches,loadPage,saving:busy==='save',error}));
}
export function RepositorySummary({botId,active,invoke}){
  const [model,setModel]=React.useState(null),[busy,setBusy]=React.useState(null),[error,setError]=React.useState('');
  const task=React.useRef(null),rpc=React.useRef(invoke);rpc.current=invoke;
  const ready=typeof invoke==='function';
  const run=React.useCallback(async(op,refresh=false)=>{
    if(task.current||!rpc.current)return false;
    const ctrl=new AbortController();task.current=ctrl;setBusy(op?'save':refresh?'check':'load');setError('');
    try{
      const out=await rpc.current(op?API.repositorySet:API.repositoryOptions,{botId,...op,...(refresh?{refresh:true}:{})},ctrl.signal);
      if(task.current!==ctrl)return false;
      setModel(m=>op?{...m,...out}:out);return true;
    }catch(e){if(task.current===ctrl)setError(errors[e.code]??'仓库设置暂时不可用，请重新检测。');return false;}
    finally{if(task.current===ctrl){task.current=null;setBusy(null);}}
  },[botId]);
  React.useEffect(()=>{
    if(active&&ready)void run();
    return ()=>{task.current?.abort();task.current=null;};
  },[active,ready,run]);
  const snapshot=model?.snapshot;
  const loadBranches=React.useCallback((key,signal)=>rpc.current(API.repositoryBranches,{botId,key,snapshot},signal),[botId,snapshot]);
  const loadPage=React.useCallback((page,signal)=>rpc.current(API.repositoryPage,{botId,page,snapshot},signal),[botId,snapshot]);
  return h(RepositoryField,{model,busy,error,active,onRetry:()=>run(null,true),loadBranches,loadPage,
    onSave:rows=>run({choices:rows.map(r=>({key:keyOf(r),branch:r.branch})),snapshot,revision:model.revision})});
}
