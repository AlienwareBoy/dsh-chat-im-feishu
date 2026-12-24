import http from 'node:http';
import { fail } from '../catalog.mjs';
export const MAX = 12 * 1024 * 1024;
export async function invoke(name, args, env = process.env) {
  if (!env.DSH_FEISHU_CLI_SOCKET || !env.DSH_FEISHU_CLI_TICKET)
    fail(
      'NO_BOUND_TURN',
      'Run this command inside a bound Feishu Harness turn.',
    );
  const body = JSON.stringify({ name, args });
  if (Buffer.byteLength(body) > MAX) fail('INPUT_TOO_LARGE');
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        socketPath: env.DSH_FEISHU_CLI_SOCKET,
        path: '/v1/run',
        method: 'POST',
        signal: AbortSignal.timeout(35000),
        headers: {
          authorization: 'Bearer ' + env.DSH_FEISHU_CLI_TICKET,
          'content-type': 'application/json',
        },
      },
      (res) => {
        const parts = [];
        let size = 0;
        res.on('error', reject);
        res.on('data', (chunk) => {
          if ((size += chunk.length) > MAX)
            res.destroy(new Error('RESPONSE_TOO_LARGE'));
          else parts.push(chunk);
        });
        res.on('end', () => {
          try {
            const out = JSON.parse(Buffer.concat(parts));
            if (!out.ok) fail(out.error.code, out.error.message);
            resolve(out.data);
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    request.on('error', reject);
    request.end(body);
  });
}
