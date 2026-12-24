import { global, state, $ } from './state.js';
import { revokeOldUrls, makeDownloadUrl, triggerBlobDownload, maybeShowTelegramAd, isTelegramMiniAppSession } from './downloads.js';
import { trackConversionStat, requireProAccess } from './backend.js';
import { separateStemsSmart, refreshAiQuotaBadgeDOM } from './ai-vocal-client.js';

export function updateInspectorSummary() {
  const tool = state.activeTool;
  if (!tool) return;

  let modeText = 'Full Track';
  if (tool.id === 'medley') {
    modeText = `${state.medleySongs.length} Song${state.medleySongs.length === 1 ? '' : 's'}`;
  } else if (state.files.length > 1) {
    modeText = `${state.files.length} Files (Batch)`;
  } else if (state.trimMode === 'clips') {
    modeText =
      state.clips.length === 1
        ? '1 Custom Clip'
        : `${state.clips.length} Parts (${state.multiClipOutput === 'merge' ? 'Merged' : 'Separate'})`;
  }
  $('summary-mode-text').textContent = modeText;

  if (tool.id === 'compress') {
    $('summary-bitrate-text').textContent = `Auto (< ${state.compressTargetMB} MB)`;
  } else {
    $('summary-bitrate-text').textContent = `${state.bitrate} kbps MP3`;
  }

  const cta = $('convert-action-btn');
  if (tool.id === 'medley') {
    if (state.medleySongs.length === 0) {
      cta.textContent = '+ Select 2+ Songs to Merge →';
    } else if (state.medleySongs.length === 1) {
      cta.textContent = '+ Add 1 More Song to Merge →';
    } else {
      cta.textContent = `Merge ${state.medleySongs.length} Songs into Medley MP3 →`;
    }
  } else if (tool.id === 'voiceover') {
    if (!state.decodedBuffer) {
      cta.textContent = '+ Step 1: Select Background Music →';
    } else if (!state.overlayVoiceBuffer) {
      cta.textContent = '+ Step 2: Record or Upload Your Voice →';
    } else {
      cta.textContent = `Mix Voice + Music & Export MP3 (${state.bitrate}k) →`;
    }
  } else if (state.files.length > 1) {
    cta.textContent = `Batch Convert ${state.files.length} Files to ZIP →`;
  } else if (state.trimMode === 'clips' && state.clips.length > 1 && state.multiClipOutput === 'merge') {
    cta.textContent = `Cut & Merge ${state.clips.length} Parts to MP3 →`;
  } else if (state.trimMode === 'clips' && state.clips.length > 1 && state.multiClipOutput === 'separate') {
    cta.textContent = `Export ${state.clips.length} Separate Clips →`;
  } else {
    cta.textContent = `Process & Export MP3 (${tool.id === 'compress' ? 'Auto' : `${state.bitrate}k`}) →`;
  }
}

export function showError(msg) {
  const el = $('error-banner');
  el.textContent = msg;
  el.classList.remove('hidden');
}

export function hideError() {
  $('error-banner').classList.add('hidden');
}

export function setProgress(pct, label) {
  const panel = $('progress-panel');
  const wasHidden = panel.classList.contains('hidden');
  panel.classList.remove('hidden');
  $('progress-pct-text').textContent = `${Math.round(pct)}%`;
  $('progress-fill-bar').style.width = `${Math.min(100, Math.max(2, pct))}%`;
  if (label) $('progress-status-text').textContent = label;
  if (wasHidden && typeof panel.getBoundingClientRect === 'function' && typeof panel.scrollIntoView === 'function') {
    const rect = panel.getBoundingClientRect();
    const vh = global.innerHeight || 800;
    if (rect.top < 60 || rect.bottom > vh) {
      requestAnimationFrame(() => {
        panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    }
  }
}

export function cleanBaseName(filename) {
  return filename.replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N}_\-\s()]/gu, '').trim() || 'audio';
}

