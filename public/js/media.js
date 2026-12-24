import { global, state, $ } from './state.js';
import { seedClipsForDuration } from './configuration.js';
import { requireProAccess } from './backend.js';
import { revokeOldUrls } from './downloads.js';
import { updateInspectorSummary, showError, hideError, escapeHTML, setProgress } from './processing.js';
import { renderIcon } from './icons.js';
import { abortActiveAiWorker } from './ai-vocal-client.js';

let activePreviewTag = null;
let currentDecodeId = 0;
const peaksByBuffer = new WeakMap();
const scrubberDrawMap = new WeakMap();
let miniWaveResizeObserver = null;

function getCachedPeaks(buffer, buckets) {
  let byBucket = peaksByBuffer.get(buffer);
  if (!byBucket) {
    byBucket = new Map();
    peaksByBuffer.set(buffer, byBucket);
  }
  let peaks = byBucket.get(buckets);
  if (!peaks) {
    peaks = global.PureAudioEngine.extractWaveformPeaks(buffer, buckets);
    byBucket.set(buckets, peaks);
  }
  return peaks;
}

function ensureMiniWaveObserver() {
  if (miniWaveResizeObserver || typeof global.ResizeObserver !== 'function') {
    return miniWaveResizeObserver;
  }
  miniWaveResizeObserver = new global.ResizeObserver((entries) => {
    for (const entry of entries) {
      const fn = scrubberDrawMap.get(entry.target);
      if (typeof fn === 'function') fn();
    }
  });
  return miniWaveResizeObserver;
}

function drawGrabHandle(ctx, x, width, height, fillColor) {
  const clampedX = Math.max(4.5, Math.min(width - 4.5, x));
  ctx.fillStyle = fillColor;
  ctx.fillRect(clampedX - 0.85, 0, 1.7, height);

  const pillW = 8.5;
  const pillH = Math.min(24, Math.max(15, height * 0.58));
  const pillX = clampedX - pillW / 2;
  const pillY = (height - pillH) / 2;

  ctx.beginPath();
  ctx.roundRect(pillX, pillY, pillW, pillH, 3.5);
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  const gripH = Math.max(6, pillH * 0.42);
  const gripY = (height - gripH) / 2;
  ctx.fillRect(clampedX - 1.6, gripY, 1, gripH);
  ctx.fillRect(clampedX + 0.6, gripY, 1, gripH);
}

