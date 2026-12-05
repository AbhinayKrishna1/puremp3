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

test('removeVocalsKaraoke cancels center vocals while preserving sub-bass, drums, and stereo instruments (plus dual-mono fallback)', async () => {
  const audio = engine();
  const sr = 44100;
  const len = sr; // 1 second
  const chL = new Float32Array(len);
  const chR = new Float32Array(len);

  for (let i = 0; i < len; i++) {
    const bass80 = 0.28 * Math.sin((2 * Math.PI * 80 * i) / sr);
    const vocal1000 = 0.30 * Math.sin((2 * Math.PI * 1000 * i) / sr);
    const vocal2600 = 0.18 * Math.sin((2 * Math.PI * 2600 * i) / sr);
    const sideGuitar2200 = 0.25 * Math.sin((2 * Math.PI * 2200 * i) / sr);
    chL[i] = bass80 + vocal1000 + vocal2600 + sideGuitar2200;
    chR[i] = bass80 + vocal1000 + vocal2600 - sideGuitar2200;
  }

  const mix = {
    numberOfChannels: 2,
    sampleRate: sr,
    length: len,
    duration: 1,
    getChannelData: (c) => (c === 0 ? chL : chR),
  };

  // Test balanced karaoke (not just max!) so real default preset is verified
  const karaoke = await audio.removeVocalsKaraoke(mix, 'balanced');
  const outL = karaoke.getChannelData(0);

  const inVocal1k = measureSineEnergyAtFreq(chL, 1000, sr);
  const outVocal1k = measureSineEnergyAtFreq(outL, 1000, sr);
  const inVocal2k6 = measureSineEnergyAtFreq(chL, 2600, sr);
  const outVocal2k6 = measureSineEnergyAtFreq(outL, 2600, sr);
  const inBass = measureSineEnergyAtFreq(chL, 80, sr);
  const outBass = measureSineEnergyAtFreq(outL, 80, sr);
  const inSide = measureSineEnergyAtFreq(chL, 2200, sr);
  const outSide = measureSineEnergyAtFreq(outL, 2200, sr);

  assert.ok(outVocal1k < inVocal1k * 0.08, `Expected strong 1 kHz vocal cancellation in balanced mode, got ${outVocal1k / inVocal1k}`);
  assert.ok(outVocal2k6 < inVocal2k6 * 0.08, `Expected strong 2.6 kHz vocal cancellation in balanced mode, got ${outVocal2k6 / inVocal2k6}`);
  assert.ok(outBass > inBass * 0.85, `Expected zero-phase sub-bass preserved, got ${outBass / inBass}`);
  assert.ok(outSide > inSide * 0.95, `Expected stereo guitar preserved, got ${outSide / inSide}`);

  // Dual-mono MP3 fallback (L === R) must still suppress sustained vocal harmonics while keeping bass
  const dualMonoCh = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    dualMonoCh[i] = 0.3 * Math.sin((2 * Math.PI * 80 * i) / sr) + 0.35 * Math.sin((2 * Math.PI * 1100 * i) / sr);
  }
  const dualMonoMix = {
    numberOfChannels: 2,
    sampleRate: sr,
    length: len,
    duration: 1,
    getChannelData: () => dualMonoCh,
  };
  const dmOut = await audio.removeVocalsKaraoke(dualMonoMix, 'balanced');
  assert.equal(dmOut.isTrueStereoMix, false);
  assert.ok(
    measureSineEnergyAtFreq(dmOut.getChannelData(0), 1100, sr) <
      measureSineEnergyAtFreq(dualMonoCh, 1100, sr) * 0.25,
    'Dual-mono HPSS fallback should attenuate sustained vocal harmonic'
  );
  assert.ok(
    measureSineEnergyAtFreq(dmOut.getChannelData(0), 80, sr) >
      measureSineEnergyAtFreq(dualMonoCh, 80, sr) * 0.85,
    'Dual-mono fallback should preserve 80 Hz bassline'
  );
});

