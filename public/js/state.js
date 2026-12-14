export const global = globalThis;

export const STORAGE_KEYS = {
  theme: 'audio_suite_theme',
  proToken: 'audio_suite_pro_token',
  licenseKey: 'audio_suite_license_key',
  aiQuota: 'audio_suite_ai_quota_v1',
};

export const state = {
  config: null,
  tools: [],
  guides: [],
  view: 'home',
  categoryFilter: 'All',
  activeTool: null,
  activePage: null,
  bitrate: 192,
  isPro: false,
  countryCode: '',
  adsgramBlockId: '',

  files: [],
  decodedBuffer: null,
  isPlayingFull: false,

  trimMode: 'clips',
  clips: [],
  nextClipId: 1,
  multiClipOutput: 'merge',

  medleySongs: [],
  nextMedleyId: 1,

  compressTargetMB: 5,
  volumeMultiplier: 2.5,
  minSilenceSec: 1.2,
  playbackRate: 0.85,
  reverbAmount: 0.4,
  loopCount: 3,
  bassConcertPreset: 'dj',
  overlayVoiceBuffer: null,
  overlayVoiceName: '',
  overlayVoicePct: 120,
  overlayMusicPct: 75,
  overlayVocalStyle: 'singer',
  overlayStartSec: '0:00',
  vocalRemoveMode: 'balanced',
  vocalIsolateMode: 'singing',
  vocalVolumePct: 0,
  musicVolumePct: 100,
  cachedStems: null,

  mainDownloadBlob: null,
  mainDownloadFilename: '',
  lastOutputBuffer: null,
  lastOutputBlob: null,
  objectUrls: [],
};

export const $ = (id) => document.getElementById(id);