export function drawScrubberCanvas(canvas, buffer, opts = {}) {
  if (!canvas || !buffer || canvas.offsetParent === null) return;
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;

  const dpr = Math.min(2, global.devicePixelRatio || 1);
  const width = rect.width;
  const height = rect.height;
  const targetW = Math.round(width * dpr);
  const targetH = Math.round(height * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const buckets = Math.max(36, Math.min(240, Math.floor(width / 4.2)));
  const peaks = getCachedPeaks(buffer, buckets);

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const styles = global.getComputedStyle(document.documentElement);
  const baseBarColor = styles.getPropertyValue('--border-strong').trim() || '#94a3b8';
  const accentColor = styles.getPropertyValue('--accent').trim() || '#0284c7';
  const accentSoft = styles.getPropertyValue('--bg-accent-soft').trim() || 'rgba(2,132,199,0.12)';
  const successColor = styles.getPropertyValue('--success').trim() || '#059669';
  const successSoft = styles.getPropertyValue('--bg-success-soft').trim() || 'rgba(5,150,105,0.14)';

  const dur = Math.max(0.1, buffer.duration);
  const isMarker = opts.mode === 'marker';
  const activeColor = isMarker ? successColor : accentColor;
  const activeSoft = isMarker ? successSoft : accentSoft;

  let s = 0;
  let e = dur;
  if (isMarker) {
    s = Math.max(0, Math.min(dur, Number(opts.markerSec) || 0));
    const span = Number(opts.spanSec) > 0 ? Number(opts.spanSec) : Math.min(12, dur * 0.25);
    e = Math.min(dur, s + span);
  } else {
    s = Math.max(0, Math.min(dur, Number(opts.startSec) || 0));
    e = Math.max(s + 0.05, Math.min(dur, Number(opts.endSec) || dur));
  }

  const xS = (s / dur) * width;
  const xE = (e / dur) * width;
  const selW = Math.max(2, xE - xS);

  ctx.fillStyle = activeSoft;
  ctx.fillRect(xS, 0, selW, height);

  const count = peaks.length;
  const gap = Math.max(1, width * 0.0025);
  const barW = Math.max(1.4, (width - gap * count) / count);

  for (let i = 0; i < count; i++) {
    const tSec = ((i + 0.5) / count) * dur;
    const inside = tSec >= s && tSec <= e;
    ctx.fillStyle = inside ? activeColor : baseBarColor;
    const amp = Math.max(0.1, peaks[i]);
    const barH = amp * (height * 0.8);
    const x = i * (barW + gap);
    const y = (height - barH) / 2;
    ctx.beginPath();
    ctx.roundRect(x, y, barW, barH, barW * 0.45);
    ctx.fill();
  }

  ctx.fillStyle = activeColor;
  ctx.fillRect(xS, 0, selW, 1.4);
  ctx.fillRect(xS, height - 1.4, selW, 1.4);

  if (isMarker) {
    drawGrabHandle(ctx, xS, width, height, activeColor);
  } else {
    drawGrabHandle(ctx, xS, width, height, activeColor);
    drawGrabHandle(ctx, xE, width, height, activeColor);
  }
}

export function bindInteractiveWaveScrubber(canvas, buffer, options) {
  if (!canvas || !buffer) return () => {};
  const mode = options.mode || 'range';
  const dur = Math.max(0.2, buffer.duration);
  const minLen = Math.min(1.0, dur * 0.25);

  const redraw = () => {
    if (mode === 'marker') {
      const m = options.getMarker();
      drawScrubberCanvas(canvas, buffer, {
        mode: 'marker',
        markerSec: m.markerSec,
        spanSec: m.spanSec,
      });
    } else {
      const r = options.getRange();
      drawScrubberCanvas(canvas, buffer, {
        mode: 'range',
        startSec: r.s,
        endSec: r.e,
      });
    }
  };

  scrubberDrawMap.set(canvas, redraw);
  const ro = ensureMiniWaveObserver();
  if (ro) ro.observe(canvas);
  requestAnimationFrame(redraw);

  let dragRole = null; // 'start' | 'end' | 'slide' | 'marker'
  let downX = 0;
  let downY = 0;
  let captured = false;
  let cancelledForScroll = false;
  let initialS = 0;
  let initialE = dur;

  const secAtClientX = (clientX) => {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width) return 0;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio * dur;
  };

  canvas.addEventListener('pointerdown', (ev) => {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width) return;
    downX = ev.clientX;
    downY = ev.clientY;
    captured = false;
    cancelledForScroll = false;
    const localX = ev.clientX - rect.left;

    if (mode === 'marker') {
      dragRole = 'marker';
    } else {
      const r = options.getRange();
      initialS = Math.max(0, Math.min(dur, r.s));
      initialE = Math.max(initialS + minLen, Math.min(dur, r.e));
      const xS = (initialS / dur) * rect.width;
      const xE = (initialE / dur) * rect.width;
      const distS = Math.abs(localX - xS);
      const distE = Math.abs(localX - xE);
      const hitRadius = 22;

      if (distS <= hitRadius && distS <= distE) {
        dragRole = 'start';
      } else if (distE <= hitRadius) {
        dragRole = 'end';
      } else if (localX > xS + hitRadius && localX < xE - hitRadius) {
        dragRole = 'slide';
      } else {
        dragRole = distS <= distE ? 'start' : 'end';
      }
    }

    if (ev.pointerType === 'mouse') {
      if (canvas.setPointerCapture) {
        try {
          canvas.setPointerCapture(ev.pointerId);
          captured = true;
        } catch (_) {}
      }
      // On desktop click outside handle, immediately move marker/nearest handle
      if (dragRole === 'marker') {
        const nextM = Math.max(0, Math.min(Math.max(0, dur - 0.5), secAtClientX(ev.clientX)));
        options.onChange(nextM, false);
        redraw();
      }
    }
  });

  canvas.addEventListener('pointermove', (ev) => {
    if (!dragRole || cancelledForScroll) return;
    const dx = Math.abs(ev.clientX - downX);
    const dy = Math.abs(ev.clientY - downY);

    if (!captured) {
      if (dy > dx && dy > 6) {
        cancelledForScroll = true;
        dragRole = null;
        return;
      }
      if (dx > 5) {
        if (canvas.setPointerCapture) {
          try {
            canvas.setPointerCapture(ev.pointerId);
            captured = true;
          } catch (_) {}
        }
      } else {
        return;
      }
    }

    if (mode === 'marker') {
      const nextM = Math.max(0, Math.min(Math.max(0, dur - 0.5), secAtClientX(ev.clientX)));
      options.onChange(nextM, false);
      redraw();
      return;
    }

    const cur = options.getRange();
    let s = Math.max(0, Math.min(dur, cur.s));
    let e = Math.max(s + minLen, Math.min(dur, cur.e));

    if (dragRole === 'start') {
      s = Math.max(0, Math.min(e - minLen, secAtClientX(ev.clientX)));
    } else if (dragRole === 'end') {
      e = Math.max(s + minLen, Math.min(dur, secAtClientX(ev.clientX)));
    } else if (dragRole === 'slide') {
      const rect = canvas.getBoundingClientRect();
      const deltaSec = rect.width ? ((ev.clientX - downX) / rect.width) * dur : 0;
      const winLen = initialE - initialS;
      s = Math.max(0, Math.min(dur - winLen, initialS + deltaSec));
      e = s + winLen;
    }

    options.onChange(s, e, false);
    redraw();
  });

  const endDrag = (ev) => {
    if (!dragRole || cancelledForScroll) {
      dragRole = null;
      cancelledForScroll = false;
      captured = false;
      return;
    }
    if (captured) {
      if (mode === 'marker') {
        const m = options.getMarker();
        options.onChange(m.markerSec, true);
      } else {
        const r = options.getRange();
        options.onChange(r.s, r.e, true);
      }
    } else if (mode === 'marker') {
      // Quick tap on mobile sets marker position cleanly
      const nextM = Math.max(0, Math.min(Math.max(0, dur - 0.5), secAtClientX(ev.clientX)));
      options.onChange(nextM, true);
    }
    dragRole = null;
    captured = false;
    redraw();
  };

  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', () => {
    dragRole = null;
    cancelledForScroll = false;
    captured = false;
  });

  return redraw;
}