test('isolateVocalsRemoveMusic separates SIMULTANEOUS voice + stereo guitar + sub-bass + hi-hats', async () => {
  const audio = engine();
  const sr = 44100;
  const len = sr;
  const chL = new Float32Array(len);
  const chR = new Float32Array(len);

  // Simultaneous full-band song mix: singer + sub-bass + wide guitar + hi-hat all playing at the exact same moment!
  for (let i = 0; i < len; i++) {
    const sub60 = 0.30 * Math.sin((2 * Math.PI * 60 * i) / sr);
    const voice1150 = 0.28 * Math.sin((2 * Math.PI * 1150 * i) / sr);
    const wideGuitar1850 = 0.32 * Math.sin((2 * Math.PI * 1850 * i) / sr);
    const cymbal10k = 0.22 * Math.sin((2 * Math.PI * 10200 * i) / sr);
    chL[i] = sub60 + voice1150 + wideGuitar1850 + cymbal10k;
    chR[i] = sub60 + voice1150 - wideGuitar1850 + cymbal10k;
  }
  const simultaneousSong = {
    numberOfChannels: 2,
    sampleRate: sr,
    length: len,
    duration: 1,
    getChannelData: (c) => (c === 0 ? chL : chR),
  };

  const isolated = await audio.isolateVocalsRemoveMusic(simultaneousSong, 'singing');
  const isoL = isolated.getChannelData(0);

  const inVoice = measureSineEnergyAtFreq(chL, 1150, sr);
  const outVoice = measureSineEnergyAtFreq(isoL, 1150, sr);
  const inGuitar = measureSineEnergyAtFreq(chL, 1850, sr);
  const outGuitar = measureSineEnergyAtFreq(isoL, 1850, sr);
  const inSub = measureSineEnergyAtFreq(chL, 60, sr);
  const outSub = measureSineEnergyAtFreq(isoL, 60, sr);
  const inCymbal = measureSineEnergyAtFreq(chL, 10200, sr);
  const outCymbal = measureSineEnergyAtFreq(isoL, 10200, sr);

  assert.ok(outVoice > inVoice * 0.75, `Center voice must stay strong during simultaneous music, got ${outVoice / inVoice}`);
  assert.ok(outGuitar < inGuitar * 0.05, `Simultaneous stereo guitar must drop >26 dB, got ${outGuitar / inGuitar}`);
  assert.ok(outSub < inSub * 0.02, `Simultaneous 60 Hz sub-bass must be stripped, got ${outSub / inSub}`);
  assert.ok(outCymbal < inCymbal * 0.02, `Simultaneous 10.2 kHz cymbal must be stripped, got ${outCymbal / inCymbal}`);
});

