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
