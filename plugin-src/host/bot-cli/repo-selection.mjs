import {randomUUID} from 'node:crypto';
import {fail} from '../../../cli/catalog.mjs';

// Both Desktop and private CLI turns transact on the same profile record.
export function repositorySelection(store, who) {
  const key='repo-selection:'+JSON.stringify([who.id,who.app,who.agent,who.workspace]);
  const read=()=>{
    const saved=store.get(key)?.value;
    return {choices:saved?.choices ?? (saved?.selected?[{repository:saved.selected}]:[]),
      revision:saved?.revision ?? null};
  };
  const save=(choices,revision)=>{
    const value={choices,revision:randomUUID()};
    if(store.replaceRevision){
      if(!store.replaceRevision(key,who.id,'repo-selection',value,revision))fail('REPO_SELECTION_CHANGED');
    }else{
      if(read().revision!==revision)fail('REPO_SELECTION_CHANGED');
      store.set(key,who.id,'repo-selection',value);
    }
    return value;
  };
  return {read,save};
}
export {repositoryKey} from '../../../src/channels/shared/repository-key.mjs';
