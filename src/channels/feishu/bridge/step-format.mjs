import { STEP_PUSH_POST_CHUNK_MAX_BYTES } from './settings.mjs';
import { chunkMarkdownText } from '../../shared/markdown-chunks.mjs';

/** One answer chunk inside the streaming card: small enough that the block
 *  splitter can always distribute blocks across sealed/live cards. */
export const STEP_STREAM_ANSWER_CHUNK_MAX_BYTES = 18_000;

/** Panels (tool summary / thinking) shed their oldest lines past this budget
 *  so a single panel can never outgrow the card on its own. */
export const STEP_STREAM_PANEL_MAX_BYTES = 12_000;

/** One thinking note is excerpted to this many characters inside its panel. */
export const STEP_STREAM_NOTE_MAX_CHARS = 500;

/** Split independently rendered posts with the shared structure-aware splitter.
 * Budget the serialized payload, including reopened fences and JSON escapes.
 * Retry from the original source when lowering the character bound so that
 * generated fences are never mistaken for source content on a second split. */
export function splitStepPostMarkdown(text, limit = STEP_PUSH_POST_CHUNK_MAX_BYTES) {
  const source = String(text ?? '');
  const encodedBytes = (markdown) => Buffer.byteLength(JSON.stringify({
    zh_cn: { content: [[{ tag: 'md', text: markdown }]] },
  }), 'utf8');
  if (encodedBytes(source) <= limit) return [source];
  const overhead = encodedBytes('');
  let bound = limit - overhead;
  while (bound > 0) {
    const chunks = chunkMarkdownText(source, bound);
    const largest = chunks.reduce((size, chunk) => Math.max(size, encodedBytes(chunk)), 0);
    if (largest <= limit) return chunks;
    bound = Math.min(bound - 1, Math.floor(bound * (limit - overhead) / (largest - overhead)));
  }
  throw new RangeError('Feishu step push post byte limit is too small');
}

/** Salient tool-argument fields for the intent summary, in priority order. */
export const STEP_PUSH_INTENT_FIELDS = [
  'command', 'file_path', 'path', 'query', 'url', 'pattern', 'prompt', 'cmd',
];

/** Bounds the per-conversation step push send-state cache. */
export const MAX_STEP_PUSH_SEND_STATES = 512;

/** Real clock used by step push throttling; tests inject a fake one. */
export const DEFAULT_STEP_PUSH_CLOCK = Object.freeze({
  now: () => Date.now(),
  delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});