export function refreshVisibleMiniWaveforms() {
  if (typeof document === 'undefined') return;
  document.querySelectorAll('.mini-wave-scrubber').forEach((el) => {
    const fn = scrubberDrawMap.get(el);
    if (typeof fn === 'function') fn();
  });
}

export async function handleSelectedFiles(fileList) {
  if (!fileList || !fileList.length) return;
  abortActiveAiWorker();
  hideError();
  global.PureAudioEngine.stopPreview();
  state.isPlayingFull = false;
  const pfBtn = $('preview-full-btn');
  if (pfBtn) pfBtn.textContent = '▶ Play';
  const resPlayer = $('result-audio-player');
  if (resPlayer && typeof resPlayer.pause === 'function' && !resPlayer.paused) resPlayer.pause();
  if (resPlayer) resPlayer.removeAttribute('src');
  revokeOldUrls();
  $('result-panel').classList.add('hidden');

  const arr = Array.from(fileList);
  if (
    arr.length > 1 &&
    !(await requireProAccess(
      'Batch multi-file mode is part of Pro Pass. Activate Pro below to convert multiple files at once.'
    ))
  ) {
    state.files = [arr[0]];
  } else {
    state.files = arr;
  }

  const decodeId = ++currentDecodeId;
  const primary = state.files[0];
  state.decodedBuffer = null;
  state.cachedStems = null;
  $('loaded-filename').textContent =
    state.files.length > 1 ? `${primary.name} (+${state.files.length - 1} more)` : primary.name;

  const batchBadge = $('batch-files-badge');
  if (state.files.length > 1) {
    batchBadge.textContent = `${state.files.length} Files Batch`;
    batchBadge.classList.remove('hidden');
  } else {
    batchBadge.classList.add('hidden');
  }

  try {
    $('loaded-meta').textContent = 'Decoding audio stream on your device...';
    $('dropzone').classList.add('hidden');
    $('loaded-file-panel').classList.remove('hidden');

    const buffer = await global.PureAudioEngine.decodeMediaFile(primary, (status) => {
      if (decodeId === currentDecodeId) $('loaded-meta').textContent = status;
    });
    if (decodeId !== currentDecodeId) return;
    state.decodedBuffer = buffer;

    const durStr = global.PureAudioEngine.formatDuration(buffer.duration);
    const sizeStr = global.PureAudioEngine.formatBytes(primary.size);
    const srKhz = (buffer.sampleRate / 1000).toFixed(1);

    $('loaded-meta').textContent = `Duration: ${durStr} • ${
      buffer.numberOfChannels > 1 ? 'Stereo' : 'Mono'
    } ${srKhz} kHz • Original: ${sizeStr}`;
    $('waveform-end-time').textContent = durStr;
    $('sample-rate-badge').textContent = `${srKhz} kHz`;

    // Dynamically generate initial timestamp clips proportional to the uploaded track's real length
    seedClipsForDuration(buffer.duration);

    renderClipsList();
    drawWaveform();
    updateInspectorSummary();
  } catch (err) {
    if (decodeId !== currentDecodeId) return;
    $('dropzone').classList.remove('hidden');
    $('loaded-file-panel').classList.add('hidden');
    showError(err.message || 'Unable to decode selected file.');
  }
}

