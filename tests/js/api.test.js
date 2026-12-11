import test from 'node:test';
import assert from 'node:assert/strict';
import { activateLicense, recoverProPass, verifyLicense, requestJSON } from '../../public/js/api.js';
import { applyConfigDefaults, seedClipsForDuration } from '../../public/js/configuration.js';
import { cleanBaseName, computeTargetBitrate, escapeHTML } from '../../public/js/processing.js';
import { state } from '../../public/js/state.js';

const response = (data, status = 200) => async () => new Response(JSON.stringify(data), { status });
const future = Math.floor(Date.now() / 1000) + 3600;

test('license activation requires a valid, unexpired server response', async () => {
  const data = { ok: true, token: 'signed-token', expires_at: future, plan: 'Pro' };
  assert.deepEqual(await activateLicense('key', response(data)), data);
  for (const invalid of [{}, { ...data, expires_at: 1 }, { ...data, token: null }, { ...data, ok: false }]) {
    await assert.rejects(activateLicense('key', response(invalid)), /invalid license response/);
    await assert.rejects(recoverProPass({ payment_id: 'pay_12345678' }, response(invalid)), /invalid recovery response/);
  }
  assert.deepEqual(await recoverProPass({ payment_id: 'pay_12345678' }, response(data)), data);
});

test('license failures never return offline Pro access', async () => {
  const offline = async () => { throw new Error('offline'); };
  await assert.rejects(activateLicense('PUREMP3-PRO-DEMO', offline), /offline/);
  await assert.rejects(verifyLicense('LOCAL-PRO-123', offline), /offline/);
  await assert.rejects(activateLicense('wrong', response({ error: 'Invalid key' }, 400)), /Invalid key/);
  assert.equal(await verifyLicense('invalid', response({ valid: false })), null);
  assert.equal(await verifyLicense('expired', response({ valid: true, expires_at: 1 })), null);
  assert.deepEqual(await verifyLicense('valid', response({ valid: true, expires_at: future })),
    { valid: true, expires_at: future });
});

test('API helper sends JSON and surfaces HTTP and parsing failures', async () => {
  await requestJSON('/api/test', { value: 1 }, async (path, options) => {
    assert.equal(path, '/api/test');
    assert.equal(options.method, 'POST');
    assert.equal(options.body, '{"value":1}');
    assert.equal(options.headers['Content-Type'], 'application/json');
    assert.ok(options.signal instanceof AbortSignal);
    return new Response('{}');
  });
  await assert.rejects(requestJSON('/api/test', {}, response({}, 503)), /503/);
  await assert.rejects(requestJSON('/api/test', {}, async () => new Response('<html>')), SyntaxError);
});

test('configuration drives defaults and clip ratios after module extraction', () => {
  globalThis.PureAudioEngine = { formatDuration: (seconds) => `seconds:${seconds}` };
  applyConfigDefaults({
    tools: [{ id: 'compress' }],
    audioDefaults: {
      defaultBitrate: 320,
      compressTargetsMB: [{ mb: 10, default: true }],
      initialClipRatios: [{ startRatio: 0.1, endRatio: 0.5 }],
    },
  });
  assert.equal(state.bitrate, 320);
  assert.equal(state.compressTargetMB, 10);
  seedClipsForDuration(60);
  assert.deepEqual(state.clips, [{ id: 1, start: 'seconds:6', end: 'seconds:30' }]);
});

test('bitrate computation preserves configured tiers and compression behavior', () => {
  state.config = { audioDefaults: { bitrates: [{ kbps: 128 }, { kbps: 320 }, { kbps: 192 }] } };
  state.activeTool = { id: 'cutter' };
  state.bitrate = 192;
  assert.deepEqual(computeTargetBitrate(60), { kbps: 192, forceMono: false });
  state.activeTool = { id: 'compress' };
  state.compressTargetMB = 5;
  assert.deepEqual(computeTargetBitrate(600), { kbps: 64, forceMono: true });
  assert.deepEqual(computeTargetBitrate(60), { kbps: 320, forceMono: false });
});

test('untrusted display strings cannot become markup', () => {
  assert.equal(escapeHTML('"><img src=x onerror=alert(1)>'), '&quot;&gt;&lt;img src=x onerror=alert(1)&gt;');
  assert.equal(cleanBaseName('<script>.wav'), 'script');
});
