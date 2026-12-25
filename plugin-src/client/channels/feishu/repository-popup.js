import * as React from 'react';
const slot=Symbol.for('@alien/feishu/repository-popup');
// Separate React roots in a Desktop window still share the same open picker.
function manager(){
  const target=globalThis.document??globalThis;
  return target[slot]??=(function(){
    let current=null;
    const listeners=new Set();
    const change=id=>{if(current===id)return;current=id;for(const notify of listeners)notify();};
    return {get:()=>current,listen:fn=>{listeners.add(fn);return ()=>listeners.delete(fn);},
      toggle:id=>change(current===id?null:id),close:id=>{if(current===id)change(null);}};
  })();
}
export function useRepositoryPopup(active){
  const token=React.useRef(Symbol()),m=manager();
  const owner=React.useSyncExternalStore(m.listen,m.get,()=>null);
  const close=React.useCallback(()=>m.close(token.current),[m]);
  React.useEffect(()=>{if(!active)close();return close;},[active,close]);
  return {open:active&&owner===token.current,toggle:()=>m.toggle(token.current),close};
}
