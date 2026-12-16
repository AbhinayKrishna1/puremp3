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
let activeLambdaJob = null;

function makeCancelledError() {
  const e = new Error('Separation cancelled');
  e.isCancelled = true;
  return e;
}

export class AiQuotaError extends Error {
  constructor(message, isPro = false) {
    super(message);
    this.name = 'AiQuotaError';
    this.isQuotaError = true;
    this.isPro = isPro;
  }
}

function getUtcDayString() {
  return new Date().toISOString().slice(0, 10);
}

function hasStoredProToken() {
  try {
    return Boolean(typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_KEYS.proToken));
  } catch (_) {
    return false;
  }
}

function readQuotaStore() {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(STORAGE_KEYS.aiQuota);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

function saveQuotaEntry(data) {
  if (!data || typeof data.limit_sec !== 'number') return;
  state.aiQuota = data;
  try {
    if (typeof localStorage === 'undefined') return;
    const store = readQuotaStore();
    const tierKey = data.is_pro ? 'pro' : 'free';
    store[tierKey] = {
      day: data.day || getUtcDayString(),
      is_pro: Boolean(data.is_pro),
      used_sec: Number(data.used_sec) || 0,
      limit_sec: Number(data.limit_sec) || 0,
      remaining_sec: Number(data.remaining_sec) || 0,
      quota_receipt: typeof data.quota_receipt === 'string' ? data.quota_receipt : (store[tierKey]?.quota_receipt || ''),
    };
    localStorage.setItem(STORAGE_KEYS.aiQuota, JSON.stringify(store));
  } catch (_) {}
}

export function getActiveCachedAiQuota() {
  const wantPro = Boolean(state.isPro || hasStoredProToken());
  const today = getUtcDayString();
  if (state.aiQuota && Boolean(state.aiQuota.is_pro) === wantPro && (!state.aiQuota.day || state.aiQuota.day === today)) {
    return state.aiQuota;
  }
  const store = readQuotaStore();
  const entry = store[wantPro ? 'pro' : 'free'];
  if (entry && entry.day === today) {
    state.aiQuota = entry;
    return entry;
  }
  return null;
}

function getSavedQuotaReceiptForRequest(token) {
  const store = readQuotaStore();
  const today = getUtcDayString();
  const tierKey = token ? 'pro' : 'free';
  const entry = store[tierKey];
  return entry && entry.day === today && typeof entry.quota_receipt === 'string' ? entry.quota_receipt : '';
}

export function formatAiQuotaBadgeText(explicitQuota = null) {
  const proCfg = (state.config && state.config.monetization && state.config.monetization.pro) || {};
  const wantPro = Boolean(state.isPro || hasStoredProToken());
  const q = explicitQuota || getActiveCachedAiQuota();
  if (q && typeof q.remaining_sec === 'number' && typeof q.limit_sec === 'number') {
    const remM = (Math.max(0, q.remaining_sec) / 60).toFixed(1).replace(/\.0$/, '');
    const limM = Math.round(q.limit_sec / 60);
    return `${q.is_pro ? 'Pro' : 'Free'} AI Quota: ${remM} / ${limM} mins left today`;
  }
  const defaultLimMins = wantPro
    ? Number(proCfg.proAiMinutesPerDay) || 50
    : Number(proCfg.freeAiMinutesPerDay) || 10;
  return `${wantPro ? 'Pro' : 'Free'} AI Quota: ${defaultLimMins} / ${defaultLimMins} mins left today`;
}

export function refreshAiQuotaBadgeDOM(explicitQuota = null) {
  if (typeof document === 'undefined') return;
  const el = document.getElementById('ai-quota-badge');
  if (el) {
    el.textContent = formatAiQuotaBadgeText(explicitQuota);
  }
}

export async function fetchAiQuotaStatus() {
  if (typeof global.fetch !== 'function' || !global.location) return null;
  try {
    const token = (typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_KEYS.proToken)) || '';
    const quota_receipt = getSavedQuotaReceiptForRequest(token);
    const res = await global.fetch('/api/ai/status', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, quota_receipt }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data && data.ok) {
      saveQuotaEntry(data);
      refreshAiQuotaBadgeDOM(data);
      return data;
    }
  } catch (_) {}
  return null;
}

