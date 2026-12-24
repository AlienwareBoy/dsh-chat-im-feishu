import { open, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { fail } from '../catalog.mjs';
export const FILE_LIMIT = 8 * 1024 * 1024;
export async function uploadPayload(path) {
  const f = await open(path, 'r');
  try {
    const st = await f.stat();
    if (!st.isFile() || st.size > FILE_LIMIT) fail('INVALID_FILE');
    const bytes = Buffer.alloc(st.size);
    let pos = 0;
    while (pos < bytes.length) {
      const { bytesRead } = await f.read(bytes, pos, bytes.length - pos, pos);
      if (!bytesRead) fail('FILE_CHANGED');
      pos += bytesRead;
    }
    if ((await f.stat()).size !== pos) fail('FILE_CHANGED');
    return { name: basename(path), data: bytes.toString('base64') };
  } finally {
    await f.close();
  }
}
export async function saveDownload(path, result) {
  const bytes = Buffer.from(result.data, 'base64');
  if (bytes.length !== result.size || bytes.length > FILE_LIMIT)
    fail('INVALID_DOWNLOAD');
  await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
  return { path, size: bytes.length };
}
