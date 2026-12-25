#!/usr/bin/env node
import { catalog, validate, fail } from './catalog.mjs';
import { parseFlags } from './hooks/arguments.mjs';
import { invoke } from './hooks/transport.mjs';
import { uploadPayload, saveDownload } from './hooks/files.mjs';

import { local } from './strategies/local.mjs';
import { contextRun } from './strategies/process.mjs';
import { botCreate } from './strategies/create.mjs';
const [name = 'help', ...argv] = process.argv.slice(2);
const print = (value) => process.stdout.write(JSON.stringify(value) + '\n');
try {
  if (
    process.env.FEISHU_IM_BACKEND &&
    process.env.FEISHU_IM_BACKEND !== 'desktop'
  )
    fail('UNKNOWN_BACKEND');
  else if (
    ['help', '--help', '-h'].includes(name) ||
    (argv.length === 1 && argv[0] === '--help')
  ) {
    const topic = name === 'help' ? argv[0] : name;
    print({
      ok: true,
      data:
        topic && Object.hasOwn(catalog, topic)
          ? { name: topic, ...catalog[topic] }
          : {
              usage: 'alien-bot-cli <command> [--key value | --json object]',
              required: '!',
              commands: catalog,
            },
    });
  } else {
    if (!Object.hasOwn(catalog, name)) fail('UNKNOWN_COMMAND');
    if (name === 'bot-connect' || name === 'bot-create') {
      print({ ok: true, data: await botCreate(argv) });
    } else if (name === 'context-run') {
      const result = await contextRun(argv);
      print({ ok: result.code === 0, data: result });
      process.exitCode = result.code ?? 1;
    } else {
      const args =
        ['buddy-collaboration', 'knowledge', 'permission-admin'].includes(
          name,
        ) &&
        argv[0] &&
        !argv[0].startsWith('--')
          ? { ...parseFlags(argv.slice(1)), action: argv[0] }
          : parseFlags(argv);
      validate(name, args);
      if (catalog[name].domain === 'local') {
        const data = local(name);
        if (name === 'runtime-status' && data.turnTicketPresent)
          data.boundTurn = await invoke('aiden-run-context', {});
        print({ ok: true, data });
      } else {
        if (!process.env.DSH_FEISHU_CLI_TICKET) fail('NO_BOUND_TURN');
        if (name === 'send-file' || name === 'send-image')
          args.file = JSON.stringify(await uploadPayload(args.file));
        const result = await invoke(name, args);
        print({
          ok: true,
          data:
            name === 'download-attachment'
              ? await saveDownload(args.output, result)
              : result,
        });
      }
    }
  }
} catch (e) {
  print({
    ok: false,
    error: { code: e.code ?? 'CLI_FAILED', message: e.message },
  });
  process.exitCode = 1;
}
