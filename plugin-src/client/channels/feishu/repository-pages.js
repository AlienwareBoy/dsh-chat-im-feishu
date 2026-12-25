import * as React from 'react';
import {repositoryKey} from '../../../../src/channels/shared/repository-key.mjs';
const SIZE=10;
export function useRepositoryPages(model,query,loadPage){
  const [index,setIndex]=React.useState(0),[rows,setRows]=React.useState(model.rows),[next,advance]=React.useState(model.nextPage);
  const [loading,busy]=React.useState(false),[error,setError]=React.useState(''),request=React.useRef(null);
  const searched=React.useRef('');
  const ordered=React.useMemo(()=>{
    const verified=new Map(rows.map(r=>[repositoryKey(r),r])),all=new Map();
    for(const c of model.choices)all.set(repositoryKey(c),verified.get(repositoryKey(c))??{...c,branch:null});
    for(const [key,r] of verified)if(!all.has(key))all.set(key,r);
    return [...all.values()];
  },[rows,model.choices]);
  const matches=ordered.filter(r=>r.repository.toLowerCase().includes(query.trim().toLowerCase()));
  const localNext=(index+1)*SIZE<matches.length;
  const fetchNext=React.useCallback(async()=>{
    if(!next||!loadPage||request.current)return false;
    const ctrl=new AbortController();request.current=ctrl;busy(true);setError('');
    try{
      const out=await loadPage(next,ctrl.signal);
      if(ctrl.signal.aborted)return false;
      setRows(old=>[...old,...out.rows]);advance(out.nextPage);return true;
    }catch{if(!ctrl.signal.aborted)setError('这一页未能加载，请重试。');return false;}
    finally{if(!ctrl.signal.aborted){request.current=null;busy(false);}}
  },[loadPage,next]);
  React.useEffect(()=>()=>{request.current?.abort();request.current=null;},[]);
  React.useEffect(()=>{setIndex(0);setError('');},[query]);
  // Search beyond downloaded pages only when the user has entered a term.
  React.useEffect(()=>{
    if(!query.trim()){searched.current='';return;}
    if(searched.current===query||!next||loading||error||matches.length>=(index+1)*SIZE)return;
    const timer=setTimeout(()=>{searched.current=query;void fetchNext();},300);return ()=>clearTimeout(timer);
  },[query,next,loading,error,matches.length,index,fetchNext]);
  const page=Math.min(index,Math.max(0,Math.ceil(matches.length/SIZE)-1));
  return {rows:matches.slice(page*SIZE,(page+1)*SIZE),page,loading,error,canNext:localNext||!!next,
    previous:()=>setIndex(Math.max(0,page-1)),forward:async()=>{
      if(next&&matches.length<(page+2)*SIZE){if(await fetchNext())setIndex(page+1);}
      else if(localNext)setIndex(page+1);
    }};
}
