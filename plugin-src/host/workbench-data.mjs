import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';

const ROOTS = ['memory', 'knowledges', 'skills', 'workflows', 'docs', 'workspaces'];
const SKIP = new Set(['.git', 'node_modules', '.secrets', '.dsh', 'runtime']);
const TEXT = /\.(md|txt|json|mjs|js|css|yml|yaml|csv)$/i;

function safeJoin(root, rel) {
  const target = resolve(root, rel);
  const base = resolve(root) + sep;
  if (target !== resolve(root) && !target.startsWith(base)) return null;
  return target;
}

async function walk(root, dir, out, depth) {
  if (out.length >= 200 || depth > 4) return;
  let entries = [];
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
    const full = join(dir, entry.name);
    const rel = relative(root, full);
    if (entry.isDirectory()) await walk(root, full, out, depth + 1);
    else if (TEXT.test(entry.name)) out.push({ path: rel, meta: '本地文件' });
    if (out.length >= 200) return;
  }
}

export async function listWorkspaceFiles(workspace) {
  if (!workspace) return [];
  const files = [];
  for (const name of ROOTS) await walk(workspace, join(workspace, name), files, 0);
  return files;
}

export async function readWorkspaceFile(workspace, rel) {
  if (!workspace || typeof rel !== 'string' || !rel || rel.includes('\0')) return null;
  const target = safeJoin(workspace, rel);
  if (!target || !TEXT.test(target)) return null;
  const top = relative(workspace, target).split(sep)[0];
  if (!ROOTS.includes(top)) return null;
  try {
    const info = await stat(target);
    if (!info.isFile() || info.size > 200_000) return null;
    return { path: rel, body: await readFile(target, 'utf8') };
  } catch {
    return null;
  }
}

async function namedDirs(workspace, folder, marker) {
  if (!workspace) return [];
  let entries = [];
  try { entries = await readdir(join(workspace, folder), { withFileTypes: true }); } catch { return []; }
  const rows = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    rows.push({ name: entry.name, meta: marker });
  }
  return rows;
}

export async function loadWorkbench({ botId, bots = [], workspaceFor, storeFor, chatsFor, file, section }) {
  const catalog = bots.map((bot) => ({
    id: bot.id,
    name: bot.botName || bot.name || bot.id,
    workspace: workspaceFor(bot.id) || '',
  }));
  const current = catalog.find((bot) => bot.id === botId) || null;
  const workspace = current?.workspace || '';
  const store = current ? storeFor(current.id) : null;
  const records = store?.recent ? await store.recent(40) : [];
  const sessions = records.map((row) => ({
    title: (row.question || '未命名会话').slice(0, 80),
    meta: [row.createdAt, row.chatId].filter(Boolean).join(' · '),
    href: '/alien-buddy/conversation?' + new URLSearchParams({ bot: current.id, round: row.id }).toString() + '#current',
  }));
  const docs = [];
  for (const row of records) {
    for (const doc of row.docs || row.citedDocs || []) {
      const name = typeof doc === 'string' ? doc : doc?.title || doc?.path;
      if (name) docs.push({ name, meta: '会话引用' });
    }
  }
  const files = await listWorkspaceFiles(workspace);
  return {
    section: section || 'overview',
    bot: current?.id || '',
    name: current?.name || '',
    workspace,
    bots: catalog,
    sessions,
    chats: current && chatsFor ? await chatsFor(current.id) : [],
    files,
    file: file ? await readWorkspaceFile(workspace, file) : null,
    skills: await namedDirs(workspace, 'skills', '本仓技能'),
    workflows: await namedDirs(workspace, 'workflows', '本仓工作流'),
    docs: docs.length ? docs : files.filter((item) => item.path.startsWith('docs/') || item.path.endsWith('.md')).slice(0, 40).map((item) => ({ name: item.path, meta: '本地文档' })),
  };
}
