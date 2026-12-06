import assert from 'node:assert/strict';
import test from 'node:test';

import { createMdxStftProcessor, separateSongWithChunkedInference } from '../../public/js/mdx-stft.js';
import {
  alignDualStemsToSlice,
  planOverlappingSlices,
  stitchOverlappingStemSlices,
} from '../../public/js/ai-vocal-client.js';

test('7680-point mixed-radix (15x512) MDX-Net STFT -> iSTFT reconstructs stereo audio with >95 dB precision', () => {
  const proc = createMdxStftProcessor({
    nFft: 7680,
    hopLength: 1024,
    dimF: 3072,
    dimT: 256,
    compensate: 1.0,
  });

  assert.equal(proc.chunkSize, 261120);
  const sr = 44100;
  const left = new Float32Array(proc.chunkSize);
  const right = new Float32Array(proc.chunkSize);

  for (let i = 0; i < proc.chunkSize; i++) {
    left[i] =
      0.35 * Math.sin((2 * Math.PI * 220 * i) / sr) +
      0.25 * Math.sin((2 * Math.PI * 1450 * i) / sr) +
      0.15 * Math.cos((2 * Math.PI * 6400 * i) / sr);
    right[i] =
      0.30 * Math.cos((2 * Math.PI * 330 * i) / sr) -
      0.22 * Math.sin((2 * Math.PI * 2100 * i) / sr) +
      0.18 * Math.sin((2 * Math.PI * 8200 * i) / sr);
  }

  const tensor = new Float32Array(proc.tensorLength);
  const outL = new Float32Array(proc.chunkSize);
  const outR = new Float32Array(proc.chunkSize);

  proc.encodeStereoChunkToTensor(left, right, tensor);
  proc.decodeTensorToStereoChunk(tensor, outL, outR);

  let maxErrL = 0;
  let maxErrR = 0;
  // Interior region well clear of boundary reflect-pad edge
  for (let i = 4096; i < proc.chunkSize - 4096; i++) {
    maxErrL = Math.max(maxErrL, Math.abs(left[i] - outL[i]));
    maxErrR = Math.max(maxErrR, Math.abs(right[i] - outR[i]));
  }

  assert.ok(maxErrL < 1e-5, `Expected L STFT->iSTFT error < 1e-5, got ${maxErrL}`);
  assert.ok(maxErrR < 1e-5, `Expected R STFT->iSTFT error < 1e-5, got ${maxErrR}`);
});

test('chunked MDX-Net overlap-add crossfades multi-chunk songs seamlessly with zero boundary discontinuity', async () => {
  const sr = 44100;
  const totalLen = sr * 8; // 8 seconds (> 1 chunk of 5.92s -> exercises multi-chunk overlap-add)
  const left = new Float32Array(totalLen);
  const right = new Float32Array(totalLen);

  for (let i = 0; i < totalLen; i++) {
    left[i] = 0.4 * Math.sin((2 * Math.PI * 440 * i) / sr);
    right[i] = 0.35 * Math.cos((2 * Math.PI * 880 * i) / sr);
  }

  let chunksProcessed = 0;
  const { vocalL, vocalR } = await separateSongWithChunkedInference({
    left,
    right,
    modelSpec: {
      nFft: 7680,
      hopLength: 1024,
      dimF: 3072,
      dimT: 256,
      compensate: 1.0,
      chunkOverlap: 0.2,
    },
    runModelChunk: async (inTensor) => {
      chunksProcessed++;
      // Identity neural pass: output = 0.5 * input
      const out = new Float32Array(inTensor.length);
      for (let i = 0; i < inTensor.length; i++) out[i] = inTensor[i] * 0.5;
      return out;
    },
  });

  assert.ok(chunksProcessed >= 2, `Expected >=2 overlapping chunks for 8s song, got ${chunksProcessed}`);
  assert.equal(vocalL.length, totalLen);
  assert.equal(vocalR.length, totalLen);

  let maxSeamErrL = 0;
  let maxSeamErrR = 0;
  for (let i = 4096; i < totalLen - 4096; i++) {
    maxSeamErrL = Math.max(maxSeamErrL, Math.abs(vocalL[i] - left[i] * 0.5));
    maxSeamErrR = Math.max(maxSeamErrR, Math.abs(vocalR[i] - right[i] * 0.5));
  }

  assert.ok(maxSeamErrL < 1e-4, `Expected seamless L overlap-add (<1e-4), got ${maxSeamErrL}`);
  assert.ok(maxSeamErrR < 1e-4, `Expected seamless R overlap-add (<1e-4), got ${maxSeamErrR}`);
});

