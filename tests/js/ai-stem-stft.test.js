import assert from 'node:assert/strict';
import test from 'node:test';

import { createMdxStftProcessor, separateSongWithChunkedInference } from '../../public/js/mdx-stft.js';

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
