import { createServer } from 'node:http';
import { REDIRECT_URI } from '../../src/channels/feishu/app-config.mjs';
import { homePath, renderHome } from '../../browser/home.mjs';
import { HTML_PAGE_HEADERS } from './html-headers.mjs';

// Homepage and workbench stay on the stable loopback port. Conversation and
// OAuth still relay to the Harness host that owns the session.
export function stableCallback({ port = Number(new URL(REDIRECT_URI).port), loadWorkbench = null } = {}) {
  const { pathname: path } = new URL(REDIRECT_URI), states = new Map();
  const holder = { loadWorkbench };
  let uri, host;
  let server, ready, viewOrigin;
  async function listen() {
    if (!ready) {
      server = createServer(async (req, res) => {
        for (const [key, value] of Object.entries(HTML_PAGE_HEADERS)) res.setHeader(key, value);
        let url; try { url = new URL(req.url, uri); } catch { res.writeHead(400); return res.end(); }
        if (req.method === 'GET' && req.headers.host === host && url.pathname === homePath) {
          const bot = url.searchParams.get('bot'), round = url.searchParams.get('round');
          const data = holder.loadWorkbench ? await holder.loadWorkbench({
            botId: bot,
            section: url.searchParams.get('section'),
            file: url.searchParams.get('file'),
          }) : {};
          if (bot && round) data.conversation = '/alien-buddy/conversation?' + new URLSearchParams({ bot, round }).toString() + '#current';
          res.writeHead(200, {
            ...HTML_PAGE_HEADERS,
            'Content-Type': 'text/html; charset=utf-8',
          });
          return res.end(renderHome(data));
        }
        if (req.method === 'GET' && req.headers.host === host && url.pathname === '/alien-buddy/conversation' && viewOrigin) {
          const origin = viewOrigin(); if (!origin) { res.writeHead(503); return res.end(); }
          const dest = new URL(url.pathname, origin); dest.search = url.search; dest.hash = 'current';
          res.writeHead(303, { Location: dest.href }); return res.end();
        }
        const s = url.searchParams.get('state'), entry = states.get(s);
        if (req.method !== 'GET' || req.headers.host !== host || url.pathname !== path || !entry || entry.until <= Date.now()) {
          res.writeHead(400); return res.end('Login expired. Reopen the original Feishu card.');
        }
        const next = new URL(path, entry.origin);
        for (const key of ['state', 'code', 'error']) if (url.searchParams.has(key)) next.searchParams.set(key, url.searchParams.get(key));
        states.delete(s); res.writeHead(303, { Location: next.href }); res.end();
      });
      ready = new Promise((ok, no) => {
        server.once('error', no); server.listen(port, '127.0.0.1', () => {
          host = '127.0.0.1:' + server.address().port; uri = 'http://' + host + path; ok();
        });
      }).catch((e) => { ready = undefined; throw e; });
    }
    await ready;
  }
  return {
    get loadWorkbench() { return holder.loadWorkbench; },
    set loadWorkbench(fn) { holder.loadWorkbench = fn; },
    async bindView(getOrigin) { viewOrigin = getOrigin; await listen(); },
    get origin() { return uri && new URL(uri).origin; },
    async reserve(state, origin) {
      await listen();
      for (const [k, v] of states) if (v.until <= Date.now()) states.delete(k);
      if (states.size >= 1024) states.delete(states.keys().next().value);
      states.set(state, { origin, until: Date.now() + 300000 }); return uri;
    },
    close() { states.clear(); if (server?.listening) server.close(); },
  };
}
