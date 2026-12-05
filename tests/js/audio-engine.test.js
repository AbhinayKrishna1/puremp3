import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function engine(lamejs) {
  const window = { lamejs };
  vm.runInNewContext(readFileSync(new URL('../../public/js/audio-engine.js', import.meta.url), 'utf8'),
    { window, Blob, TextEncoder, setTimeout });
  return window.PureAudioEngine;
}

const samples = () => ({
  numberOfChannels: 1, sampleRate: 44100, length: 4,
  getChannelData: () => new Float32Array([-1, -0.5, 0.5, 1]),
});

test('missing MP3 encoder rejects without a WAV result or success progress', async () => {
  const progress = [];
  await assert.rejects(engine().encodeAudioToMp3(samples(), 192, false, (p) => progress.push(p)),
    /MP3 encoding is unavailable/);
  assert.deepEqual(progress, []);
});

test('encoder exceptions and empty output produce explicit encoding errors', async () => {
  class BrokenEncoder {
    constructor() { throw new Error('encoder crashed'); }
  }
  await assert.rejects(engine({ Mp3Encoder: BrokenEncoder }).encodeAudioToMp3(samples(), 192),
    /MP3 encoding failed: encoder crashed/);
  class EmptyEncoder {
    encodeBuffer() { return []; }
    flush() { return []; }
  }
  await assert.rejects(engine({ Mp3Encoder: EmptyEncoder }).encodeAudioToMp3(samples(), 192),
    /no MP3 data/);
});

test('MP3 encoding converts PCM, flushes data and reports completion', async () => {
  const progress = [];
  class Encoder {
    constructor(channels, sampleRate, bitrate) {
      assert.deepEqual([channels, sampleRate, bitrate], [1, 44100, 192]);
    }
    encodeBuffer(pcm) {
      assert.deepEqual(Array.from(pcm), [-32768, -16384, 16383, 32767]);
      return new Uint8Array([0xff, 0xfb]);
    }
    flush() { return new Uint8Array([1, 2]); }
  }
  const result = await engine({ Mp3Encoder: Encoder })
    .encodeAudioToMp3(samples(), 192, false, (p) => progress.push(p));
  assert.equal(result.ext, 'mp3');
  assert.equal(result.blob.type, 'audio/mpeg');
  assert.deepEqual([...new Uint8Array(await result.blob.arrayBuffer())], [0xff, 0xfb, 1, 2]);
  assert.equal(progress.at(-1), 100);
});

test('audio helpers and ZIP output remain usable independently of the app', async () => {
  const audio = engine();
  assert.equal(audio.parseTimestamp('1:20'), 80);
  assert.equal(audio.parseTimestamp('1.20'), 80);
  assert.equal(audio.formatDuration(3661), '1:01:01');
  const blob = await audio.createZipArchive([{ filename: 'clip.mp3', blob: new Blob(['mp3']) }]);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint32(bytes.length - 22, true), 0x06054b50);
  assert.equal(view.getUint16(bytes.length - 12, true), 1);
  assert.equal(new TextDecoder().decode(bytes.subarray(30, 38)), 'clip.mp3');
});

function measureSineEnergyAtFreq(signal, freqHz, sampleRate, skipSamples = 4096) {
  let re = 0;
  let im = 0;
  const count = signal.length - skipSamples;
  for (let i = skipSamples; i < signal.length; i++) {
    const angle = (2 * Math.PI * freqHz * i) / sampleRate;
    re += signal[i] * Math.cos(angle);
    im -= signal[i] * Math.sin(angle);
  }
  return Math.hypot(re, im) / Math.max(1, count);
}