export function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

export async function applyActiveToolDSP(buffer, onDspProgress = null) {
  const id = state.activeTool.id;
  if (id === 'booster') return global.PureAudioEngine.applyVolumeBoost(buffer, state.volumeMultiplier);
  if (id === 'silence') return await global.PureAudioEngine.removeDeadSilence(buffer, state.minSilenceSec);
  if (id === 'mono') return global.PureAudioEngine.applyBothEarsMonoFix(buffer);
  if (id === 'speed') {
    return await global.PureAudioEngine.applySpeedAndReverb(buffer, state.playbackRate, state.reverbAmount);
  }
  if (id === 'looper') return await global.PureAudioEngine.loopAudioBuffer(buffer, state.loopCount);
  if (id === 'bass') return await global.PureAudioEngine.applyBassAndConcert(buffer, state.bassConcertPreset);
  if (id === 'voiceover') {
    if (!state.overlayVoiceBuffer) {
      throw new Error('Step 2: Record your voice with the microphone button or select a voice recording file first.');
    }
    const startSec = global.PureAudioEngine.parseTimestamp(state.overlayStartSec, 0);
    return await global.PureAudioEngine.mixVoiceOverMusic(buffer, state.overlayVoiceBuffer, {
      voicePct: state.overlayVoicePct,
      musicPct: state.overlayMusicPct,
      vocalStyle: state.overlayVocalStyle,
      startOffsetSec: startSec,
    });
  }
  if (id === 'karaoke' || id === 'vocals') {
    let stems =
      state.cachedStems && state.cachedStems.sourceBuffer === buffer ? state.cachedStems : null;
    if (!stems) {
      const separated = await separateStemsSmart(buffer, onDspProgress);
      stems = { sourceBuffer: buffer, ...separated };
      if (buffer === state.decodedBuffer) state.cachedStems = stems;
    }
    const mixed = global.PureAudioEngine.mixSeparatedStems(stems, state.vocalVolumePct, state.musicVolumePct);
    mixed.isAiSeparated = Boolean(stems.isAiSeparated);
    return mixed;
  }
  return buffer;
}

export function computeTargetBitrate(durationSec) {
  const configuredBitrates = ((state.config.audioDefaults && state.config.audioDefaults.bitrates) || [])
    .map((b) => Number(b.kbps))
    .sort((a, b) => b - a);

  if (state.activeTool.id !== 'compress') {
    return { kbps: Number(state.bitrate) || configuredBitrates[0] || 192, forceMono: false };
  }

  const maxBits = state.compressTargetMB * 8 * 1024 * 1024 * 0.92;
  const rawKbps = Math.floor(maxBits / Math.max(1, durationSec) / 1000);
  const candidateTiers = [...new Set([...configuredBitrates, 160, 112, 96, 80, 64, 48, 32])].sort((a, b) => b - a);
  const chosen = candidateTiers.find((k) => k <= rawKbps) || candidateTiers[candidateTiers.length - 1];
  return { kbps: chosen, forceMono: chosen <= 64 };
}

