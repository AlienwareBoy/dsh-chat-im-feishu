import { spawn } from 'node:child_process';
import { invoke } from '../hooks/transport.mjs';
import { fail } from '../catalog.mjs';
export async function contextRun(argv) {
  if (argv[0] !== '--' || !argv[1])
    fail('INVALID_ARGUMENT', 'context-run -- executable [args...]');
  await invoke('context-run', {});
  return new Promise((resolve, reject) => {
    const child = spawn(argv[1], argv.slice(2), {
      shell: false,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stop = () => {
      try {
        process.platform === 'win32'
          ? child.kill('SIGKILL')
          : process.kill(-child.pid, 'SIGKILL');
      } catch {}
    };
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    let checking = false,
      expired = false,
      total = 0;
    const out = [],
      err = [];
    for (const [stream, buf] of [
      [child.stdout, out],
      [child.stderr, err],
    ])
      stream.on('data', (c) => {
        total += c.length;
        if (total > 1024 * 1024) stop();
        else buf.push(c);
      });
    const timer = setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        await invoke('context-run', {});
      } catch {
        expired = true;
        stop();
      } finally {
        checking = false;
      }
    }, 1000);
    function cleanup() {
      clearInterval(timer);
      process.off('SIGTERM', stop);
      process.off('SIGINT', stop);
    }
    child.once('error', (e) => {
      cleanup();
      reject(e);
    });
    child.once('close', (code, signal) => {
      cleanup();
      if (expired || total > 1024 * 1024)
        return reject(new Error(expired ? 'TURN_ENDED' : 'OUTPUT_TOO_LARGE'));
      resolve({
        code,
        signal,
        stdout: Buffer.concat(out).toString(),
        stderr: Buffer.concat(err).toString(),
      });
    });
  });
}
