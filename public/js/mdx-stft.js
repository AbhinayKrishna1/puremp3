/**
 * Exact PyTorch-compatible STFT / iSTFT & Chunk Overlap-Add for UVR MDX-Net (ConvTDFNet).
 * Supports mixed-radix FFT sizes N = P * 2^k (e.g. 7680 = 15 * 512, 6144 = 3 * 2048, 4096 = 1 * 4096)
 * and packs stereo (L, R) into a single complex FFT for 2x throughput.
 */

export function createMixedRadixFft(N) {
  let Q = 1;
  while ((N % (Q * 2)) === 0) Q *= 2;
  const P = N / Q;

  const qBitRev = new Uint32Array(Q);
  const qBits = Math.round(Math.log2(Q));
  for (let i = 0; i < Q; i++) {
    let x = i;
    let r = 0;
    for (let b = 0; b < qBits; b++) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }
    qBitRev[i] = r;
  }

  const qHalf = Q >> 1;
  const qCos = new Float64Array(qHalf);
  const qSin = new Float64Array(qHalf);
  for (let i = 0; i < qHalf; i++) {
    const ang = (-2 * Math.PI * i) / Q;
    qCos[i] = Math.cos(ang);
    qSin[i] = Math.sin(ang);
  }

  // Twiddle factors W_N^(n0 * k1) for n0 in [0..P-1], k1 in [0..Q-1]
  const twCos = new Float64Array(P * Q);
  const twSin = new Float64Array(P * Q);
  for (let n0 = 0; n0 < P; n0++) {
    for (let k1 = 0; k1 < Q; k1++) {
      const ang = (-2 * Math.PI * n0 * k1) / N;
      twCos[n0 * Q + k1] = Math.cos(ang);
      twSin[n0 * Q + k1] = Math.sin(ang);
    }
  }

  // P-point DFT matrix W_P^(k0 * n0) (P = 15 -> 225 entries)
  const pCos = new Float64Array(P * P);
  const pSin = new Float64Array(P * P);
  for (let k0 = 0; k0 < P; k0++) {
    for (let n0 = 0; n0 < P; n0++) {
      const ang = (-2 * Math.PI * k0 * n0) / P;
      pCos[k0 * P + n0] = Math.cos(ang);
      pSin[k0 * P + n0] = Math.sin(ang);
    }
  }

  const subRe = new Float64Array(P * Q);
  const subIm = new Float64Array(P * Q);
  const colRe = new Float64Array(P);
  const colIm = new Float64Array(P);

  function fftRadix2Slice(offset) {
    for (let len = 2; len <= Q; len <<= 1) {
      const half = len >> 1;
      const step = Q / len;
      for (let i = 0; i < Q; i += len) {
        const base = offset + i;
        for (let j = 0; j < half; j++) {
          const tw = j * step;
          const wr = qCos[tw];
          const wi = qSin[tw];
          const a = base + j;
          const b = a + half;
          const tr = wr * subRe[b] - wi * subIm[b];
          const ti = wr * subIm[b] + wi * subRe[b];
          subRe[b] = subRe[a] - tr;
          subIm[b] = subIm[a] - ti;
          subRe[a] += tr;
          subIm[a] += ti;
        }
      }
    }
  }

  function forward(re, im) {
    if (P === 1) {
      for (let i = 0; i < Q; i++) {
        const j = qBitRev[i];
        subRe[i] = re[j];
        subIm[i] = im[j];
      }
      fftRadix2Slice(0);
      re.set(subRe);
      im.set(subIm);
      return;
    }

    // Step 1: P radix-2 FFTs of length Q on decimated sequences x[P * n1 + n0]
    for (let n0 = 0; n0 < P; n0++) {
      const sliceOff = n0 * Q;
      for (let n1 = 0; n1 < Q; n1++) {
        const rev1 = qBitRev[n1];
        const srcIdx = P * rev1 + n0;
        subRe[sliceOff + n1] = re[srcIdx];
        subIm[sliceOff + n1] = im[srcIdx];
      }
      fftRadix2Slice(sliceOff);
    }

    // Step 2: Multiply by W_N^(n0 * k1) and apply P-point DFT across n0 = 0..P-1
    for (let k1 = 0; k1 < Q; k1++) {
      colRe[0] = subRe[k1];
      colIm[0] = subIm[k1];
      for (let n0 = 1; n0 < P; n0++) {
        const idx = n0 * Q + k1;
        const sr = subRe[idx];
        const si = subIm[idx];
        const wr = twCos[idx];
        const wi = twSin[idx];
        colRe[n0] = sr * wr - si * wi;
        colIm[n0] = sr * wi + si * wr;
      }

      for (let k0 = 0; k0 < P; k0++) {
        let sumR = colRe[0];
        let sumI = colIm[0];
        const pRow = k0 * P;
        for (let n0 = 1; n0 < P; n0++) {
          const pr = pCos[pRow + n0];
          const pi = pSin[pRow + n0];
          const cr = colRe[n0];
          const ci = colIm[n0];
          sumR += cr * pr - ci * pi;
          sumI += cr * pi + ci * pr;
        }
        const outIdx = k0 * Q + k1;
        re[outIdx] = sumR;
        im[outIdx] = sumI;
      }
    }
  }

  function inverse(re, im) {
    for (let i = 0; i < N; i++) im[i] = -im[i];
    forward(re, im);
    const invN = 1 / N;
    for (let i = 0; i < N; i++) {
      re[i] *= invN;
      im[i] = -im[i] * invN;
    }
  }

  return { forward, inverse, N, P, Q };
}