export async function runProcessingPipeline() {
  hideError();
  global.PureAudioEngine.stopPreview();
  const resPlayer = $('result-audio-player');
  if (resPlayer && typeof resPlayer.pause === 'function' && !resPlayer.paused) resPlayer.pause();
  revokeOldUrls();
  $('result-panel').classList.add('hidden');
  $('separate-downloads-list').classList.add('hidden');

  const startTimePerf = performance.now();
  const btn = $('convert-action-btn');
  const livePrevBtn = $('play-live-stems-btn');
  btn.disabled = true;
  if (livePrevBtn) livePrevBtn.disabled = true;

  try {
    if (state.activeTool.id !== 'compress') {
      const bitrates = (state.config && state.config.audioDefaults && state.config.audioDefaults.bitrates) || [];
      const selectedBitrateMeta = bitrates.find((b) => Number(b.kbps) === Number(state.bitrate));
      if (
        selectedBitrateMeta &&
        selectedBitrateMeta.proOnly &&
        !(await requireProAccess(
          '320 kbps Studio HD Master quality is part of Pro Pass (128 kbps & 192 kbps MP3 are always free!).'
        ))
      ) {
        return;
      }
    }

    if (state.activeTool.id === 'medley') {
      if (state.medleySongs.length < 2) {
        const mfInput = $('medley-file-input');
        if (mfInput && typeof mfInput.click === 'function') mfInput.click();
        throw new Error('Add at least 1 more song above so we have 2+ songs to mix into your Medley.');
      }
      const freeMax = Number(state.config?.monetization?.pro?.freeMedleyMaxSongs || 2);
      if (
        state.medleySongs.length > freeMax &&
        !(await requireProAccess(
          `Extended Medley mode (${freeMax + 1}+ songs) is part of Pro Pass. Free mode includes up to ${freeMax} songs.`
        ))
      ) {
        return;
      }
      const tgMedleyAdPromise = maybeShowTelegramAd();
      setProgress(12, 'Slicing & matching loudness across medley songs...');
      const slices = state.medleySongs.map((s, idx) => {
        const st = Math.max(0, Math.min(s.buffer.duration, global.PureAudioEngine.parseTimestamp(s.start, 0)));
        const en = Math.max(0, Math.min(s.buffer.duration, global.PureAudioEngine.parseTimestamp(s.end, s.buffer.duration)));
        if (en <= st + 0.05) {
          throw new Error(
            `Song #${idx + 1} (${s.file.name}): End ("To") time must be greater than Start ("From") time.`
          );
        }
        return global.PureAudioEngine.sliceAudioBuffer(s.buffer, st, en, 0.02);
      });

      const xfade = parseFloat($('medley-xfade-select').value) || 0;
      const norm = $('medley-normalize-chk').checked;
      const merged = await global.PureAudioEngine.mergeAudioBuffers(slices, xfade, norm);

      setProgress(40, `Encoding ${state.bitrate} kbps Medley MP3...`);
      const encoded = await global.PureAudioEngine.encodeAudioToMp3(merged, state.bitrate, false, (p) =>
        setProgress(40 + p * 0.6, `Encoding Medley MP3 (${p}%)...`)
      );
      await tgMedleyAdPromise;

      presentFinalResult({
        blob: encoded.blob,
        filename: `Medley_${state.medleySongs.length}Songs_${state.bitrate}kbps.${encoded.ext}`,
        previewBlob: encoded.blob,
        outputBuffer: merged,
        badge: `✓ ${state.medleySongs.length}-Song Medley Ready (${((performance.now() - startTimePerf) / 1000).toFixed(1)}s)`,
        meta: `Duration: ${global.PureAudioEngine.formatDuration(merged.duration)} • ${global.PureAudioEngine.formatBytes(
          encoded.blob.size
        )} • ${state.bitrate} kbps`,
      });
      trackConversionStat('medley');
      return;
    }

    if (state.activeTool.id === 'voiceover') {
      if (!state.files.length || !state.decodedBuffer) {
        const mInp = $('vo-music-file-input');
        if (mInp && typeof mInp.click === 'function') mInp.click();
        return;
      }
      if (!state.overlayVoiceBuffer) {
        const recEl = $('vo-mic-record-btn');
        if (recEl && typeof recEl.focus === 'function') recEl.focus();
        throw new Error('Step 2: Tap "Record Live with Mic" or "Upload Saved Voice" to add your voice first.');
      }
    }

    if (!state.files.length || !state.decodedBuffer) {
      throw new Error('Please select or drop an audio/video file first.');
    }

    if (state.files.length > 1 && !(await requireProAccess())) return;

    // Trigger pre-warmed Adsgram interstitial synchronously on tap inside Telegram while processing runs underneath!
    const tgConvertAdPromise = maybeShowTelegramAd();

    if (state.files.length > 1) {
      const namedOutputs = [];
      for (let i = 0; i < state.files.length; i++) {
        const f = state.files[i];
        const baseProg = (i / state.files.length) * 90;
        const spanProg = 90 / state.files.length;
        setProgress(baseProg, `Batch converting (${i + 1}/${state.files.length}): ${f.name}...`);
        const buf = i === 0 ? state.decodedBuffer : await global.PureAudioEngine.decodeMediaFile(f, (status) => {
          setProgress(baseProg, `${f.name}: ${status}`);
        });
        const processed = await applyActiveToolDSP(buf, (dspPct, dspLabel) => {
          setProgress(
            baseProg + (dspPct / 100) * spanProg * 0.85,
            `${f.name}: ${dspLabel || `Processing (${dspPct}%)...`}`
          );
        });
        const { kbps, forceMono } = computeTargetBitrate(processed.duration);
        const enc = await global.PureAudioEngine.encodeAudioToMp3(processed, kbps, forceMono);
        namedOutputs.push({
          filename: `${cleanBaseName(f.name)}_${kbps}kbps.${enc.ext}`,
          blob: enc.blob,
        });
      }
      setProgress(95, 'Packing converted MP3s into ZIP archive...');
      const zipBlob = await global.PureAudioEngine.createZipArchive(namedOutputs);
      const brandSlug = ((state.config.brand && state.config.brand.name) || 'Batch').replace(/\s+/g, '');
      presentFinalResult({
        blob: zipBlob,
        filename: `${brandSlug}_${namedOutputs.length}_Files.zip`,
        previewBlob: namedOutputs[0].blob,
        badge: `✓ Batch Converted ${namedOutputs.length} Files`,
        meta: `ZIP Size: ${global.PureAudioEngine.formatBytes(zipBlob.size)} • Previewing Track #1 below`,
        downloadLabel: `⬇ Download All (${namedOutputs.length} MP3s ZIP)`,
      });
      trackConversionStat(state.activeTool.id);
      return;
    }

    const origDuration = state.decodedBuffer.duration;
    const baseName = cleanBaseName(state.files[0].name);

    if (state.trimMode === 'clips') {
      const validClips = state.clips
        .map((c, idx) => {
          const s = Math.max(0, Math.min(origDuration, global.PureAudioEngine.parseTimestamp(c.start, 0)));
          const e = Math.max(0, Math.min(origDuration, global.PureAudioEngine.parseTimestamp(c.end, origDuration)));
          return { idx: idx + 1, rawStart: c.start, rawEnd: c.end, s, e };
        })
        .filter((c) => c.e > c.s + 0.05);

      if (!validClips.length) {
        throw new Error('Please enter valid timestamp ranges where End Time is greater than Start Time.');
      }

      const isStemTool = state.activeTool.id === 'karaoke' || state.activeTool.id === 'vocals';
      const preCachedFullMix =
        isStemTool && state.cachedStems && state.cachedStems.sourceBuffer === state.decodedBuffer
          ? (() => {
              const m = global.PureAudioEngine.mixSeparatedStems(
                state.cachedStems,
                state.vocalVolumePct,
                state.musicVolumePct
              );
              m.isAiSeparated = Boolean(state.cachedStems.isAiSeparated);
              return m;
            })()
          : null;

      if (validClips.length > 1 && state.multiClipOutput === 'separate') {
        const separateFiles = [];
        for (let i = 0; i < validClips.length; i++) {
          const c = validClips[i];
          const baseP = (i / validClips.length) * 90;
          setProgress(baseP, `Encoding Part #${c.idx} (${c.rawStart}–${c.rawEnd})...`);
          let slice;
          if (preCachedFullMix) {
            slice = global.PureAudioEngine.sliceAudioBuffer(preCachedFullMix, c.s, c.e, 0.02);
          } else {
            slice = global.PureAudioEngine.sliceAudioBuffer(state.decodedBuffer, c.s, c.e, 0.02);
            slice = await applyActiveToolDSP(slice, (dspPct, dspLabel) => {
              setProgress(
                baseP + (dspPct / 100) * (90 / validClips.length) * 0.85,
                `Part #${c.idx}: ${dspLabel || `Separating (${dspPct}%)...`}`
              );
            });
          }
          const { kbps, forceMono } = computeTargetBitrate(slice.duration);
          const enc = await global.PureAudioEngine.encodeAudioToMp3(slice, kbps, forceMono);
          separateFiles.push({
            label: `Part #${c.idx} (${global.PureAudioEngine.formatDuration(c.s)} – ${global.PureAudioEngine.formatDuration(c.e)})`,
            filename: `${baseName}_part${c.idx}_${global.PureAudioEngine.formatDuration(c.s).replace(':', 'm')}-${global.PureAudioEngine.formatDuration(c.e).replace(':', 'm')}.${enc.ext}`,
            blob: enc.blob,
          });
        }

        const zipBlob = await global.PureAudioEngine.createZipArchive(separateFiles);
        await tgConvertAdPromise;
        presentFinalResult({
          blob: zipBlob,
          filename: `${baseName}_${separateFiles.length}_clips.zip`,
          previewBlob: separateFiles[0].blob,
          badge: `✓ ${separateFiles.length} Separate Clips Ready`,
          meta: `Download individual clips below or grab all ${separateFiles.length} in 1 ZIP`,
          downloadLabel: `⬇ Download All ${separateFiles.length} Clips (.ZIP)`,
          separateItems: separateFiles,
        });
        trackConversionStat(state.activeTool.id);
        return;
      }

      setProgress(15, `Extracting ${validClips.length} selected timestamp part${validClips.length > 1 ? 's' : ''}...`);
      const sourceForSlices = preCachedFullMix || state.decodedBuffer;
      const slices = validClips.map((c) => global.PureAudioEngine.sliceAudioBuffer(sourceForSlices, c.s, c.e, 0.02));
      const cfgFade = Number((state.config.audioDefaults && state.config.audioDefaults.clipTransitionFadeSec) || 0.35);
      const xfadeSec = validClips.length > 1 && $('crossfade-clips-chk').checked ? cfgFade : 0.015;
      let combined = await global.PureAudioEngine.mergeAudioBuffers(slices, xfadeSec, false);
      if (!preCachedFullMix) {
        combined = await applyActiveToolDSP(combined, (dspPct, dspLabel) => {
          setProgress(15 + dspPct * 0.55, dspLabel || `Separating Voice & Music (${dspPct}%)...`);
        });
      } else {
        combined.isAiSeparated = preCachedFullMix.isAiSeparated;
      }

      const { kbps, forceMono } = computeTargetBitrate(combined.duration);
      const enc = await global.PureAudioEngine.encodeAudioToMp3(combined, kbps, forceMono, (p) =>
        setProgress(70 + p * 0.3, `Encoding ${kbps} kbps MP3 (${p}%)...`)
      );

      const suffix = validClips.length > 1 ? `merged_${validClips.length}parts` : 'clip';
      await tgConvertAdPromise;
      presentFinalResult({
        blob: enc.blob,
        filename: `${baseName}_${suffix}_${kbps}kbps.${enc.ext}`,
        previewBlob: enc.blob,
        outputBuffer: combined,
        badge: `✓ ${validClips.length > 1 ? `${validClips.length} Parts Cut & Merged` : 'Timestamp Clip Ready'} (${(
          (performance.now() - startTimePerf) /
          1000
        ).toFixed(1)}s)`,
        meta: `Final Length: ${global.PureAudioEngine.formatDuration(combined.duration)} • ${global.PureAudioEngine.formatBytes(
          enc.blob.size
        )} • ${kbps} kbps ${enc.ext.toUpperCase()}`,
      });
      trackConversionStat(state.activeTool.id);
      return;
    }

    setProgress(5, `Processing audio with ${state.activeTool.shortName}...`);
    const processed = await applyActiveToolDSP(state.decodedBuffer, (dspPct, dspLabel) => {
      setProgress(5 + dspPct * 0.65, dspLabel || `Separating Voice & Music (${dspPct}%)...`);
    });
    const { kbps, forceMono } = computeTargetBitrate(processed.duration);

    const enc = await global.PureAudioEngine.encodeAudioToMp3(processed, kbps, forceMono, (p) =>
      setProgress(70 + p * 0.3, `Encoding ${kbps} kbps MP3 (${p}%)...`)
    );

    let extraNote = '';
    if (state.activeTool.id === 'silence') {
      const savedSec = Math.max(0, origDuration - processed.duration);
      extraNote = ` • Saved ${global.PureAudioEngine.formatDuration(savedSec)} of silence!`;
    } else if (state.activeTool.id === 'karaoke' || state.activeTool.id === 'vocals') {
      refreshAiQuotaBadgeDOM();
      if (processed.isAiSeparated) {
        extraNote = ' • Studio Neural AI Separation';
      } else {
        extraNote = processed.isTrueStereoMix === false
          ? ' • Mono Harmonic Separation'
          : ' • Stereo Spectral Separation';
      }
    }

    await tgConvertAdPromise;
    presentFinalResult({
      blob: enc.blob,
      filename: `${baseName}_${kbps}kbps.${enc.ext}`,
      previewBlob: enc.blob,
      outputBuffer: processed,
      badge: `✓ Conversion Complete (${((performance.now() - startTimePerf) / 1000).toFixed(1)}s)`,
      meta: `Length: ${global.PureAudioEngine.formatDuration(processed.duration)} • Size: ${global.PureAudioEngine.formatBytes(
        enc.blob.size
      )} • ${kbps} kbps ${enc.ext.toUpperCase()}${extraNote}`,
    });
    trackConversionStat(state.activeTool.id);
  } catch (err) {
    $('progress-panel').classList.add('hidden');
    if (!(err && err.isCancelled)) {
      showError(err.message || 'An error occurred while processing audio.');
    }
  } finally {
    btn.disabled = false;
    if (livePrevBtn) livePrevBtn.disabled = false;
  }
}

