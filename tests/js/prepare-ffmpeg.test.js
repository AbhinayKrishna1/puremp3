import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

test('local and Cloudflare builds produce the correct WASM URL and assets', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'puremp3-ffmpeg-build-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
  mkdirSync(path.join(root, 'scripts'), { recursive: true });
  copyFileSync(new URL('../../scripts/prepare-ffmpeg.mjs', import.meta.url),
    path.join(root, 'scripts/prepare-ffmpeg.mjs'));
  for (const [name, version, files] of [
    ['ffmpeg', '0.12.15', ['index.js', 'worker.js']],
    ['core', '0.12.10', ['ffmpeg-core.js', 'ffmpeg-core.wasm']],
  ]) {
    const pkg = path.join(root, 'node_modules/@ffmpeg', name);
    mkdirSync(path.join(pkg, 'dist/esm'), { recursive: true });
    writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ version, license: 'test' }));
    for (const file of files) writeFileSync(path.join(pkg, 'dist/esm', file), `fixture:${file}`);
  }
  const prepare = (...args) => execFileSync(process.execPath,
    [path.join(root, 'scripts/prepare-ffmpeg.mjs'), ...args], { encoding: 'utf8' });
  const target = path.join(root, 'public/vendor/ffmpeg-core');
  const config = path.join(target, 'wasm-url.js');
  const wasm = path.join(target, 'ffmpeg-core.wasm');

  prepare();
  assert.equal(readFileSync(wasm, 'utf8'), 'fixture:ffmpeg-core.wasm');
  assert.match(readFileSync(config, 'utf8'), /new URL\('\.\/ffmpeg-core\.wasm', import\.meta\.url\)/);
  prepare('--cloudflare');
  assert.equal(existsSync(wasm), false);
  assert.ok(existsSync(path.join(target, 'ffmpeg-core.js')));
  const cloudConfig = await import(`${pathToFileURL(config).href}?cloud`);
  assert.equal(cloudConfig.wasmURL,
    'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm/ffmpeg-core.wasm');
  prepare();
  assert.equal(readFileSync(wasm, 'utf8'), 'fixture:ffmpeg-core.wasm');
});
