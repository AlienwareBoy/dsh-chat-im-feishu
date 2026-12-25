import React from 'react';
import {act,create} from 'react-test-renderer';
import assert from 'node:assert/strict';
import test from 'node:test';
import {RepositorySummary} from '../plugin-src/client/channels/feishu/repositories.js';
import {RepositoryField} from '../plugin-src/client/channels/feishu/repositories.js';
import {createFeishuRpcHandler} from '../plugin-src/host/channels/feishu/rpc.mjs';
import {FEISHU_ENDPOINTS as API} from '../plugin-src/client/channels/feishu/api.js';

const rows=['org/one','org/two'].map(repository=>({provider:'Gitee',host:'gitee.com',accountId:'1',repository,branch:'main'}));
const model={rows,choices:[],storedCount:0,revision:null,snapshot:'snap',providers:[{provider:'Gitee',account:'unit-user',status:'ok'}]};
test('search, toggle two repositories, choose branch, cancel, reopen and clear through the Desktop RPC',async t=>{
  const controller={status(){},startRegistration(){},cancelRegistration(){},disconnect(){}};
  let view,state=model,calls=0;
  const handler=createFeishuRpcHandler(controller,{repositorySettings:async(id,op)=>{
    assert.equal(id,'bot_1');calls++;
    if(!op)return state;
    if(op.key)return {branches:['main','release'],limited:false};
    state={...state,choices:op.choices.map(({key,branch})=>({...rows.find(r=>r.repository===JSON.parse(key)[3]),branch})),
      revision:'r',storedCount:op.choices.length};return state;
  }});
  const invoke=async(ep,p,signal)=>{const r=await handler(ep,p,signal);assert.ok(r.ok,JSON.stringify(r));return r.value;};
  const el=active=>React.createElement(RepositorySummary,{active,invoke,botId:'bot_1'});
  t.after(async()=>{await act(()=>view?.unmount());});
  await act(async()=>{view=create(el(false));});assert.equal(calls,0);
  await act(async()=>view.update(el(true)));
  const trigger=()=>view.root.findByProps({'aria-haspopup':'dialog'}),btn=text=>view.root.findAllByType('button').find(x=>x.children.includes(text));
  const click=async b=>act(async()=>b.props.onClick());
  const toggle=async r=>act(async()=>view.root.findByProps({type:'checkbox','aria-label':r}).props.onChange());
  await click(trigger());
  const q=view.root.findByProps({type:'search','aria-label':'搜索仓库'});
  await act(async()=>q.props.onChange({target:{value:'two'}}));assert.equal(view.root.findAllByProps({type:'checkbox'}).length,1);
  await act(async()=>q.props.onChange({target:{value:''}}));await toggle('org/one');await toggle('org/two');
  const branch=view.root.findAllByType('label').find(x=>x.findAllByType('span').some(s=>s.children.includes('release')));
  await act(async()=>branch.findByType('input').props.onChange());await click(btn('确定'));
  assert.deepEqual(state.choices.map(r=>[r.repository,r.branch]),[['org/one','main'],['org/two','release']]);
  await click(trigger());await toggle('org/one');
  await act(async()=>view.root.findByProps({role:'dialog'}).props.onKeyDown({key:'Escape',preventDefault(){},stopPropagation(){}}));
  assert.equal(state.choices.length,2);
  await click(trigger());await click(btn('清空'));await click(btn('确定'));assert.deepEqual(state.choices,[]);
  for(const p of [{botId:'bot_1'},{botId:'bot_1',choices:[],snapshot:'snap',revision:null,role:'control'}])
    assert.equal((await handler(API.repositorySet,p)).error.code,'bad-request');
});
test('retry does not replace the field or start a second request; failure and empty are distinct',async t=>{
  let calls=0,end,view;
  const el=()=>React.createElement(RepositorySummary,{active:true,botId:'bot_1',invoke:async()=>{
    if(++calls===1)return model;return new Promise(resolve=>end=resolve);}});
  t.after(async()=>{await act(()=>view?.unmount());});
  await act(async()=>{view=create(el());});
  const trigger=view.root.findByProps({'aria-haspopup':'dialog'}),retry=view.root.findByProps({'aria-label':'重新检测账号'});
  await act(async()=>{retry.props.onClick();retry.props.onClick();view.update(el());});
  assert.equal(calls,2);assert.equal(view.root.findByProps({'aria-haspopup':'dialog'}),trigger);
  await act(async()=>end({...model,rows:[],providers:[{provider:'Gitee',status:'forbidden'}]}));
  assert.match(JSON.stringify(view.toJSON()),/平台拒绝访问/);
  await act(async()=>{retry.props.onClick();});await act(async()=>end({...model,rows:[]}));
  assert.match(JSON.stringify(view.toJSON()),/该账号下没有可选仓库/);
  assert.doesNotMatch(JSON.stringify(view.toJSON()),/未登记|账号可见/);
});

test('only one field opens; saved off-page rows and branches are checked first and remain checked across pages',async t=>{
  const ten=Array.from({length:10},(_,i)=>({...rows[0],repository:'a/repo'+i}));
  const selected=rows.map(r=>({...r,branch:'release'}));
  const source={...model,rows:ten,choices:selected,nextPage:2,storedCount:2};
  let view,calls=0,finish;
  const field=k=>React.createElement(RepositoryField,{key:k,model:source,loadBranches:()=>new Promise(r=>finish=r),
    loadPage:async n=>{calls++;assert.equal(n,2);return {rows:[{...rows[0],repository:'z/last'}],nextPage:null};}});
  await act(async()=>{view=create(React.createElement('main',null,field('a'),field('b')));});
  t.after(async()=>{await act(()=>view.unmount());});
  const triggers=view.root.findAllByProps({'aria-haspopup':'dialog'});
  for(const trig of triggers)await act(async()=>trig.props.onClick());
  assert.equal(view.root.findAllByProps({role:'dialog'}).length,1);assert.equal(triggers[0].props['aria-expanded'],false);
  const checks=()=>view.root.findAllByProps({type:'checkbox'});
  const checked=()=>checks().filter(x=>x.props.checked).map(x=>x.props['aria-label']);
  assert.equal(checks().length,10);assert.deepEqual(checked(),rows.map(r=>r.repository));
  assert.equal(view.root.findByProps({type:'radio'}).props.checked,true);
  await act(async()=>finish({branches:['main','release']}));
  await act(async()=>view.root.findByProps({'aria-label':'下一页'}).props.onClick());
  assert.equal(calls,1);assert.ok(checks().some(x=>x.props['aria-label']==='z/last'));
  await act(async()=>view.root.findByProps({'aria-label':'上一页'}).props.onClick());
  assert.deepEqual(checked(),rows.map(r=>r.repository));assert.equal(calls,1);
});
