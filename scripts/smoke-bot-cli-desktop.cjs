// Run with ELECTRON_RUN_AS_NODE=1 and the installed DeepSeek Harness executable.
const assert = require('node:assert/strict');
const { join, resolve } = require('node:path');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { promisify } = require('node:util');
const exec = promisify(require('node:child_process').execFile);
const sdk = join(
  process.resourcesPath ?? resolve(process.execPath, '../../Resources'),
  'app.asar/dsh/node_modules/@deepseek-ai',
);
async function main() {
  const { Context } = require(join(sdk, 'cordis')),
    shell = require(join(sdk, 'dsh-shell-env'));
  const dir = await mkdtemp(join(tmpdir(), 'fim-sdk-')),
    ctx = new Context(),
    fibers = [];
  const { installBotCli } =
    await import('../plugin-src/host/bot-cli/install.mjs');
  const { registerInput } =
    await import('../plugin-src/host/bot-cli/bindings.mjs');
  try {
    fibers.push(
      ctx.plugin({
        name: 'fixtures',
        apply(c) {
          for (const k of [
            'sessionController',
            'credentials',
            'connection',
            'typertGateway',
          ])
            c.provide(k, {});
        },
      }),
    );
    await fibers.at(-1);
    fibers.push(ctx.plugin(shell));
    await fibers.at(-1);
    const svc = ctx.get('shellEnv');
    // Mount the built plugin with the actual Desktop plugin loader, with no workspace or Feishu account attached.
    const bundle = require(
      process.argv[2] ? resolve(process.argv[2]) : '../lib/index.js',
    );
    fibers.push(ctx.plugin(bundle, { dshHome: dir }));
    await fibers.at(-1);
    const wait = async (predicate) => {
      for (let i = 0; i < 100; i++) {
        if (predicate()) return;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw Error('Desktop did not register CLI hook');
    };
    await wait(() => svc.list().some((v) => v.key === 'DSH_FEISHU_CLI'));
    const shellAgent = {
      session: { id: 'isolated-session', header: { id: 'isolated-session' } },
    };
    assert.equal(
      svc.collect({ agent: shellAgent }).DSH_FEISHU_CLI_TICKET,
      undefined,
    );
    await fibers.pop().dispose();
    await wait(() => !svc.list().some((v) => v.key === 'DSH_FEISHU_CLI'));
    // Use source registration so a synthetic RPC can enter the same (private) registry.
    fibers.push(
      ctx.plugin({
        name: 'fixture-cli',
        inject: ['shellEnv', 'sessionController', 'credentials'],
        apply: (c) => installBotCli(c, { dshHome: dir }),
      }),
    );
    await fibers.at(-1);
    const release = registerInput('fixture-rpc', 'isolated-session', {
      info: { botId: 'fixture', actorId: 'fixture-user' },
      allowCommands: false,
    });
    ctx.emit('agent/inbox/claimed', {
      agent: shellAgent,
      turn: 1,
      message: { source: { kind: 'user', rpcId: 'fixture-rpc' } },
    });
    const env = svc.collect({ agent: shellAgent });
    assert.ok(env.DSH_FEISHU_CLI);
    const result = JSON.parse(
      (
        await exec(
          process.execPath,
          [env.DSH_FEISHU_CLI, 'aiden-run-context'],
          { env: { ...process.env, ...env } },
        )
      ).stdout,
    );
    assert.equal(result.data.sessionId, 'isolated-session');
    ctx.emit('agent/disposed', { agent: shellAgent });
    release();
    assert.equal(
      svc.collect({ agent: shellAgent }).DSH_FEISHU_CLI_TICKET,
      undefined,
    );
    console.log(
      'PASS Desktop Cordis: packaged plugin registers and unloads; real ShellEnv + CLI subprocess bind and revoke a synthetic turn.',
    );
  } finally {
    for (const f of fibers.reverse()) await f.dispose();
    await rm(dir, { force: true, recursive: true });
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
