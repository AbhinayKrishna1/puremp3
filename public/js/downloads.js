import { global, state } from './state.js';

let adsgramScriptPromise = null;
let lastTgAdShownMs = 0;
const TG_AD_COOLDOWN_MS = 120000;

export function revokeOldUrls() {
  state.objectUrls.forEach((u) => URL.revokeObjectURL(u));
  state.objectUrls = [];
}

export function makeDownloadUrl(blob) {
  const u = URL.createObjectURL(blob);
  state.objectUrls.push(u);
  return u;
}

function isTelegramMiniAppSession() {
  try {
    if (global.location && new URLSearchParams(global.location.search).get('tg') === '1') {
      return true;
    }
    if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('asl_tg_miniapp') === '1') {
      return true;
    }
  } catch (_) {}
  return false;
}

function loadAdsgramSdk() {
  if (global.Adsgram && typeof global.Adsgram.init === 'function') {
    return Promise.resolve(global.Adsgram);
  }
  if (adsgramScriptPromise) return adsgramScriptPromise;

  adsgramScriptPromise = new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      if (!val) adsgramScriptPromise = null;
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), 4500);
    const script = document.createElement('script');
    script.src = 'https://sad.adsgram.ai/js/sad.min.js';
    script.async = true;
    script.onload = () => {
      clearTimeout(timer);
      finish(global.Adsgram && typeof global.Adsgram.init === 'function' ? global.Adsgram : null);
    };
    script.onerror = () => {
      clearTimeout(timer);
      finish(null);
    };
    document.head.appendChild(script);
  });
  return adsgramScriptPromise;
}

function performDirectBlobSave(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => {
    try {
      URL.revokeObjectURL(url);
    } catch (_) {}
  }, 60000);
}

export async function triggerBlobDownload(blob, filename) {
  if (
    !state.isPro &&
    state.adsgramBlockId &&
    isTelegramMiniAppSession() &&
    Date.now() - lastTgAdShownMs >= TG_AD_COOLDOWN_MS
  ) {
    try {
      const sdk = await loadAdsgramSdk();
      if (sdk) {
        const controller = sdk.init({ blockId: state.adsgramBlockId });
        if (controller && typeof controller.show === 'function') {
          await controller.show().catch(() => null);
          lastTgAdShownMs = Date.now();
        }
      }
    } catch (_) {}
  }
  performDirectBlobSave(blob, filename);
}