export function drawWaveform(skipMiniRefresh = false) {
  if (!skipMiniRefresh) {
    refreshVisibleMiniWaveforms();
  }
  const canvas = $('waveform-canvas');
  if (!canvas || !state.decodedBuffer || canvas.offsetParent === null) return;

  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;

  const dpr = Math.min(2, global.devicePixelRatio || 1);
  const width = rect.width;
  const height = rect.height;
  const targetW = Math.round(width * dpr);
  const targetH = Math.round(height * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  // Compute & cache dynamic bar peaks per buffer + bucket count so 120fps drag/resize never rescans PCM
  const dynamicBuckets = Math.max(40, Math.min(320, Math.floor(width / 4.5)));
  const peaks = getCachedPeaks(state.decodedBuffer, dynamicBuckets);

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const styles = global.getComputedStyle(document.documentElement);
  const baseBarColor = styles.getPropertyValue('--border-strong').trim() || '#94a3b8';
  const activeBarColor = styles.getPropertyValue('--accent').trim() || '#4f46e5';
  const highlightBg = styles.getPropertyValue('--bg-accent-soft').trim() || 'rgba(79,70,229,0.12)';

  const dur = state.decodedBuffer.duration;
  const ranges =
    state.trimMode === 'clips' && state.files.length <= 1
      ? state.clips.map((c) => ({
          s: Math.max(0, Math.min(dur, global.PureAudioEngine.parseTimestamp(c.start, 0))),
          e: Math.max(0, Math.min(dur, global.PureAudioEngine.parseTimestamp(c.end, dur))),
        }))
      : [{ s: 0, e: dur }];

  if (state.trimMode === 'clips' && dur > 0) {
    ctx.fillStyle = highlightBg;
    ranges.forEach((r) => {
      if (r.e > r.s) {
        const x = (r.s / dur) * width;
        const w = Math.max(2, ((r.e - r.s) / dur) * width);
        ctx.fillRect(x, 0, w, height);
      }
    });
  }

  const count = peaks.length;
  const gap = Math.max(1, width * 0.0025);
  const barW = Math.max(1.5, (width - gap * count) / count);

  for (let i = 0; i < count; i++) {
    const tSec = ((i + 0.5) / count) * dur;
    const inSelected = ranges.some((r) => tSec >= r.s && tSec <= r.e);
    ctx.fillStyle = inSelected ? activeBarColor : baseBarColor;

    const amp = Math.max(0.08, peaks[i]);
    const barH = amp * (height * 0.86);
    const x = i * (barW + gap);
    const y = (height - barH) / 2;
    ctx.beginPath();
    ctx.roundRect(x, y, barW, barH, barW * 0.45);
    ctx.fill();
  }

  if (state.trimMode === 'clips' && dur > 0 && state.files.length <= 1) {
    ranges.forEach((r) => {
      if (r.e > r.s) {
        const xS = (r.s / dur) * width;
        const xE = (r.e / dur) * width;
        const selW = Math.max(2, xE - xS);
        ctx.fillStyle = activeBarColor;
        ctx.fillRect(xS, 0, selW, 1.4);
        ctx.fillRect(xS, height - 1.4, selW, 1.4);
        drawGrabHandle(ctx, xS, width, height, activeBarColor);
        drawGrabHandle(ctx, xE, width, height, activeBarColor);
      }
    });
  }
}

export function renderTrimModeUI() {
  const isClips = state.trimMode === 'clips';
  $('mode-full-btn').classList.toggle('active', !isClips);
  $('mode-clips-btn').classList.toggle('active', isClips);
  $('clips-editor').classList.toggle('hidden', !isClips);
  renderClipsList();
  drawWaveform();
  updateInspectorSummary();
}

export function renderClipsList() {
  const list = $('clip-list');
  const maxDur = state.decodedBuffer ? state.decodedBuffer.duration : null;
  const hasWave = Boolean(state.decodedBuffer && maxDur > 0 && state.files.length <= 1);
  const clipRedrawById = new Map();

  list.innerHTML = state.clips
    .map((c, idx) => {
      const s = global.PureAudioEngine.parseTimestamp(c.start, 0);
      const e = global.PureAudioEngine.parseTimestamp(c.end, maxDur || 0);
      const dur = Math.max(0, e - s);
      return `
      <div class="clip-row">
        <div class="flex-1 min-w-0 stack-xs">
          ${
            hasWave
              ? `<div class="mini-wave-wrap">
                   <canvas class="mini-wave-scrubber" data-clip-wave="${c.id}" aria-label="Drag handles to trim Part #${idx + 1}"></canvas>
                   <div class="mini-wave-hint">
                     <span>Drag left/right handles (or slide middle) to select part</span>
                     <span class="tabular" data-clip-span="${c.id}">${escapeHTML(c.start)} – ${escapeHTML(c.end)}</span>
                   </div>
                 </div>`
              : ''
          }
          <div class="clip-inputs-group">
            <span class="tool-card-badge font-bold">Part #${idx + 1}</span>
            <div class="time-input-wrap">
              <label>Start Time</label>
              <input type="text" class="time-input tabular" value="${escapeHTML(c.start)}" data-clip-id="${c.id}" data-field="start" />
            </div>
            <div class="time-input-wrap">
              <label>End Time</label>
              <input type="text" class="time-input tabular" value="${escapeHTML(c.end)}" data-clip-id="${c.id}" data-field="end" />
            </div>
            <span class="text-xs text-muted tabular" data-clip-dur="${c.id}">
              (${dur.toFixed(1).replace(/\.0$/, '')}s${maxDur && e > maxDur ? ' • clamped' : ''})
            </span>
          </div>
        </div>

        <div class="row-wrap">
          <button type="button" class="btn btn-sm" data-preview-clip="${c.id}">▶ Hear Part</button>
          ${
            state.clips.length > 1
              ? `<button type="button" class="btn btn-sm text-danger" data-remove-clip="${c.id}" title="Remove Part">✕</button>`
              : ''
          }
        </div>
      </div>
    `;
    })
    .join('');

  if (hasWave) {
    list.querySelectorAll('canvas[data-clip-wave]').forEach((cv) => {
      const id = Number(cv.getAttribute('data-clip-wave'));
      const redraw = bindInteractiveWaveScrubber(cv, state.decodedBuffer, {
        mode: 'range',
        getRange: () => {
          const clip = state.clips.find((x) => x.id === id);
          if (!clip) return { s: 0, e: maxDur };
          return {
            s: global.PureAudioEngine.parseTimestamp(clip.start, 0),
            e: global.PureAudioEngine.parseTimestamp(clip.end, maxDur),
          };
        },
        onChange: (newS, newE) => {
          const clip = state.clips.find((x) => x.id === id);
          if (!clip) return;
          clip.start = global.PureAudioEngine.formatDuration(newS);
          clip.end = global.PureAudioEngine.formatDuration(newE);
          const sInp = list.querySelector(`input[data-clip-id="${id}"][data-field="start"]`);
          const eInp = list.querySelector(`input[data-clip-id="${id}"][data-field="end"]`);
          const durBadge = list.querySelector(`[data-clip-dur="${id}"]`);
          const spanBadge = list.querySelector(`[data-clip-span="${id}"]`);
          if (sInp) sInp.value = clip.start;
          if (eInp) eInp.value = clip.end;
          if (durBadge) {
            const d = Math.max(0, newE - newS);
            durBadge.textContent = `(${d.toFixed(1).replace(/\.0$/, '')}s)`;
          }
          if (spanBadge) {
            spanBadge.textContent = `${clip.start} – ${clip.end}`;
          }
          drawWaveform(true);
          updateInspectorSummary();
        },
      });
      clipRedrawById.set(id, redraw);
    });
  }

  list.querySelectorAll('input[data-clip-id]').forEach((inp) => {
    const syncClipValue = (rerender) => {
      const id = Number(inp.getAttribute('data-clip-id'));
      const field = inp.getAttribute('data-field');
      const target = state.clips.find((x) => x.id === id);
      if (!target) return;
      target[field] = inp.value;
      const durBadge = list.querySelector(`[data-clip-dur="${id}"]`);
      const spanBadge = list.querySelector(`[data-clip-span="${id}"]`);
      const s = global.PureAudioEngine.parseTimestamp(target.start, 0);
      const e = global.PureAudioEngine.parseTimestamp(target.end, maxDur || 0);
      if (durBadge) {
        const d = Math.max(0, e - s);
        durBadge.textContent = `(${d.toFixed(1).replace(/\.0$/, '')}s${maxDur && e > maxDur ? ' • clamped' : ''})`;
      }
      if (spanBadge) {
        spanBadge.textContent = `${target.start} – ${target.end}`;
      }
      const redrawMini = clipRedrawById.get(id);
      if (redrawMini && !rerender) redrawMini();
      drawWaveform(true);
      updateInspectorSummary();
      if (rerender) renderClipsList();
    };
    inp.addEventListener('input', () => syncClipValue(false));
    inp.addEventListener('change', () => syncClipValue(true));
  });

  list.querySelectorAll('[data-preview-clip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.decodedBuffer) {
        showError('Select an audio or video file above first to preview this timestamp range.');
        return;
      }
      const id = Number(btn.getAttribute('data-preview-clip'));
      const tag = `clip:${id}`;
      if (activePreviewTag === tag && global.PureAudioEngine.isPreviewPlaying()) {
        global.PureAudioEngine.stopPreview();
        return;
      }
      const clip = state.clips.find((x) => x.id === id);
      if (!clip) return;
      const s = global.PureAudioEngine.parseTimestamp(clip.start, 0);
      const e = global.PureAudioEngine.parseTimestamp(clip.end, state.decodedBuffer.duration);
      if (e <= s + 0.05) {
        showError('End Time must be greater than Start Time to preview this part.');
        return;
      }
      hideError();
      global.PureAudioEngine.stopPreview();
      activePreviewTag = tag;
      btn.textContent = '⏹ Stop';
      global.PureAudioEngine.playBufferSegment(state.decodedBuffer, s, e, () => {
        if (activePreviewTag === tag) activePreviewTag = null;
        btn.textContent = '▶ Hear Part';
      });
    });
  });

  list.querySelectorAll('[data-remove-clip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.getAttribute('data-remove-clip'));
      if (state.clips.length > 1) {
        if (activePreviewTag === `clip:${id}`) {
          global.PureAudioEngine.stopPreview();
        }
        state.clips = state.clips.filter((x) => x.id !== id);
        renderClipsList();
        drawWaveform();
        updateInspectorSummary();
      }
    });
  });

  $('multi-clip-mode-box').classList.toggle('hidden', state.clips.length < 2);
}

