/**
 * Main-thread client for In-Browser Neural Vocal & Music Separation (UVR MDX-Net).
 * Runs Kim_Vocal_2 ONNX inside a dedicated Web Worker, resamples cleanly via native
 * OfflineAudioContext when needed, and derives Music = Original - Voice sample-accurately.
 * Gracefully falls back to built-in DSP when offline or in headless test environments.
 */

import { global, state } from './state.js';

let sharedWorker = null;
let nextJobId = 1;
const pendingJobs = new Map();

function getOrCreateWorker() {
  if (sharedWorker) return sharedWorker;
  if (typeof global.Worker !== 'function') return null;

  const workerUrl = new URL('./ai-stem-worker.js', import.meta.url);
  const w = new global.Worker(workerUrl.href, { type: 'module' });

  w.onmessage = (ev) => {
    const data = ev.data || {};
    const entry = pendingJobs.get(data.jobId);
    if (!entry) return;

    if (data.type === 'progress') {
      if (entry.onProgress) entry.onProgress(data.pct, data.label);
      return;
    }

    pendingJobs.delete(data.jobId);
    if (data.type === 'result') {
      entry.resolve({ vocalL: data.vocalL, vocalR: data.vocalR });
    } else {
      entry.reject(new Error(data.message || 'AI vocal worker error'));
    }
  };

  w.onerror = (err) => {
    for (const [, entry] of pendingJobs) {
      entry.reject(new Error(err.message || 'AI vocal worker crashed'));
    }
    pendingJobs.clear();
    w.terminate();
    sharedWorker = null;
  };

  sharedWorker = w;
  return w;
}

export function abortActiveAiWorker() {
  if (!sharedWorker) return;
  for (const [, entry] of pendingJobs) {
    entry.reject(new Error('Separation cancelled'));
  }
  pendingJobs.clear();
  sharedWorker.terminate();
  sharedWorker = null;
}

async function resampleAudioBuffer(buffer, targetSampleRate) {
  if (buffer.sampleRate === targetSampleRate) return buffer;
  const OfflineCtx = global.OfflineAudioContext || global.webkitOfflineAudioContext;
  if (typeof OfflineCtx === 'function') {
    const targetLen = Math.max(1, Math.round(buffer.duration * targetSampleRate));
    const numCh = Math.min(2, Math.max(1, buffer.numberOfChannels));
    const offCtx = new OfflineCtx(numCh, targetLen, targetSampleRate);
    const src = offCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(offCtx.destination);
    src.start(0);
    return await offCtx.startRendering();
  }
  return buffer;
}

function makeAudioBufferFromChannels(chL, chR, sampleRate, numChannels) {
  const len = chL.length;
  const Ctx = global.OfflineAudioContext || global.webkitOfflineAudioContext;
  if (typeof global.AudioBuffer === 'function') {
    const ab = new global.AudioBuffer({ numberOfChannels: numChannels, length: len, sampleRate });
    ab.getChannelData(0).set(chL);
    if (numChannels >= 2) ab.getChannelData(1).set(chR);
    return ab;
  }
  if (typeof Ctx === 'function') {
    const off = new Ctx(numChannels, Math.max(1, len), sampleRate);
    const ab = off.createBuffer(numChannels, len, sampleRate);
    ab.getChannelData(0).set(chL);
    if (numChannels >= 2) ab.getChannelData(1).set(chR);
    return ab;
  }
  const chans = numChannels >= 2 ? [chL, chR] : [chL];
  return {
    numberOfChannels: numChannels,
    length: len,
    sampleRate,
    duration: len / sampleRate,
    getChannelData: (c) => chans[c],
  };
}

function isMobileClient() {
  const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
}

async function acquireScreenWakeLock() {
  let sentinel = null;
  let active = true;
  const requestLock = async () => {
    try {
      if (active && typeof navigator !== 'undefined' && navigator.wakeLock && document.visibilityState === 'visible') {
        sentinel = await navigator.wakeLock.request('screen');
      }
    } catch (_) {}
  };
  await requestLock();
  const onVis = () => {
    if (active && document.visibilityState === 'visible') requestLock();
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVis);
  }
  return async () => {
    active = false;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVis);
    }
    try {
      if (sentinel) await sentinel.release();
    } catch (_) {}
  };
}

