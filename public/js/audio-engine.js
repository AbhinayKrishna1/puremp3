/**
 * Audio Slice Lab — Context-Dynamic Web Audio DSP, MP3 & ZIP Engine
 * Derives sample rates, channel counts, adaptive silence thresholds, and waveform
 * bucket density dynamically from the runtime audio hardware and media stream.
 */

(function (global) {
  'use strict';

  let sharedAudioCtx = null;
  let activePreviewSource = null;
  let activeSecondarySource = null;
  let liveVocalGainNode = null;
  let liveMusicGainNode = null;
  let activePreviewOnEnded = null;
  let previewStartCtxTime = 0;
  let previewStartOffsetSec = 0;

  function getAudioContext() {
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      const Ctx = global.AudioContext || global.webkitAudioContext;
      sharedAudioCtx = new Ctx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  }

  function getHardwareSampleRate() {
    if (sharedAudioCtx && sharedAudioCtx.sampleRate) {
      return sharedAudioCtx.sampleRate;
    }
    return 48000;
  }

  function pauseDomResultPlayer() {
    try {
      if (global.document) {
        const el = global.document.getElementById('result-audio-player');
        if (el && !el.paused) el.pause();
      }
    } catch (_) {}
  }

  function parseTimestamp(input, fallbackSec = 0) {
    if (input === null || input === undefined) return fallbackSec;
    const raw = String(input).trim();
    if (!raw) return fallbackSec;

    if (raw.includes(':')) {
      const parts = raw.split(':').map(Number);
      if (parts.some((n) => Number.isNaN(n) || n < 0)) return fallbackSec;
      if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
      if (parts.length === 2) return parts[0] * 60 + parts[1];
    }

    const dotMatch = raw.match(/^(\d+)\.(\d{2})$/);
    if (dotMatch) {
      const mins = parseInt(dotMatch[1], 10);
      const secs = parseInt(dotMatch[2], 10);
      if (secs < 60) return mins * 60 + secs;
    }

    const numeric = parseFloat(raw);
    return Number.isFinite(numeric) && numeric >= 0 ? numeric : fallbackSec;
  }

  function formatDuration(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const total = Math.round(seconds);
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hrs > 0) {
      return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }
    return `${mins}:${String(secs).padStart(2, '0')}`;
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const exp = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    const val = bytes / Math.pow(1024, exp);
    return `${exp === 0 ? Math.round(val) : val.toFixed(1)} ${units[exp]}`;
  }

  async function decodeMediaFile(file, onStatus = () => {}) {
    const arrayBuffer = await file.arrayBuffer();
    const ctx = getAudioContext();
    try {
      return await ctx.decodeAudioData(arrayBuffer.slice(0));
    } catch {
      try {
        const { decodeWithFFmpeg } = await import('./ffmpeg-decoder.js');
        const decoded = await decodeWithFFmpeg(arrayBuffer, file.name, onStatus);
        return await ctx.decodeAudioData(decoded);
      } catch (error) {
        throw new Error(`Unable to decode "${file.name}". ${error.message || error}`, {
          cause: error,
        });
      }
    }
  }

  /**
   * Computes peak waveform buckets dynamically sized to the target render container.
   */
  function extractWaveformPeaks(audioBuffer, requestedBuckets) {
    const bucketCount = Math.max(32, Math.min(400, Math.round(requestedBuckets || 120)));
    const numCh = audioBuffer.numberOfChannels;
    const channels = Array.from({ length: numCh }, (_, c) => audioBuffer.getChannelData(c));
    const len = audioBuffer.length;
    const step = Math.max(1, Math.floor(len / bucketCount));
    const peaks = new Float32Array(bucketCount);
    let globalMax = 1e-4;

    for (let i = 0; i < bucketCount; i++) {
      const start = i * step;
      const end = Math.min(len, start + step);
      let max = 0;
      const innerStride = Math.max(1, Math.floor((end - start) / 64));
      for (let j = start; j < end; j += innerStride) {
        let sum = 0;
        for (let c = 0; c < numCh; c++) sum += Math.abs(channels[c][j]);
        const avg = sum / numCh;
        if (avg > max) max = avg;
      }
      peaks[i] = max;
      if (max > globalMax) globalMax = max;
    }

    for (let i = 0; i < bucketCount; i++) {
      peaks[i] = Math.min(1, peaks[i] / globalMax);
    }
    return peaks;
  }

  function isPreviewPlaying() {
    return Boolean(activePreviewSource);
  }

  function stopPreview() {
    const prevCallback = activePreviewOnEnded;
    activePreviewOnEnded = null;
    liveVocalGainNode = null;
    liveMusicGainNode = null;
    for (const src of [activePreviewSource, activeSecondarySource]) {
      if (src) {
        src.onended = null;
        try {
          src.stop();
          src.disconnect();
        } catch (_) {}
      }
    }
    activePreviewSource = null;
    activeSecondarySource = null;
    if (typeof prevCallback === 'function') {
      try {
        prevCallback();
      } catch (_) {}
    }
  }

  function setLiveStemVolumes(vocalPct, musicPct) {
    const vGain = Math.max(0, Math.min(2.0, Number(vocalPct) / 100));
    const mGain = Math.max(0, Math.min(2.0, Number(musicPct) / 100));
    if (liveVocalGainNode && sharedAudioCtx) {
      liveVocalGainNode.gain.setTargetAtTime(vGain, sharedAudioCtx.currentTime, 0.015);
    }
    if (liveMusicGainNode && sharedAudioCtx) {
      liveMusicGainNode.gain.setTargetAtTime(mGain, sharedAudioCtx.currentTime, 0.015);
    }
  }

  function getPreviewPositionSec() {
    if (!activePreviewSource || !sharedAudioCtx) return null;
    return Math.max(0, previewStartOffsetSec + Math.max(0, sharedAudioCtx.currentTime - previewStartCtxTime));
  }

  function playDualStemPreview(vocalBuffer, musicBuffer, vocalPct = 0, musicPct = 100, startSec = 0, endSec = null, onEnded = null) {
    stopPreview();
    pauseDomResultPlayer();
    const ctx = getAudioContext();
    const vSrc = ctx.createBufferSource();
    const mSrc = ctx.createBufferSource();
    const vGain = ctx.createGain();
    const mGain = ctx.createGain();

    vSrc.buffer = vocalBuffer;
    mSrc.buffer = musicBuffer;
    vGain.gain.value = Math.max(0, Math.min(2.0, Number(vocalPct) / 100));
    mGain.gain.value = Math.max(0, Math.min(2.0, Number(musicPct) / 100));

    vSrc.connect(vGain);
    vGain.connect(ctx.destination);
    mSrc.connect(mGain);
    mGain.connect(ctx.destination);

    const maxDur = Math.min(vocalBuffer.duration, musicBuffer.duration);
    const safeStart = Math.max(0, Math.min(maxDur, startSec));
    const safeEnd = endSec !== null ? Math.max(safeStart + 0.05, Math.min(maxDur, endSec)) : maxDur;
    const dur = Math.max(0.05, safeEnd - safeStart);

    liveVocalGainNode = vGain;
    liveMusicGainNode = mGain;
    activePreviewOnEnded = onEnded;

    vSrc.onended = () => {
      if (activePreviewSource === vSrc) {
        activePreviewSource = null;
        activeSecondarySource = null;
        liveVocalGainNode = null;
        liveMusicGainNode = null;
        const cb = activePreviewOnEnded;
        activePreviewOnEnded = null;
        if (typeof cb === 'function') cb();
      }
    };

    activePreviewSource = vSrc;
    activeSecondarySource = mSrc;
    const launchAt = ctx.currentTime + 0.01;
    previewStartCtxTime = launchAt;
    previewStartOffsetSec = safeStart;
    vSrc.start(launchAt, safeStart, dur);
    mSrc.start(launchAt, safeStart, dur);
    return vSrc;
  }

  function playBufferSegment(audioBuffer, startSec = 0, endSec = null, onEnded = null) {
    stopPreview();
    pauseDomResultPlayer();
    const ctx = getAudioContext();
    const src = ctx.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(ctx.destination);

    const safeStart = Math.max(0, Math.min(audioBuffer.duration, startSec));
    const safeEnd =
      endSec !== null ? Math.max(safeStart + 0.05, Math.min(audioBuffer.duration, endSec)) : audioBuffer.duration;
    const dur = Math.max(0.05, safeEnd - safeStart);

    activePreviewOnEnded = onEnded;
    src.onended = () => {
      if (activePreviewSource === src) {
        activePreviewSource = null;
        const cb = activePreviewOnEnded;
        activePreviewOnEnded = null;
        if (typeof cb === 'function') cb();
      }
    };
    activePreviewSource = src;
    previewStartCtxTime = ctx.currentTime;
    previewStartOffsetSec = safeStart;
    src.start(0, safeStart, dur);
    return src;
  }

  function createBuffer(numChannels, length, sampleRate) {
    const chCount = Math.max(1, numChannels);
    const safeLen = Math.max(1, length);
    const sr = sampleRate || 44100;
    if (global.AudioContext || global.webkitAudioContext) {
      const ctx = getAudioContext();
      return ctx.createBuffer(chCount, safeLen, sampleRate || ctx.sampleRate);
    }
    const chans = Array.from({ length: chCount }, () => new Float32Array(safeLen));
    return {
      numberOfChannels: chCount,
      length: safeLen,
      sampleRate: sr,
      duration: safeLen / sr,
      getChannelData: (c) => chans[c],
    };
  }

  function sliceAudioBuffer(buffer, startSec, endSec, fadeSec = 0.015) {
    const sr = buffer.sampleRate;
    const channels = Math.max(1, Math.min(2, buffer.numberOfChannels));
    const sIdx = Math.max(0, Math.min(buffer.length - 1, Math.floor(startSec * sr)));
    const eIdx = Math.max(sIdx + 1, Math.min(buffer.length, Math.floor(endSec * sr)));
    const segLen = eIdx - sIdx;

    const out = createBuffer(channels, segLen, sr);
    const fadeSamples = Math.min(Math.floor(segLen / 3), Math.floor(fadeSec * sr));

    for (let c = 0; c < channels; c++) {
      const srcData = buffer.getChannelData(c);
      const dstData = out.getChannelData(c);
      for (let i = 0; i < segLen; i++) {
        let sample = srcData[sIdx + i];
        if (fadeSamples > 0) {
          if (i < fadeSamples) sample *= i / fadeSamples;
          else if (i >= segLen - fadeSamples) sample *= (segLen - 1 - i) / fadeSamples;
        }
        dstData[i] = sample;
      }
    }
    return out;
  }

  function normalizeBufferRMS(buffer, targetRMS = 0.18) {
    const channels = buffer.numberOfChannels;
    const len = buffer.length;
    let sumSq = 0;
    let count = 0;
    const stride = Math.max(1, Math.floor(len / Math.min(len, 48000)));

    for (let c = 0; c < channels; c++) {
      const data = buffer.getChannelData(c);
      for (let i = 0; i < len; i += stride) {
        sumSq += data[i] * data[i];
        count++;
      }
    }
    const rms = Math.sqrt(sumSq / Math.max(1, count));
    if (rms < 5e-4) return buffer;

    const gain = Math.min(4.0, targetRMS / rms);
    return applyVolumeBoost(buffer, gain);
  }

  async function resampleBuffer(buffer, targetSampleRate, targetChannels) {
    const sr = targetSampleRate || buffer.sampleRate || getHardwareSampleRate();
    const ch = targetChannels || Math.max(1, Math.min(2, buffer.numberOfChannels));
    if (buffer.sampleRate === sr && buffer.numberOfChannels === ch) {
      return buffer;
    }
    const outLength = Math.max(1, Math.round(buffer.duration * sr));
    const offline = new OfflineAudioContext(ch, outLength, sr);
    const src = offline.createBufferSource();
    src.buffer = buffer;
    src.connect(offline.destination);
    src.start(0);
    return await offline.startRendering();
  }

  async function mergeAudioBuffers(buffers, crossfadeSec = 0.35, normalizeEach = false) {
    if (!buffers.length) throw new Error('No audio segments provided to merge.');
    if (buffers.length === 1 && !normalizeEach) return buffers[0];

    // Dynamically pick highest sample rate & max stereo channel count among input tracks
    const targetSR = buffers.reduce((maxSr, b) => Math.max(maxSr, b.sampleRate || 0), 0) || getHardwareSampleRate();
    const targetCh = Math.min(2, buffers.reduce((maxCh, b) => Math.max(maxCh, b.numberOfChannels || 1), 1));

    const prepared = [];
    for (const b of buffers) {
      let resampled = await resampleBuffer(b, targetSR, targetCh);
      if (normalizeEach) resampled = normalizeBufferRMS(resampled);
      prepared.push(resampled);
    }

    const xfadeSamples = Math.max(0, Math.floor(crossfadeSec * targetSR));
    let totalLen = prepared[0].length;
    for (let i = 1; i < prepared.length; i++) {
      const overlap = Math.min(
        xfadeSamples,
        Math.floor(prepared[i - 1].length / 3),
        Math.floor(prepared[i].length / 3)
      );
      totalLen += prepared[i].length - overlap;
    }

    const out = createBuffer(targetCh, totalLen, targetSR);
    let writePos = 0;

    for (let i = 0; i < prepared.length; i++) {
      const cur = prepared[i];
      const prevOverlap =
        i === 0
          ? 0
          : Math.min(xfadeSamples, Math.floor(prepared[i - 1].length / 3), Math.floor(cur.length / 3));
      const startPos = writePos - prevOverlap;

      for (let c = 0; c < targetCh; c++) {
        const src = cur.getChannelData(c);
        const dst = out.getChannelData(c);
        for (let s = 0; s < cur.length; s++) {
          if (s < prevOverlap && prevOverlap > 0) {
            const fadeIn = s / prevOverlap;
            dst[startPos + s] = dst[startPos + s] * (1 - fadeIn) + src[s] * fadeIn;
          } else {
            dst[startPos + s] = src[s];
          }
        }
      }
      writePos = startPos + cur.length;
    }

    return out;
  }

  function applyVolumeBoost(buffer, multiplier = 2.0) {
    const channels = Math.max(1, Math.min(2, buffer.numberOfChannels));
    const out = createBuffer(channels, buffer.length, buffer.sampleRate);
    for (let c = 0; c < channels; c++) {
      const src = buffer.getChannelData(c);
      const dst = out.getChannelData(c);
      for (let i = 0; i < src.length; i++) {
        const amplified = src[i] * multiplier;
        if (Math.abs(amplified) <= 0.75) {
          dst[i] = amplified;
        } else {
          const sign = amplified < 0 ? -1 : 1;
          dst[i] = sign * (0.75 + 0.24 * Math.tanh((Math.abs(amplified) - 0.75) / 0.25));
        }
      }
    }
    return out;
  }

  function applyBothEarsMonoFix(buffer) {
    const sr = buffer.sampleRate;
    const len = buffer.length;
    const out = createBuffer(2, len, sr);
    const outL = out.getChannelData(0);
    const outR = out.getChannelData(1);

    if (buffer.numberOfChannels === 1) {
      const mono = buffer.getChannelData(0);
      outL.set(mono);
      outR.set(mono);
      return out;
    }

    const chL = buffer.getChannelData(0);
    const chR = buffer.getChannelData(1);

    let energyL = 0;
    let energyR = 0;
    const stride = Math.max(1, Math.floor(len / Math.min(len, 24000)));
    for (let i = 0; i < len; i += stride) {
      energyL += chL[i] * chL[i];
      energyR += chR[i] * chR[i];
    }

    const rmsL = Math.sqrt(energyL);
    const rmsR = Math.sqrt(energyR);

    for (let i = 0; i < len; i++) {
      let monoSample;
      if (rmsR < rmsL * 0.12) monoSample = chL[i];
      else if (rmsL < rmsR * 0.12) monoSample = chR[i];
      else monoSample = (chL[i] + chR[i]) * 0.5;
      outL[i] = monoSample;
      outR[i] = monoSample;
    }
    return out;
  }

  /**
   * Adaptive Noise-Floor Silence Detector: measures the recording's own ambient room floor
   * and peak speech energy dynamically instead of relying on a single static dB threshold.
   */
  async function removeDeadSilence(buffer, minSilenceSec = 1.2) {
    const sr = buffer.sampleRate;
    const channels = Math.max(1, Math.min(2, buffer.numberOfChannels));
    const frameDurationSec = 0.05;
    const windowSamples = Math.max(1, Math.floor(frameDurationSec * sr));
    const numFrames = Math.ceil(buffer.length / windowSamples);
    const minSilentFrames = Math.max(3, Math.round(minSilenceSec / frameDurationSec));
    const padFrames = 3;

    const ch0 = buffer.getChannelData(0);
    const ch1 = channels > 1 ? buffer.getChannelData(1) : null;
    const frameRms = new Float32Array(numFrames);

    for (let f = 0; f < numFrames; f++) {
      const start = f * windowSamples;
      const end = Math.min(buffer.length, start + windowSamples);
      let sum = 0;
      for (let i = start; i < end; i += 2) {
        const v = ch1 ? (Math.abs(ch0[i]) + Math.abs(ch1[i])) * 0.5 : Math.abs(ch0[i]);
        sum += v * v;
      }
      frameRms[f] = Math.sqrt(sum / Math.max(1, (end - start) / 2));
    }

    // Dynamically estimate true ambient noise floor (5th pct) vs active speech level (90th pct)
    const sorted = Float32Array.from(frameRms).sort();
    const p05 = sorted[Math.floor(sorted.length * 0.05)] || 0;
    const p90 = sorted[Math.floor(sorted.length * 0.9)] || 0.05;
    const adaptiveThreshold = Math.max(0.005, Math.min(p90 * 0.18, p05 * 2.2 + p90 * 0.07));

    const isSpeech = new Uint8Array(numFrames);
    for (let f = 0; f < numFrames; f++) {
      if (frameRms[f] >= adaptiveThreshold) isSpeech[f] = 1;
    }

    let silentRun = 0;
    for (let f = 0; f < numFrames; f++) {
      if (isSpeech[f] === 0) {
        silentRun++;
      } else {
        if (silentRun > 0 && silentRun < minSilentFrames) {
          for (let k = f - silentRun; k < f; k++) isSpeech[k] = 1;
        }
        silentRun = 0;
      }
    }
    if (silentRun > 0 && silentRun < minSilentFrames) {
      for (let k = numFrames - silentRun; k < numFrames; k++) isSpeech[k] = 1;
    }

    const keepFrame = new Uint8Array(numFrames);
    for (let f = 0; f < numFrames; f++) {
      if (isSpeech[f]) {
        const a = Math.max(0, f - padFrames);
        const b = Math.min(numFrames - 1, f + padFrames);
        for (let k = a; k <= b; k++) keepFrame[k] = 1;
      }
    }

    const slices = [];
    let segStart = -1;
    for (let f = 0; f < numFrames; f++) {
      if (keepFrame[f] && segStart === -1) {
        segStart = f;
      } else if (!keepFrame[f] && segStart !== -1) {
        slices.push(
          sliceAudioBuffer(
            buffer,
            (segStart * windowSamples) / sr,
            Math.min(buffer.duration, (f * windowSamples) / sr),
            0.012
          )
        );
        segStart = -1;
      }
    }
    if (segStart !== -1) {
      slices.push(sliceAudioBuffer(buffer, (segStart * windowSamples) / sr, buffer.duration, 0.012));
    }

    if (!slices.length) return buffer;
    return await mergeAudioBuffers(slices, 0.02, false);
  }

  async function applySpeedAndReverb(buffer, playbackRate = 0.85, reverbAmount = 0.35) {
    const safeRate = Math.max(0.4, Math.min(2.5, playbackRate));
    const sr = buffer.sampleRate || getHardwareSampleRate();
    const outChannels = reverbAmount > 0.01 ? 2 : Math.max(1, Math.min(2, buffer.numberOfChannels));
    const tailSec = reverbAmount > 0.01 ? 2.1 : 0.05;
    const outLength = Math.max(1, Math.ceil((buffer.duration / safeRate + tailSec) * sr));

    const offline = new OfflineAudioContext(outChannels, outLength, sr);
    const src = offline.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = safeRate;

    if (reverbAmount > 0.01) {
      const dryGain = offline.createGain();
      const wetGain = offline.createGain();
      const preDelay = offline.createDelay(0.1);
      const reverbHp = offline.createBiquadFilter();
      const reverbLp = offline.createBiquadFilter();

      dryGain.gain.value = 1 - reverbAmount * 0.28;
      wetGain.gain.value = reverbAmount * 0.48;
      preDelay.delayTime.value = 0.022;

      reverbHp.type = 'highpass';
      reverbHp.frequency.value = 165;
      reverbLp.type = 'lowpass';
      reverbLp.frequency.value = 3600;

      const irLen = Math.floor(sr * 2.2);
      const irBuffer = offline.createBuffer(outChannels, irLen, sr);
      for (let c = 0; c < outChannels; c++) {
        const irData = irBuffer.getChannelData(c);
        for (let i = 0; i < irLen; i++) {
          const env = Math.pow(1 - i / irLen, 2.8) * (i < sr * 0.008 ? i / (sr * 0.008) : 1);
          irData[i] = (Math.random() * 2 - 1) * env;
        }
      }

      const convolver = offline.createConvolver();
      convolver.buffer = irBuffer;

      src.connect(dryGain);
      dryGain.connect(offline.destination);

      src.connect(preDelay);
      preDelay.connect(reverbHp);
      reverbHp.connect(reverbLp);
      reverbLp.connect(convolver);
      convolver.connect(wetGain);
      wetGain.connect(offline.destination);
    } else {
      src.connect(offline.destination);
    }

    src.start(0);
    const rendered = await offline.startRendering();

    // Prevent any digital clipping when dry + wet signals sum above 0 dBFS
    let peak = 0;
    for (let c = 0; c < rendered.numberOfChannels; c++) {
      const data = rendered.getChannelData(c);
      for (let i = 0; i < data.length; i += 4) {
        const a = Math.abs(data[i]);
        if (a > peak) peak = a;
      }
    }
    if (peak > 0.96) {
      const scale = 0.94 / peak;
      for (let c = 0; c < rendered.numberOfChannels; c++) {
        const data = rendered.getChannelData(c);
        for (let i = 0; i < data.length; i++) data[i] *= scale;
      }
    }
    return rendered;
  }

  async function loopAudioBuffer(buffer, repeatCount = 3) {
    const count = Math.max(2, Math.min(50, Math.round(repeatCount)));
    return await mergeAudioBuffers(Array.from({ length: count }, () => buffer), 0.08, false);
  }

  function softLimitInPlace(audioBuffer, ceiling = 0.95) {
    const knee = 0.72;
    const span = Math.max(0.05, ceiling - knee);
    for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
      const d = audioBuffer.getChannelData(c);
      for (let i = 0; i < d.length; i++) {
        const x = d[i];
        const ax = Math.abs(x);
        if (ax > knee) {
          d[i] = (x < 0 ? -1 : 1) * (knee + span * Math.tanh((ax - knee) / span));
        }
      }
    }
    return audioBuffer;
  }

  function runBiquadChannel(samples, b0, b1, b2, a1, a2) {
    const out = new Float32Array(samples.length);
    let x1 = 0;
    let x2 = 0;
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < samples.length; i++) {
      const x0 = samples[i];
      const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = x0;
      y2 = y1;
      y1 = y0;
      out[i] = y0;
    }
    return out;
  }

  function computeLowShelfCoeffs(sr, freqHz, gainDb) {
    const A = Math.pow(10, gainDb / 40);
    const w0 = (2 * Math.PI * freqHz) / sr;
    const cosw = Math.cos(w0);
    const sinw = Math.sin(w0);
    const alpha = (sinw / 2) * Math.sqrt(2);
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
    const a0 = A + 1 + (A - 1) * cosw + twoSqrtAAlpha;
    return {
      b0: (A * (A + 1 - (A - 1) * cosw + twoSqrtAAlpha)) / a0,
      b1: (2 * A * (A - 1 - (A + 1) * cosw)) / a0,
      b2: (A * (A + 1 - (A - 1) * cosw - twoSqrtAAlpha)) / a0,
      a1: (-2 * (A - 1 + (A + 1) * cosw)) / a0,
      a2: (A + 1 + (A - 1) * cosw - twoSqrtAAlpha) / a0,
    };
  }

  /**
   * Studio Bass Boost, Live Concert Stadium Hall & 8D Surround Engine.
   * Uses native C++ OfflineAudioContext on phones/desktops (<0.4s, zero UI blocking)
   * with a deterministic DSP fallback when OfflineAudioContext is absent (Node unit tests).
   */
  async function applyBassAndConcert(buffer, preset = 'dj') {
    const presets = {
      car: { bassDb: 5.5, bassHz: 92, mudCutDb: -1.2, reverbWet: 0, width: 1.05, pan8d: false },
      dj: { bassDb: 9.0, bassHz: 86, mudCutDb: -1.8, reverbWet: 0, width: 1.12, pan8d: false },
      concert: { bassDb: 6.5, bassHz: 88, mudCutDb: -1.4, reverbWet: 0.44, width: 1.32, pan8d: false },
      surround8d: { bassDb: 5.5, bassHz: 88, mudCutDb: -1.0, reverbWet: 0.34, width: 1.2, pan8d: true },
    };
    const cfg = presets[preset] || presets.dj;
    const sr = buffer.sampleRate || getHardwareSampleRate();
    const tailSec = cfg.reverbWet > 0 ? 1.85 : 0;
    const outLen = Math.max(1, buffer.length + Math.round(tailSec * sr));
    const OfflineCtx = global.OfflineAudioContext || global.webkitOfflineAudioContext;

    let rendered;
    if (OfflineCtx) {
      const offline = new OfflineCtx(2, outLen, sr);
      const src = offline.createBufferSource();
      src.buffer = buffer;

      const subHp = offline.createBiquadFilter();
      subHp.type = 'highpass';
      subHp.frequency.value = 28;
      subHp.Q.value = 0.707;

      const lowShelf = offline.createBiquadFilter();
      lowShelf.type = 'lowshelf';
      lowShelf.frequency.value = cfg.bassHz;
      lowShelf.gain.value = cfg.bassDb;

      const mudCut = offline.createBiquadFilter();
      mudCut.type = 'peaking';
      mudCut.frequency.value = 275;
      mudCut.Q.value = 1.1;
      mudCut.gain.value = cfg.mudCutDb;

      const trimGain = offline.createGain();
      trimGain.gain.value = cfg.bassDb >= 8 ? 0.72 : 0.82;

      src.connect(subHp);
      subHp.connect(lowShelf);
      lowShelf.connect(mudCut);
      mudCut.connect(trimGain);

      if (cfg.reverbWet > 0) {
        const dryGain = offline.createGain();
        const wetGain = offline.createGain();
        const preDelay = offline.createDelay(0.1);
        const revHp = offline.createBiquadFilter();
        const revLp = offline.createBiquadFilter();

        dryGain.gain.value = 1 - cfg.reverbWet * 0.25;
        wetGain.gain.value = cfg.reverbWet * 0.52;
        preDelay.delayTime.value = 0.032;
        revHp.type = 'highpass';
        revHp.frequency.value = 160;
        revLp.type = 'lowpass';
        revLp.frequency.value = 4200;

        const irLen = Math.floor(sr * 2.3);
        const irBuf = offline.createBuffer(2, irLen, sr);
        for (let c = 0; c < 2; c++) {
          const irData = irBuf.getChannelData(c);
          let seed = c === 0 ? 1234567 : 7654321;
          for (let i = 0; i < irLen; i++) {
            seed = (seed * 1664525 + 1013904223) >>> 0;
            const white = (seed / 2147483648) - 1;
            const attack = i < sr * 0.012 ? i / (sr * 0.012) : 1;
            const env = Math.pow(1 - i / irLen, 2.55) * attack;
            irData[i] = white * env;
          }
        }
        const conv = offline.createConvolver();
        conv.buffer = irBuf;

        trimGain.connect(dryGain);
        dryGain.connect(offline.destination);

        trimGain.connect(preDelay);
        preDelay.connect(revHp);
        revHp.connect(revLp);
        revLp.connect(conv);
        conv.connect(wetGain);
        wetGain.connect(offline.destination);
      } else {
        trimGain.connect(offline.destination);
      }

      src.start(0);
      rendered = await offline.startRendering();
    } else {
      // Deterministic Float32 DSP path (used when OfflineAudioContext is unavailable)
      rendered = createBuffer(2, outLen, sr);
      const inL = buffer.getChannelData(0);
      const inR = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : inL;
      const paddedL = new Float32Array(outLen);
      const paddedR = new Float32Array(outLen);
      paddedL.set(inL);
      paddedR.set(inR);

      const shelf = computeLowShelfCoeffs(sr, cfg.bassHz, cfg.bassDb);
      const eqL = runBiquadChannel(paddedL, shelf.b0, shelf.b1, shelf.b2, shelf.a1, shelf.a2);
      const eqR = runBiquadChannel(paddedR, shelf.b0, shelf.b1, shelf.b2, shelf.a1, shelf.a2);
      const atten = cfg.bassDb >= 8 ? 0.72 : 0.82;
      const outL = rendered.getChannelData(0);
      const outR = rendered.getChannelData(1);

      if (cfg.reverbWet > 0) {
        const taps = [Math.round(sr * 0.033), Math.round(sr * 0.071), Math.round(sr * 0.119), Math.round(sr * 0.187)];
        const gains = [0.34, 0.25, 0.18, 0.12];
        for (let i = 0; i < outLen; i++) {
          let revL = 0;
          let revR = 0;
          for (let t = 0; t < taps.length; t++) {
            const idxL = i - taps[t];
            const idxR = i - taps[(t + 1) % taps.length];
            if (idxL >= 0) revL += eqR[idxL] * gains[t];
            if (idxR >= 0) revR += eqL[idxR] * gains[t];
          }
          outL[i] = (eqL[i] * (1 - cfg.reverbWet * 0.25) + revL * cfg.reverbWet) * atten;
          outR[i] = (eqR[i] * (1 - cfg.reverbWet * 0.25) + revR * cfg.reverbWet) * atten;
        }
      } else {
        for (let i = 0; i < outLen; i++) {
          outL[i] = eqL[i] * atten;
          outR[i] = eqR[i] * atten;
        }
      }
    }

    // Apply stereo stage widening or smooth 8D circular surround orbit
    const chL = rendered.getChannelData(0);
    const chR = rendered.getChannelData(1);
    if (cfg.pan8d) {
      const orbitHz = 0.125; // 8-second smooth 360-degree headphone orbit
      const twoPiF = (2 * Math.PI * orbitHz) / sr;
      for (let i = 0; i < rendered.length; i++) {
        const l = chL[i];
        const r = chR[i];
        const mono = (l + r) * 0.5;
        const side = (l - r) * 0.35;
        const pan = Math.sin(twoPiF * i); // -1 (left) to +1 (right)
        const angle = ((pan + 1) * 0.5) * (Math.PI * 0.5);
        chL[i] = mono * Math.cos(angle) * 1.22 + side;
        chR[i] = mono * Math.sin(angle) * 1.22 - side;
      }
    } else if (cfg.width > 1.01) {
      const w = cfg.width;
      for (let i = 0; i < rendered.length; i++) {
        const mid = (chL[i] + chR[i]) * 0.5;
        const side = (chL[i] - chR[i]) * 0.5 * w;
        chL[i] = mid + side;
        chR[i] = mid - side;
      }
    }

    return softLimitInPlace(rendered, 0.95);
  }

  /**
   * Mixes a singing or spoken voice recording over a background music / karaoke track
   * with studio vocal high-pass clarity, optional vocal hall reverb, and start-time offset.
   */
  async function mixVoiceOverMusic(musicBuffer, voiceBuffer, options = {}) {
    if (!musicBuffer) throw new Error('Please select a background song or karaoke track first.');
    if (!voiceBuffer) throw new Error('Please record your voice or select a voice audio file first.');

    const voicePct = Number.isFinite(Number(options.voicePct)) ? Number(options.voicePct) : 120;
    const musicPct = Number.isFinite(Number(options.musicPct)) ? Number(options.musicPct) : 75;
    const startOffsetSec = Math.max(0, Number(options.startOffsetSec) || 0);
    const style = options.vocalStyle || 'singer'; // 'singer' | 'speech' | 'concert'
    const reverbWet = style === 'concert' ? 0.38 : style === 'singer' ? 0.22 : 0;

    const sr = musicBuffer.sampleRate || voiceBuffer.sampleRate || getHardwareSampleRate();
    const tailSec = reverbWet > 0 ? 1.2 : 0.05;
    const totalDur = Math.max(musicBuffer.duration, startOffsetSec + voiceBuffer.duration + tailSec);
    const outLen = Math.max(1, Math.ceil(totalDur * sr));
    const OfflineCtx = global.OfflineAudioContext || global.webkitOfflineAudioContext;

    if (OfflineCtx) {
      const offline = new OfflineCtx(2, outLen, sr);

      const mSrc = offline.createBufferSource();
      mSrc.buffer = musicBuffer;
      const mGain = offline.createGain();
      mGain.gain.value = Math.max(0, Math.min(2.0, musicPct / 100));
      mSrc.connect(mGain);
      mGain.connect(offline.destination);

      // Convert single-channel phone mic recordings cleanly to centered stereo
      let preparedVoice = voiceBuffer;
      if (voiceBuffer.numberOfChannels === 1) {
        const stereoV = offline.createBuffer(2, voiceBuffer.length, voiceBuffer.sampleRate);
        const monoData = voiceBuffer.getChannelData(0);
        stereoV.getChannelData(0).set(monoData);
        stereoV.getChannelData(1).set(monoData);
        preparedVoice = stereoV;
      }

      const vSrc = offline.createBufferSource();
      vSrc.buffer = preparedVoice;

      const vHp = offline.createBiquadFilter();
      vHp.type = 'highpass';
      vHp.frequency.value = 85;

      const vPresence = offline.createBiquadFilter();
      vPresence.type = 'peaking';
      vPresence.frequency.value = 3200;
      vPresence.Q.value = 0.9;
      vPresence.gain.value = 2.5;

      const vGain = offline.createGain();
      vGain.gain.value = Math.max(0, Math.min(2.5, voicePct / 100));

      vSrc.connect(vHp);
      vHp.connect(vPresence);
      vPresence.connect(vGain);
      vGain.connect(offline.destination);

      if (reverbWet > 0) {
        const irLen = Math.floor(sr * (style === 'concert' ? 2.1 : 1.45));
        const irBuf = offline.createBuffer(2, irLen, sr);
        for (let c = 0; c < 2; c++) {
          const irData = irBuf.getChannelData(c);
          let seed = c === 0 ? 2468135 : 9753124;
          for (let i = 0; i < irLen; i++) {
            seed = (seed * 1664525 + 1013904223) >>> 0;
            const white = (seed / 2147483648) - 1;
            irData[i] = white * Math.pow(1 - i / irLen, 2.7);
          }
        }
        const preDelay = offline.createDelay(0.1);
        preDelay.delayTime.value = 0.024;
        const revLp = offline.createBiquadFilter();
        revLp.type = 'lowpass';
        revLp.frequency.value = 4600;
        const conv = offline.createConvolver();
        conv.buffer = irBuf;
        const wetGain = offline.createGain();
        wetGain.gain.value = reverbWet * Math.max(0.2, Math.min(2.0, voicePct / 100));

        vPresence.connect(preDelay);
        preDelay.connect(revLp);
        revLp.connect(conv);
        conv.connect(wetGain);
        wetGain.connect(offline.destination);
      }

      mSrc.start(0);
      vSrc.start(startOffsetSec);
      const mixed = await offline.startRendering();
      return softLimitInPlace(mixed, 0.95);
    }

    // Pure Float32 mixing fallback (used in Node unit tests without OfflineAudioContext)
    const out = createBuffer(2, outLen, sr);
    const outL = out.getChannelData(0);
    const outR = out.getChannelData(1);
    const mGainVal = Math.max(0, Math.min(2.0, musicPct / 100));
    const vGainVal = Math.max(0, Math.min(2.5, voicePct / 100));

    const mL = musicBuffer.getChannelData(0);
    const mR = musicBuffer.numberOfChannels > 1 ? musicBuffer.getChannelData(1) : mL;
    const mLen = Math.min(outLen, musicBuffer.length);
    for (let i = 0; i < mLen; i++) {
      outL[i] = mL[i] * mGainVal;
      outR[i] = mR[i] * mGainVal;
    }

    const vL = voiceBuffer.getChannelData(0);
    const vR = voiceBuffer.numberOfChannels > 1 ? voiceBuffer.getChannelData(1) : vL;
    const offsetSamples = Math.round(startOffsetSec * sr);
    for (let i = 0; i < voiceBuffer.length; i++) {
      const dstIdx = offsetSamples + i;
      if (dstIdx >= outLen) break;
      outL[dstIdx] += vL[i] * vGainVal;
      outR[dstIdx] += vR[i] * vGainVal;
      if (reverbWet > 0) {
        const tap1 = dstIdx + Math.round(sr * 0.038);
        const tap2 = dstIdx + Math.round(sr * 0.089);
        if (tap1 < outLen) {
          outL[tap1] += vR[i] * vGainVal * reverbWet * 0.35;
          outR[tap1] += vL[i] * vGainVal * reverbWet * 0.35;
        }
        if (tap2 < outLen) {
          outL[tap2] += vL[i] * vGainVal * reverbWet * 0.22;
          outR[tap2] += vR[i] * vGainVal * reverbWet * 0.22;
        }
      }
    }

    return softLimitInPlace(out, 0.95);
  }

  function softLimitSample(x) {
    const abs = Math.abs(x);
    if (abs <= 0.78) return x;
    const sign = x < 0 ? -1 : 1;
    return sign * (0.78 + 0.21 * Math.tanh((abs - 0.78) / 0.22));
  }

  const STFT_N = 2048;
  const STFT_HOP = 512;
  const STFT_BINS = 1025;
  const STFT_PAD = STFT_N - STFT_HOP;

  const { SINE_WIN, BIT_REV, TWID_COS, TWID_SIN } = (() => {
    const win = new Float32Array(STFT_N);
    const rev = new Uint16Array(STFT_N);
    for (let i = 0; i < STFT_N; i++) {
      win[i] = Math.sin((Math.PI * (i + 0.5)) / STFT_N);
      let x = i;
      let r = 0;
      for (let b = 0; b < 11; b++) {
        r = (r << 1) | (x & 1);
        x >>= 1;
      }
      rev[i] = r;
    }
    const cos = new Float32Array(STFT_N / 2);
    const sin = new Float32Array(STFT_N / 2);
    for (let k = 0; k < STFT_N / 2; k++) {
      const ang = (-2 * Math.PI * k) / STFT_N;
      cos[k] = Math.cos(ang);
      sin[k] = Math.sin(ang);
    }
    return { SINE_WIN: win, BIT_REV: rev, TWID_COS: cos, TWID_SIN: sin };
  })();

  function fft2048InPlace(re, im, inverse) {
    for (let i = 0; i < STFT_N; i++) {
      const j = BIT_REV[i];
      if (j > i) {
        const tr = re[i];
        re[i] = re[j];
        re[j] = tr;
        const ti = im[i];
        im[i] = im[j];
        im[j] = ti;
      }
    }

    for (let size = 2; size <= STFT_N; size <<= 1) {
      const half = size >> 1;
      const step = STFT_N / size;
      for (let base = 0; base < STFT_N; base += size) {
        let twIdx = 0;
        for (let j = 0; j < half; j++, twIdx += step) {
          const wr = TWID_COS[twIdx];
          const wi = inverse ? -TWID_SIN[twIdx] : TWID_SIN[twIdx];
          const a = base + j;
          const b = a + half;
          const tr = wr * re[b] - wi * im[b];
          const ti = wr * im[b] + wi * re[b];
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }

    if (inverse) {
      const invN = 1 / STFT_N;
      for (let i = 0; i < STFT_N; i++) {
        re[i] *= invN;
        im[i] *= invN;
      }
    }
  }

  function median5(a, b, c, d, e) {
    let t;
    if (a > b) { t = a; a = b; b = t; }
    if (d > e) { t = d; d = e; e = t; }
    if (a > d) { t = a; a = d; d = t; t = b; b = e; e = t; }
    if (b > c) { t = b; b = c; c = t; }
    if (b > d) { t = b; b = d; d = t; }
    return b > c ? c : b < d ? (c < d ? c : d) : b;
  }

  function percussiveMedian9(magArr, k) {
    // Sample 9 bins spanning k-8..k+8 (~350 Hz width) and take middle rank without allocations
    const k0 = k >= 8 ? k - 8 : 0;
    const k1 = k >= 6 ? k - 6 : 0;
    const k2 = k >= 4 ? k - 4 : 0;
    const k3 = k >= 2 ? k - 2 : 0;
    const k5 = k + 2 < STFT_BINS ? k + 2 : STFT_BINS - 1;
    const k6 = k + 4 < STFT_BINS ? k + 4 : STFT_BINS - 1;
    const k7 = k + 6 < STFT_BINS ? k + 6 : STFT_BINS - 1;
    const k8 = k + 8 < STFT_BINS ? k + 8 : STFT_BINS - 1;
    const mA = median5(magArr[k0], magArr[k1], magArr[k2], magArr[k3], magArr[k]);
    const mB = median5(magArr[k2], magArr[k], magArr[k5], magArr[k6], magArr[k7]);
    const mC = median5(magArr[k3], magArr[k5], magArr[k6], magArr[k7], magArr[k8]);
    return mA > mB ? (mB > mC ? mB : mA > mC ? mC : mA) : mA > mC ? mA : mB > mC ? mC : mB;
  }

  function detectTrueStereoMix(chL, chR) {
    let midSq = 0;
    let sideSq = 0;
    const len = chL.length;
    const stride = Math.max(1, Math.floor(len / Math.min(len, 48000)));
    for (let i = 0; i < len; i += stride) {
      const m = (chL[i] + chR[i]) * 0.5;
      const s = (chL[i] - chR[i]) * 0.5;
      midSq += m * m;
      sideSq += s * s;
    }
    return sideSq > midSq * 0.015;
  }

  function smoothRamp(x, edge0, edge1) {
    if (x <= edge0) return 0;
    if (x >= edge1) return 1;
    const t = (x - edge0) / (edge1 - edge0);
    return 0.5 - 0.5 * Math.cos(Math.PI * t);
  }

  /**
   * Single-Pass Complementary Dual-Stem Separator (Voice Stem + Music/Background Stem).
   * - Zero auto-makeup gain (Voice = 0% on a voice-only class recording stays genuinely silent, never boosted back up!).
   * - Stereo songs: Zero-phase STFT + 2D Median HPSS + Stereo Azimuth Wiener Separation.
   * - Mono / Recorded Class / Dual-Mono files: Full 75 Hz – 8.5 kHz human speech & vocal spectral gate + HPSS.
   */
  async function separateVocalAndMusicStems(buffer, onProgress = null) {
    const sr = buffer.sampleRate || 44100;
    const len = buffer.length;
    const hasTwoCh = buffer.numberOfChannels >= 2;
    const srcL = buffer.getChannelData(0);
    const srcR = hasTwoCh ? buffer.getChannelData(1) : srcL;
    const isTrueStereo = hasTwoCh && detectTrueStereoMix(srcL, srcR);

    const paddedLen = len + STFT_PAD * 2 + STFT_N;
    const numFrames = Math.ceil((len + STFT_PAD) / STFT_HOP) + 2;

    const vocAccL = new Float32Array(paddedLen);
    const vocAccR = new Float32Array(paddedLen);
    const musAccL = new Float32Array(paddedLen);
    const musAccR = new Float32Array(paddedLen);

    const fftRe = new Float32Array(STFT_N);
    const fftIm = new Float32Array(STFT_N);
    const vocLr = new Float32Array(STFT_BINS);
    const vocLi = new Float32Array(STFT_BINS);
    const vocRr = new Float32Array(STFT_BINS);
    const vocRi = new Float32Array(STFT_BINS);
    const musLr = new Float32Array(STFT_BINS);
    const musLi = new Float32Array(STFT_BINS);
    const musRr = new Float32Array(STFT_BINS);
    const musRi = new Float32Array(STFT_BINS);

    const rawVocalMask = new Float32Array(STFT_BINS);
    const smoothVocalMask = new Float32Array(STFT_BINS);
    const ambientFloor = new Float32Array(STFT_BINS);
    let floorInitialized = false;

    const RING = 5;
    const slots = Array.from({ length: RING }, () => ({
      Lr: new Float32Array(STFT_BINS),
      Li: new Float32Array(STFT_BINS),
      Rr: new Float32Array(STFT_BINS),
      Ri: new Float32Array(STFT_BINS),
      midMag: new Float32Array(STFT_BINS),
    }));

    function analyzeFrameIntoSlot(fIdx, slot) {
      const startInSrc = fIdx * STFT_HOP - STFT_PAD;
      for (let n = 0; n < STFT_N; n++) {
        const idx = startInSrc + n;
        const w = SINE_WIN[n];
        if (idx >= 0 && idx < len) {
          fftRe[n] = srcL[idx] * w;
          fftIm[n] = srcR[idx] * w;
        } else {
          fftRe[n] = 0;
          fftIm[n] = 0;
        }
      }
      fft2048InPlace(fftRe, fftIm, false);

      const { Lr, Li, Rr, Ri, midMag } = slot;
      Lr[0] = fftRe[0];
      Li[0] = 0;
      Rr[0] = fftIm[0];
      Ri[0] = 0;
      midMag[0] = Math.abs(0.5 * (Lr[0] + Rr[0]));

      const half = STFT_N >> 1;
      Lr[half] = fftRe[half];
      Li[half] = 0;
      Rr[half] = fftIm[half];
      Ri[half] = 0;
      midMag[half] = Math.abs(0.5 * (Lr[half] + Rr[half]));

      for (let k = 1; k < half; k++) {
        const nk = STFT_N - k;
        const lr = 0.5 * (fftRe[k] + fftRe[nk]);
        const li = 0.5 * (fftIm[k] - fftIm[nk]);
        const rr = 0.5 * (fftIm[k] + fftIm[nk]);
        const ri = 0.5 * (fftRe[nk] - fftRe[k]);
        Lr[k] = lr;
        Li[k] = li;
        Rr[k] = rr;
        Ri[k] = ri;
        midMag[k] = Math.hypot(0.5 * (lr + rr), 0.5 * (li + ri));
      }

      if (!floorInitialized && fIdx >= 2) {
        ambientFloor.set(midMag);
        floorInitialized = true;
      } else if (floorInitialized) {
        for (let k = 0; k < STFT_BINS; k++) {
          const mag = midMag[k];
          // Fast downward tracking, slow upward drift to track true room noise floor
          ambientFloor[k] = mag < ambientFloor[k]
            ? 0.75 * ambientFloor[k] + 0.25 * mag
            : ambientFloor[k] * 0.996 + mag * 0.004;
        }
      }
    }

    function inverseAndOverlapAdd(specLr, specLi, specRr, specRi, accL, accR, outBase) {
      const half = STFT_N >> 1;
      fftRe[0] = specLr[0];
      fftIm[0] = specRr[0];
      fftRe[half] = specLr[half];
      fftIm[half] = specRr[half];

      for (let k = 1; k < half; k++) {
        const nk = STFT_N - k;
        const lr = specLr[k];
        const li = specLi[k];
        const rr = specRr[k];
        const ri = specRi[k];
        fftRe[k] = lr - ri;
        fftIm[k] = li + rr;
        fftRe[nk] = lr + ri;
        fftIm[nk] = -li + rr;
      }

      fft2048InPlace(fftRe, fftIm, true);
      for (let n = 0; n < STFT_N; n++) {
        const w = SINE_WIN[n] * 0.5;
        accL[outBase + n] += fftRe[n] * w;
        accR[outBase + n] += fftIm[n] * w;
      }
    }

    for (let initF = 0; initF < 2; initF++) {
      analyzeFrameIntoSlot(initF, slots[initF + 2]);
    }
    for (const mirrorIdx of [0, 1]) {
      slots[mirrorIdx].Lr.set(slots[2].Lr);
      slots[mirrorIdx].Li.set(slots[2].Li);
      slots[mirrorIdx].Rr.set(slots[2].Rr);
      slots[mirrorIdx].Ri.set(slots[2].Ri);
      slots[mirrorIdx].midMag.set(slots[2].midMag);
    }

    const hzPerBin = sr / STFT_N;

    for (let centerF = 0; centerF < numFrames; centerF++) {
      const lookaheadF = centerF + 2;
      const writeSlot = slots[(centerF + 4) % RING];
      if (lookaheadF < numFrames) {
        analyzeFrameIntoSlot(lookaheadF, writeSlot);
      } else {
        const prevSlot = slots[(centerF + 3) % RING];
        writeSlot.midMag.set(prevSlot.midMag);
      }

      const s0 = slots[centerF % RING];
      const s1 = slots[(centerF + 1) % RING];
      const sC = slots[(centerF + 2) % RING];
      const s3 = slots[(centerF + 3) % RING];
      const s4 = slots[(centerF + 4) % RING];
      const { Lr, Li, Rr, Ri, midMag } = sC;

      for (let k = 0; k < STFT_BINS; k++) {
        const freq = k * hzPerBin;
        if (freq < 80 || freq > 10500) {
          rawVocalMask[k] = 0;
          continue;
        }

        const mr = 0.5 * (Lr[k] + Rr[k]);
        const mi = 0.5 * (Li[k] + Ri[k]);
        const srBin = 0.5 * (Lr[k] - Rr[k]);
        const siBin = 0.5 * (Li[k] - Ri[k]);
        const m2 = mr * mr + mi * mi;
        const s2 = srBin * srBin + siBin * siBin;

        const hEst = median5(s0.midMag[k], s1.midMag[k], midMag[k], s3.midMag[k], s4.midMag[k]);
        const pEst = percussiveMedian9(midMag, k);
        const h2 = hEst * hEst;
        const p2 = pEst * pEst;
        const harmonicRatio = h2 / (h2 + p2 * 1.25 + 1e-14);

        if (isTrueStereo) {
          // Stereo mix: sub-bass (<105 Hz) & cymbals (>9.5 kHz) + stereo instruments stay in Music; center voice goes to Voice
          const bandWin = smoothRamp(freq, 98, 165) * (1 - smoothRamp(freq, 7000, 9500));
          const centerMask = Math.pow(m2 / (m2 + 3.4 * s2 + 1e-14), 1.45);
          // Protect center kick/snare transients (<2.2 kHz) while capturing upper vocal consonants (2.2–8.5 kHz)
          const highConsonantBlend = smoothRamp(freq, 2000, 3600);
          const drumGate = (1 - highConsonantBlend) * (0.16 + 0.84 * harmonicRatio) + highConsonantBlend * (0.82 + 0.18 * harmonicRatio);
          rawVocalMask[k] = Math.min(1, bandWin * centerMask * drumGate);
        } else {
          // Mono / Recorded Class / Dual-Mono: keep <=88 Hz sub-bass in Music, capture full 95 Hz – 8.5 kHz speech & consonants
          const speechBand = smoothRamp(freq, 94, 106) * (1 - smoothRamp(freq, 7600, 9400));
          const floor = ambientFloor[k] * 1.45 + 1e-6;
          const aboveFloor = smoothRamp(midMag[k], floor, floor * 2.4);
          const upperSpeech = smoothRamp(freq, 180, 420);
          const sibilantSpeech = smoothRamp(freq, 2200, 3500);
          const baseVoiceGate = (1 - upperSpeech) * harmonicRatio + upperSpeech * (0.84 + 0.16 * harmonicRatio);
          const monoVoiceGate = Math.max(baseVoiceGate, sibilantSpeech * 0.985);
          rawVocalMask[k] = Math.min(0.995, speechBand * Math.max(monoVoiceGate, aboveFloor * 0.97));
        }
      }

      // 3-bin smoothing above 215 Hz (k >= 10) prevents musical-noise artifacts while keeping low-bass crossover razor-sharp
      for (let k = 0; k < 10; k++) {
        smoothVocalMask[k] = rawVocalMask[k];
      }
      smoothVocalMask[STFT_BINS - 1] = rawVocalMask[STFT_BINS - 1];
      for (let k = 10; k < STFT_BINS - 1; k++) {
        smoothVocalMask[k] = 0.25 * rawVocalMask[k - 1] + 0.5 * rawVocalMask[k] + 0.25 * rawVocalMask[k + 1];
      }

      for (let k = 0; k < STFT_BINS; k++) {
        const vMask = smoothVocalMask[k];
        const mr = 0.5 * (Lr[k] + Rr[k]);
        const mi = 0.5 * (Li[k] + Ri[k]);
        const srBin = 0.5 * (Lr[k] - Rr[k]);
        const siBin = 0.5 * (Li[k] - Ri[k]);

        // Voice stem: clean centered vocal/speech energy
        const vr = mr * vMask;
        const vi = mi * vMask;
        vocLr[k] = vr;
        vocLi[k] = vi;
        vocRr[k] = vr;
        vocRi[k] = vi;

        // Music/Background stem: exact complementary center remainder + 100% of stereo instruments
        const keptMr = mr * (1 - vMask);
        const keptMi = mi * (1 - vMask);
        musLr[k] = keptMr + srBin;
        musLi[k] = keptMi + siBin;
        musRr[k] = keptMr - srBin;
        musRi[k] = keptMi - siBin;
      }

      const outBase = centerF * STFT_HOP;
      inverseAndOverlapAdd(vocLr, vocLi, vocRr, vocRi, vocAccL, vocAccR, outBase);
      inverseAndOverlapAdd(musLr, musLi, musRr, musRi, musAccL, musAccR, outBase);

      if (centerF > 0 && centerF % 192 === 0) {
        if (onProgress) onProgress(Math.round((centerF / numFrames) * 100));
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    const outChannels = hasTwoCh ? 2 : 1;
    const vocalBuffer = createBuffer(outChannels, len, sr);
    const musicBuffer = createBuffer(outChannels, len, sr);

    const vL = vocalBuffer.getChannelData(0);
    const vR = outChannels === 2 ? vocalBuffer.getChannelData(1) : null;
    const mL = musicBuffer.getChannelData(0);
    const mR = outChannels === 2 ? musicBuffer.getChannelData(1) : null;

    for (let i = 0; i < len; i++) {
      const p = i + STFT_PAD;
      vL[i] = softLimitSample(vocAccL[p]);
      if (vR) vR[i] = softLimitSample(vocAccR[p]);
      mL[i] = softLimitSample(musAccL[p]);
      if (mR) mR[i] = softLimitSample(musAccR[p]);
    }

    return { vocalBuffer, musicBuffer, isTrueStereoMix: isTrueStereo };
  }

  function mixSeparatedStems(stems, vocalPct = 0, musicPct = 100) {
    const { vocalBuffer, musicBuffer, isTrueStereoMix } = stems;
    const len = vocalBuffer.length;
    const sr = vocalBuffer.sampleRate;
    const ch = vocalBuffer.numberOfChannels;
    const vGain = Math.max(0, Math.min(2.0, Number(vocalPct) / 100));
    const mGain = Math.max(0, Math.min(2.0, Number(musicPct) / 100));

    const out = createBuffer(ch, len, sr);
    for (let c = 0; c < ch; c++) {
      const vd = vocalBuffer.getChannelData(c);
      const md = musicBuffer.getChannelData(c);
      const dst = out.getChannelData(c);
      for (let i = 0; i < len; i++) {
        dst[i] = softLimitSample(vd[i] * vGain + md[i] * mGain);
      }
    }
    out.isTrueStereoMix = isTrueStereoMix;
    return out;
  }

  async function removeVocalsKaraoke(buffer, modeOrMix = 'balanced', onProgress = null) {
    const presetMap = {
      practice: { vocalPct: 28, musicPct: 100 },
      balanced: { vocalPct: 0, musicPct: 100 },
      max: { vocalPct: 0, musicPct: 105 },
    };
    const mix =
      modeOrMix && typeof modeOrMix === 'object'
        ? modeOrMix
        : presetMap[modeOrMix] || presetMap.balanced;
    const stems = await separateVocalAndMusicStems(buffer, onProgress);
    return mixSeparatedStems(stems, mix.vocalPct ?? 0, mix.musicPct ?? 100);
  }

  async function isolateVocalsRemoveMusic(buffer, modeOrMix = 'singing', onProgress = null) {
    const presetMap = {
      natural: { vocalPct: 100, musicPct: 22 },
      singing: { vocalPct: 100, musicPct: 0 },
      speech: { vocalPct: 115, musicPct: 0 },
    };
    const mix =
      modeOrMix && typeof modeOrMix === 'object'
        ? modeOrMix
        : presetMap[modeOrMix] || presetMap.singing;
    const stems = await separateVocalAndMusicStems(buffer, onProgress);
    return mixSeparatedStems(stems, mix.vocalPct ?? 100, mix.musicPct ?? 0);
  }

  function floatTo16BitPCM(float32Array) {
    const int16 = new Int16Array(float32Array.length);
    for (let i = 0; i < float32Array.length; i++) {
      const s = Math.max(-1, Math.min(1, float32Array[i]));
      int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return int16;
  }

  async function encodeAudioToMp3(audioBuffer, kbps, forceMono = false, onProgress = null) {
    if (!global.lamejs || !global.lamejs.Mp3Encoder) {
      throw new Error('MP3 encoding is unavailable. Reload the page and check that the MP3 encoder can load. No output was created.');
    }
    try {
      return await encodeMp3(audioBuffer, kbps, forceMono, onProgress);
    } catch (error) {
      throw new Error(`MP3 encoding failed: ${error.message}. No output was created.`, { cause: error });
    }
  }

  async function encodeMp3(audioBuffer, kbps, forceMono, onProgress) {
    const numChannels = forceMono ? 1 : Math.max(1, Math.min(2, audioBuffer.numberOfChannels));
    const sampleRate = audioBuffer.sampleRate;
    const bitrate = Number(kbps) || 192;
    const encoder = new global.lamejs.Mp3Encoder(numChannels, sampleRate, bitrate);

    const leftPCM = floatTo16BitPCM(audioBuffer.getChannelData(0));
    const rightPCM =
      numChannels === 2
        ? floatTo16BitPCM(
            audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : audioBuffer.getChannelData(0)
          )
        : null;

    const mp3Chunks = [];
    const blockSize = 1152 * 32;
    const totalSamples = leftPCM.length;

    for (let i = 0; i < totalSamples; i += blockSize) {
      const leftChunk = leftPCM.subarray(i, i + blockSize);
      const mp3buf =
        numChannels === 2 && rightPCM
          ? encoder.encodeBuffer(leftChunk, rightPCM.subarray(i, i + blockSize))
          : encoder.encodeBuffer(leftChunk);

      if (mp3buf.length > 0) mp3Chunks.push(new Uint8Array(mp3buf));
      if (onProgress) {
        onProgress(Math.min(98, Math.round(((i + leftChunk.length) / totalSamples) * 100)));
      }
      if ((i / blockSize) % 4 === 0) {
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    const endBuf = encoder.flush();
    if (endBuf.length > 0) mp3Chunks.push(new Uint8Array(endBuf));
    if (!mp3Chunks.length) throw new Error('The encoder returned no MP3 data');
    if (onProgress) onProgress(100);

    return {
      blob: new Blob(mp3Chunks, { type: 'audio/mpeg' }),
      ext: 'mp3',
    };
  }

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  async function createZipArchive(namedBlobs) {
    const encoder = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const item of namedBlobs) {
      const nameBytes = encoder.encode(item.filename);
      const dataBytes = new Uint8Array(await item.blob.arrayBuffer());
      const crc = crc32(dataBytes);
      const size = dataBytes.length;

      const localHeader = new ArrayBuffer(30 + nameBytes.length);
      const lv = new DataView(localHeader);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      new Uint8Array(localHeader, 30).set(nameBytes);
      localParts.push(new Uint8Array(localHeader), dataBytes);

      const centralHeader = new ArrayBuffer(46 + nameBytes.length);
      const cv = new DataView(centralHeader);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint32(42, offset, true);
      new Uint8Array(centralHeader, 46).set(nameBytes);

      centralParts.push(new Uint8Array(centralHeader));
      offset += 30 + nameBytes.length + size;
    }

    const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
    const eocd = new ArrayBuffer(22);
    const ev = new DataView(eocd);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, namedBlobs.length, true);
    ev.setUint16(10, namedBlobs.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);

    return new Blob([...localParts, ...centralParts, new Uint8Array(eocd)], {
      type: 'application/zip',
    });
  }

  global.PureAudioEngine = {
    getHardwareSampleRate,
    parseTimestamp,
    formatDuration,
    formatBytes,
    decodeMediaFile,
    extractWaveformPeaks,
    playBufferSegment,
    playDualStemPreview,
    getPreviewPositionSec,
    setLiveStemVolumes,
    stopPreview,
    isPreviewPlaying,
    sliceAudioBuffer,
    mergeAudioBuffers,
    applyVolumeBoost,
    applyBothEarsMonoFix,
    removeDeadSilence,
    applySpeedAndReverb,
    loopAudioBuffer,
    applyBassAndConcert,
    mixVoiceOverMusic,
    separateVocalAndMusicStems,
    mixSeparatedStems,
    removeVocalsKaraoke,
    isolateVocalsRemoveMusic,
    encodeAudioToMp3,
    createZipArchive,
  };
})(window);