async function authorizeAiQuota(durationSec) {
  if (typeof global.fetch !== 'function' || !global.location) return { ticket: '' };
  const token = (typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_KEYS.proToken)) || '';
  const quota_receipt = getSavedQuotaReceiptForRequest(token);
  let res;
  try {
    res = await global.fetch('/api/ai/authorize', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        duration_sec: Math.max(1, Math.round(durationSec)),
        token,
        quota_receipt,
      }),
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

  if (data && typeof data.limit_sec === 'number') {
    saveQuotaEntry(data);
    refreshAiQuotaBadgeDOM(data);
  }

  if (res.status === 402 && data && data.quota_exceeded) {
    openProModal(data.error);
    throw new AiQuotaError(data.error || 'Daily free AI limit reached. Unlock Pro Pass for 50 mins/day!', false);
  }
  if (res.status === 429 && data && data.quota_exceeded) {
    throw new AiQuotaError(data.error || 'Daily 50-minute Pro AI quota reached (resets at midnight UTC).', true);
  }
  if (!res.ok) {
    throw new Error((data && data.error) || `Quota check failed (${res.status})`);
  }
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
  if (activeLambdaJob) {
    try {
      activeLambdaJob.clearPulse();
      activeLambdaJob.controller.abort();
    } catch (_) {}
    activeLambdaJob = null;
  }
  if (!sharedWorker) return;
  for (const [, entry] of pendingJobs) {
    entry.reject(makeCancelledError());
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

function extractExactSubBuffer(buffer, startSample, endSample) {
  const numChannels = Math.min(2, Math.max(1, buffer.numberOfChannels));
  const s = Math.max(0, Math.min(buffer.length, startSample));
  const e = Math.max(s + 1, Math.min(buffer.length, endSample));
  const chL = buffer.getChannelData(0).slice(s, e);
  const chR = numChannels >= 2 ? buffer.getChannelData(1).slice(s, e) : chL;
  return makeAudioBufferFromChannels(chL, chR, buffer.sampleRate, numChannels);
}

export function planOverlappingSlices(
  totalSamples,
  sampleRate,
  stepSec = 22,
  overlapSec = 1.0,
  guardSec = 0.25
) {
  const totalDur = totalSamples / sampleRate;
  const numSlices = Math.max(1, Math.ceil(totalDur / stepSec));
  if (numSlices === 1) {
    return [
      {
        index: 0,
        rawStart: 0,
        rawEnd: totalSamples,
        coreStart: 0,
        coreEnd: totalSamples,
        fadeInSamples: 0,
        fadeOutSamples: 0,
      },
    ];
  }

  const maxHalfOverlap = Math.max(1, Math.floor(totalSamples / (numSlices * 4)));
  const halfOverlap = Math.min(Math.round((overlapSec / 2) * sampleRate), maxHalfOverlap);
  const overlapSamples = halfOverlap * 2;
  const guardSamples = Math.round(guardSec * sampleRate);

  const plan = [];
  for (let i = 0; i < numSlices; i++) {
    const prevBound = Math.round((i * totalSamples) / numSlices);
    const nextBound = Math.round(((i + 1) * totalSamples) / numSlices);
    const coreStart = i === 0 ? 0 : Math.max(0, prevBound - halfOverlap);
    const coreEnd = i === numSlices - 1 ? totalSamples : Math.min(totalSamples, nextBound + halfOverlap);
    const rawStart = Math.max(0, coreStart - (i > 0 ? guardSamples : 0));
    const rawEnd = Math.min(totalSamples, coreEnd + (i < numSlices - 1 ? guardSamples : 0));

    plan.push({
      index: i,
      rawStart,
      rawEnd,
      coreStart,
      coreEnd,
      fadeInSamples: i === 0 ? 0 : overlapSamples,
      fadeOutSamples: i === numSlices - 1 ? 0 : overlapSamples,
    });
  }
  return plan;
}

function findTopCorrelationLags(ref, wStart, wLen, dec, lagMin, lagMax) {
  const lo = Math.max(0, lagMin);
  const hi = Math.min(dec.length - (wStart + wLen), lagMax);
  if (hi < lo) return [Math.max(0, lo)];

  const coarseStep = 8;
  const sampleStride = 4;
  const coarseScores = [];
  for (let lag = lo; lag <= hi; lag += coarseStep) {
    let dot = 0;
    let decEnergy = 1e-12;
    for (let k = 0; k < wLen; k += sampleStride) {
      const r = ref[wStart + k];
      const d = dec[lag + wStart + k];
      dot += r * d;
      decEnergy += d * d;
    }
    const score = dot > 0 ? (dot * dot) / decEnergy : -1;
    coarseScores.push({ lag, score });
  }
  coarseScores.sort((a, b) => b.score - a.score);

  const refined = [];
  const topCount = Math.min(3, coarseScores.length);
  for (let c = 0; c < topCount; c++) {
    const center = coarseScores[c].lag;
    let bestLag = center;
    let bestDot = -Infinity;
    const fLo = Math.max(lo, center - coarseStep * 2);
    const fHi = Math.min(hi, center + coarseStep * 2);
    for (let lag = fLo; lag <= fHi; lag++) {
      let dot = 0;
      let decEnergy = 1e-12;
      for (let k = 0; k < wLen; k += 2) {
        const r = ref[wStart + k];
        const d = dec[lag + wStart + k];
        dot += r * d;
        decEnergy += d * d;
      }
      const score = dot > 0 ? (dot * dot) / decEnergy : -1;
      if (score > bestDot) {
        bestDot = score;
        bestLag = lag;
      }
    }
    if (!refined.includes(bestLag)) refined.push(bestLag);
  }
  return refined.length ? refined : [lo];
}

export function alignDualStemsToSlice(sliceBuf, decodedDual, exactStemSamples44k = 0) {
  const sr = sliceBuf.sampleRate;
  const L = sliceBuf.length;
  const M = decodedDual.length;
  const outCh = Math.min(2, Math.max(1, sliceBuf.numberOfChannels));
  const decCh = Math.min(2, Math.max(1, decodedDual.numberOfChannels));

  const origL = sliceBuf.getChannelData(0);
  const origR = outCh >= 2 ? sliceBuf.getChannelData(1) : origL;
  const decL = decodedDual.getChannelData(0);
  const decR = decCh >= 2 ? decodedDual.getChannelData(1) : decL;

  const nominalStride =
    exactStemSamples44k > 0
      ? Math.round(exactStemSamples44k * (sr / 44100))
      : Math.floor(M / 2);

  // Pick the highest-energy 0.45s interior window in sliceBuf to lock exact sample alignment
  const margin = Math.min(Math.floor(L / 6), Math.round(0.2 * sr));
  const wLen = Math.min(Math.max(256, L - margin * 2), Math.round(0.45 * sr));
  const ref = new Float32Array(L);
  for (let i = 0; i < L; i++) {
    ref[i] = outCh >= 2 ? 0.5 * (origL[i] + origR[i]) : origL[i];
  }

  let bestWStart = margin;
  let bestWEnergy = 0;
  const numProbes = 12;
  const usableSpan = Math.max(0, L - margin * 2 - wLen);
  for (let p = 0; p < numProbes; p++) {
    const ws = margin + Math.floor((p * usableSpan) / Math.max(1, numProbes - 1));
    let en = 0;
    for (let k = 0; k < wLen; k += 4) {
      const v = ref[ws + k];
      en += v * v;
    }
    if (en > bestWEnergy) {
      bestWEnergy = en;
      bestWStart = ws;
    }
  }

  let bestLagVoc = 0;
  let bestLagMus = Math.min(Math.max(0, M - L), nominalStride);

  if (bestWEnergy > 1e-9 && M >= L + 16) {
    const dec = new Float32Array(M);
    for (let i = 0; i < M; i++) {
      dec[i] = decCh >= 2 ? 0.5 * (decL[i] + decR[i]) : decL[i];
    }

    const maxCodecPad = Math.round(0.18 * sr); // covers up to 180 ms of MP3 encoder+decoder delay
    const vocCandidates = findTopCorrelationLags(
      ref,
      bestWStart,
      wLen,
      dec,
      0,
      Math.min(maxCodecPad, Math.max(0, nominalStride - L))
    );
    const musMin = Math.max(L, nominalStride - Math.round(0.06 * sr));
    const musMax = Math.min(M - L, nominalStride + maxCodecPad);
    const musCandidates = findTopCorrelationLags(ref, bestWStart, wLen, dec, musMin, musMax);

    const pairs = [];
    // Direct joint-sum (vocals + instrumental === original mix) coarse scan across codec delay range
    const maxJointDv = Math.min(maxCodecPad, Math.max(0, M - nominalStride - L));
    let bestJointDv = 0;
    let bestJointErr = Infinity;
    for (let dv = 0; dv <= maxJointDv; dv += 8) {
      let err = 0;
      for (let k = 0; k < wLen; k += 8) {
        const diff = dec[dv + bestWStart + k] + dec[dv + nominalStride + bestWStart + k] - ref[bestWStart + k];
        err += diff * diff;
      }
      if (err < bestJointErr) {
        bestJointErr = err;
        bestJointDv = dv;
      }
    }
    for (let fDv = Math.max(0, bestJointDv - 8); fDv <= Math.min(maxJointDv, bestJointDv + 8); fDv += 2) {
      pairs.push([fDv, fDv + nominalStride]);
    }

    for (const dv of vocCandidates) {
      for (const dm of musCandidates) {
        pairs.push([dv, dm]);
      }
      const inferredMus = Math.min(Math.max(L, dv + nominalStride), Math.max(0, M - L));
      pairs.push([dv, inferredMus]);
    }
    for (const dm of musCandidates) {
      const inferredVoc = Math.max(0, Math.min(dm - nominalStride, Math.max(0, M - L)));
      pairs.push([inferredVoc, dm]);
    }

    // Jointly minimize |(vocals + music) - original|^2 down to exact 1-sample precision
    let minErr = Infinity;
    for (const [candV, candM] of pairs) {
      let err = 0;
      for (let k = 0; k < wLen; k += 2) {
        const diff = dec[candV + bestWStart + k] + dec[candM + bestWStart + k] - ref[bestWStart + k];
        err += diff * diff;
      }
      if (err < minErr) {
        minErr = err;
        bestLagVoc = candV;
        bestLagMus = candM;
      }
    }

    // Final +/-6 sample 1-sample micro-refinement around the winning pair
    const baseV = bestLagVoc;
    const baseM = bestLagMus;
    for (let dv = Math.max(0, baseV - 6); dv <= Math.min(M - L, baseV + 6); dv++) {
      for (let dm = Math.max(L, baseM - 6); dm <= Math.min(M - L, baseM + 6); dm++) {
        let err = 0;
        for (let k = 0; k < wLen; k += 2) {
          const diff = dec[dv + bestWStart + k] + dec[dm + bestWStart + k] - ref[bestWStart + k];
          err += diff * diff;
        }
        if (err < minErr) {
          minErr = err;
          bestLagVoc = dv;
          bestLagMus = dm;
        }
      }
    }
  }

  const vocL = new Float32Array(L);
  const vocR = outCh >= 2 ? new Float32Array(L) : vocL;
  const musL = new Float32Array(L);
  const musR = outCh >= 2 ? new Float32Array(L) : musL;

  const copyVoc = Math.max(0, Math.min(L, M - bestLagVoc));
  const copyMus = Math.max(0, Math.min(L, M - bestLagMus));
  if (copyVoc > 0) {
    vocL.set(decL.subarray(bestLagVoc, bestLagVoc + copyVoc));
    if (outCh >= 2) vocR.set(decR.subarray(bestLagVoc, bestLagVoc + copyVoc));
  }
  if (copyMus > 0) {
    musL.set(decL.subarray(bestLagMus, bestLagMus + copyMus));
    if (outCh >= 2) musR.set(decR.subarray(bestLagMus, bestLagMus + copyMus));
  }

  return { vocL, vocR, musL, musR, lagVoc: bestLagVoc, lagMus: bestLagMus };
}

export function stitchOverlappingStemSlices(alignedSlices, plan, totalSamples, sampleRate, numChannels) {
  const outCh = Math.min(2, Math.max(1, numChannels));
  const finalVocL = new Float32Array(totalSamples);
  const finalVocR = outCh >= 2 ? new Float32Array(totalSamples) : finalVocL;
  const finalMusL = new Float32Array(totalSamples);
  const finalMusR = outCh >= 2 ? new Float32Array(totalSamples) : finalMusL;
  const weights = new Float32Array(totalSamples);

  for (let i = 0; i < plan.length; i++) {
    const p = plan[i];
    const aligned = alignedSlices[i];
    const guardLeft = p.coreStart - p.rawStart;
    const coreLen = p.coreEnd - p.coreStart;

    for (let k = 0; k < coreLen; k++) {
      let w = 1.0;
      if (p.fadeInSamples > 0 && k < p.fadeInSamples) {
        w *= 0.5 - 0.5 * Math.cos((Math.PI * (k + 0.5)) / p.fadeInSamples);
      }
      if (p.fadeOutSamples > 0 && k >= coreLen - p.fadeOutSamples) {
        const rem = k - (coreLen - p.fadeOutSamples);
        w *= 0.5 + 0.5 * Math.cos((Math.PI * (rem + 0.5)) / p.fadeOutSamples);
      }

      const srcIdx = guardLeft + k;
      const dstIdx = p.coreStart + k;
      finalVocL[dstIdx] += aligned.vocL[srcIdx] * w;
      finalMusL[dstIdx] += aligned.musL[srcIdx] * w;
      if (outCh >= 2) {
        finalVocR[dstIdx] += aligned.vocR[srcIdx] * w;
        finalMusR[dstIdx] += aligned.musR[srcIdx] * w;
      }
      weights[dstIdx] += w;
    }
  }

  for (let n = 0; n < totalSamples; n++) {
    const invW = weights[n] > 1e-8 ? 1.0 / weights[n] : 0.0;
    finalVocL[n] *= invW;
    finalMusL[n] *= invW;
    if (outCh >= 2) {
      finalVocR[n] *= invW;
      finalMusR[n] *= invW;
    }
  }

  return {
    vocalBuffer: makeAudioBufferFromChannels(finalVocL, finalVocR, sampleRate, outCh),
    musicBuffer: makeAudioBufferFromChannels(finalMusL, finalMusR, sampleRate, outCh),
  };
}

function createSliceTimeoutSignal(parentSignal, timeoutMs = 80000) {
  const ctrl = new AbortController();
  const onParentAbort = () => ctrl.abort(makeCancelledError());
  if (parentSignal) {
    if (parentSignal.aborted) {
      ctrl.abort(makeCancelledError());
      return { signal: ctrl.signal, cleanup: () => {} };
    }
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = setTimeout(() => {
    ctrl.abort(new Error('AI Studio slice timed out'));
  }, timeoutMs);
  const cleanup = () => {
    clearTimeout(timer);
    if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
  };
  return { signal: ctrl.signal, cleanup };
}

async function invokeLambdaSlice(sliceBuf, lambdaUrl, parentSignal) {
  if (parentSignal && parentSignal.aborted) throw makeCancelledError();
  const encoded = await global.PureAudioEngine.encodeAudioToMp3(sliceBuf, 128, false);
  let lastErr = null;

  for (let attempt = 0; attempt < 3; attempt++) {
    if (parentSignal && parentSignal.aborted) throw makeCancelledError();
    if (attempt > 0) {
      await sleepMs(1400 * attempt + Math.floor(Math.random() * 500));
      if (parentSignal && parentSignal.aborted) throw makeCancelledError();
    }
    const { signal, cleanup } = createSliceTimeoutSignal(parentSignal, 80000);
    try {
      const res = await global.fetch(lambdaUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'audio/mpeg' },
        body: encoded.blob,
        signal,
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

      const stemSamplesHeader = Number(res.headers && res.headers.get && res.headers.get('x-stem-samples')) || 0;
      const mp3Bytes = await res.arrayBuffer();
      if (parentSignal && parentSignal.aborted) throw makeCancelledError();
      const dummyFile = new File([mp3Bytes], 'stems.mp3', { type: 'audio/mpeg' });
      let decodedDual = await global.PureAudioEngine.decodeMediaFile(dummyFile, () => {});
      if (decodedDual.sampleRate !== sliceBuf.sampleRate) {
        decodedDual = await resampleAudioBuffer(decodedDual, sliceBuf.sampleRate);
      }

      return alignDualStemsToSlice(sliceBuf, decodedDual, stemSamplesHeader);
    } catch (err) {
      if (parentSignal && parentSignal.aborted) throw makeCancelledError();
      if (err && err.isCancelled) throw err;
      lastErr = err;
      const msg = String((err && err.message) || '');
      const isAbortTimeout = (err && err.name === 'AbortError') || /timed out|aborted/i.test(msg);
      const isTransientNetwork =
        isAbortTimeout ||
        err instanceof TypeError ||
        /failed to fetch|networkerror|load failed|busy/i.test(msg);
      if (!isTransientNetwork || attempt === 2) {
        break;
      }
    } finally {
      cleanup();
    }
  }

  throw new Error(
    lastErr && !/failed to fetch/i.test(String(lastErr.message || ''))
      ? lastErr.message
      : 'Could not reach AI Studio (network blocked or timed out). Please check your connection and try again.'
  );
}

async function separateViaAwsLambda(buffer, rawUrl, onProgress) {
  if (activeLambdaJob && activeLambdaJob.buffer === buffer && !activeLambdaJob.controller.signal.aborted) {
    if (onProgress) activeLambdaJob.listeners.add(onProgress);
    return await activeLambdaJob.promise;
  }

  abortActiveAiWorker();

  const controller = new AbortController();
  const signal = controller.signal;
  const listeners = new Set();
  if (onProgress) listeners.add(onProgress);

  let pulseTimer = null;
  const clearPulse = () => {
    if (pulseTimer !== null) {
      clearInterval(pulseTimer);
      pulseTimer = null;
    }
  };

  const emit = (pct, label) => {
    if (signal.aborted) return;
    for (const fn of listeners) {
      try {
        fn(pct, label);
      } catch (_) {}
    }
  };

  const runPromise = (async () => {
    const lambdaUrl = rawUrl.trim();
    const STEP_SEC = 22;      // ~38s per slice on 2-vCPU Free Tier -> safely under 80s slice timeout
    const OVERLAP_SEC = 1.0;  // Full 1.0s raised-cosine overlap between adjacent slices -> zero gaps!
    const GUARD_SEC = 0.25;   // 0.25s sacrificial outer padding stripped after MP3 alignment
    const CONCURRENCY = 4;    // 4 parallel slices avoids regional burst throttling

    const plan = planOverlappingSlices(buffer.length, buffer.sampleRate, STEP_SEC, OVERLAP_SEC, GUARD_SEC);
    const numSlices = plan.length;
    const slices = plan.map((p) => extractExactSubBuffer(buffer, p.rawStart, p.rawEnd));

    emit(6, `Sending ${numSlices > 1 ? `${numSlices} parallel parts` : 'audio'} to AI Studio...`);

    const results = new Array(numSlices);
    let completed = 0;
    let activeCount = 0;
    let nextIdx = 0;
    let waveStartedAt = Date.now();
    const overallStartedAt = Date.now();

    pulseTimer = setInterval(() => {
      if (signal.aborted) {
        clearPulse();
        return;
      }
      const totalSec = Math.max(1, Math.round((Date.now() - overallStartedAt) / 1000));
      const waveSec = Math.max(0.5, (Date.now() - waveStartedAt) / 1000);
      const doneShare = completed / numSlices;
      const inflightShare = (activeCount / numSlices) * 0.85 * (1 - Math.exp(-waveSec / 18));
      const pct = Math.min(94, Math.max(8, Math.round(8 + (doneShare + inflightShare) * 86)));
      emit(pct, `AI Studio separating Voice & Music (${totalSec}s • ${completed}/${numSlices} parts done)...`);
    }, 600);

    try {
      const workers = Array.from({ length: Math.min(CONCURRENCY, numSlices) }, async () => {
        while (nextIdx < numSlices && !signal.aborted) {
          const myIdx = nextIdx++;
          activeCount++;
          try {
            results[myIdx] = await invokeLambdaSlice(slices[myIdx], lambdaUrl, signal);
            completed++;
            waveStartedAt = Date.now();
          } finally {
            activeCount--;
          }
        }
      });
      await Promise.all(workers);
    } finally {
      clearPulse();
    }

    if (signal.aborted) throw makeCancelledError();

    emit(96, 'Blending separated Voice & Music seamlessly...');
    const outChannels = Math.min(2, Math.max(1, buffer.numberOfChannels));
    const { vocalBuffer, musicBuffer } = stitchOverlappingStemSlices(
      results,
      plan,
      buffer.length,
      buffer.sampleRate,
      outChannels
    );

    emit(100, 'AI Studio separation complete!');
    return {
      vocalBuffer,
      musicBuffer,
      isAiSeparated: true,
      isTrueStereoMix: vocalBuffer.numberOfChannels >= 2,
    };
  })();

  const jobRecord = { buffer, controller, listeners, clearPulse, promise: runPromise };
  activeLambdaJob = jobRecord;

  try {
    return await runPromise;
  } finally {
    clearPulse();
    if (activeLambdaJob === jobRecord) {
      activeLambdaJob = null;
    }
  }
}

export async function separateStemsSmart(buffer, onProgress = null) {
  const aiCfg = state.config && state.config.audioDefaults && state.config.audioDefaults.aiVocalModel;
  if (!aiCfg || !aiCfg.enabled) {
    return await global.PureAudioEngine.separateVocalAndMusicStems(buffer, (pct) => {
      if (onProgress) onProgress(pct, `Separating Voice & Music (${pct}%)...`);
    });
  }

  const awsLambdaUrl = String(aiCfg.awsLambdaUrl || '').trim();
  if (
    awsLambdaUrl &&
    activeLambdaJob &&
    activeLambdaJob.buffer === buffer &&
    !activeLambdaJob.controller.signal.aborted
  ) {
    if (onProgress) activeLambdaJob.listeners.add(onProgress);
    return await activeLambdaJob.promise;
  }

  // Enforce 10 min/day Free & 50 min/day Pro quota before starting a new AI separation run
  await authorizeAiQuota(buffer.duration);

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
