import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir,readFile} from 'node:fs/promises';
import {resolveSessionKey} from '../../../lib/sessions-router/index.mjs';
const root=new URL('../../../lib/sessions-router/',import.meta.url);
test('router directory enforces the script line limit, including nested policies',async()=>{
  for(const file of await readdir(root,{recursive:true})){
    if(/\.(?:[cm]?[jt]s|sh|py)$/.test(file))
      assert.ok((await readFile(new URL(file,root),'utf8')).trimEnd().split('\n').length<=500,file);
  }
});
test('direct mode isolation, early replies, native-only thread, and shared mode',()=>{
  const key=(message,options={})=>resolveSessionKey({sender:{sender_id:{open_id:'u'}},message:{chat_id:'c',chat_type:'p2p',...message}},{topicMode:true,...options});
  assert.equal(key({message_id:'A'}),key({thread_id:'T',root_id:'A',message_id:'B'}));
  assert.equal(key({thread_id:'T'}),'p2p:u:thread:T');
  assert.equal(key({thread_id:'T',message_id:'A'}),key({thread_id:'T',root_id:'A',message_id:'B'}));
  assert.equal(key({thread_id:'T',root_id:'A'},{bound:()=>true}),'p2p:u:thread:T');
  assert.equal(key({message_id:'A'},{topicMode:false}),'p2p:u');
  assert.equal(key({message_id:'A'},{bare:true}),'p2p:u');
  assert.equal(key({message_id:'A'},{control:true}),'p2p:u');
  assert.equal(key({thread_id:'T'},{lookup:()=>({chatId:'other',rootMessageId:'A'})}),'p2p:u:thread:T');
});
