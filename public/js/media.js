import { global, state, $ } from './state.js';
import { seedClipsForDuration } from './configuration.js';
import { requireProAccess } from './backend.js';
import { revokeOldUrls } from './downloads.js';
import { updateInspectorSummary, showError, hideError, escapeHTML, setProgress } from './processing.js';
import { renderIcon } from './icons.js';
import { abortActiveAiWorker } from './ai-vocal-client.js';

let activePreviewTag = null;
let currentDecodeId = 0;
let cachedWavePeaks = null;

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

export function drawWaveform() {
  const canvas = $('waveform-canvas');
  if (!canvas || !state.decodedBuffer || canvas.offsetParent === null) return;

  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;

  const dpr = global.devicePixelRatio || 1;
  const width = rect.width;
  const height = rect.height;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);

  // Compute & cache dynamic bar peaks per buffer + bucket count so 120fps drag/resize never rescans PCM
  const dynamicBuckets = Math.max(40, Math.min(320, Math.floor(width / 4.5)));
  let peaks;
  if (
    cachedWavePeaks &&
    cachedWavePeaks.buffer === state.decodedBuffer &&
    cachedWavePeaks.buckets === dynamicBuckets
  ) {
    peaks = cachedWavePeaks.peaks;
  } else {
    peaks = global.PureAudioEngine.extractWaveformPeaks(state.decodedBuffer, dynamicBuckets);
    cachedWavePeaks = { buffer: state.decodedBuffer, buckets: dynamicBuckets, peaks };
  }

  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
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

  list.innerHTML = state.clips
    .map((c, idx) => {
      const s = global.PureAudioEngine.parseTimestamp(c.start, 0);
      const e = global.PureAudioEngine.parseTimestamp(c.end, 0);
      const dur = Math.max(0, e - s);
      return `
      <div class="clip-row">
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

  list.querySelectorAll('input[data-clip-id]').forEach((inp) => {
    const syncClipValue = (rerender) => {
      const id = Number(inp.getAttribute('data-clip-id'));
      const field = inp.getAttribute('data-field');
      const target = state.clips.find((x) => x.id === id);
      if (!target) return;
      target[field] = inp.value;
      const durBadge = list.querySelector(`[data-clip-dur="${id}"]`);
      if (durBadge) {
        const s = global.PureAudioEngine.parseTimestamp(target.start, 0);
        const e = global.PureAudioEngine.parseTimestamp(target.end, 0);
        const d = Math.max(0, e - s);
        durBadge.textContent = `(${d.toFixed(1).replace(/\.0$/, '')}s${maxDur && e > maxDur ? ' • clamped' : ''})`;
      }
      drawWaveform();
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
        <div class="text-xs text-muted">Customize start &amp; end timestamps per track${state.isPro ? '' : ` • Free up to ${freeMax} songs (${freeMax + 1}+ with Pro Pass)`}</div>
      </div>
    `;
    const dz = $('medley-empty-dz');
    if (dz) dz.addEventListener('click', () => $('medley-file-input').click());
    return;
  }

  list.innerHTML = state.medleySongs
    .map(
      (item, idx) => `
    <div class="clip-row">
      <div class="flex-1 min-w-0 stack-xs">
        <div class="medley-title-row">
          <span class="tool-card-badge popular">Song #${idx + 1}</span>
          <strong class="text-sm truncate">${escapeHTML(item.file.name)}</strong>
          <span class="text-xs text-muted tabular">(${global.PureAudioEngine.formatDuration(item.buffer.duration)})</span>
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
  `
    )
    .join('');

  list.querySelectorAll('[data-medley-id]').forEach((inp) => {
    const syncMedleyInput = () => {
      const id = Number(inp.getAttribute('data-medley-id'));
      const f = inp.getAttribute('data-mfield');
      const song = state.medleySongs.find((s) => s.id === id);
      if (song) song[f] = inp.value;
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
