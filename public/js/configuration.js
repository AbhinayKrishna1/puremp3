import { global, state } from './state.js';
import { requestJSON } from './api.js';

export async function loadConfiguration() {
  const endpoints = ['/config/app-config.json', '/api/config'];
  for (const url of endpoints) {
    try {
      return await requestJSON(url);
    } catch (error) {
      console.warn(`Configuration request failed (${url}):`, error);
    }
  }
  throw new Error('Unable to load application configuration.');
}

export function applyConfigDefaults(cfg) {
  state.config = cfg;
  state.tools = cfg.tools || [];
  state.guides = cfg.guides || [];
  state.activeTool = state.tools[0] || null;

  const ad = cfg.audioDefaults || {};
  state.bitrate = Number(ad.defaultBitrate) || (ad.bitrates && ad.bitrates[0] && ad.bitrates[0].kbps) || 192;

  const defCompress = (ad.compressTargetsMB || []).find((x) => x.default) || (ad.compressTargetsMB || [])[0];
  if (defCompress) state.compressTargetMB = defCompress.mb;

  const defBoost = (ad.volumeBoostPresets || []).find((x) => x.default) || (ad.volumeBoostPresets || [])[0];
  if (defBoost) state.volumeMultiplier = defBoost.multiplier;

  const defSil = (ad.silencePresets || []).find((x) => x.default) || (ad.silencePresets || [])[0];
  if (defSil) state.minSilenceSec = defSil.minSec;

  const defSpeed = (ad.speedPresets || []).find((x) => x.default) || (ad.speedPresets || [])[0];
  if (defSpeed) {
    state.playbackRate = defSpeed.rate;
    state.reverbAmount = defSpeed.reverb;
  }

  if (ad.loopPresets && ad.loopPresets.length) {
    state.loopCount = ad.loopPresets[Math.min(1, ad.loopPresets.length - 1)];
  }

  const defBass = (ad.bassConcertPresets || []).find((x) => x.default) || (ad.bassConcertPresets || [])[0];
  if (defBass) state.bassConcertPreset = defBass.id;

  const defVoStyle = (ad.voiceOverlayStyles || []).find((x) => x.default) || (ad.voiceOverlayStyles || [])[0];
  if (defVoStyle) state.overlayVocalStyle = defVoStyle.id;

  const defKaraoke = (ad.vocalRemovePresets || []).find((x) => x.default) || (ad.vocalRemovePresets || [])[0];
  if (defKaraoke) state.vocalRemoveMode = defKaraoke.mode;

  const defIsolate = (ad.vocalIsolatePresets || []).find((x) => x.default) || (ad.vocalIsolatePresets || [])[0];
  if (defIsolate) state.vocalIsolateMode = defIsolate.mode;

  // Seed proportional initial clips based on a reference 120s window until real media loads
  seedClipsForDuration(120);
}

export function seedClipsForDuration(durationSec) {
  const ratios = (state.config && state.config.audioDefaults && state.config.audioDefaults.initialClipRatios) || [
    { startRatio: 0.2, endRatio: 0.4 },
  ];
  state.nextClipId = 1;
  state.clips = ratios.map((r) => {
    const s = Math.max(0, Math.round(durationSec * r.startRatio));
    const e = Math.max(s + 1, Math.round(durationSec * r.endRatio));
    return {
      id: state.nextClipId++,
      start: global.PureAudioEngine.formatDuration(s),
      end: global.PureAudioEngine.formatDuration(e),
    };
  });
}