test('removeVocalsKaraoke cancels center vocals while preserving sub-bass and stereo instruments', () => {
  const audio = engine();
  const sr = 44100;
  const len = sr; // 1 second
  const chL = new Float32Array(len);
  const chR = new Float32Array(len);

  for (let i = 0; i < len; i++) {
    const bass80 = 0.28 * Math.sin((2 * Math.PI * 80 * i) / sr);
    const vocal1000 = 0.32 * Math.sin((2 * Math.PI * 1000 * i) / sr);
    const sideGuitar2200 = 0.25 * Math.sin((2 * Math.PI * 2200 * i) / sr);
    chL[i] = bass80 + vocal1000 + sideGuitar2200;
    chR[i] = bass80 + vocal1000 - sideGuitar2200;
  }

  const mix = {
    numberOfChannels: 2,
    sampleRate: sr,
    length: len,
    duration: 1,
    getChannelData: (c) => (c === 0 ? chL : chR),
  };

  const karaoke = audio.removeVocalsKaraoke(mix, 'max');
  const outL = karaoke.getChannelData(0);

  const inVocal = measureSineEnergyAtFreq(chL, 1000, sr);
  const outVocal = measureSineEnergyAtFreq(outL, 1000, sr);
  const inBass = measureSineEnergyAtFreq(chL, 80, sr);
  const outBass = measureSineEnergyAtFreq(outL, 80, sr);
  const inSide = measureSineEnergyAtFreq(chL, 2200, sr);
  const outSide = measureSineEnergyAtFreq(outL, 2200, sr);

  assert.ok(outVocal < inVocal * 0.05, `Expected >26 dB center vocal cut, got ${outVocal / inVocal}`);
  assert.ok(outBass > inBass * 0.55, `Expected sub-bass preserved, got ${outBass / inBass}`);
  assert.ok(outSide > inSide * 0.95, `Expected stereo guitar preserved, got ${outSide / inSide}`);
});

test('isolateVocalsRemoveMusic suppresses wide stereo music and sub-bass while keeping center vocals', () => {
  const audio = engine();
  const sr = 44100;
  const len = sr;
  const chL = new Float32Array(len);
  const chR = new Float32Array(len);

  // Pure stereo accompaniment + sub-bass + hi-hat vs pure center vocal
  for (let i = 0; i < len; i++) {
    const sub55 = 0.35 * Math.sin((2 * Math.PI * 55 * i) / sr);
    const cymbal11k = 0.25 * Math.sin((2 * Math.PI * 11000 * i) / sr);
    const wideSynth = 0.35 * Math.sin((2 * Math.PI * 1800 * i) / sr);
    chL[i] = sub55 + cymbal11k + wideSynth;
    chR[i] = sub55 + cymbal11k - wideSynth;
  }
  const backingOnly = {
    numberOfChannels: 2,
    sampleRate: sr,
    length: len,
    duration: 1,
    getChannelData: (c) => (c === 0 ? chL : chR),
  };
  const isolatedBacking = audio.isolateVocalsRemoveMusic(backingOnly, 'speech');
  const isoBackL = isolatedBacking.getChannelData(0);

  assert.ok(
    measureSineEnergyAtFreq(isoBackL, 1800, sr) < measureSineEnergyAtFreq(chL, 1800, sr) * 0.12,
    'Wide stereo backing music should be strongly attenuated'
  );
  assert.ok(
    measureSineEnergyAtFreq(isoBackL, 55, sr) < measureSineEnergyAtFreq(chL, 55, sr) * 0.25,
    'Sub-bass rumble should be rolled off'
  );
  assert.ok(
    measureSineEnergyAtFreq(isoBackL, 11000, sr) < measureSineEnergyAtFreq(chL, 11000, sr) * 0.15,
    'High cymbal shimmer should be rolled off'
  );

  // Verify center vocal passes cleanly with full energy
  const vL = new Float32Array(len);
  const vR = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const v = 0.3 * Math.sin((2 * Math.PI * 1200 * i) / sr);
    vL[i] = v;
    vR[i] = v;
  }
  const vocalTrack = {
    numberOfChannels: 2,
    sampleRate: sr,
    length: len,
    duration: 1,
    getChannelData: (c) => (c === 0 ? vL : vR),
  };
  const isolatedVocal = audio.isolateVocalsRemoveMusic(vocalTrack, 'singing');
  assert.ok(
    measureSineEnergyAtFreq(isolatedVocal.getChannelData(0), 1200, sr) >
      measureSineEnergyAtFreq(vL, 1200, sr) * 0.85,
    'Center vocal energy should pass through cleanly'
  );
});
