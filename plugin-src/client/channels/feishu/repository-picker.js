import * as React from 'react';
import {createPortal} from 'react-dom';
import {h} from '../../i18n.js';

import {repositoryKey as keyOf} from '../../../../src/channels/shared/repository-key.mjs';
import {useRepositoryPages} from './repository-pages.js';
export {keyOf};
const filter=(s,q)=>s.toLowerCase().includes(q.trim().toLowerCase());
function useAnchor(anchor,panel,close){
  const [box,position]=React.useState({});
  React.useLayoutEffect(()=>{
    const trigger=anchor.current;
    if(!trigger || !globalThis.document)return;
    const place=()=>{
      const r=trigger.getBoundingClientRect(), width=Math.min(Math.max(r.width,320),610,innerWidth-24);
      const below=innerHeight-r.bottom-14,above=r.top-14,up=below<310 && above>below;
      position({width,left:Math.min(Math.max(12,r.left),innerWidth-width-12),
        ...(up?{bottom:innerHeight-r.top+5}:{top:r.bottom+5}),height:Math.min(340,Math.max(150,up?above:below))});
    };
    place();
    panel.current?.querySelector('input[type=search]')?.focus({preventScroll:true});
    const outside=e=>{if(!panel.current?.contains(e.target) && !trigger.contains(e.target))close();};
    document.addEventListener('pointerdown',outside,true);
    document.addEventListener('focusin',outside,true);
    window.addEventListener('resize',place);window.addEventListener('scroll',place,true);
    return ()=>{document.removeEventListener('pointerdown',outside,true);document.removeEventListener('focusin',outside,true);
      window.removeEventListener('resize',place);window.removeEventListener('scroll',place,true);};
  },[anchor,panel,close]);
  return box;
}
function Search({label,value,change}){
  return h('label',{className:'rp-search'},h('span',{'aria-hidden':true},'⌕'),
    h('input',{type:'search','aria-label':label,placeholder:label,value,onChange:e=>change(e.target.value)}));
}
export function RepositoryPicker({model,anchor,close,onSave,loadBranches,loadPage,saving,error,id}){
  const panel=React.useRef(null),box=useAnchor(anchor,panel,close);
  const [draft,setDraft]=React.useState(()=>new Map(model.choices.map(r=>[keyOf(r),r])));
  const [focus,setFocus]=React.useState(keyOf(model.choices[0]??model.rows[0]??{}));
  const [query,search]=React.useState(''),[branchQuery,searchBranch]=React.useState('');
  const [result,display]=React.useState(null),[attempt,retry]=React.useReducer(x=>x+1,0);
  const cache=React.useRef(new Map());
  const pages=useRepositoryPages(model,query,loadPage),list=pages.rows;
  const active=list.find(r=>keyOf(r)===focus)??list[0],key=active&&keyOf(active);
  React.useEffect(()=>{
    searchBranch('');if(!key)return;
    if(cache.current.has(key)){display(cache.current.get(key));return;}
    const ctrl=new AbortController();
    display({key,loading:true});
    Promise.resolve().then(()=>loadBranches(key,ctrl.signal)).then(out=>{
      if(ctrl.signal.aborted)return;
      const next={key,...out};cache.current.set(key,next);display(next);
    }).catch(()=>{if(!ctrl.signal.aborted)display({key,failed:true});});
    return ()=>ctrl.abort();
  },[key,loadBranches,attempt]);
  const set=(row,branch)=>{
    setDraft(prev=>{const next=new Map(prev);if(branch)next.set(keyOf(row),{...row,branch});else next.delete(keyOf(row));return next;});
  };
  const scoped=result?.key===key?result:null;
  const branches=[...new Set([draft.get(key)?.branch,active?.branch,...(scoped?.branches??[])].filter(Boolean))];
  const closeToAnchor=()=>{close();anchor.current?.focus();};
  const contents=h('div',{ref:panel,id,role:'dialog','aria-label':'选择仓库与分支',className:'rp-pop',style:box,
    onKeyDown:e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeToAnchor();}}},
    h('div',{className:'rp-columns'},
      h('div',{className:'rp-pane'},h('b',null,'仓库'),h(Search,{label:'搜索仓库',value:query,change:search}),
        h('div',{className:'rp-list'},...list.map(r=>{
          const k=keyOf(r),selected=draft.get(k),preferred=r.branch||model.choices.find(c=>keyOf(c)===k)?.branch;
          return h('div',{key:k,className:'rp-row'+(k===key?' rp-active':'')},
            h('input',{type:'checkbox','aria-label':r.repository,checked:!!selected,disabled:saving || (!selected && !preferred),
              onChange:()=>{setFocus(k);set(r,selected?null:preferred);}}),
            h('button',{type:'button',title:r.host+'/'+r.repository,onClick:()=>setFocus(k),'aria-label':'查看 '+r.repository+' 的分支'},
              h('span',null,r.repository),h('i',{'aria-hidden':true},'›')));}),
          !list.length&&h('small',null,pages.loading?'正在查找仓库…':query&&pages.canNext?'已加载的仓库没有匹配项，可继续查找。':query?'没有匹配的仓库':'没有可选仓库')),
        pages.error&&h('small',{role:'status'},pages.error),
        (pages.canNext||pages.page>0)&&h('nav',{className:'rp-pages','aria-label':'仓库分页'},
          h('button',{type:'button',disabled:!pages.page||pages.loading,onClick:pages.previous,'aria-label':'上一页'},'‹'),
          h('span',null,'第 '+(pages.page+1)+' 页'),
          h('button',{type:'button',disabled:!pages.canNext||pages.loading,onClick:pages.forward,'aria-label':'下一页'},pages.loading?'…':query&&!list.length?'继续查找':'›'))),
      h('div',{className:'rp-pane'},h('b',null,'分支'),h(Search,{label:'搜索分支',value:branchQuery,change:searchBranch}),
        h('div',{className:'rp-list'},...branches.filter(b=>filter(b,branchQuery)).map(b=>
          h('label',{key:b,className:'rp-branch'},h('input',{type:'radio',name:id+'-branch',checked:draft.get(key)?.branch===b,
            disabled:saving,onChange:()=>set(active,b)}),h('span',null,b),b===active.branch&&h('em',null,'默认'))),
          scoped?.loading&&h('small',null,'正在读取分支…'),
          scoped?.failed&&h('button',{type:'button',onClick:retry},'重试读取分支'),
          scoped?.limited&&h('small',null,'仅显示前 500 个分支'),
          !scoped?.loading&&!scoped?.failed&&!branches.some(b=>filter(b,branchQuery))&&h('small',null,'没有匹配的分支')))),
    error&&h('small',{className:'rp-error',role:'alert'},error),
    h('div',{className:'rp-footer'},h('span',null,'已选 '+draft.size+' 个仓库'),
      h('button',{type:'button',disabled:saving||(!draft.size && !model.storedCount),onClick:()=>setDraft(new Map())},'清空'),
      h('button',{type:'button',className:'rp-apply',disabled:saving,onClick:async()=>{
        if(await onSave([...draft.values()]))closeToAnchor();
      }},saving?'保存中…':'确定')));
  return globalThis.document?.body?createPortal(contents,document.body):contents;
}