test('AI Studio multi-slice stitcher strips MP3 codec silence padding and crossfades with zero gaps', () => {
  const sr = 44100;
  const totalSamples = sr * 52; // 52s song -> 3 overlapping ~22s slices
  const trueVocL = new Float32Array(totalSamples);
  const trueVocR = new Float32Array(totalSamples);
  const trueMusL = new Float32Array(totalSamples);
  const trueMusR = new Float32Array(totalSamples);
  const mixL = new Float32Array(totalSamples);
  const mixR = new Float32Array(totalSamples);

  for (let n = 0; n < totalSamples; n++) {
    // Continuous singing + continuous bass/music across all slice boundaries (including instrumental intro)
    const vocEnv = n < sr * 6 ? 0.0 : 0.35;
    const vL = vocEnv * Math.sin((2 * Math.PI * 523.25 * n) / sr);
    const vR = vocEnv * Math.cos((2 * Math.PI * 659.25 * n) / sr);
    const mL = 0.4 * Math.sin((2 * Math.PI * 110 * n) / sr) + 0.15 * Math.sin((2 * Math.PI * 1760 * n) / sr);
    const mR = 0.4 * Math.cos((2 * Math.PI * 110 * n) / sr) + 0.15 * Math.cos((2 * Math.PI * 2217 * n) / sr);
    trueVocL[n] = vL;
    trueVocR[n] = vR;
    trueMusL[n] = mL;
    trueMusR[n] = mR;
    mixL[n] = vL + mL;
    mixR[n] = vR + mR;
  }

  const makeBuf = (ch0, ch1) => ({
    sampleRate: sr,
    length: ch0.length,
    duration: ch0.length / sr,
    numberOfChannels: 2,
    getChannelData: (c) => (c === 0 ? ch0 : ch1),
  });

  const plan = planOverlappingSlices(totalSamples, sr, 22, 1.0, 0.25);
  assert.equal(plan.length, 3, 'Expected 3 overlapping slices for 52s track');

  // Simulate realistic LAME + FFmpeg MP3 encoder/decoder silence padding (~51ms start + ~52ms mid + ~21ms end)
  const lameStartPad = 1152;
  const lameEndPad = 1152;
  const ffmpegStartPad = 1105;
  const ffmpegEndPad = 940;

  const alignedSlices = plan.map((p, idx) => {
    const L = p.rawEnd - p.rawStart;
    const sliceMixBuf = makeBuf(mixL.slice(p.rawStart, p.rawEnd), mixR.slice(p.rawStart, p.rawEnd));

    const lambdaStemLen = lameStartPad + L + lameEndPad;
    const totalMp3DecodedLen = ffmpegStartPad + lambdaStemLen * 2 + ffmpegEndPad;
    const decL = new Float32Array(totalMp3DecodedLen);
    const decR = new Float32Array(totalMp3DecodedLen);

    const vocOffset = ffmpegStartPad + lameStartPad;
    const musOffset = ffmpegStartPad + lambdaStemLen + lameStartPad;
    decL.set(trueVocL.subarray(p.rawStart, p.rawEnd), vocOffset);
    decR.set(trueVocR.subarray(p.rawStart, p.rawEnd), vocOffset);
    decL.set(trueMusL.subarray(p.rawStart, p.rawEnd), musOffset);
    decR.set(trueMusR.subarray(p.rawStart, p.rawEnd), musOffset);

    // Test both WITH x-stem-samples header AND WITHOUT header (fallback path on slice 0)
    const headerVal = idx === 0 ? 0 : lambdaStemLen;
    const aligned = alignDualStemsToSlice(sliceMixBuf, makeBuf(decL, decR), headerVal);
    assert.equal(aligned.lagVoc, vocOffset, `Slice ${idx} vocal MP3 delay should be stripped to exact sample`);
    assert.equal(aligned.lagMus, musOffset, `Slice ${idx} music MP3 delay should be stripped to exact sample`);
    return aligned;
  });

  const { vocalBuffer, musicBuffer } = stitchOverlappingStemSlices(alignedSlices, plan, totalSamples, sr, 2);
  assert.equal(vocalBuffer.length, totalSamples);
  assert.equal(musicBuffer.length, totalSamples);

  let maxVocErr = 0;
  let maxMusErr = 0;
  for (let n = 0; n < totalSamples; n++) {
    maxVocErr = Math.max(maxVocErr, Math.abs(vocalBuffer.getChannelData(0)[n] - trueVocL[n]));
    maxMusErr = Math.max(maxMusErr, Math.abs(musicBuffer.getChannelData(0)[n] - trueMusL[n]));
  }
  assert.ok(maxVocErr < 1e-6, `Expected zero-gap vocal stitching (<1e-6), got ${maxVocErr}`);
  assert.ok(maxMusErr < 1e-6, `Expected zero-gap music stitching (<1e-6), got ${maxMusErr}`);
});
