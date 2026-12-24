import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir,readFile } from 'node:fs/promises';
import { createState } from '../../../src/channels/feishu/bridge/state.mjs';

const dir=new URL('../../../src/channels/feishu/bridge/',import.meta.url);
test('Bridge modules stay within 500 lines and their exported functions remain directly navigable',async()=>{
  const map=await readFile(new URL('README.md',dir),'utf8');
  const files=['../bridge.mjs',...(await readdir(dir,{recursive:true})).filter(f=>f.endsWith('.mjs'))];
  for (const file of files) {
    const lines=(await readFile(new URL(file,dir),'utf8')).trimEnd().split('\n');
    assert.ok(lines.length<=500,file+': '+lines.length);
    lines.forEach((line,i)=>{
      const name=line.match(/^export (?:async )?function (\w+)/)?.[1];
      if(name)assert.ok(map.includes('['+name+']('+file+'#L'+(i+1)+')'),file+': '+name);
    });
  }
});
test('separate bot instances never share pending cards, turn queues or interaction caches',()=>{
  const owner={},a=createState(owner),b=createState({});
  assert.equal(a.owner,owner);
  for(const [key,value] of Object.entries(a))if(value instanceof Map||value instanceof Set)assert.notEqual(value,b[key],key);
});