const NEXT_TOOL_SUGGESTIONS = {
  karaoke: ['voiceover', 'bass', 'medley'],
  vocals: ['voiceover', 'booster', 'cutter'],
  cutter: ['karaoke', 'vocals', 'bass', 'medley'],
  medley: ['bass', 'booster', 'compress'],
  bass: ['medley', 'cutter', 'speed'],
  voiceover: ['bass', 'cutter', 'compress'],
  opus: ['voiceover', 'booster', 'cutter'],
  mp4: ['cutter', 'karaoke', 'bass'],
  m4a: ['voiceover', 'booster', 'compress'],
  silence: ['booster', 'speed', 'compress'],
  booster: ['cutter', 'silence', 'compress'],
  mono: ['booster', 'cutter', 'silence'],
  speed: ['bass', 'medley', 'looper'],
  looper: ['bass', 'medley', 'compress'],
};

export function presentFinalResult({
  blob,
  filename,
  previewBlob,
  outputBuffer = null,
  badge,
  meta,
  downloadLabel,
  separateItems,
}) {
  $('progress-panel').classList.add('hidden');
  $('result-panel').classList.remove('hidden');

  state.mainDownloadBlob = blob;
  state.mainDownloadFilename = filename;
  state.lastOutputBuffer = outputBuffer || null;
  state.lastOutputBlob = previewBlob || blob;

  $('result-badge-text').textContent = badge;
  $('result-title-text').textContent = filename;
  $('result-meta-text').textContent = meta;
  $('download-main-btn').textContent = downloadLabel || '⬇ Download MP3';
  $('result-audio-player').src = makeDownloadUrl(previewBlob);

  const chainBar = $('result-chain-bar');
  if (chainBar) {
    const activeId = (state.activeTool && state.activeTool.id) || '';
    const candidateIds = NEXT_TOOL_SUGGESTIONS[activeId] || ['cutter', 'medley', 'karaoke'];
    const nextTools = outputBuffer
      ? candidateIds
          .filter((id) => id !== activeId)
          .map((id) => (state.tools || []).find((t) => t.id === id))
          .filter(Boolean)
          .slice(0, 3)
      : [];

    const siteUrl = ((state.config && state.config.brand && state.config.brand.siteUrl) || 'https://audioslicelab.com').replace(
      /\/+$/,
      ''
    );
    const shareUrl = `${siteUrl}${(state.activeTool && state.activeTool.slug) || '/'}`;
    const shareLabel = (state.activeTool && state.activeTool.shortName) || 'Audio Slice Lab';
    const isTgMiniApp = isTelegramMiniAppSession();

    const shareBtnHtml = isTgMiniApp
      ? `<a href="https://t.me/share/url?url=${encodeURIComponent(
          'https://t.me/AudioSliceLabBot'
        )}&text=${encodeURIComponent(
          `Try "${shareLabel}" right inside Telegram with @AudioSliceLabBot!`
        )}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">Share Bot on Telegram ↗</a>`
      : `<a href="https://api.whatsapp.com/send?text=${encodeURIComponent(
          `Try "${shareLabel}" free online on Audio Slice Lab: ${shareUrl}`
        )}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">Share Tool on WhatsApp ↗</a>`;

    const pillsHtml = nextTools.length
      ? `<div class="result-chain-pills">
          <span class="chain-kicker">Continue with this audio:</span>
          ${nextTools
            .map(
              (t) =>
                `<button type="button" class="btn btn-sm" data-chain-tool="${escapeHTML(t.id)}">${escapeHTML(
                  t.id === 'medley' ? 'Add to Dance Medley →' : `${t.shortName} →`
                )}</button>`
            )
            .join('')}
        </div>`
      : '<div></div>';

    const proUpsellHtml = state.isPro
      ? ''
      : `<button id="result-pro-upsell" type="button" class="btn btn-sm btn-dashed-accent" data-pro-upsell="1">✨ Remove Ads &amp; Unlock 320k Studio HD →</button>`;

    chainBar.innerHTML = `
      ${pillsHtml}
      <div class="row-wrap">
        ${proUpsellHtml}
        ${shareBtnHtml}
      </div>
    `;
    chainBar.classList.remove('hidden');
  }

  const sepBox = $('separate-downloads-list');
  if (separateItems && separateItems.length) {
    sepBox.classList.remove('hidden');
    sepBox.innerHTML = separateItems
      .map(
        (item, i) => `
        <div class="clip-row">
          <div class="stack-xs">
            <strong class="text-sm">${escapeHTML(item.label)}</strong>
            <div class="text-xs text-muted">${escapeHTML(item.filename)} (${global.PureAudioEngine.formatBytes(item.blob.size)})</div>
          </div>
          <button type="button" class="btn btn-sm btn-primary" data-sep-idx="${i}">⬇ Download Clip</button>
        </div>
      `
      )
      .join('');
    sepBox.querySelectorAll('[data-sep-idx]').forEach((b) =>
      b.addEventListener('click', () => {
        const item = separateItems[Number(b.getAttribute('data-sep-idx'))];
        if (item) triggerBlobDownload(item.blob, item.filename, b);
      })
    );
  } else {
    sepBox.classList.add('hidden');
  }

  const resCard = $('result-panel');
  if (resCard && typeof resCard.scrollIntoView === 'function') {
    requestAnimationFrame(() => {
      resCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }
}
