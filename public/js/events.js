import { global, state, $ } from './state.js';
import { revokeOldUrls, triggerBlobDownload } from './downloads.js';
import { navigateHome, openTool, renderToolSpecificControls, isSpaPlainClick } from './navigation.js';
import { handleSelectedFiles, drawWaveform, renderTrimModeUI, renderClipsList, handleMedleyFiles, renderMedleyList } from './media.js';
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
  fileInput.addEventListener('change', async (e) => {
    const selected = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (selected.length) await handleSelectedFiles(selected);
  });

  $('preview-full-btn').addEventListener('click', () => {
    if (!state.decodedBuffer) return;
    if (state.isPlayingFull && global.PureAudioEngine.isPreviewPlaying()) {
      global.PureAudioEngine.stopPreview();
    } else {
      global.PureAudioEngine.stopPreview();
      state.isPlayingFull = true;
      $('preview-full-btn').textContent = '⏹ Stop';
      global.PureAudioEngine.playBufferSegment(state.decodedBuffer, 0, state.decodedBuffer.duration, () => {
        state.isPlayingFull = false;
        $('preview-full-btn').textContent = '▶ Play';
      });
    }
  });

  // Interactive click/drag range selection directly on the waveform canvas
  const wfCanvas = $('waveform-canvas');
  if (wfCanvas) {
    let dragStartRatio = null;
    const ratioFromEvent = (ev) => {
      const rect = wfCanvas.getBoundingClientRect();
      if (!rect.width) return 0;
      return Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
    };

    wfCanvas.addEventListener('pointerdown', (ev) => {
      if (!state.decodedBuffer) return;
      dragStartRatio = ratioFromEvent(ev);
      if (wfCanvas.setPointerCapture) wfCanvas.setPointerCapture(ev.pointerId);
    });

    wfCanvas.addEventListener('pointermove', (ev) => {
      if (dragStartRatio === null || !state.decodedBuffer) return;
      const curRatio = ratioFromEvent(ev);
      if (Math.abs(curRatio - dragStartRatio) > 0.02) {
        const dur = state.decodedBuffer.duration;
        const a = Math.min(dragStartRatio, curRatio) * dur;
        const b = Math.max(dragStartRatio, curRatio) * dur;
        if (state.trimMode !== 'clips') {
          state.trimMode = 'clips';
          $('mode-full-btn').classList.remove('active');
          $('mode-clips-btn').classList.add('active');
          $('clips-editor').classList.remove('hidden');
        }
        if (!state.clips.length) {
          state.clips.push({ id: state.nextClipId++, start: '0:00', end: global.PureAudioEngine.formatDuration(dur) });
        }
        state.clips[0].start = global.PureAudioEngine.formatDuration(a);
        state.clips[0].end = global.PureAudioEngine.formatDuration(Math.max(a + 1, b));
        drawWaveform();
      }
    });

    const finishWaveDrag = (ev) => {
      if (dragStartRatio === null || !state.decodedBuffer) return;
      const endRatio = ratioFromEvent(ev);
      const moved = Math.abs(endRatio - dragStartRatio) > 0.02;
      dragStartRatio = null;
      if (moved) {
        renderClipsList();
        updateInspectorSummary();
      }
    };
    wfCanvas.addEventListener('pointerup', finishWaveDrag);
    wfCanvas.addEventListener('pointercancel', () => {
      dragStartRatio = null;
    });
  }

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
  $('medley-file-input').addEventListener('change', async (e) => {
    const selected = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (selected.length) await handleMedleyFiles(selected);
  });

  const medleyArea = $('medley-area');
  if (medleyArea) {
    medleyArea.addEventListener('dragover', (e) => {
      e.preventDefault();
      const emptyDz = $('medley-empty-dz');
      if (emptyDz) emptyDz.classList.add('drag-over');
    });
    medleyArea.addEventListener('dragleave', () => {
      const emptyDz = $('medley-empty-dz');
      if (emptyDz) emptyDz.classList.remove('drag-over');
    });
    medleyArea.addEventListener('drop', (e) => {
      e.preventDefault();
      const emptyDz = $('medley-empty-dz');
      if (emptyDz) emptyDz.classList.remove('drag-over');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        handleMedleyFiles(e.dataTransfer.files);
      }
    });
  }

  const resultPlayer = $('result-audio-player');
  if (resultPlayer) {
    resultPlayer.addEventListener('play', () => {
      global.PureAudioEngine.stopPreview();
    });
  }

  $('convert-action-btn').addEventListener('click', () => runProcessingPipeline());
  $('download-main-btn').addEventListener('click', () => {
    if (state.mainDownloadBlob) {
      triggerBlobDownload(state.mainDownloadBlob, state.mainDownloadFilename);
    }
  });
  $('reset-workspace-btn').addEventListener('click', () => {
    global.PureAudioEngine.stopPreview();
    state.isPlayingFull = false;
    const pfBtn = $('preview-full-btn');
    if (pfBtn) pfBtn.textContent = '▶ Play';
    if (resultPlayer && !resultPlayer.paused) resultPlayer.pause();
    if (resultPlayer) resultPlayer.removeAttribute('src');
    revokeOldUrls();
    $('result-panel').classList.add('hidden');
    $('separate-downloads-list').classList.add('hidden');
    $('error-banner').classList.add('hidden');
    state.files = [];
    state.decodedBuffer = null;
    state.cachedStems = null;
    state.mainDownloadBlob = null;
    state.mainDownloadFilename = '';
    if (state.activeTool && state.activeTool.id === 'medley') {
      state.medleySongs = [];
      renderMedleyList();
    }
    $('loaded-file-panel').classList.add('hidden');
    $('dropzone').classList.remove('hidden');
    renderToolSpecificControls();
    updateInspectorSummary();
    global.scrollTo({ top: 0, behavior: 'smooth' });
  });

  const closeLegalModalCleanly = () => {
    $('legal-modal').classList.add('hidden');
    const curPath = (global.location && global.location.pathname && global.location.pathname.replace(/\/+$/, '')) || '/';
    const isLegalSlug = ((state.config && state.config.legalPages) || []).some((p) => p.slug === curPath);
    if (isLegalSlug && global.history && global.history.replaceState) {
      global.history.replaceState({}, '', '/');
    }
  };

  $('pro-header-btn').addEventListener('click', () => openProModal());
  $('pro-modal-close').addEventListener('click', () => $('pro-modal').classList.add('hidden'));
  $('pro-activate-btn').addEventListener('click', () => handleProActivation());
  $('pro-key-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleProActivation();
    }
  });
  $('legal-modal-close').addEventListener('click', closeLegalModalCleanly);

  for (const modalId of ['pro-modal', 'legal-modal']) {
    const backdrop = $(modalId);
    if (backdrop) {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) {
          if (modalId === 'legal-modal') closeLegalModalCleanly();
          else backdrop.classList.add('hidden');
        }
      });
    }
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      $('pro-modal').classList.add('hidden');
      if (!$('legal-modal').classList.contains('hidden')) closeLegalModalCleanly();
    }
  });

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
  } else if (path === '/' || path === '/index.html') {
    navigateHome(false);
  } else {
    navigateHome(false);
    const brandName = (state.config && state.config.brand && state.config.brand.name) || 'Audio Slice Lab';
    document.title = `Page Not Found (404) — ${brandName}`;
    $('hero-heading').textContent = 'Page Not Found (404)';
    $('hero-lead').textContent = `That link does not exist or may have moved. Choose any of our ${state.tools.length} audio & vocal tools below.`;
  }
}
