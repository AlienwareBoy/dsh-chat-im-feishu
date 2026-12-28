import { readFileSync } from 'node:fs';
import { escape } from '../browser/markdown.mjs';

const css = readFileSync(new URL('../app/styles.css', import.meta.url), 'utf8');
const sections = [
  ['overview', '概览'],
  ['sessions', '会话'],
  ['chats', '群聊'],
  ['files', '文件'],
  ['skills', '技能'],
  ['workflows', '工作流'],
  ['docs', '文档'],
];

function href(bot, section, extra = {}) {
  const query = new URLSearchParams();
  if (bot) query.set('bot', bot);
  if (section && section !== 'overview') query.set('section', section);
  for (const [key, value] of Object.entries(extra)) if (value) query.set(key, value);
  const search = query.toString();
  return '/alien-buddy' + (search ? '?' + search : '');
}

function nav(bot, section) {
  return sections.map(([key, label]) => {
    const current = key === section ? ' aria-current="page"' : '';
    return '<a href="' + escape(href(bot, key)) + '"' + current + '>' + label + '</a>';
  }).join('');
}

function frame(title, botName, bot, section, body) {
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'
    + escape(title) + ' · Alien Buddy</title><style>' + css + '</style><div class="ab-app"><aside class="ab-side"><a class="ab-brand" href="'
    + escape(href(bot, 'overview')) + '">Alien Buddy<small>本机工作台</small></a><nav aria-label="工作台栏目">'
    + nav(bot, section) + '</nav></aside><div class="ab-main"><header class="ab-head"><div><h1>'
    + escape(title) + '</h1><p>' + escape(botName || '选择机器人') + '</p></div></header><main class="ab-body">'
    + body + '</main></div></div></html>';
}

function rows(items, empty) {
  if (!items.length) return '<div class="ab-empty">' + escape(empty) + '</div>';
  return '<div class="ab-list">' + items.join('') + '</div>';
}

function overview(data) {
  const cards = [
    ['会话', data.sessions.length],
    ['群聊', data.chats.length],
    ['文件', data.files.length],
    ['技能', data.skills.length],
    ['工作流', data.workflows.length],
  ].map(([label, count]) => '<article class="ab-card"><span>' + label + '</span><b>' + count + '</b></article>').join('');
  const bots = (data.bots || []).map((bot) => '<a class="ab-row" href="' + escape(href(bot.id, 'overview')) + '"><strong>'
    + escape(bot.name) + '</strong><span class="ab-muted">' + escape(bot.workspace || '未绑定工作区') + '</span></a>');
  const back = data.conversation
    ? '<p><a href="' + escape(data.conversation) + '">返回本轮会话</a></p>'
    : '';
  return back + '<div class="ab-grid">' + cards + '</div><h2>工作区</h2><p class="ab-muted">'
    + escape(data.workspace || '这个机器人还没有绑定工作区。') + '</p>'
    + (data.bot ? '' : '<h2>机器人</h2>' + rows(bots, '还没有已接入的机器人。'));
}

function sessions(data) {
  return rows(data.sessions.map((item) => '<a class="ab-row" href="' + escape(item.href) + '"><strong>'
    + escape(item.title) + '</strong><span class="ab-muted">' + escape(item.meta) + '</span></a>'), '还没有可打开的会话记录。');
}

function chats(data) {
  return rows(data.chats.map((item) => '<div class="ab-row"><strong>' + escape(item.name)
    + '</strong><span class="ab-muted">' + escape(item.meta) + '</span></div>'), '还没有读到这个机器人所在的会话。');
}

function files(data, bot) {
  if (data.file) {
    return '<p><a href="' + escape(href(bot, 'files')) + '">← 返回文件列表</a></p><pre class="ab-file">'
      + escape(data.file.body) + '</pre>';
  }
  return rows(data.files.map((item) => '<a class="ab-row" href="' + escape(href(bot, 'files', { file: item.path }))
    + '"><strong>' + escape(item.path) + '</strong><span class="ab-muted">' + escape(item.meta) + '</span></a>'),
  '这个工作区还没有可列出的本地文件。');
}

function named(items, empty) {
  return rows(items.map((item) => '<div class="ab-row"><strong>' + escape(item.name)
    + '</strong><span class="ab-muted">' + escape(item.meta) + '</span></div>'), empty);
}

export function renderWorkbench(input = {}) {
  const data = {
    sessions: [], chats: [], files: [], skills: [], workflows: [], docs: [], bots: [],
    ...input,
  };
  const bot = data.bot || '';
  const section = sections.some(([key]) => key === data.section) ? data.section : 'overview';
  const title = sections.find(([key]) => key === section)[1];
  const body = section === 'sessions' ? sessions(data)
    : section === 'chats' ? chats(data)
    : section === 'files' ? files(data, bot)
    : section === 'skills' ? named(data.skills, '这个工作区还没有技能。')
    : section === 'workflows' ? named(data.workflows, '这个工作区还没有工作流。')
    : section === 'docs' ? named(data.docs, '还没有本机文档或已引用的云文档。')
    : overview(data);
  return frame(title, data.name, bot, section, body);
}

export function renderReader(title, body, home) {
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'
    + escape(title) + ' · Alien Buddy</title><style>' + css + '</style><div class="ab-app"><aside class="ab-side"><a class="ab-brand" href="'
    + escape(home) + '">Alien Buddy<small>本机工作台</small></a><nav><a class="ab-action" href="' + escape(home)
    + '">产品首页</a></nav></aside><div class="ab-main"><header class="ab-head"><div><h1>' + escape(title)
    + '</h1></div></header><main class="ab-body ab-reader">' + body + '</main></div></div></html>';
}