export async function handleMedleyFiles(fileList) {
  if (!fileList || !fileList.length) return;
  hideError();

  const incoming = Array.from(fileList);
  const freeMax = Number(state.config?.monetization?.pro?.freeMedleyMaxSongs || 2);
  let filesToLoad = incoming;

  if (
    state.medleySongs.length + incoming.length > freeMax &&
    !(await requireProAccess(
      `Extended Medley mode (${freeMax + 1}+ songs) is part of Pro Pass. Free mode includes up to ${freeMax} songs.`
    ))
  ) {
    const remainingFree = Math.max(0, freeMax - state.medleySongs.length);
    filesToLoad = incoming.slice(0, remainingFree);
  }

  for (const file of filesToLoad) {
    try {
      const buf = await global.PureAudioEngine.decodeMediaFile(file, (status) => {
        setProgress(0, `${file.name}: ${status}`);
      });
      state.medleySongs.push({
        id: state.nextMedleyId++,
        file,
        buffer: buf,
        start: '0:00',
        end: global.PureAudioEngine.formatDuration(Math.max(1, buf.duration * 0.35)),
      });
    } catch (err) {
      showError(err.message);
    } finally {
      $('progress-panel').classList.add('hidden');
    }
  }
  renderMedleyList();
  updateInspectorSummary();
}

