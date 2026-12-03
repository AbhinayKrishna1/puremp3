import test from 'node:test';
import assert from 'node:assert/strict';
import { createFFmpegDecoder } from '../../public/js/ffmpeg-decoder.js';

function fakeEngine(overrides = {}) {
  const calls = [];
  return {
    calls,
    async load(config, options) {
      assert.match(config.coreURL, /\/vendor\/ffmpeg-core\/ffmpeg-core\.js$/);
      assert.match(config.wasmURL, /\/vendor\/ffmpeg-core\/ffmpeg-core\.wasm$/);
      assert.ok(options.signal instanceof AbortSignal);
      calls.push('load');
    },
    async writeFile(name, bytes) {
      calls.push(['write', name, [...bytes]]);
    },
    async exec(args, timeout) {
      calls.push(['exec', args]);
      assert.ok(timeout > 0);
      return 0;
    },
    async readFile(name) {
      calls.push(['read', name]);
      return new Uint8Array(100).fill(1).subarray(10, 90);
    },
    terminate() { calls.push('terminate'); },
    ...overrides,
  };
}

const localAsset = new URL('../../public/vendor/ffmpeg-core/ffmpeg-core.wasm', import.meta.url).href;
const withEngine = (ffmpeg, wasmURL = localAsset) => async () => ({ ffmpeg, wasmURL });

test('fallback extracts only the first audio track, returns the exact bytes, and releases the worker', async () => {
  const ffmpeg = fakeEngine();
  const statuses = [];
  const decode = createFFmpegDecoder(withEngine(ffmpeg));
  const output = await decode(new Uint8Array([1, 2, 3]).buffer, '../../clip.MOV', (s) => statuses.push(s));
  assert.equal(output.byteLength, 80);
  assert.deepEqual(ffmpeg.calls[1], ['write', 'input.mov', [1, 2, 3]]);
  const args = ffmpeg.calls.find((call) => call[0] === 'exec')[1];
  assert.equal(args[args.indexOf('-map') + 1], '0:a:0');
  assert.equal(args[args.indexOf('-protocol_whitelist') + 1], 'file');
  assert.ok(args.includes('-vn'));
  assert.equal(ffmpeg.calls.at(-1), 'terminate');
  assert.match(statuses[0], /stays on this device/);
  assert.match(statuses[1], /Extracting audio/);
});

test('failed decoding and missing audio never produce success output and always release memory', async () => {
  for (const overrides of [
    { async exec() { return 1; } },
    { async readFile() { return new Uint8Array(44); } },
    { async readFile() { return 'not audio'; } },
    { async writeFile() { throw new Error('out of memory'); } },
  ]) {
    const ffmpeg = fakeEngine(overrides);
    await assert.rejects(createFFmpegDecoder(withEngine(ffmpeg))(new ArrayBuffer(8), 'clip.mov'),
      /could not extract audio|no decoded audio|out of memory/);
    assert.equal(ffmpeg.calls.at(-1), 'terminate');
  }
});

test('load failures terminate the worker and retry creates a fresh engine', async () => {
  const first = fakeEngine({ async load() { throw new Error('WASM load failed'); } });
  const second = fakeEngine();
  const engines = [first, second];
  const decode = createFFmpegDecoder(async () => ({ ffmpeg: engines.shift(), wasmURL: localAsset }));
  await assert.rejects(decode(new ArrayBuffer(8), 'first.mov'), /WASM load failed/);
  assert.equal(first.calls.at(-1), 'terminate');
  assert.equal((await decode(new ArrayBuffer(8), 'second.mov')).byteLength, 80);
  assert.equal(second.calls.at(-1), 'terminate');
});

test('concurrent fallback requests run serially rather than multiplying WASM workers', async () => {
  let release;
  const blocked = new Promise((resolve) => { release = resolve; });
  let active = 0;
  let maximum = 0;
  const decode = createFFmpegDecoder(async () => {
    active++;
    maximum = Math.max(maximum, active);
    const ffmpeg = fakeEngine({
      async exec() { await blocked; return 0; },
      terminate() { active--; },
    });
    return { ffmpeg, wasmURL: localAsset };
  });
  const first = decode(new ArrayBuffer(8), 'one.mov');
  const second = decode(new ArrayBuffer(8), 'two.mov');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(active, 1);
  release();
  await Promise.all([first, second]);
  assert.equal(maximum, 1);
  assert.equal(active, 0);
});

test('Cloudflare build passes the configured CDN WASM URL to the worker', async () => {
  const cdn = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm/ffmpeg-core.wasm';
  const ffmpeg = fakeEngine({
    async load(config) {
      assert.equal(config.wasmURL, cdn);
    },
  });
  const output = await createFFmpegDecoder(withEngine(ffmpeg, cdn))(new ArrayBuffer(8), 'clip.mov');
  assert.equal(output.byteLength, 80);
  assert.equal(ffmpeg.calls.at(-1), 'terminate');
});
