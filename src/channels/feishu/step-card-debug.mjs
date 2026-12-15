import { appendFile, mkdir, rename, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

/** The diagnostic file is rotated once it passes this size. */
export const STEP_CARD_DEBUG_MAX_BYTES = 2 * 1024 * 1024;

/**
 * NDJSON diagnostic log for process-card delivery.
 *
 * Lines are appended in call order through one queue, so the chat never waits
 * on the disk for a diagnostic. Once the file passes `maxBytes` it moves to
 * `<path>.1`; only one previous file is kept.
 */
export function createStepCardDebugLog(path, {
  enabled = true,
  maxBytes = STEP_CARD_DEBUG_MAX_BYTES,
} = {}) {
  let queue = Promise.resolve();
  let dirReady = null;
  let bytes = null;

  async function append(line) {
    dirReady ??= mkdir(dirname(path), { recursive: true }).catch((error) => {
      dirReady = null;
      throw error;
    });
    await dirReady;
    bytes ??= await stat(path).then((info) => info.size, () => 0);
    const lineBytes = Buffer.byteLength(line);
    if (bytes + lineBytes > maxBytes) {
      await rename(path, `${path}.1`).catch(() => undefined);
      bytes = 0;
    }
    await appendFile(path, line);
    bytes += lineBytes;
  }

  return {
    write(event, detail = {}) {
      if (!enabled) return;
      const line = `${JSON.stringify({ at: new Date().toISOString(), event, ...detail })}\n`;
      queue = queue.then(() => append(line)).catch(() => undefined);
    },
    /** Resolves once every line written so far is on disk (or has failed). */
    flush: () => queue,
  };
}