export async function separateStemsSmart(buffer, onProgress = null) {
  const aiCfg = state.config && state.config.audioDefaults && state.config.audioDefaults.aiVocalModel;
  if (!aiCfg || !aiCfg.enabled || typeof global.Worker !== 'function') {
    return await global.PureAudioEngine.separateVocalAndMusicStems(buffer, (pct) => {
      if (onProgress) onProgress(pct, `Separating Voice & Music (${pct}%)...`);
    });
  }

  const releaseWakeLock = await acquireScreenWakeLock();
  try {
    const modelSr = Number(aiCfg.sampleRate) || 44100;
    if (onProgress) onProgress(1, 'Preparing audio for AI Vocal Separator...');

    let vocalResult = null;
    let resampledRate = modelSr;
    let lastWorkerErr = null;

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const worker = getOrCreateWorker();
        let resampled = await resampleAudioBuffer(buffer, modelSr);
        resampledRate = resampled.sampleRate;
        const hasTwo = resampled.numberOfChannels >= 2;
        const leftCopy = new Float32Array(resampled.getChannelData(0));
        const rightCopy = new Float32Array(hasTwo ? resampled.getChannelData(1) : resampled.getChannelData(0));
        // Drop resampled reference immediately so mobile GC frees it before ONNX runs!
        resampled = null;

        const jobId = nextJobId++;
        vocalResult = await new Promise((resolve, reject) => {
          pendingJobs.set(jobId, { resolve, reject, onProgress });
          worker.postMessage(
            {
              type: 'separate',
              jobId,
              left: leftCopy,
              right: rightCopy,
              modelCfg: aiCfg,
            },
            [leftCopy.buffer, rightCopy.buffer]
          );
        });
        break;
      } catch (err) {
        lastWorkerErr = err;
        abortActiveAiWorker();
      }
    }

    if (!vocalResult) {
      throw lastWorkerErr || new Error('AI vocal separation failed.');
    }

    // On mobile phones, release the WASM worker RAM immediately after inference so MP3 encoding has full headroom!
    if (isMobileClient() && sharedWorker) {
      sharedWorker.terminate();
      sharedWorker = null;
    }

    const { vocalL, vocalR } = vocalResult;
    const outChannels = buffer.numberOfChannels >= 2 ? 2 : 1;
    let vocalBuffer = makeAudioBufferFromChannels(
      vocalL,
      outChannels >= 2 ? vocalR : vocalL,
      resampledRate,
      outChannels
    );

    if (vocalBuffer.sampleRate !== buffer.sampleRate) {
      vocalBuffer = await resampleAudioBuffer(vocalBuffer, buffer.sampleRate);
    }

    // Exact residual subtraction: Music = Original - Voice (preserves 100% full-band instruments & bass!)
    const finalLen = buffer.length;
    const finalVocL = new Float32Array(finalLen);
    const finalVocR = outChannels >= 2 ? new Float32Array(finalLen) : finalVocL;
    const finalMusL = new Float32Array(finalLen);
    const finalMusR = outChannels >= 2 ? new Float32Array(finalLen) : finalMusL;

    const origL = buffer.getChannelData(0);
    const origR = outChannels >= 2 ? buffer.getChannelData(1) : origL;
    const vRawL = vocalBuffer.getChannelData(0);
    const vRawR = outChannels >= 2 ? vocalBuffer.getChannelData(1) : vRawL;
    const copyLen = Math.min(finalLen, vRawL.length);

    for (let i = 0; i < copyLen; i++) {
      const vl = vRawL[i];
      finalVocL[i] = vl;
      finalMusL[i] = Math.max(-1, Math.min(1, origL[i] - vl));
      if (outChannels >= 2) {
        const vr = vRawR[i];
        finalVocR[i] = vr;
        finalMusR[i] = Math.max(-1, Math.min(1, origR[i] - vr));
      }
    }
    vocalBuffer = null;

    const cleanVocalBuf = makeAudioBufferFromChannels(finalVocL, finalVocR, buffer.sampleRate, outChannels);
    const cleanMusicBuf = makeAudioBufferFromChannels(finalMusL, finalMusR, buffer.sampleRate, outChannels);

    return {
      vocalBuffer: cleanVocalBuf,
      musicBuffer: cleanMusicBuf,
      isAiSeparated: true,
      isTrueStereoMix: outChannels >= 2,
    };
  } catch (err) {
    console.warn('AI neural separator unavailable, falling back to local spectral engine:', err);
    return await global.PureAudioEngine.separateVocalAndMusicStems(buffer, (pct) => {
      if (onProgress) onProgress(pct, `Separating Voice & Music (${pct}%)...`);
    });
  } finally {
    await releaseWakeLock();
  }
}