function reflectPad1D(src, pad) {
  const len = src.length;
  const out = new Float32Array(len + pad * 2);
  out.set(src, pad);
  for (let i = 0; i < pad; i++) {
    const leftIdx = Math.min(len - 1, Math.max(0, i + 1));
    const rightIdx = Math.min(len - 1, Math.max(0, len - 2 - i));
    out[pad - 1 - i] = src[leftIdx];
    out[pad + len + i] = src[rightIdx];
  }
  return out;
}

export function createMdxStftProcessor({
  nFft = 7680,
  hopLength = 1024,
  dimF = 3072,
  dimT = 256,
  compensate = 1.009,
} = {}) {
  const fft = createMixedRadixFft(nFft);
  const pad = nFft >> 1;
  const chunkSize = hopLength * (dimT - 1);
  const paddedLen = chunkSize + pad * 2;

  // Periodic Hann window matching torch.hann_window(n_fft, periodic=True)
  const hann = new Float64Array(nFft);
  for (let n = 0; n < nFft; n++) {
    hann[n] = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / nFft);
  }

  // Precompute overlap-add squared-window envelope matching torch.istft(..., center=True)
  const winSqEnv = new Float64Array(paddedLen);
  for (let t = 0; t < dimT; t++) {
    const base = t * hopLength;
    for (let n = 0; n < nFft; n++) {
      const w = hann[n];
      winSqEnv[base + n] += w * w;
    }
  }

  const bufRe = new Float64Array(nFft);
  const bufIm = new Float64Array(nFft);
  const accL = new Float64Array(paddedLen);
  const accR = new Float64Array(paddedLen);
  const planeSize = dimF * dimT;

  function encodeStereoChunkToTensor(leftChunk, rightChunk, outTensor) {
    const padL = reflectPad1D(leftChunk, pad);
    const padR = reflectPad1D(rightChunk, pad);
    const c0 = 0;
    const c1 = planeSize;
    const c2 = planeSize * 2;
    const c3 = planeSize * 3;

    for (let t = 0; t < dimT; t++) {
      const base = t * hopLength;
      for (let n = 0; n < nFft; n++) {
        const w = hann[n];
        bufRe[n] = padL[base + n] * w;
        bufIm[n] = padR[base + n] * w;
      }
      fft.forward(bufRe, bufIm);

      // k = 0 (DC)
      outTensor[c0 + t] = bufRe[0];
      outTensor[c1 + t] = 0;
      outTensor[c2 + t] = bufIm[0];
      outTensor[c3 + t] = 0;

      for (let k = 1; k < dimF; k++) {
        const nk = nFft - k;
        const zr = bufRe[k];
        const zi = bufIm[k];
        const znr = bufRe[nk];
        const zni = bufIm[nk];

        const fOff = k * dimT + t;
        outTensor[c0 + fOff] = 0.5 * (zr + znr);
        outTensor[c1 + fOff] = 0.5 * (zi - zni);
        outTensor[c2 + fOff] = 0.5 * (zi + zni);
        outTensor[c3 + fOff] = 0.5 * (znr - zr);
      }
    }
    return outTensor;
  }

  function decodeTensorToStereoChunk(specTensor, outLeftChunk, outRightChunk) {
    accL.fill(0);
    accR.fill(0);
    const c0 = 0;
    const c1 = planeSize;
    const c2 = planeSize * 2;
    const c3 = planeSize * 3;

    for (let t = 0; t < dimT; t++) {
      bufRe.fill(0);
      bufIm.fill(0);

      bufRe[0] = specTensor[c0 + t];
      bufIm[0] = specTensor[c2 + t];

      for (let k = 1; k < dimF; k++) {
        const fOff = k * dimT + t;
        const xr = specTensor[c0 + fOff];
        const xi = specTensor[c1 + fOff];
        const yr = specTensor[c2 + fOff];
        const yi = specTensor[c3 + fOff];

        const nk = nFft - k;
        bufRe[k] = xr - yi;
        bufIm[k] = xi + yr;
        bufRe[nk] = xr + yi;
        bufIm[nk] = -xi + yr;
      }

      fft.inverse(bufRe, bufIm);

      const base = t * hopLength;
      for (let n = 0; n < nFft; n++) {
        const w = hann[n];
        accL[base + n] += bufRe[n] * w;
        accR[base + n] += bufIm[n] * w;
      }
    }

    for (let i = 0; i < chunkSize; i++) {
      const env = winSqEnv[pad + i];
      const scale = env > 1e-11 ? compensate / env : 0;
      outLeftChunk[i] = accL[pad + i] * scale;
      outRightChunk[i] = accR[pad + i] * scale;
    }
  }

  return {
    chunkSize,
    dimF,
    dimT,
    nFft,
    hopLength,
    tensorLength: 4 * dimF * dimT,
    encodeStereoChunkToTensor,
    decodeTensorToStereoChunk,
  };
}

