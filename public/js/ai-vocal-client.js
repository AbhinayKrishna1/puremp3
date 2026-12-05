/**
 * Main-thread client for In-Browser Studio AI Vocal & Music Separation (UVR MDX-Net).
 * Enforces 10 mins/day Free & 50 mins/day Pro daily quotas via /api/ai/authorize,
 * runs Kim_Vocal_2 ONNX inside a dedicated Web Worker with mobile Wake Lock & low-RAM cleanup,
 * and derives Music = Original - Voice sample-accurately.
 */

import { global, STORAGE_KEYS, state } from './state.js';
import { openProModal } from './dialogs.js';

let sharedWorker = null;
let nextJobId = 1;
const pendingJobs = new Map();

export class AiQuotaError extends Error {
  constructor(message, isPro = false) {
    super(message);
    this.name = 'AiQuotaError';
    this.isQuotaError = true;
    this.isPro = isPro;
  }
}

export async function fetchAiQuotaStatus() {
  if (typeof global.fetch !== 'function' || !global.location) return null;
  try {
    const token = (typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_KEYS.proToken)) || '';
    const res = await global.fetch('/api/ai/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data && data.ok) {
      state.aiQuota = data;
      return data;
    }
  } catch (_) {}
  return null;
}

async function authorizeAiQuota(durationSec) {
  if (typeof global.fetch !== 'function' || !global.location) return { ticket: '' };
  const token = (typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_KEYS.proToken)) || '';
  let res;
  try {
    res = await global.fetch('/api/ai/authorize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ duration_sec: Math.max(1, Math.round(durationSec)), token }),
    });
  } catch (_) {
    // Offline static preview without /api backend
    return { ticket: '' };
  }

  let data = null;
  try {
    data = await res.json();
  } catch (_) {
    data = null;
  }

  if (res.status === 402 && data && data.quota_exceeded) {
    state.aiQuota = data;
    openProModal(data.error);
    throw new AiQuotaError(data.error || 'Daily free AI limit reached. Unlock Pro Pass for 50 mins/day!', false);
  }
  if (res.status === 429 && data && data.quota_exceeded) {
    state.aiQuota = data;
    throw new AiQuotaError(data.error || 'Daily 50-minute Pro AI quota reached (resets at midnight UTC).', true);
  }
  if (!res.ok) {
    throw new Error((data && data.error) || `Quota check failed (${res.status})`);
  }

  if (data) state.aiQuota = data;
}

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

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function invokeLambdaSlice(sliceBuf, lambdaUrl) {
  const encoded = await global.PureAudioEngine.encodeAudioToMp3(sliceBuf, 128, false);
  let lastErr = null;

  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) {
      await sleepMs(1400 * attempt + Math.floor(Math.random() * 500));
    }
    try {
      const res = await global.fetch(lambdaUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'audio/mpeg' },
        body: encoded.blob,
      });

      if (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) {
        lastErr = new Error(`AI Studio busy (HTTP ${res.status}), retrying...`);
        continue;
      }

      if (!res.ok) {
        let errText = `AI Studio returned HTTP ${res.status}`;
        try {
          const errJson = await res.json();
          if (errJson && errJson.error) errText = errJson.error;
        } catch (_) {}
        throw new Error(errText);
      }

      const mp3Bytes = await res.arrayBuffer();
      const dummyFile = new File([mp3Bytes], 'stems.mp3', { type: 'audio/mpeg' });
      const decodedDual = await global.PureAudioEngine.decodeMediaFile(dummyFile, () => {});

      const halfSamples = Math.floor(decodedDual.length / 2);
      const outCh = Math.min(2, Math.max(1, decodedDual.numberOfChannels));
      const vocL = decodedDual.getChannelData(0).slice(0, halfSamples);
      const vocR = outCh >= 2 ? decodedDual.getChannelData(1).slice(0, halfSamples) : vocL;
      const musL = decodedDual.getChannelData(0).slice(halfSamples, halfSamples * 2);
      const musR = outCh >= 2 ? decodedDual.getChannelData(1).slice(halfSamples, halfSamples * 2) : musL;

      return {
        vocalBuf: makeAudioBufferFromChannels(vocL, vocR, decodedDual.sampleRate, outCh),
        musicBuf: makeAudioBufferFromChannels(musL, musR, decodedDual.sampleRate, outCh),
      };
    } catch (err) {
      lastErr = err;
      const msg = String((err && err.message) || '');
      const isTransientNetwork =
        err instanceof TypeError || /failed to fetch|networkerror|load failed|busy/i.test(msg);
      if (!isTransientNetwork || attempt === 2) {
        break;
      }
    }
  }

  throw new Error(
    lastErr && !/failed to fetch/i.test(String(lastErr.message || ''))
      ? lastErr.message
      : 'Could not reach AI Studio (network blocked or timed out). Please check your connection and try again.'
  );
}

