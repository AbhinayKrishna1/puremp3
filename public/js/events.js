import { global, state, $ } from './state.js';
import { revokeOldUrls, triggerBlobDownload } from './downloads.js';
import { seedClipsForDuration } from './configuration.js';
import { requireProAccess } from './backend.js';
import { navigateHome, openTool, openGuide, openGuidesHub, openLegalPage, renderToolSpecificControls, isSpaPlainClick } from './navigation.js';
import { handleSelectedFiles, drawWaveform, renderTrimModeUI, renderClipsList, handleMedleyFiles, renderMedleyList } from './media.js';
import { updateInspectorSummary, runProcessingPipeline } from './processing.js';
import { abortActiveAiWorker } from './ai-vocal-client.js';
import { openProModal, handleProActivation, handleProPassRecovery, syncCopyKeyButton } from './dialogs.js';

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
  if ($('page-breadcrumb-home')) {
    $('page-breadcrumb-home').addEventListener('click', (e) => {
      if (!isSpaPlainClick(e)) return;
      e.preventDefault();
      navigateHome();
    });
  }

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

  // Interactive click/drag range selection directly on the waveform canvas (never blocks vertical touch scroll)
  const wfCanvas = $('waveform-canvas');
  if (wfCanvas) {
    let dragStartRatio = null;
    let dragStartX = 0;
    let dragStartY = 0;
    let dragCaptured = false;
    let dragCancelledForScroll = false;
    let activeClipIdx = -1;
    let activeDragMode = null; // 'start' | 'end' | 'slide' | 'new'
    let initialClipS = 0;
    let initialClipE = 0;
    let didMutateClip = false;

    const ratioFromEvent = (ev) => {
      const rect = wfCanvas.getBoundingClientRect();
      if (!rect.width) return 0;
      return Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
    };

    const syncClipRowInputsInPlace = (clip, dur) => {
      const list = $('clip-list');
      if (!list || !clip) return;
      const sInp = list.querySelector(`input[data-clip-id="${clip.id}"][data-field="start"]`);
      const eInp = list.querySelector(`input[data-clip-id="${clip.id}"][data-field="end"]`);
      const durBadge = list.querySelector(`[data-clip-dur="${clip.id}"]`);
      const spanBadge = list.querySelector(`[data-clip-span="${clip.id}"]`);
      if (sInp) sInp.value = clip.start;
      if (eInp) eInp.value = clip.end;
      if (durBadge) {
        const s = global.PureAudioEngine.parseTimestamp(clip.start, 0);
        const e = global.PureAudioEngine.parseTimestamp(clip.end, dur);
        const d = Math.max(0, e - s);
        durBadge.textContent = `(${d.toFixed(1).replace(/\.0$/, '')}s)`;
      }
      if (spanBadge) {
        spanBadge.textContent = `${clip.start} – ${clip.end}`;
      }
    };

    wfCanvas.addEventListener('pointerdown', (ev) => {
      if (!state.decodedBuffer) return;
      const rect = wfCanvas.getBoundingClientRect();
      if (!rect.width) return;

      dragStartRatio = ratioFromEvent(ev);
      dragStartX = ev.clientX;
      dragStartY = ev.clientY;
      dragCaptured = false;
      dragCancelledForScroll = false;
      didMutateClip = false;
      activeClipIdx = -1;
      activeDragMode = 'new';

      const dur = state.decodedBuffer.duration;
      const localX = ev.clientX - rect.left;
      const hitRadius = 22;

      if (state.trimMode === 'clips' && state.clips.length > 0 && state.files.length <= 1 && dur > 0) {
        let bestDist = Infinity;
        for (let i = 0; i < state.clips.length; i++) {
          const c = state.clips[i];
          const s = Math.max(0, Math.min(dur, global.PureAudioEngine.parseTimestamp(c.start, 0)));
          const e = Math.max(0, Math.min(dur, global.PureAudioEngine.parseTimestamp(c.end, dur)));
          const xS = (s / dur) * rect.width;
          const xE = (e / dur) * rect.width;
          const dS = Math.abs(localX - xS);
          const dE = Math.abs(localX - xE);
          if (dS <= hitRadius && dS < bestDist) {
            bestDist = dS;
            activeClipIdx = i;
            activeDragMode = 'start';
            initialClipS = s;
            initialClipE = e;
          }
          if (dE <= hitRadius && dE < bestDist) {
            bestDist = dE;
            activeClipIdx = i;
            activeDragMode = 'end';
            initialClipS = s;
            initialClipE = e;
          }
        }

        if (activeClipIdx === -1 && state.clips.length === 1) {
          const c0 = state.clips[0];
          const s0 = Math.max(0, Math.min(dur, global.PureAudioEngine.parseTimestamp(c0.start, 0)));
          const e0 = Math.max(0, Math.min(dur, global.PureAudioEngine.parseTimestamp(c0.end, dur)));
          const xS0 = (s0 / dur) * rect.width;
          const xE0 = (e0 / dur) * rect.width;
          if (localX > xS0 + hitRadius && localX < xE0 - hitRadius) {
            activeClipIdx = 0;
            activeDragMode = 'slide';
            initialClipS = s0;
            initialClipE = e0;
          }
        }
      }

      if (ev.pointerType === 'mouse' && wfCanvas.setPointerCapture) {
        try {
          wfCanvas.setPointerCapture(ev.pointerId);
          dragCaptured = true;
        } catch (_) {}
      }
    });

    wfCanvas.addEventListener('pointermove', (ev) => {
      if (dragStartRatio === null || dragCancelledForScroll || !state.decodedBuffer) return;
      const dx = Math.abs(ev.clientX - dragStartX);
      const dy = Math.abs(ev.clientY - dragStartY);
      if (!dragCaptured) {
        if (dy > dx && dy > 6) {
          dragCancelledForScroll = true;
          dragStartRatio = null;
          activeClipIdx = -1;
          activeDragMode = null;
          return;
        }
        if (dx > 5 && wfCanvas.setPointerCapture) {
          try {
            wfCanvas.setPointerCapture(ev.pointerId);
            dragCaptured = true;
          } catch (_) {}
        }
      }

      const dur = state.decodedBuffer.duration;
      const minLen = Math.min(1.0, Math.max(0.2, dur * 0.25));
      const curRatio = ratioFromEvent(ev);

      if (activeClipIdx >= 0 && state.clips[activeClipIdx] && dx > 3) {
        const clip = state.clips[activeClipIdx];
        let nextS = initialClipS;
        let nextE = initialClipE;
        if (activeDragMode === 'start') {
          nextS = Math.max(0, Math.min(initialClipE - minLen, curRatio * dur));
        } else if (activeDragMode === 'end') {
          nextE = Math.max(initialClipS + minLen, Math.min(dur, curRatio * dur));
        } else if (activeDragMode === 'slide') {
          const rect = wfCanvas.getBoundingClientRect();
          const deltaSec = rect.width ? ((ev.clientX - dragStartX) / rect.width) * dur : 0;
          const winLen = Math.max(minLen, initialClipE - initialClipS);
          nextS = Math.max(0, Math.min(dur - winLen, initialClipS + deltaSec));
          nextE = nextS + winLen;
        }
        clip.start = global.PureAudioEngine.formatDuration(nextS);
        clip.end = global.PureAudioEngine.formatDuration(nextE);
        didMutateClip = true;
        syncClipRowInputsInPlace(clip, dur);
        drawWaveform();
        return;
      }

      if (activeDragMode === 'new' && Math.abs(curRatio - dragStartRatio) > 0.02) {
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
        didMutateClip = true;
        drawWaveform();
      }
    });

    const finishWaveDrag = () => {
      if (dragStartRatio === null || dragCancelledForScroll || !state.decodedBuffer) {
        dragStartRatio = null;
        dragCancelledForScroll = false;
        dragCaptured = false;
        activeClipIdx = -1;
        activeDragMode = null;
        didMutateClip = false;
        return;
      }
      const modeWasNew = activeDragMode === 'new';
      const mutated = didMutateClip;
      dragStartRatio = null;
      dragCaptured = false;
      activeClipIdx = -1;
      activeDragMode = null;
      didMutateClip = false;
      if (mutated) {
        if (modeWasNew) renderClipsList();
        updateInspectorSummary();
      }
    };
    wfCanvas.addEventListener('pointerup', finishWaveDrag);
    wfCanvas.addEventListener('pointercancel', () => {
      dragStartRatio = null;
      dragCancelledForScroll = false;
      dragCaptured = false;
      activeClipIdx = -1;
      activeDragMode = null;
      didMutateClip = false;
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
    abortActiveAiWorker();
    global.PureAudioEngine.stopPreview();
    state.isPlayingFull = false;
    const pfBtn = $('preview-full-btn');
    if (pfBtn) pfBtn.textContent = '▶ Play';
    if (resultPlayer && !resultPlayer.paused) resultPlayer.pause();
    if (resultPlayer) resultPlayer.removeAttribute('src');
    revokeOldUrls();
    $('progress-panel').classList.add('hidden');
    $('result-panel').classList.add('hidden');
    $('separate-downloads-list').classList.add('hidden');
    if ($('result-chain-bar')) $('result-chain-bar').classList.add('hidden');
    $('error-banner').classList.add('hidden');
    state.files = [];
    state.decodedBuffer = null;
    state.cachedStems = null;
    state.overlayVoiceBuffer = null;
    state.overlayVoiceName = '';
    state.mainDownloadBlob = null;
    state.mainDownloadFilename = '';
    state.lastOutputBuffer = null;
    state.lastOutputBlob = null;
    seedClipsForDuration(120);
    renderClipsList();
    if (state.activeTool && state.activeTool.id === 'medley') {
      state.medleySongs = [];
      renderMedleyList();
    }
    $('loaded-file-panel').classList.add('hidden');
    $('dropzone').classList.remove('hidden');
    renderToolSpecificControls();
    updateInspectorSummary();
    global.scrollTo(0, 0);
  });

  const chainBar = $('result-chain-bar');
  if (chainBar) {
    chainBar.addEventListener('click', async (e) => {
      const proBtn = e.target && e.target.closest ? e.target.closest('[data-pro-upsell]') : null;
      if (proBtn) {
        openProModal(
          'Unlock 100% Ad-Free Studio, 320 kbps Stage HD MP3, 50 mins/day AI Vocals & 3+ Song Medleys!'
        );
        return;
      }
      const btn = e.target && e.target.closest ? e.target.closest('[data-chain-tool]') : null;
      if (!btn) return;
      const targetToolId = btn.getAttribute('data-chain-tool');
      const outBuf = state.lastOutputBuffer;
      const outBlob = state.lastOutputBlob;
      const outName = state.mainDownloadFilename || 'output.mp3';
      if (!outBuf || !outBlob) {
        openTool(targetToolId);
        return;
      }

      if (resultPlayer && !resultPlayer.paused) resultPlayer.pause();
      const safeName = outName.endsWith('.zip') ? 'processed_audio.mp3' : outName;
      const chainedFile = new File([outBlob], safeName, { type: 'audio/mpeg' });

      if (targetToolId === 'medley') {
        const freeMax = Number(state.config?.monetization?.pro?.freeMedleyMaxSongs || 2);
        if (
          state.medleySongs.length + 1 > freeMax &&
          !(await requireProAccess(
            `Extended Medley mode (${freeMax + 1}+ songs) is part of Pro Pass. Free mode includes up to ${freeMax} songs.`
          ))
        ) {
          return;
        }
        openTool('medley', true, true);
        state.medleySongs.push({
          id: state.nextMedleyId++,
          file: chainedFile,
          buffer: outBuf,
          start: '0:00',
          end: global.PureAudioEngine.formatDuration(outBuf.duration),
        });
        renderMedleyList();
        updateInspectorSummary();
        return;
      }

      const fromId = state.activeTool && state.activeTool.id;
      if (targetToolId === 'voiceover' && (fromId === 'vocals' || fromId === 'opus' || fromId === 'm4a')) {
        state.overlayVoiceBuffer = outBuf;
        state.overlayVoiceName = safeName;
        state.files = [];
        state.decodedBuffer = null;
        state.cachedStems = null;
        openTool('voiceover', true, true);
        $('loaded-file-panel').classList.add('hidden');
        $('dropzone').classList.remove('hidden');
        renderToolSpecificControls();
        updateInspectorSummary();
        return;
      }

      state.files = [chainedFile];
      state.decodedBuffer = outBuf;
      state.cachedStems = null;
      openTool(targetToolId, true, true);

      const durStr = global.PureAudioEngine.formatDuration(outBuf.duration);
      const sizeStr = global.PureAudioEngine.formatBytes(chainedFile.size);
      const srKhz = (outBuf.sampleRate / 1000).toFixed(1);
      $('dropzone').classList.add('hidden');
      $('loaded-file-panel').classList.remove('hidden');
      $('batch-files-badge').classList.add('hidden');
      $('loaded-filename').textContent = chainedFile.name;
      $('loaded-meta').textContent = `Ready from previous step • Duration: ${durStr} • ${
        outBuf.numberOfChannels > 1 ? 'Stereo' : 'Mono'
      } ${srKhz} kHz • ${sizeStr}`;
      $('waveform-end-time').textContent = durStr;
      $('sample-rate-badge').textContent = `${srKhz} kHz`;
      seedClipsForDuration(outBuf.duration);
      renderClipsList();
      drawWaveform();
      renderToolSpecificControls();
      updateInspectorSummary();
    });
  }

  $('pro-header-btn').addEventListener('click', () => openProModal());
  $('pro-modal-close').addEventListener('click', () => $('pro-modal').classList.add('hidden'));
  $('pro-activate-btn').addEventListener('click', () => handleProActivation());
  $('pro-key-input').addEventListener('input', () => syncCopyKeyButton());
  const copyKeyBtn = $('pro-copy-key-btn');
  if (copyKeyBtn) {
    copyKeyBtn.addEventListener('click', async () => {
      const val = $('pro-key-input').value.trim();
      if (!val) return;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(val);
        } else {
          $('pro-key-input').select();
          document.execCommand('copy');
        }
        copyKeyBtn.textContent = '✓ Copied!';
        setTimeout(() => {
          copyKeyBtn.textContent = 'Copy Key';
        }, 1800);
      } catch (_) {}
    });
  }
  $('pro-key-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleProActivation();
    }
  });
  const recoverToggleBtn = $('pro-recover-toggle-btn');
  if (recoverToggleBtn) {
    recoverToggleBtn.addEventListener('click', () => {
      const panel = $('pro-recover-panel');
      if (!panel) return;
      const nowHidden = panel.classList.toggle('hidden');
      if (!nowHidden && $('pro-recover-phone')) {
        $('pro-recover-phone').focus();
      }
    });
  }
  const recoverSubmitBtn = $('pro-recover-submit-btn');
  if (recoverSubmitBtn) {
    recoverSubmitBtn.addEventListener('click', () => handleProPassRecovery());
  }
  ['pro-recover-phone', 'pro-recover-proof'].forEach((fieldId) => {
    const el = $(fieldId);
    if (el) {
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          handleProPassRecovery();
        }
      });
    }
  });
  const proBackdrop = $('pro-modal');
  if (proBackdrop) {
    proBackdrop.addEventListener('click', (e) => {
      if (e.target === proBackdrop) {
        proBackdrop.classList.add('hidden');
      }
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      $('pro-modal').classList.add('hidden');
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
  if (path === '/audio-guides') {
    openGuidesHub(false);
    return;
  }
  const guideMatch = (state.guides || []).find((g) => g.slug === path);
  if (guideMatch) {
    openGuide(guideMatch.id, false);
    return;
  }
  const legalMatch = ((state.config && state.config.legalPages) || []).find((p) => p.slug === path);
  if (legalMatch) {
    openLegalPage(legalMatch.id, false);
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
