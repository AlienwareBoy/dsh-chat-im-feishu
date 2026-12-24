import { spawn } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fail } from '../catalog.mjs';
// Never fall back to another account after a failed Host operation.
// Explicit native mode preserves the upstream argv, stdout, stderr and exit status.
export async function native(argv, env = process.env) {
  const target = env.FEISHU_IM_AIDEN_BIN;
  if (!target || !isAbsolute(target))
    fail(
      'PLATFORM_PROVIDER_REQUIRED',
      'Requires the original Aiden runtime; set FEISHU_IM_AIDEN_BIN to its absolute CLI path.',
    );
  const path = await realpath(target);
  if (
    path ===
      (await realpath(
        fileURLToPath(new URL('../main.mjs', import.meta.url)),
      )) ||
    env.FEISHU_IM_DELEGATED === '1'
  )
    fail('PROVIDER_RECURSION');
  const { DSH_FEISHU_CLI_TICKET, DSH_FEISHU_CLI_SOCKET, ...rest } = env;
  return await new Promise((resolve, reject) => {
    const p = spawn(path, argv, {
      stdio: 'inherit',
      shell: false,
      env: { ...rest, FEISHU_IM_DELEGATED: '1' },
    });
    p.once('error', reject);
    p.once('exit', (code) => resolve(code ?? 1));
  });
}