async function separateViaAwsLambda(buffer, rawUrl, onProgress) {
  const lambdaUrl = rawUrl.trim();
  const MAX_SLICE_SEC = 20; // ~35s per slice on 2-vCPU Free Tier -> 5x safely under 180s/300s timeout!
  const CONCURRENCY = 6;    // Run up to 6 parallel containers simultaneously (safe inside new-account limit)

  const totalDur = buffer.duration;
  const numSlices = Math.max(1, Math.ceil(totalDur / MAX_SLICE_SEC));
  const sliceDur = totalDur / numSlices;

  const slices = [];
  for (let i = 0; i < numSlices; i++) {
    const s = i * sliceDur;
    const e = Math.min(totalDur, (i + 1) * sliceDur);
    slices.push(global.PureAudioEngine.sliceAudioBuffer(buffer, s, e, 0.005));
  }

  if (onProgress) {
    onProgress(6, `Sending ${numSlices > 1 ? `${numSlices} parallel parts` : 'audio'} to AI Studio...`);
  }

  const results = new Array(numSlices);
  let completed = 0;
  let activeCount = 0;
  let nextIdx = 0;
  let waveStartedAt = Date.now();
  const overallStartedAt = Date.now();

  const pulseTimer = setInterval(() => {
    const totalSec = Math.max(1, Math.round((Date.now() - overallStartedAt) / 1000));
    const waveSec = Math.max(0.5, (Date.now() - waveStartedAt) / 1000);
    const doneShare = completed / numSlices;
    const inflightShare = (activeCount / numSlices) * 0.85 * (1 - Math.exp(-waveSec / 18));
    const pct = Math.min(94, Math.max(8, Math.round(8 + (doneShare + inflightShare) * 86)));
    if (onProgress) {
      onProgress(pct, `AI Studio separating Voice & Music (${totalSec}s • ${completed}/${numSlices} parts done)...`);
    }
  }, 600);

  try {
    const workers = Array.from({ length: Math.min(CONCURRENCY, numSlices) }, async () => {
      while (nextIdx < numSlices) {
        const myIdx = nextIdx++;
        activeCount++;
        try {
          results[myIdx] = await invokeLambdaSlice(slices[myIdx], lambdaUrl);
          completed++;
          waveStartedAt = Date.now();
        } finally {
          activeCount--;
        }
      }
    });
    await Promise.all(workers);
  } finally {
    clearInterval(pulseTimer);
  }

  if (onProgress) onProgress(96, 'Stitching separated Voice & Music tracks...');
  const vocalParts = results.map((r) => r.vocalBuf);
  const musicParts = results.map((r) => r.musicBuf);

  const vocalFinal = numSlices === 1 ? vocalParts[0] : await global.PureAudioEngine.mergeAudioBuffers(vocalParts, 0.008, false);
  const musicFinal = numSlices === 1 ? musicParts[0] : await global.PureAudioEngine.mergeAudioBuffers(musicParts, 0.008, false);

  if (onProgress) onProgress(100, 'AI Studio separation complete!');
  return {
    vocalBuffer: vocalFinal,
    musicBuffer: musicFinal,
    isAiSeparated: true,
    isTrueStereoMix: vocalFinal.numberOfChannels >= 2,
  };
}

export async function separateStemsSmart(buffer, onProgress = null) {
  const aiCfg = state.config && state.config.audioDefaults && state.config.audioDefaults.aiVocalModel;
  if (!aiCfg || !aiCfg.enabled) {
    return await global.PureAudioEngine.separateVocalAndMusicStems(buffer, (pct) => {
      if (onProgress) onProgress(pct, `Separating Voice & Music (${pct}%)...`);
    });
  }

  // Enforce 10 min/day Free & 50 min/day Pro quota before running AI separation
  await authorizeAiQuota(buffer.duration);

  const awsLambdaUrl = String(aiCfg.awsLambdaUrl || '').trim();
  if (awsLambdaUrl && typeof global.fetch === 'function') {
    return await separateViaAwsLambda(buffer, awsLambdaUrl, onProgress);
  }

  if (typeof global.Worker !== 'function') {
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
    if (err && err.isQuotaError) throw err;
    console.warn('AI neural separator unavailable, falling back to local spectral engine:', err);
    return await global.PureAudioEngine.separateVocalAndMusicStems(buffer, (pct) => {
      if (onProgress) onProgress(pct, `Separating Voice & Music (${pct}%)...`);
    });
  } finally {
    await releaseWakeLock();
  }
}
