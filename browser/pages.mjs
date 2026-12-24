import {readFileSync} from 'node:fs';
// Works from browser/pages.mjs in source and lib/index.js in the packaged host.
const css=readFileSync(new URL('../browser/styles.css',import.meta.url),'utf8');
import {escape,markdown} from './markdown.mjs';
import {previewLinks} from '../src/channels/feishu/cited-docs.mjs';
import {stationCSS,stationNav} from './station.mjs';

function shell(title,body,home='/alien-buddy'){
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+escape(title)+' · Alien Buddy</title><style>'+css+stationCSS+'</style>'+stationNav(home)+'<main>'+body+'</main></html>';
}
export const page=message=>shell('会话详情','<p class="status">'+escape(message)+'</p>');
function message(role,name,text,domain){
  return '<article class="'+role+'"><h2 class="speaker">'+escape(name)+'</h2><div class="md">'+markdown(text,domain)+'</div></article>';
}
export function renderConversation(rows,focus,bot,domain,home){
  const turns=rows.map((r,i)=>'<section'+(r.id===focus?' id="current"':'')+'><div class="meta">第 '+(i+1)+' 轮'+(r.id===focus?' · 当前轮次':'')+'</div>'+
    message('user',r.recipient?.name||'用户',r.question||'（无文字问题）',domain)+
    message('answer',bot,previewLinks(r.answer||'（无文字回复）',r),domain)+'</section>');
  return shell('会话记录','<div class="intro"><span class="eyebrow">会话记录 · '+rows.length+' 轮</span><h1>'+escape(bot)+'</h1></div>'+turns.join(''),home);
}
export function renderDocument(doc,domain,url){
  const back=new URL(url);back.searchParams.delete('doc');back.hash='current';
  const ctx=new URLSearchParams();
  for(const key of ['bot','round'])if(back.searchParams.has(key))ctx.set(key,back.searchParams.get(key));
  return shell(doc.title,'<div class="intro"><span class="eyebrow">FIELD GUIDE / 仓库文档</span><h1>'+escape(doc.title.split('/').at(-1))+'</h1><a class="back" href="'+escape(back.pathname+back.search+back.hash)+'">← 返回本轮对话</a></div><article class="md doc">'+markdown(doc.body,domain)+'</article>','/alien-buddy'+(ctx.size?'?'+ctx:''));
}
