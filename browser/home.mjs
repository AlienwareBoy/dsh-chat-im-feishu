import {readFileSync} from 'node:fs';
import {escape} from './markdown.mjs';
import {stationCSS,stationNav} from './station.mjs';

export const homePath='/alien-buddy';
const css=readFileSync(new URL('./home.css',new URL('../browser/home.mjs',import.meta.url)),'utf8');
export function renderHome({conversation=null,document=null}={}){
  const jump=conversation||'#reading';
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Alien Buddy · 飞书工作站</title><style>${css}${stationCSS}</style>
${stationNav('#',true)}<div class="sky">
<header><div class="copy"><small>DEEPSEEK HARNESS &nbsp;/&nbsp; FEISHU</small><h1>Alien Buddy<span>.</span></h1><h2>在飞书对话，让本机机器人接着做。</h2><p>一个话题，一段独立的上下文。从问题到回答，从参考文档到机器人记忆，都能沿着原来的对话找到。</p><a class="cta" href="${escape(jump)}">${conversation?'返回本轮会话 ↗':'了解使用方式 ↓'}</a></div>
<div class="orbit" aria-hidden="true"><div class="track"></div><div class="track t2"></div><div class="planet">✧</div><span class="star s1">✦</span><span class="star s2">✧</span><code>AB / LOCAL STATION</code></div></header></div>
<main id="reading"><small>FIELD GUIDE &nbsp;/&nbsp; 使用指南</small><h2>从哪里开始</h2><div class="guide">
<article><label>01 / CONNECT</label><h3>接入机器人</h3><p>打开 Desktop 的「IM机器人」，选择机器人，设置 Harness 仓库、执行引擎和会话模式。</p></article>
<article><label>02 / READ</label><h3>阅读会话与文档</h3><p>在飞书结果卡点「详情」回到本轮问答。点击回答引用的仓库文档，可以在侧栏阅读 Markdown。</p>${document?'<a href="'+escape(document)+'">打开文档 →</a>':''}</article>
<article><label>03 / REMEMBER</label><h3>留下可复用的结论</h3><p>点击「沉淀」，核对机器人给出的草稿。可以回复修改，确认后再写入这个机器人的记忆。</p></article></div></main>
<footer>✧ Alien Buddy <span>飞书 × DeepSeek Harness</span></footer></html>`;
}
