import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import http from 'node:http';
import { catalog } from '../cli/catalog.mjs';
import { invoke } from '../cli/hooks/transport.mjs';
import { openBroker } from '../plugin-src/host/bot-cli/broker.mjs';
import { registerInput } from '../plugin-src/host/bot-cli/bindings.mjs';
import { makeFeishuRoute } from '../plugin-src/host/bot-cli/feishu.mjs';
import { openStore } from '../plugin-src/host/bot-cli/store.mjs';
import { eventHandler } from '../plugin-src/host/bot-cli/events.mjs';
import { gitlabHooks } from '../plugin-src/host/bot-cli/gitlab.mjs';
import { randomUUID } from 'node:crypto';
const exec = promisify(execFile);
const ok = (data) => ({ code: 0, data });
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'fim-test-')),
    db = openStore(dir),
    tasks = new Map(),
    queued = [],
    calls = [];
  const schedule = {
    catalog: async () => [...tasks.values()],
    create: async (a) => {
      const task = { ...a, id: randomUUID(), updatedAt: 'v1' };
      tasks.set(task.id, task);
      return task;
    },
    view: async ({ id }) => tasks.get(id),
    edit: async ({ id, action, patch }) => {
      if (action === 'delete') {
        tasks.delete(id);
        return { deleted: true };
      }
      const task = { ...tasks.get(id), ...patch };
      tasks.set(id, task);
      return task;
    },
  };
  const services = {
    store: () => db,
    schedule: () => schedule,
    enqueue: async (id, text) => {
      queued.push([id, text]);
      return { accepted: true };
    },
    knowledgeTeams: {
      'team-a': { team: 'demo', reviewers: ['reviewer'] },
      'team-b': { team: 'demo', reviewers: [] },
    },
    gateways: { 4173: 'https://preview.example.test/app/' },
    callerToken: async () => 'fixture-grant',
  };
  const web = http.createServer(eventHandler(services));
  await new Promise((done) => web.listen(0, '127.0.0.1', done));
  services.origin = () => 'http://127.0.0.1:' + web.address().port;
  const broker = await openBroker(services),
    releases = [];
  t.after(async () => {
    for (const release of releases) release();
    await broker.close();
    web.closeAllConnections();
    await new Promise((r) => web.close(r));
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const cards = new Map();
  function binding(
    bot = 'bot-a',
    actor = 'user-a',
    sid = 's1',
    privilege = true,
  ) {
    const agent = { session: { id: sid } },
      message = {
        chat_id: 'chat',
        message_id: 'current',
        parent_id: 'parent',
        thread_id: 'thread',
        root_id: 'root',
      },
      control = { wrongCaller: false };
    const method = (tag, result) => async (req) => {
      calls.push([tag, req]);
      return ok(result);
    };
    const client = {
      im: {
        v1: {
          message: {
            reply: method('reply', { message_id: 'card-1' }),
            patch: method('patch', {}),
            get: async ({ path }) =>
              ok({
                items: [
                  {
                    ...message,
                    message_id: path.message_id,
                    sender: {
                      sender_type: 'user',
                      id_type: 'open_id',
                      id: actor,
                    },
                    create_time: '1000000',
                  },
                ],
              }),
            list: method('list', {
              items: [
                {
                  ...message,
                  msg_type: 'text',
                  sender: {
                    sender_type: 'user',
                    id_type: 'open_id',
                    id: actor,
                  },
                  body: { content: '{"text":"history text"}' },
                  create_time: '1000000',
                },
              ],
              has_more: false,
            }),
          },
        },
      },
      authen: {
        v1: {
          userInfo: {
            get: async () =>
              ok({ open_id: control.wrongCaller ? 'other' : actor }),
          },
        },
      },
      drive: {
        v1: {
          fileComment: { create: method('comment', { comment_id: 'comment' }) },
          fileCommentReply: {
            create: method('comment-reply', { reply_id: 'reply' }),
          },
        },
      },
      request: async () => ({
        data: (async function* () {
          yield Buffer.from('data');
        })(),
        headers: { 'content-length': '4' },
      }),
    };
    client.request = async (opt) => {
      opt.validateStatus(200);
      return {
        data: (async function* () {
          yield Buffer.from('data');
        })(),
        headers: { 'content-length': '4' },
      };
    };
    const channel = Object.fromEntries(
      ['sendFile', 'sendImage'].map((k) => [
        k,
        async (chat, file, opts) => {
          calls.push([k, { chat, bytes: file.bytes.toString(), opts }]);
          return { sent: true };
        },
      ]),
    );
    const route = makeFeishuRoute({
      client,
      channel,
      botId: bot,
      appId: 'app',
      botOpenId: 'ou_bot',
      domain: 'feishu',
      actorId: actor,
      message,
      key: 'group:chat',
      thread: true,
      allowCommands: privilege,
      cards,
    });
    const rpcId = randomUUID();
    releases.push(registerInput(rpcId, sid, route));
    const event = {
      agent,
      turn: 1,
      message: { source: { kind: 'user', rpcId } },
    };
    broker.claim(event);
    const env = broker.resolve({ agent });
    return { env, event, control, run: (n, args = {}) => invoke(n, args, env) };
  }
  return { dir, db, calls, cards, queued, binding, broker };
}
test('CLI binds one real input and revokes stale or mixed turns', async (t) => {
  const { binding, broker } = await fixture(t),
    a = binding(),
    info = await a.run('aiden-run-context');
  assert.equal(info.sessionId, 's1');
  assert.equal(info.actorId, 'user-a');
  assert.deepEqual(broker.resolve({ agent: { session: { id: 's1' } } }), {});
  broker.claim({
    ...a.event,
    message: { source: { kind: 'user', rpcId: 'unrelated' } },
  });
  await assert.rejects(a.run('send-message', { text: 'no' }), {
    code: 'NO_BOUND_TURN',
  });
  const b = binding('b', 'u', 's2', false);
  await assert.rejects(b.run('turn-enqueue', { text: 'no' }), {
    code: 'COMMAND_NOT_ALLOWED',
  });
  assert.deepEqual(
    (await b.run('permission-context')).allowed.sort(),
    ['aiden-run-context', 'permission-context', 'security-policy-get'].sort(),
  );
});
test('CLI routes original thread, scoped cards, authorized comments and artifacts', async (t) => {
  const { binding, calls, cards, dir } = await fixture(t),
    a = binding(),
    card = JSON.stringify({ schema: '2.0', body: { elements: [] } });
  await a.run('send-message', { text: 'hello' });
  assert.equal(calls[0][1].data.reply_in_thread, true);
  assert.deepEqual(calls[0][1].path, { message_id: 'current' });
  assert.equal((await a.run('referenced-message')).message_id, 'parent');
  assert.equal(
    (await a.run('chat-history', { scope: 'thread' })).events[0].text,
    'history text',
  );
  await assert.rejects(a.run('send-card', { card: '{}' }), {
    code: 'INVALID_CARD',
  });
  await a.run('send-card', { card });
  await a.run('patch-card', { card, 'message-id': 'card-1' });
  await a.run('card-update', { card, 'message-id': 'card-1' });
  cards.get('card-1').callback = { value: 'button' };
  assert.deepEqual(
    await a.run('card-callback-get', { 'message-id': 'card-1' }),
    { callback: { value: 'button' } },
  );
  await assert.rejects(
    binding('bot-a', 'other').run('card-update', {
      card,
      'message-id': 'card-1',
    }),
    { code: 'CARD_NOT_OWNED' },
  );
  const doc = { token: 'doc', type: 'docx', text: 'feedback' };
  await a.run('document-comment', doc);
  await a.run('document-comment-reply', { ...doc, 'comment-id': 'c' });
  await a.run('run-as-caller', { command: 'document-comment', ...doc });
  a.control.wrongCaller = true;
  await assert.rejects(
    a.run('run-as-caller', { command: 'document-comment', ...doc }),
    { code: 'CALLER_IDENTITY_MISMATCH' },
  );
  const file = join(dir, 'input.txt');
  await writeFile(file, 'payload');
  const cli = (...argv) =>
    exec(process.execPath, ['cli/main.mjs', ...argv], {
      env: { ...process.env, ...a.env },
    });
  for (const name of ['send-file', 'send-image'])
    assert.equal(
      JSON.parse((await cli(name, '--file', file)).stdout).data.sent,
      true,
    );
  const output = join(dir, 'download');
  await cli(
    'download-attachment',
    '--file-key',
    'key',
    '--type',
    'file',
    '--output',
    output,
  );
  assert.equal(await readFile(output, 'utf8'), 'data');
  await assert.rejects(
    cli(
      'download-attachment',
      '--file-key',
      'key',
      '--type',
      'file',
      '--output',
      output,
    ),
  );
  const child = JSON.parse(
    (await cli('context-run', '--', process.execPath, '-p', '2+3')).stdout,
  );
  assert.equal(child.data.stdout, '5\n');
});
test('one-shot and Cron lifecycle stays with original caller', async (t) => {
  const { binding, queued } = await fixture(t),
    a = binding(),
    b = binding('bot-a', 'other');
  const task = await a.run('timer-create', {
    at: '2031-01-01T00:00:00Z',
    prompt: 'once',
    title: 'once',
  });
  assert.deepEqual(task.timing, { kind: 'at', at: '2031-01-01T00:00:00Z' });
  const cron = await a.run('timer-create', {
    cron: '0 9 * * 1-5',
    timezone: 'Asia/Shanghai',
    title: 'cron',
    prompt: 'work',
  });
  assert.deepEqual(cron.timing, {
    kind: 'cron',
    cron: { expression: '0 9 * * 1-5', time_zone: 'Asia/Shanghai' },
  });
  assert.equal((await a.run('timer-list')).length, 2);
  assert.deepEqual(await b.run('timer-list'), []);
  await assert.rejects(b.run('timer-delete', { id: task.id }), {
    code: 'TASK_NOT_FOUND',
  });
  assert.equal((await a.run('timer-get', { id: task.id })).id, task.id);
  assert.equal(
    (await a.run('timer-update', { id: task.id, title: 'updated' })).title,
    'updated',
  );
  for (const [name, active] of [
    ['timer-pause', false],
    ['timer-resume', true],
  ])
    assert.equal((await a.run(name, { id: task.id })).active, active);
  assert.deepEqual(await a.run('timer-delete', { id: task.id }), {
    deleted: true,
  });
  await a.run('turn-enqueue', { text: 'next' });
  assert.deepEqual(queued, [['s1', 'next']]);
});
test('callbacks and Git events enforce auth, scope, expiry and deduplication', async (t) => {
  const { binding, queued } = await fixture(t),
    a = binding(),
    b = binding('other', 'other', 's2');
  const cb = await a.run('session-callback-create', { ttl: '60' });
  const post = (url, headers, data) =>
    fetch(url, { method: 'POST', headers, body: JSON.stringify(data) });
  assert.equal((await post(cb.url, {}, { text: 'x' })).status, 403);
  assert.equal(
    (
      await post(
        cb.url,
        { authorization: 'Bearer ' + cb.secret },
        { text: 'wake' },
      )
    ).status,
    202,
  );
  assert.equal(
    (
      await post(
        cb.url,
        { authorization: 'Bearer ' + cb.secret },
        { text: 'wake' },
      )
    ).status,
    410,
  );
  assert.equal((await a.run('session-callback-get', { id: cb.id })).used, true);
  assert.equal((await a.run('session-callback-list')).length, 1);
  await a.run('session-callback-delete', { id: cb.id });
  const sub = await a.run('codebase-subscription-create', {
    repository: 'org/repo',
    events: 'push,mr',
  });
  const headers = {
    'x-gitlab-event': 'Push Hook',
    'x-gitlab-token': sub.secret,
    'x-gitlab-event-uuid': 'evt',
  };
  await post(sub.url, headers, {
    project: { path_with_namespace: 'wrong/repo' },
  });
  const body = {
    project: { path_with_namespace: 'org/repo' },
    ref: 'refs/heads/main',
  };
  assert.equal((await post(sub.url, headers, body)).status, 202);
  assert.deepEqual(await (await post(sub.url, headers, body)).json(), {
    duplicate: true,
  });
  assert.equal(queued.length, 2);
  assert.equal((await a.run('codebase-subscription-list')).length, 1);
  await assert.rejects(b.run('codebase-subscription-get', { id: sub.id }), {
    code: 'NOT_FOUND',
  });
  await a.run('codebase-subscription-update', {
    id: sub.id,
    events: 'comment',
  });
  await a.run('codebase-subscription-delete', { id: sub.id });
  assert.equal((await post(sub.url, headers, body)).status, 404);
});
test('buddy invitations, policy and knowledge persist with explicit ownership', async (t) => {
  const { binding } = await fixture(t),
    a = binding(),
    b = binding('bot-b', 'user-b', 's2');
  const buddy = (client, action, rest = {}) =>
    client.run('buddy-collaboration', { action, ...rest });
  await buddy(a, 'declare', { capabilities: 'review' });
  assert.equal((await buddy(a, 'capabilities')).capabilities, 'review');
  const { id } = await buddy(a, 'invite', { peer: 'bot-b' });
  await assert.rejects(buddy(a, 'accept', { id }), { code: 'INVALID_INVITE' });
  await buddy(b, 'accept', { id });
  await buddy(a, 'send', { id, text: 'review please' });
  assert.equal((await buddy(b, 'inbox'))[0].from, 'bot-a');
  await a.run('permission-admin', { action: 'deny', command: 'send-message' });
  await assert.rejects(a.run('send-message', { text: 'x' }), {
    code: 'COMMAND_NOT_ALLOWED',
  });
  await a.run('permission-admin', { action: 'allow', command: 'send-message' });
  await a.run('send-message', { text: 'x' });
  await a.run('knowledge', { action: 'request', text: 'fact' });
  assert.equal(
    (await a.run('knowledge', { action: 'list' }))[0].status,
    'requested',
  );
  assert.deepEqual(await b.run('knowledge', { action: 'list' }), []);
  assert.equal(
    (await a.run('gateway-url', { port: '4173' })).url,
    'https://preview.example.test/app/',
  );
  const reviewer = binding('team-a', 'reviewer', 's3'),
    writer = binding('team-b', 'writer', 's4');
  const request = await writer.run('knowledge', {
    action: 'request',
    text: 'team fact',
  });
  await assert.rejects(
    writer.run('knowledge', { action: 'accept', id: request.id }),
    { code: 'REVIEWER_REQUIRED' },
  );
  assert.equal(
    (await reviewer.run('knowledge', { action: 'review' }))[0].id,
    request.id,
  );
  await reviewer.run('knowledge', { action: 'accept', id: request.id });
  assert.equal(
    (
      await binding('team-b', 'reader', 's5').run('knowledge', {
        action: 'list',
      })
    )[0].status,
    'accepted',
  );
});
test('Git provider registers only allowlisted repositories and does not follow redirects', async () => {
  const calls = [],
    hooks = gitlabHooks(
      {
        origin: 'https://git.example.test',
        repositories: ['org/repo'],
        credentialRef: 'test',
      },
      { resolve: async () => ({ value: 'fixture' }) },
      async (url, o) => {
        calls.push([url.pathname, o]);
        return Response.json({ id: 42 });
      },
    );
  const args = {
    repository: 'org/repo',
    action: 'create',
    events: ['mr'],
    url: 'https://callback.example.test/h',
    secret: 'dummy',
  };
  assert.equal(await hooks(args), 42);
  assert.equal(calls[0][0], '/api/v4/projects/org%2Frepo/hooks');
  assert.equal(JSON.parse(calls[0][1].body).merge_requests_events, true);
  assert.equal(calls[0][1].redirect, 'error');
  await assert.rejects(hooks({ ...args, repository: 'org/other' }), {
    code: 'REPOSITORY_NOT_ALLOWED',
  });
  await hooks({ ...args, action: 'update', hookId: 42 });
  await hooks({ ...args, action: 'delete', hookId: 42 });
  assert.deepEqual(
    calls.map((x) => x[1].method),
    ['POST', 'PUT', 'DELETE'],
  );
});
test('the executable is usable without a bot and gives structured failures', async () => {
  for (const command of [
    'help',
    'command-map',
    'runtime-status',
    'git-context',
  ]) {
    const { stdout } = await exec(process.execPath, ['cli/main.mjs', command]);
    assert.equal(JSON.parse(stdout).ok, true);
  }
  const res = await exec(
    process.execPath,
    ['cli/main.mjs', 'send-message', '--text', 'x'],
    { env: { PATH: process.env.PATH } },
  ).catch((e) => e);
  assert.equal(res.code, 1);
  assert.equal(JSON.parse(res.stdout).error.code, 'NO_BOUND_TURN');
  assert.ok(Object.keys(catalog).length > 35);
});
test('native wrapper preserves argv, upstream exit and refuses self recursion', async () => {
  const env = {
    PATH: process.env.PATH,
    FEISHU_IM_BACKEND: 'native',
    FEISHU_IM_AIDEN_BIN: process.execPath,
  };
  const probe = await exec(
    process.execPath,
    [
      'cli/main.mjs',
      '-e',
      'process.stdout.write(JSON.stringify(process.argv.slice(1)));process.exitCode=17',
      '--',
      'two words',
      '--literal',
    ],
    { env },
  ).catch((e) => e);
  assert.equal(probe.code, 17);
  assert.equal(probe.stdout, '["two words","--literal"]');
  const loop = await exec(process.execPath, ['cli/main.mjs', 'help'], {
    env: { ...env, FEISHU_IM_AIDEN_BIN: join(process.cwd(), 'cli/main.mjs') },
  }).catch((e) => e);
  assert.equal(JSON.parse(loop.stdout).error.code, 'PROVIDER_RECURSION');
});
