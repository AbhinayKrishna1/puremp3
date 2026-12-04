import { global, state, $ } from './state.js';
import { triggerBlobDownload } from './downloads.js';
import { navigateHome, openTool, isSpaPlainClick } from './navigation.js';
import { handleSelectedFiles, drawWaveform, renderTrimModeUI, renderClipsList, handleMedleyFiles } from './media.js';
import { updateInspectorSummary, runProcessingPipeline } from './processing.js';
import { openProModal, handleProActivation, openLegal } from './dialogs.js';

export function bindEvents() {
  $('brand-home').addEventListener('click', (e) => {
    if (!isSpaPlainClick(e)) return;
    e.preventDefault();
    navigateHome();
  });
  $('breadcrumb-home').addEventListener('click', (e) => {
    if (!isSpaPlainClick(e)) return;
    e.preventDefault();
    navigateHome();
  });

  const dz = $('dropzone');
  const fileInput = $('file-input');
  dz.addEventListener('click', () => fileInput.click());
  $('change-file-btn').addEventListener('click', () => fileInput.click());
  $('batch-hint-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.isPro) fileInput.click();
    else openProModal();
  });

  dz.addEventListener('dragover', (e) => {
    e.preventDefault();
    dz.classList.add('drag-over');
  });
  dz.addEventListener('dragleave', () => dz.classList.remove('drag-over'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('drag-over');
    handleSelectedFiles(e.dataTransfer.files);
  });
  fileInput.addEventListener('change', (e) => handleSelectedFiles(e.target.files));

  $('preview-full-btn').addEventListener('click', () => {
    if (!state.decodedBuffer) return;
    if (state.isPlayingFull) {
      global.PureAudioEngine.stopPreview();
      state.isPlayingFull = false;
      $('preview-full-btn').textContent = '▶ Play';
    } else {
      state.isPlayingFull = true;
      $('preview-full-btn').textContent = '⏹ Stop';
      global.PureAudioEngine.playBufferSegment(state.decodedBuffer, 0, state.decodedBuffer.duration, () => {
        state.isPlayingFull = false;
        $('preview-full-btn').textContent = '▶ Play';
      });
    }
  });

  $('mode-full-btn').addEventListener('click', () => {
    state.trimMode = 'full';
    renderTrimModeUI();
  });
  $('mode-clips-btn').addEventListener('click', () => {
    state.trimMode = 'clips';
    renderTrimModeUI();
  });

  $('add-clip-btn').addEventListener('click', () => {
    const dur = state.decodedBuffer ? state.decodedBuffer.duration : 120;
    const step = Math.max(5, Math.round(dur * 0.12));
    const lastEnd = state.clips.length
      ? global.PureAudioEngine.parseTimestamp(state.clips[state.clips.length - 1].end, step)
      : 0;
    const nextStart = Math.min(Math.max(0, dur - step), lastEnd + Math.max(2, Math.round(dur * 0.05)));
    const nextEnd = Math.min(dur, nextStart + step);
    state.clips.push({
      id: state.nextClipId++,
      start: global.PureAudioEngine.formatDuration(nextStart),
      end: global.PureAudioEngine.formatDuration(Math.max(nextStart + 1, nextEnd)),
    });
    renderClipsList();
    drawWaveform();
    updateInspectorSummary();
  });

  $('multi-merge-btn').addEventListener('click', () => {
    state.multiClipOutput = 'merge';
    $('multi-merge-btn').classList.add('selected');
    $('multi-separate-btn').classList.remove('selected');
    updateInspectorSummary();
  });
  $('multi-separate-btn').addEventListener('click', () => {
    state.multiClipOutput = 'separate';
    $('multi-separate-btn').classList.add('selected');
    $('multi-merge-btn').classList.remove('selected');
    updateInspectorSummary();
  });

  $('add-medley-song-btn').addEventListener('click', () => $('medley-file-input').click());
  $('medley-file-input').addEventListener('change', (e) => handleMedleyFiles(e.target.files));

  $('convert-action-btn').addEventListener('click', () => runProcessingPipeline());
  $('download-main-btn').addEventListener('click', () => {
    if (state.mainDownloadBlob) {
      triggerBlobDownload(state.mainDownloadBlob, state.mainDownloadFilename);
    }
  });
  $('reset-workspace-btn').addEventListener('click', () => {
    $('result-panel').classList.add('hidden');
    global.scrollTo({ top: 0, behavior: 'smooth' });
  });

  $('pro-header-btn').addEventListener('click', () => openProModal());
  $('pro-modal-close').addEventListener('click', () => $('pro-modal').classList.add('hidden'));
  $('pro-activate-btn').addEventListener('click', () => handleProActivation());
  $('legal-modal-close').addEventListener('click', () => $('legal-modal').classList.add('hidden'));

  if (global.ResizeObserver && $('waveform-canvas')) {
    const ro = new global.ResizeObserver(() => drawWaveform());
    ro.observe($('waveform-canvas'));
  } else {
    global.addEventListener('resize', () => drawWaveform());
  }

  global.addEventListener('popstate', () => routeFromPathname());
}

export function routeFromPathname() {
  const path = global.location.pathname.replace(/\/+$/, '') || '/';
  const legalMatch = ((state.config && state.config.legalPages) || []).find((p) => p.slug === path);
  if (legalMatch) {
    navigateHome(false);
    openLegal(legalMatch.id);
    return;
  }
  const matchedTool = state.tools.find((t) => t.slug === path);
  if (matchedTool) {
    openTool(matchedTool.id, false);
  } else {
    navigateHome(false);
  }
}
