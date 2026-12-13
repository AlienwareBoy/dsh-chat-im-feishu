import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

import {
  channelSelectionArgument,
  describeSelection,
  parseChannelSelection,
} from '../host/channel-selection.mjs';

const sourceDirectory = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(sourceDirectory, '../..');
const outputPath = resolve(packageRoot, 'lib/client.js');
const manifest = JSON.parse(await readFile(resolve(packageRoot, 'package.json'), 'utf8'));
const loaderId = manifest.name;
// Same switch as the Host build: the page must not offer a tab for a channel the
// Host bundle does not carry.
const selection = parseChannelSelection('feishu');

const result = await build({
  entryPoints: [resolve(sourceDirectory, 'feishu-entry.js')],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: ['chrome100'],
  external: ['react', 'react-dom'],
  define: {
    __DSH_IM_DISABLED_CHANNELS__: JSON.stringify(selection.disabled),
  },
  write: false,
  minify: process.env.NODE_ENV === 'production',
  legalComments: 'none',
  metafile: true,
});
const bundled = result.outputFiles?.[0]?.text;
if (!bundled) throw new Error('esbuild did not produce a client bundle');

const wrapped = `window.__ModuleLoader__.load({
  id: ${JSON.stringify(loaderId)},
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
${bundled}
    return module.exports;
  }
});
`;
await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, wrapped, 'utf8');
await mkdir(resolve(packageRoot, '.build'), { recursive: true });
await writeFile(resolve(packageRoot, '.build/client-metafile.json'), JSON.stringify(result.metafile));
console.log(`Wrote ${outputPath} (${describeSelection(selection)})`);
