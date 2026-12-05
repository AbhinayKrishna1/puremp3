/**
 * Main-thread client for Studio AI Vocal & Music Separation.
 * - Primary: Fast ~5s Serverless NVIDIA T4 GPU API (Modal.com) with server-enforced
 *   10 mins/day Free & 50 mins/day Pro daily quotas.
 * - Automatic Fallback: Local In-Browser Worker / DSP when cloudEndpointUrl is not yet set
 *   or in offline unit test environments.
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
  return { ticket: (data && data.ticket) || '' };
}

function resolveCloudSeparateUrl(aiCfg) {
  const raw = String((aiCfg && aiCfg.cloudEndpointUrl) || '').trim();
  if (!raw) return '';
  const trimmed = raw.replace(/\/+$/, '');
  return trimmed.endsWith('/separate') ? trimmed : `${trimmed}/separate`;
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

async function separateViaCloudGpu(buffer, endpointUrl, ticket, onProgress) {
  if (onProgress) onProgress(8, 'Compressing audio for fast Cloud GPU upload...');
  const encoded = await global.PureAudioEngine.encodeAudioToMp3(buffer, 160, false, (p) => {
    if (onProgress) onProgress(5 + Math.round(p * 0.2), `Preparing compact upload (${p}%)...`);
  });

  if (onProgress) onProgress(25, 'Sending audio to NVIDIA Cloud GPU...');
  const form = new FormData();
  form.append('file', encoded.blob, 'input.mp3');

  const startedAt = Date.now();
  const pulseTimer = setInterval(() => {
    const elapsedSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    // Smooth asymptotic progress (28% -> 94%) with live second counter so it never looks frozen at 86%
    const smoothPct = Math.min(94, Math.round(28 + 66 * (1 - Math.exp(-elapsedSec / 12))));
    if (onProgress) {
      onProgress(
        smoothPct,
        elapsedSec <= 8
          ? `Cloud GPU AI separating Voice & Music (${elapsedSec}s)...`
          : `Waking Cloud GPU & separating full song (${elapsedSec}s)...`
      );
    }
  }, 600);

  let res;
  try {
    const headers = {};
    if (ticket) headers['X-ASL-Ticket'] = ticket;
    res = await global.fetch(endpointUrl, {
      method: 'POST',
      headers,
      body: form,
    });
  } finally {
    clearInterval(pulseTimer);
  }

  if (!res.ok) {
    let detail = `Cloud GPU returned HTTP ${res.status}`;
    try {
      const errJson = await res.json();
      if (errJson && errJson.detail) detail = errJson.detail;
    } catch (_) {}
    throw new Error(detail);
  }

  if (onProgress) onProgress(90, 'Downloading separated Voice & Music stems...');
  const mp3Bytes = await res.arrayBuffer();
  const dummyFile = new File([mp3Bytes], 'stems.mp3', { type: 'audio/mpeg' });
  const decodedDual = await global.PureAudioEngine.decodeMediaFile(dummyFile, () => {});

  const halfSamples = Math.floor(decodedDual.length / 2);
  const outCh = Math.min(2, Math.max(1, decodedDual.numberOfChannels));
  const vocL = decodedDual.getChannelData(0).slice(0, halfSamples);
  const vocR = outCh >= 2 ? decodedDual.getChannelData(1).slice(0, halfSamples) : vocL;
  const musL = decodedDual.getChannelData(0).slice(halfSamples, halfSamples * 2);
  const musR = outCh >= 2 ? decodedDual.getChannelData(1).slice(halfSamples, halfSamples * 2) : musL;

  const vocalBuffer = makeAudioBufferFromChannels(vocL, vocR, decodedDual.sampleRate, outCh);
  const musicBuffer = makeAudioBufferFromChannels(musL, musR, decodedDual.sampleRate, outCh);

  if (onProgress) onProgress(100, 'Cloud GPU AI separation complete!');
  return {
    vocalBuffer,
    musicBuffer,
    isAiSeparated: true,
    isCloudGpu: true,
    isTrueStereoMix: outCh >= 2,
  };
}

export async function separateStemsSmart(buffer, onProgress = null) {
  const aiCfg = state.config && state.config.audioDefaults && state.config.audioDefaults.aiVocalModel;
  if (!aiCfg || !aiCfg.enabled) {
    return await global.PureAudioEngine.separateVocalAndMusicStems(buffer, (pct) => {
      if (onProgress) onProgress(pct, `Separating Voice & Music (${pct}%)...`);
    });
  }

  const cloudUrl = resolveCloudSeparateUrl(aiCfg);

  // Enforce 10 min/day Free & 50 min/day Pro quota before running AI separation
  const { ticket } = await authorizeAiQuota(buffer.duration);

  // When Cloud GPU endpoint is configured, strictly use Cloud GPU (never fall back to slow mobile CPU!)
  if (cloudUrl && typeof global.fetch === 'function') {
    return await separateViaCloudGpu(buffer, cloudUrl, ticket, onProgress);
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