test('recorded class (mono speech with male fundamental + formants + consonants) is suppressed at Voice 0% without auto-makeup boost, and Voice/Music % sliders mix accurately', async () => {
  const audio = engine();
  const sr = 44100;
  const len = sr;
  const classMono = new Float32Array(len);

  // Simulated recorded class: 140 Hz male voice fundamental + 700 Hz / 1850 Hz vowel formants + 4800 Hz consonant sibilance + 50 Hz classroom AC hum
  for (let i = 0; i < len; i++) {
    const roomHum50 = 0.05 * Math.sin((2 * Math.PI * 50 * i) / sr);
    const maleF0 = 0.24 * Math.sin((2 * Math.PI * 140 * i) / sr);
    const formant1 = 0.22 * Math.sin((2 * Math.PI * 700 * i) / sr);
    const formant2 = 0.16 * Math.sin((2 * Math.PI * 1850 * i) / sr);
    const consonantSibilant = 0.12 * Math.sin((2 * Math.PI * 4800 * i) / sr) * (i % 4000 < 1200 ? 1 : 0.2);
    classMono[i] = roomHum50 + maleF0 + formant1 + formant2 + consonantSibilant;
  }

  const classBuffer = {
    numberOfChannels: 1,
    sampleRate: sr,
    length: len,
    duration: 1,
    getChannelData: () => classMono,
  };

  const stems = await audio.separateVocalAndMusicStems(classBuffer);
  assert.equal(stems.isTrueStereoMix, false);

  // Voice = 0%, Music = 100% (Remove Voice mode): speech must NOT be boosted back up by makeup gain!
  const voiceRemoved = audio.mixSeparatedStems(stems, 0, 100);
  const removedData = voiceRemoved.getChannelData(0);

  for (const speechFreq of [140, 700, 1850, 4800]) {
    const inE = measureSineEnergyAtFreq(classMono, speechFreq, sr);
    const outE = measureSineEnergyAtFreq(removedData, speechFreq, sr);
    assert.ok(outE < inE * 0.06, `Expected >24 dB suppression at ${speechFreq} Hz speech band, got ${outE / inE}`);
  }

  // Voice = 100%, Music = 0% (Voice Only mode): teacher speech stays clean while 50 Hz AC/projector hum is stripped
  const voiceOnly = audio.mixSeparatedStems(stems, 100, 0);
  const voiceData = voiceOnly.getChannelData(0);
  assert.ok(
    measureSineEnergyAtFreq(voiceData, 700, sr) > measureSineEnergyAtFreq(classMono, 700, sr) * 0.9,
    'Voice 100% should preserve spoken vowel clarity'
  );
  assert.ok(
    measureSineEnergyAtFreq(voiceData, 50, sr) < measureSineEnergyAtFreq(classMono, 50, sr) * 0.05,
    'Voice 100% should strip 50 Hz AC/room hum'
  );

  // Custom percentage slider mix: 50% Voice + 0% Music scales vocal stem amplitude by 0.5x; 0% + 0% is exact silence
  const halfVoice = audio.mixSeparatedStems(stems, 50, 0);
  const ratio50 = measureSineEnergyAtFreq(halfVoice.getChannelData(0), 700, sr) / measureSineEnergyAtFreq(voiceData, 700, sr);
  assert.ok(Math.abs(ratio50 - 0.5) < 0.02, `Expected 50% slider to scale voice to 0.5x, got ${ratio50}`);

  const mutedBoth = audio.mixSeparatedStems(stems, 0, 0);
  assert.equal(Math.max(...mutedBoth.getChannelData(0).map(Math.abs)), 0, '0% Voice + 0% Music must produce exact silence');
});

test('silence remover, one-ear mono fix, and soft-clip volume booster work accurately', async () => {
  const audio = engine();
  const sr = 16000;

  // 1. One-ear audio fix preserves full amplitude when right ear is dead silent
  const leftOnly = Float32Array.from({ length: 1000 }, (_, i) => 0.4 * Math.sin((2 * Math.PI * 440 * i) / sr));
  const deadRight = new Float32Array(1000);
  const fixed = audio.applyBothEarsMonoFix({
    numberOfChannels: 2,
    sampleRate: sr,
    length: 1000,
    duration: 1000 / sr,
    getChannelData: (c) => (c === 0 ? leftOnly : deadRight),
  });
  assert.ok(Math.max(...fixed.getChannelData(1)) > 0.38, 'Right ear should match left ear without -6 dB loss');

  // 2. Volume booster amplifies quiet speech and soft-limits peaks <= 0.99
  const boosted = audio.applyVolumeBoost(
    { numberOfChannels: 1, sampleRate: sr, length: 1000, duration: 1000 / sr, getChannelData: () => leftOnly },
    3.5
  );
  const maxPeak = Math.max(...boosted.getChannelData(0));
  assert.ok(maxPeak > 0.85 && maxPeak < 1.0, `Expected soft-limited peak in (0.85, 1.0), got ${maxPeak}`);

  // 3. Silence remover strips a 1.5s dead pause between two 0.5s speech segments
  const totalLen = Math.floor(sr * 2.6);
  const speechWithPause = new Float32Array(totalLen);
  for (let i = 0; i < totalLen; i++) {
    const t = i / sr;
    const talking = (t >= 0.1 && t <= 0.6) || (t >= 2.0 && t <= 2.5);
    speechWithPause[i] = talking ? 0.3 * Math.sin(2 * Math.PI * 300 * t) : 0.0005;
  }
  const trimmed = await audio.removeDeadSilence(
    { numberOfChannels: 1, sampleRate: sr, length: totalLen, duration: 2.6, getChannelData: () => speechWithPause },
    1.0
  );
  assert.ok(trimmed.duration < 1.6 && trimmed.duration > 0.8, `Expected ~1.2s after pause removal, got ${trimmed.duration}s`);
});
