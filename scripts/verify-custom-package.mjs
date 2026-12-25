import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';

const manifest = JSON.parse(await readFile('package.json', 'utf8'));
assert.equal(manifest.name, '@alien/dsh-im-feishu');
const cordis = await readFile('cordis.patch.yml', 'utf8');
assert.match(cordis, /id: alien-dsh-im-feishu/);
assert.match(cordis, /name: '@alien\/dsh-im-feishu'/);
for (const name of Object.keys(manifest.dependencies)) {
  assert.ok(['@cursor/sdk', 'qrcode', 'undici'].includes(name), `Unexpected runtime dependency: ${name}`);
}
for (const side of ['host', 'client']) {
  const meta = JSON.parse(await readFile(`.build/${side}-metafile.json`, 'utf8'));
  for (const path of Object.keys(meta.inputs)) {
    if (/^(?:src|plugin-src\/(?:host|client))\/channels\//.test(path)) {
      assert.ok(/\/channels\/(?:shared|feishu)\//.test(path),
        `Unexpected channel in ${side} bundle: ${path}`);
    }
  }
}
const client = await readFile('lib/client.js', 'utf8');
assert.match(client, /id: "@alien\/dsh-im-feishu"/);
assert.ok(!client.includes('UpdatePanel'), 'The upstream installer must not appear in the UI');
const host = await readFile('lib/index.js', 'utf8');
assert.ok(!host.includes('registry.npmjs.org/@xmanrui'), 'Upstream update URL remains');
const packed = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { encoding: 'utf8' });
if (packed.status !== 0) throw new Error(packed.stderr || packed.stdout);
const [archive] = JSON.parse(packed.stdout);
assert.deepEqual(Object.keys(manifest.bin), ['alien-bot-cli']);
for (const name of Object.keys(manifest.bin)) {
  const entry=archive.files.find(file=>file.path===manifest.bin[name]);
  assert.ok(entry && (entry.mode & 0o111), `Missing executable: ${name}`);
}
assert.ok(archive.files.some((file) => file.path === 'lib/index.js'));
assert.ok(archive.files.some((file) => file.path === 'lib/client.js'));
assert.ok(archive.files.some((file) => file.path === 'repo-reader/check-access.py'));
for(const path of ['repo-reader/platform_ops.py','repo-reader/platform_worker.py','cli/repo-commands.mjs']){
  assert.ok(archive.files.some(file=>file.path===path),'Missing repository command component: '+path);
}
assert.equal(manifest.icon, './assets/alien-buddy-app.png');
for (const [path, size] of [['assets/alien-buddy-card.png', 96], ['assets/alien-buddy-app.png', 240]]) {
  assert.ok(archive.files.some((file) => file.path === path), `Missing packaged icon: ${path}`);
  const png = await readFile(path);
  assert.equal(png.readUInt32BE(16), size, `Unexpected icon width: ${path}`);
  assert.equal(png.readUInt32BE(20), size, `Unexpected icon height: ${path}`);
}
assert.ok(!archive.files.some((file) => file.path === 'assets/alien-buddy-master.png'),
  'The design master must remain outside the runtime package');
assert.ok(!archive.files.some((file) => /^(?:src|plugin-src|bin|node_modules|\.build)\//.test(file.path)),
  'Source archive, upstream installer or local build data leaked into the package');
console.log(`Verified ${manifest.name}: Feishu-only bundles, ${archive.files.length} package files.`);