export async function separateSongWithChunkedInference({
  left,
  right,
  modelSpec,
  runModelChunk,
  onProgress = null,
  shouldCancel = null,
}) {
  const proc = createMdxStftProcessor(modelSpec);
  const { chunkSize, tensorLength } = proc;
  const overlapRatio = Math.max(0.05, Math.min(0.5, Number(modelSpec.chunkOverlap) || 0.2));
  const step = Math.max(1024, Math.round(chunkSize * (1 - overlapRatio)));
  const fadeLen = chunkSize - step;

  const origLen = left.length;
  // Pad edges virtually by fadeLen so song boundaries receive unity raised-cosine weight without extra RAM copies!
  const margin = fadeLen;
  const totalPadded = Math.max(chunkSize, origLen + margin * 2);
  const numChunks = Math.max(1, Math.ceil((totalPadded - chunkSize) / step) + 1);

  const vocalL = new Float32Array(origLen);
  const vocalR = new Float32Array(origLen);

  // Complementary raised-cosine crossfade window (w_prev + w_next === 1.0 analytically across step = chunkSize - fadeLen)
  const chunkWin = new Float32Array(chunkSize);
  chunkWin.fill(1);
  for (let i = 0; i < fadeLen; i++) {
    const w = 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / fadeLen);
    chunkWin[i] = w;
    chunkWin[chunkSize - 1 - i] = w;
  }

  const inTensor = new Float32Array(tensorLength);
  const chunkL = new Float32Array(chunkSize);
  const chunkR = new Float32Array(chunkSize);
  const decL = new Float32Array(chunkSize);
  const decR = new Float32Array(chunkSize);

  for (let cIdx = 0; cIdx < numChunks; cIdx++) {
    if (shouldCancel && shouldCancel()) {
      throw new Error('Separation cancelled');
    }
    const startPadded = cIdx * step;
    const srcOffset = startPadded - margin;

    for (let i = 0; i < chunkSize; i++) {
      const sIdx = srcOffset + i;
      if (sIdx >= 0 && sIdx < origLen) {
        chunkL[i] = left[sIdx];
        chunkR[i] = right[sIdx];
      } else {
        chunkL[i] = 0;
        chunkR[i] = 0;
      }
    }

    proc.encodeStereoChunkToTensor(chunkL, chunkR, inTensor);
    const outTensor = await runModelChunk(inTensor);
    proc.decodeTensorToStereoChunk(outTensor, decL, decR);

    // On single-chunk very short clips where no neighbor overlaps the outer fadeLen, keep unity gain inside [0, origLen)
    const applyLeftFade = cIdx > 0;
    const applyRightFade = cIdx < numChunks - 1;
    for (let i = 0; i < chunkSize; i++) {
      const dstIdx = srcOffset + i;
      if (dstIdx >= 0 && dstIdx < origLen) {
        let w = 1;
        if (i < fadeLen && applyLeftFade) w = chunkWin[i];
        else if (i >= chunkSize - fadeLen && applyRightFade) w = chunkWin[i];
        vocalL[dstIdx] += decL[i] * w;
        vocalR[dstIdx] += decR[i] * w;
      }
    }

    if (onProgress) {
      onProgress(Math.round(((cIdx + 1) / numChunks) * 100), cIdx + 1, numChunks);
    }
  }

  for (let i = 0; i < origLen; i++) {
    vocalL[i] = Math.max(-1, Math.min(1, vocalL[i]));
    vocalR[i] = Math.max(-1, Math.min(1, vocalR[i]));
  }

  return { vocalL, vocalR };
}
