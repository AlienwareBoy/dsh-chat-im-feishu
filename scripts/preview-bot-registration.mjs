import { writeFile } from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FeishuSettingsTab } from '../plugin-src/client/channels/feishu/index.js';
import { CreateBotStatus } from '../plugin-src/client/channels/feishu/create-bot.js';
import { installImStyles } from '../plugin-src/client/styles.js';

// Render the actual Desktop components; this offline file contains no account or device code.
let css;
globalThis.document = {
  querySelector: () => null, createElement: () => ({ dataset: {} }),
  head: { appendChild: style => { css = style.textContent; } },
};
installImStyles();
delete globalThis.document;
const settings = renderToStaticMarkup(React.createElement(FeishuSettingsTab));
const heading = settings.slice(settings.indexOf('<div class="bxf-heading">'), settings.indexOf('<div class="bxf-visuallyHidden"'));
if (!heading.includes('接入机器人') || heading.includes('手动接入')) throw Error('Settings heading changed');
const scenarios = [
  ['等待确认', { phase: 'qr', opened: true }],
  ['浏览器未确认打开', { phase: 'qr', opened: false, verificationUrl: 'https://open.feishu.cn' }],
  ['链接过期', { phase: 'qr', expired: true }],
  ['正在连接', { phase: 'connecting' }],
];
const panels = scenarios.map(([, provision], i) => '<div class="scene" ' + (i ? 'hidden' : '') + '>' +
  renderToStaticMarkup(React.createElement(CreateBotStatus, { provision, onManual() {} })).replace(/href="[^"]+"/g, 'aria-disabled="true"') + '</div>').join('');
const options = scenarios.map(([label], i) => '<option value="' + i + '">' + label + '</option>').join('');
const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>接入机器人 · Desktop 状态预览</title><style>' + css +
  'body{margin:0;background:#f6f7f9;color:#20242a;font:15px/1.5 system-ui,sans-serif}main{max-width:720px;margin:8vh auto;padding:20px}' +
  'article{background:white;border:1px solid #dfe2e6;border-radius:12px;padding:20px}.scene{margin-top:16px}.scene[hidden]{display:none}' +
  'h1{font-size:24px;margin:0 0 6px}.note{color:#5a6471;margin:0 0 22px}label{display:block;margin:0 0 12px}select{font:inherit}' +
  '</style><main><h1>接入机器人</h1><p class="note">Desktop 接入状态预览。此页不会创建应用。</p>' +
  '<label>查看状态　<select id="state">' + options + '</select></label><article class="dim-panel" inert>' + heading + panels +
  '</article></main><script>document.querySelector("select").onchange=e=>document.querySelectorAll(".scene").forEach((n,i)=>n.hidden=i!==Number(e.target.value))</script></html>';
await writeFile(new URL('../docs/预览/Alien-Buddy-接入机器人.html', import.meta.url), html);