export function renderMedleyList() {
  const list = $('medley-list');
  const freeMax = Number(state.config?.monetization?.pro?.freeMedleyMaxSongs || 2);
  if (!state.medleySongs.length) {
    list.innerHTML = `
      <div id="medley-empty-dz" class="dropzone">
        <div class="dropzone-icon">${renderIcon('layers', 'ui-icon')}</div>
        <div class="text-md font-bold">Select 2 or More Songs for Your Medley</div>
        <div class="text-xs text-muted">Drag handles on each song's waveform or type exact timestamps${state.isPro ? '' : ` • Free up to ${freeMax} songs (${freeMax + 1}+ with Pro Pass)`}</div>
      </div>
    `;
    const dz = $('medley-empty-dz');
    if (dz) dz.addEventListener('click', () => $('medley-file-input').click());
    return;
  }

  const medleyRedrawById = new Map();

  list.innerHTML = state.medleySongs
    .map((item, idx) => {
      const sSec = global.PureAudioEngine.parseTimestamp(item.start, 0);
      const eSec = global.PureAudioEngine.parseTimestamp(item.end, item.buffer.duration);
      const selDurStr = global.PureAudioEngine.formatDuration(Math.max(0, eSec - sSec));
      return `
    <div class="clip-row">
      <div class="flex-1 min-w-0 stack-xs">
        <div class="medley-title-row">
          <span class="tool-card-badge popular">Song #${idx + 1}</span>
          <strong class="text-sm truncate">${escapeHTML(item.file.name)}</strong>
          <span class="text-xs text-muted tabular">(${global.PureAudioEngine.formatDuration(item.buffer.duration)})</span>
        </div>
        <div class="mini-wave-wrap">
          <canvas class="mini-wave-scrubber" data-medley-wave="${item.id}" aria-label="Drag handles to trim Song #${idx + 1}"></canvas>
          <div class="mini-wave-hint">
            <span>Drag left/right handles (or slide middle) to pick best part</span>
            <span class="tabular" data-medley-dur="${item.id}">Selected: ${selDurStr} (${escapeHTML(item.start)} – ${escapeHTML(item.end)})</span>
          </div>
        </div>
        <div class="clip-inputs-group">
          <div class="time-input-wrap">
            <label>From</label>
            <input type="text" class="time-input tabular" value="${escapeHTML(item.start)}" data-medley-id="${item.id}" data-mfield="start" />
          </div>
          <div class="time-input-wrap">
            <label>To</label>
            <input type="text" class="time-input tabular" value="${escapeHTML(item.end)}" data-medley-id="${item.id}" data-mfield="end" />
          </div>
        </div>
      </div>
      <div class="row-wrap">
        <button type="button" class="btn btn-sm" data-medley-play="${item.id}">▶ Preview</button>
        <button type="button" class="btn btn-sm text-danger" data-medley-del="${item.id}">✕</button>
      </div>
    </div>
  `;
    })
    .join('');

  list.querySelectorAll('canvas[data-medley-wave]').forEach((cv) => {
    const id = Number(cv.getAttribute('data-medley-wave'));
    const song = state.medleySongs.find((s) => s.id === id);
    if (!song || !song.buffer) return;
    const redraw = bindInteractiveWaveScrubber(cv, song.buffer, {
      mode: 'range',
      getRange: () => ({
        s: global.PureAudioEngine.parseTimestamp(song.start, 0),
        e: global.PureAudioEngine.parseTimestamp(song.end, song.buffer.duration),
      }),
      onChange: (newS, newE) => {
        song.start = global.PureAudioEngine.formatDuration(newS);
        song.end = global.PureAudioEngine.formatDuration(newE);
        const sInp = list.querySelector(`input[data-medley-id="${id}"][data-mfield="start"]`);
        const eInp = list.querySelector(`input[data-medley-id="${id}"][data-mfield="end"]`);
        const durEl = list.querySelector(`[data-medley-dur="${id}"]`);
        if (sInp) sInp.value = song.start;
        if (eInp) eInp.value = song.end;
        if (durEl) {
          const dStr = global.PureAudioEngine.formatDuration(Math.max(0, newE - newS));
          durEl.textContent = `Selected: ${dStr} (${song.start} – ${song.end})`;
        }
        updateInspectorSummary();
      },
    });
    medleyRedrawById.set(id, redraw);
  });

  list.querySelectorAll('[data-medley-id]').forEach((inp) => {
    const syncMedleyInput = () => {
      const id = Number(inp.getAttribute('data-medley-id'));
      const f = inp.getAttribute('data-mfield');
      const song = state.medleySongs.find((s) => s.id === id);
      if (!song) return;
      song[f] = inp.value;
      const durEl = list.querySelector(`[data-medley-dur="${id}"]`);
      if (durEl && song.buffer) {
        const sSec = global.PureAudioEngine.parseTimestamp(song.start, 0);
        const eSec = global.PureAudioEngine.parseTimestamp(song.end, song.buffer.duration);
        const dStr = global.PureAudioEngine.formatDuration(Math.max(0, eSec - sSec));
        durEl.textContent = `Selected: ${dStr} (${song.start} – ${song.end})`;
      }
      const redrawMini = medleyRedrawById.get(id);
      if (redrawMini) redrawMini();
      updateInspectorSummary();
    };
    inp.addEventListener('input', syncMedleyInput);
    inp.addEventListener('change', syncMedleyInput);
  });

  list.querySelectorAll('[data-medley-play]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.getAttribute('data-medley-play'));
      const tag = `medley:${id}`;
      if (activePreviewTag === tag && global.PureAudioEngine.isPreviewPlaying()) {
        global.PureAudioEngine.stopPreview();
        return;
      }
      const song = state.medleySongs.find((s) => s.id === id);
      if (!song) return;
      const s = global.PureAudioEngine.parseTimestamp(song.start, 0);
      const e = global.PureAudioEngine.parseTimestamp(song.end, song.buffer.duration);
      if (e <= s + 0.05) {
        showError('End ("To") time must be greater than Start ("From") time.');
        return;
      }
      hideError();
      global.PureAudioEngine.stopPreview();
      activePreviewTag = tag;
      btn.textContent = '⏹ Stop';
      global.PureAudioEngine.playBufferSegment(song.buffer, s, e, () => {
        if (activePreviewTag === tag) activePreviewTag = null;
        btn.textContent = '▶ Preview';
      });
    });
  });

  list.querySelectorAll('[data-medley-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.getAttribute('data-medley-del'));
      if (activePreviewTag === `medley:${id}`) {
        global.PureAudioEngine.stopPreview();
      }
      state.medleySongs = state.medleySongs.filter((s) => s.id !== id);
      renderMedleyList();
      updateInspectorSummary();
    });
  });
}
