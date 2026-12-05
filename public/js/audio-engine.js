/**
 * Audio Slice Lab — Context-Dynamic Web Audio DSP, MP3 & ZIP Engine
 * Derives sample rates, channel counts, adaptive silence thresholds, and waveform
 * bucket density dynamically from the runtime audio hardware and media stream.
 */

(function (global) {
  'use strict';

  let sharedAudioCtx = null;
  let activePreviewSource = null;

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
    try {
      return getAudioContext().sampleRate;
    } catch (_) {
      return 48000;
    }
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

  function stopPreview() {
    if (activePreviewSource) {
      try {
        activePreviewSource.stop();
        activePreviewSource.disconnect();
      } catch (_) {}
      activePreviewSource = null;
    }
  }

  function playBufferSegment(audioBuffer, startSec = 0, endSec = null, onEnded = null) {
    stopPreview();
    const ctx = getAudioContext();
    const src = ctx.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(ctx.destination);

    const safeStart = Math.max(0, Math.min(audioBuffer.duration, startSec));
    const safeEnd =
      endSec !== null ? Math.max(safeStart + 0.05, Math.min(audioBuffer.duration, endSec)) : audioBuffer.duration;
    const dur = Math.max(0.05, safeEnd - safeStart);

    src.onended = () => {
      if (activePreviewSource === src) activePreviewSource = null;
      if (typeof onEnded === 'function') onEnded();
    };
    activePreviewSource = src;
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

    // Dynamically estimate ambient noise floor vs active speech level from sorted RMS distribution
    const sorted = Float32Array.from(frameRms).sort();
    const p15 = sorted[Math.floor(sorted.length * 0.15)] || 0;
    const p85 = sorted[Math.floor(sorted.length * 0.85)] || 0.05;
    const adaptiveThreshold = Math.max(0.004, Math.min(p85 * 0.25, p15 * 2.4 + p85 * 0.06));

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
    const tailSec = reverbAmount > 0.01 ? 1.8 : 0.05;
    const outLength = Math.max(1, Math.ceil((buffer.duration / safeRate + tailSec) * sr));

    const offline = new OfflineAudioContext(outChannels, outLength, sr);
    const src = offline.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = safeRate;

    if (reverbAmount > 0.01) {
      const dryGain = offline.createGain();
      const wetGain = offline.createGain();
      dryGain.gain.value = 1 - reverbAmount * 0.35;
      wetGain.gain.value = reverbAmount * 0.75;

      const irLen = Math.floor(sr * 2.1);
      const irBuffer = offline.createBuffer(outChannels, irLen, sr);
      for (let c = 0; c < outChannels; c++) {
        const irData = irBuffer.getChannelData(c);
        for (let i = 0; i < irLen; i++) {
          irData[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / irLen, 2.6);
        }
      }

      const convolver = offline.createConvolver();
      convolver.buffer = irBuffer;

      src.connect(dryGain);
      dryGain.connect(offline.destination);
      src.connect(convolver);
      convolver.connect(wetGain);
      wetGain.connect(offline.destination);
    } else {
      src.connect(offline.destination);
    }

    src.start(0);
    return await offline.startRendering();
  }

  async function loopAudioBuffer(buffer, repeatCount = 3) {
    const count = Math.max(2, Math.min(50, Math.round(repeatCount)));
    return await mergeAudioBuffers(Array.from({ length: count }, () => buffer), 0.08, false);
  }

  function softLimitSample(x) {
    const abs = Math.abs(x);
    if (abs <= 0.78) return x;
    const sign = x < 0 ? -1 : 1;
    return sign * (0.78 + 0.21 * Math.tanh((abs - 0.78) / 0.22));
  }

  function makeBiquadCoeffs(type, freqHz, sampleRate, q = 0.7071, gainDb = 0) {
    const nyquist = sampleRate * 0.49;
    const f0 = Math.max(20, Math.min(nyquist, freqHz));
    const w0 = (2 * Math.PI * f0) / sampleRate;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const alpha = sinW0 / (2 * Math.max(0.1, q));

    let b0;
    let b1;
    let b2;
    let a0;
    let a1;
    let a2;

    if (type === 'lowpass') {
      b0 = (1 - cosW0) * 0.5;
      b1 = 1 - cosW0;
      b2 = (1 - cosW0) * 0.5;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
    } else if (type === 'highpass') {
      b0 = (1 + cosW0) * 0.5;
      b1 = -(1 + cosW0);
      b2 = (1 + cosW0) * 0.5;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
    } else {
      // Peaking EQ (bell boost or vocal notch cut)
      const A = Math.pow(10, gainDb / 40);
      b0 = 1 + alpha * A;
      b1 = -2 * cosW0;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cosW0;
      a2 = 1 - alpha / A;
    }

    return {
      b0: b0 / a0,
      b1: b1 / a0,
      b2: b2 / a0,
      a1: a1 / a0,
      a2: a2 / a0,
      x1: 0,
      x2: 0,
      y1: 0,
      y2: 0,
    };
  }

  function stepBiquad(stateObj, x) {
    const y =
      stateObj.b0 * x +
      stateObj.b1 * stateObj.x1 +
      stateObj.b2 * stateObj.x2 -
      stateObj.a1 * stateObj.y1 -
      stateObj.a2 * stateObj.y2;
    stateObj.x2 = stateObj.x1;
    stateObj.x1 = x;
    stateObj.y2 = stateObj.y1;
    stateObj.y1 = y;
    return y;
  }

  /**
   * Remove Vocals (Karaoke Instrumental Maker):
   * Decomposes stereo audio into Mid/Side, preserves sub-bass (<145 Hz) and high cymbal air
   * (>7.2 kHz) from the center channel so kick drums and basslines stay full, cancels the
   * center-panned vocal band, and reconstructs wide stereo output.
   */
  function removeVocalsKaraoke(buffer, mode = 'balanced') {
    const sr = buffer.sampleRate || 44100;
    const len = buffer.length;

    const presets = {
      practice: { vocalCut: 0.68, bassHz: 155, airHz: 6800, stereoBoost: 1.08 },
      balanced: { vocalCut: 0.9, bassHz: 145, airHz: 7200, stereoBoost: 1.15 },
      max: { vocalCut: 1.0, bassHz: 130, airHz: 8000, stereoBoost: 1.22 },
    };
    const cfg = presets[mode] || presets.balanced;

    if (buffer.numberOfChannels < 2) {
      // Mono fallback: attenuate primary vocal formant bands while keeping bass & highs
      const outMono = createBuffer(1, len, sr);
      const src = buffer.getChannelData(0);
      const dst = outMono.getChannelData(0);
      const cutDb = -12 * cfg.vocalCut;
      const eq1 = makeBiquadCoeffs('peaking', 950, sr, 0.85, cutDb);
      const eq2 = makeBiquadCoeffs('peaking', 2450, sr, 0.95, cutDb);
      for (let i = 0; i < len; i++) {
        dst[i] = softLimitSample(stepBiquad(eq2, stepBiquad(eq1, src[i])));
      }
      return outMono;
    }

    const out = createBuffer(2, len, sr);
    const chL = buffer.getChannelData(0);
    const chR = buffer.getChannelData(1);
    const outL = out.getChannelData(0);
    const outR = out.getChannelData(1);

    const lpBass1 = makeBiquadCoeffs('lowpass', cfg.bassHz, sr, 0.7071);
    const lpBass2 = makeBiquadCoeffs('lowpass', cfg.bassHz, sr, 0.7071);
    const hpAir = makeBiquadCoeffs('highpass', cfg.airHz, sr, 0.7071);
    const midKeepRatio = Math.max(0, 1 - cfg.vocalCut);

    for (let i = 0; i < len; i++) {
      const mid = (chL[i] + chR[i]) * 0.5;
      const side = (chL[i] - chR[i]) * 0.5;

      const subBass = stepBiquad(lpBass2, stepBiquad(lpBass1, mid));
      const nonBassMid = mid - subBass;
      const highAir = stepBiquad(hpAir, nonBassMid);
      const vocalBandMid = nonBassMid - highAir;

      const keptMid = subBass + highAir * 0.55 + vocalBandMid * midKeepRatio;
      const wideSide = side * cfg.stereoBoost;

      outL[i] = softLimitSample(keptMid + wideSide);
      outR[i] = softLimitSample(keptMid - wideSide);
    }

    return out;
  }

  /**
   * Isolate Vocals / Remove Background Music:
   * Uses smooth Mid/Side center-correlation gating to suppress wide stereo accompaniment
   * combined with a 4th-order vocal formant bandpass (strips sub-bass kick/bassline and
   * high cymbal wash) plus vocal presence lift.
   */
  function isolateVocalsRemoveMusic(buffer, mode = 'singing') {
    const sr = buffer.sampleRate || 44100;
    const len = buffer.length;

    const presets = {
      natural: { hpHz: 105, lpHz: 8200, presenceHz: 2500, presenceDb: 2.0, sideSuppress: 0.65 },
      singing: { hpHz: 135, lpHz: 6200, presenceHz: 2400, presenceDb: 3.2, sideSuppress: 0.88 },
      speech: { hpHz: 170, lpHz: 4500, presenceHz: 2100, presenceDb: 4.2, sideSuppress: 0.94 },
    };
    const cfg = presets[mode] || presets.singing;

    const outChannels = buffer.numberOfChannels >= 2 ? 2 : 1;
    const out = createBuffer(outChannels, len, sr);

    const hp1 = makeBiquadCoeffs('highpass', cfg.hpHz, sr, 0.7071);
    const hp2 = makeBiquadCoeffs('highpass', cfg.hpHz, sr, 0.7071);
    const lp1 = makeBiquadCoeffs('lowpass', cfg.lpHz, sr, 0.7071);
    const lp2 = makeBiquadCoeffs('lowpass', cfg.lpHz, sr, 0.7071);
    const presenceEq = makeBiquadCoeffs('peaking', cfg.presenceHz, sr, 1.05, cfg.presenceDb);

    if (outChannels === 1) {
      const src = buffer.getChannelData(0);
      const dst = out.getChannelData(0);
      for (let i = 0; i < len; i++) {
        let v = stepBiquad(hp2, stepBiquad(hp1, src[i]));
        v = stepBiquad(lp2, stepBiquad(lp1, v));
        v = stepBiquad(presenceEq, v);
        dst[i] = softLimitSample(v * 1.15);
      }
      return out;
    }

    const chL = buffer.getChannelData(0);
    const chR = buffer.getChannelData(1);
    const outL = out.getChannelData(0);
    const outR = out.getChannelData(1);

    const attackCoeff = Math.exp(-1 / Math.max(1, sr * 0.005));
    const releaseCoeff = Math.exp(-1 / Math.max(1, sr * 0.045));
    const maskSmoothCoeff = Math.exp(-1 / Math.max(1, sr * 0.012));

    let midEnv = 0;
    let sideEnv = 0;
    let smoothGain = 1;
    const floorRatio = (1 - cfg.sideSuppress) * 0.35;
    const residualSideScale = (1 - cfg.sideSuppress) * 0.25;

    for (let i = 0; i < len; i++) {
      const mid = (chL[i] + chR[i]) * 0.5;
      const side = (chL[i] - chR[i]) * 0.5;

      const absM = Math.abs(mid);
      const absS = Math.abs(side);
      midEnv = absM > midEnv ? attackCoeff * midEnv + (1 - attackCoeff) * absM : releaseCoeff * midEnv + (1 - releaseCoeff) * absM;
      sideEnv = absS > sideEnv ? attackCoeff * sideEnv + (1 - attackCoeff) * absS : releaseCoeff * sideEnv + (1 - releaseCoeff) * absS;

      const centerRatio = midEnv / (midEnv + sideEnv * cfg.sideSuppress * 1.85 + 1e-6);
      const targetGain = floorRatio + centerRatio * (1 - floorRatio);
      smoothGain = maskSmoothCoeff * smoothGain + (1 - maskSmoothCoeff) * targetGain;

      let v = stepBiquad(hp2, stepBiquad(hp1, mid * smoothGain));
      v = stepBiquad(lp2, stepBiquad(lp1, v));
      v = stepBiquad(presenceEq, v) * 1.18;

      const subtleSide = side * residualSideScale * smoothGain;
      outL[i] = softLimitSample(v + subtleSide);
      outR[i] = softLimitSample(v - subtleSide);
    }

    return out;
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
    stopPreview,
    sliceAudioBuffer,
    mergeAudioBuffers,
    applyVolumeBoost,
    applyBothEarsMonoFix,
    removeDeadSilence,
    applySpeedAndReverb,
    loopAudioBuffer,
    removeVocalsKaraoke,
    isolateVocalsRemoveMusic,
    encodeAudioToMp3,
    createZipArchive,
  };
})(window);
