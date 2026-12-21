import { global, state } from './state.js';

let tgWebAppScriptPromise = null;
let adsgramScriptPromise = null;
let cachedAdsgramController = null;
let cachedAdsgramBlockId = '';
let lastTgAdShownMs = 0;
const TG_AD_COOLDOWN_MS = 90000;
const TG_AD_RETRY_GUARD_MS = 8000;

export function revokeOldUrls() {
  state.objectUrls.forEach((u) => URL.revokeObjectURL(u));
  state.objectUrls = [];
}

export function makeDownloadUrl(blob) {
  const u = URL.createObjectURL(blob);
  state.objectUrls.push(u);
  return u;
}

export function isTelegramMiniAppSession() {
  try {
    if (global.location && new URLSearchParams(global.location.search).get('tg') === '1') {
      return true;
    }
    if (global.location && global.location.hash && global.location.hash.includes('tgWebAppData')) {
      return true;
    }
    if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('asl_tg_miniapp') === '1') {
      return true;
    }
    if (global.TelegramWebviewProxy) {
      return true;
    }
    if (global.Telegram && global.Telegram.WebApp && global.Telegram.WebApp.initData) {
      return true;
    }
  } catch (_) {}
  return false;
}

function getTelegramInitData() {
  try {
    const wa = global.Telegram && global.Telegram.WebApp;
    if (wa && typeof wa.initData === 'string' && wa.initData.length > 0) {
      return wa.initData;
    }
    const rawHash =
      (global.location && global.location.hash) ||
      (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('asl_tg_hash')) ||
      '';
    if (rawHash.includes('tgWebAppData=')) {
      const decoded = new URLSearchParams(rawHash.replace(/^#/, '')).get('tgWebAppData');
      if (decoded) return decoded;
    }
  } catch (_) {}
  return '';
}

export function ensureTelegramSdkLoaded() {
  if (!isTelegramMiniAppSession()) return Promise.resolve(null);
  const activateWa = () => {
    const wa = global.Telegram && global.Telegram.WebApp;
    if (!wa) return null;
    try {
      if (typeof wa.ready === 'function') wa.ready();
      if (typeof wa.expand === 'function') wa.expand();
    } catch (_) {}
    return wa;
  };

  if (global.Telegram && global.Telegram.WebApp) {
    return Promise.resolve(activateWa());
  }
  if (tgWebAppScriptPromise) return tgWebAppScriptPromise;
  if (typeof document === 'undefined') return Promise.resolve(null);

  tgWebAppScriptPromise = new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      if (!val) tgWebAppScriptPromise = null;
      resolve(val);
    };
    const timer = setTimeout(() => finish(activateWa()), 8000);
    const existing = document.querySelector('script[data-tg-webapp]');
    if (existing) {
      existing.addEventListener(
        'load',
        () => {
          clearTimeout(timer);
          finish(activateWa());
        },
        { once: true }
      );
      existing.addEventListener(
        'error',
        () => {
          clearTimeout(timer);
          finish(null);
        },
        { once: true }
      );
      return;
    }
    const s = document.createElement('script');
    s.src = 'https://telegram.org/js/telegram-web-app.js';
    s.async = true;
    s.dataset.tgWebapp = '1';
    s.onload = () => {
      clearTimeout(timer);
      finish(activateWa());
    };
    s.onerror = () => {
      clearTimeout(timer);
      finish(null);
    };
    document.head.appendChild(s);
  });
  return tgWebAppScriptPromise;
}

function loadAdsgramSdk() {
  if (global.Adsgram && typeof global.Adsgram.init === 'function') {
    return Promise.resolve(global.Adsgram);
  }
  if (adsgramScriptPromise) return adsgramScriptPromise;
  if (typeof document === 'undefined') return Promise.resolve(null);

  adsgramScriptPromise = ensureTelegramSdkLoaded().then(
    () =>
      new Promise((resolve) => {
        if (global.Adsgram && typeof global.Adsgram.init === 'function') {
          resolve(global.Adsgram);
          return;
        }
        let settled = false;
        const finish = (val) => {
          if (settled) return;
          settled = true;
          if (!val) adsgramScriptPromise = null;
          resolve(val);
        };
        const timer = setTimeout(() => finish(null), 10000);
        const script = document.createElement('script');
        script.src = 'https://sad.adsgram.ai/js/sad.min.js';
        script.async = true;
        script.dataset.adsgramSdk = '1';
        script.onload = () => {
          clearTimeout(timer);
          finish(global.Adsgram && typeof global.Adsgram.init === 'function' ? global.Adsgram : null);
        };
        script.onerror = () => {
          clearTimeout(timer);
          finish(null);
        };
        document.head.appendChild(script);
      })
  );
  return adsgramScriptPromise;
}

function getOrInitAdsgramController() {
  if (!state.adsgramBlockId) return null;
  if (cachedAdsgramController && cachedAdsgramBlockId === state.adsgramBlockId) {
    return cachedAdsgramController;
  }
  if (global.Adsgram && typeof global.Adsgram.init === 'function') {
    try {
      cachedAdsgramController = global.Adsgram.init({ blockId: state.adsgramBlockId });
      cachedAdsgramBlockId = state.adsgramBlockId;
      return cachedAdsgramController;
    } catch (_) {
      cachedAdsgramController = null;
    }
  }
  return null;
}

export async function preloadTelegramAdsgram() {
  if (state.isPro || !state.adsgramBlockId || !isTelegramMiniAppSession()) {
    return null;
  }
  await loadAdsgramSdk();
  return getOrInitAdsgramController();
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

function performHttpsAttachmentSave(downloadUrl, filename) {
  const a = document.createElement('a');
  a.href = downloadUrl;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function stageTelegramDownload(blob, filename) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 20000) : null;
  try {
    const initData = getTelegramInitData();
    const headers = {
      'Content-Type': blob.type || (/\.zip$/i.test(filename) ? 'application/zip' : 'audio/mpeg'),
    };
    if (initData) {
      headers['X-Telegram-Init-Data'] = initData;
    }
    const res = await fetch(`/api/telegram/stage-download?filename=${encodeURIComponent(filename)}`, {
      method: 'POST',
      headers,
      body: blob,
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    return data && data.ok && data.download_url ? data : null;
  } catch (_) {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function maybeShowTelegramAd() {
  if (
    state.isPro ||
    !state.adsgramBlockId ||
    !isTelegramMiniAppSession() ||
    Date.now() - lastTgAdShownMs < TG_AD_COOLDOWN_MS
  ) {
    return Promise.resolve(false);
  }

  // Call controller.show() SYNCHRONOUSLY inside the user's tap gesture whenever preloaded!
  const readyCtrl = getOrInitAdsgramController();
  if (readyCtrl && typeof readyCtrl.show === 'function') {
    try {
      const showPromise = Promise.resolve(readyCtrl.show());
      return showPromise
        .then(() => {
          lastTgAdShownMs = Date.now();
          return true;
        })
        .catch(() => {
          // Short guard on no-fill/skip instead of locking out for 90s
          lastTgAdShownMs = Date.now() - (TG_AD_COOLDOWN_MS - TG_AD_RETRY_GUARD_MS);
          return false;
        });
    } catch (_) {
      return Promise.resolve(false);
    }
  }

  return preloadTelegramAdsgram()
    .then((ctrl) => {
      if (ctrl && typeof ctrl.show === 'function') {
        return Promise.resolve(ctrl.show()).then(() => {
          lastTgAdShownMs = Date.now();
          return true;
        });
      }
      return false;
    })
    .catch(() => {
      lastTgAdShownMs = Date.now() - (TG_AD_COOLDOWN_MS - TG_AD_RETRY_GUARD_MS);
      return false;
    });
}

export async function triggerBlobDownload(blob, filename, explicitBtn = null) {
  if (!isTelegramMiniAppSession()) {
    performDirectBlobSave(blob, filename);
    return;
  }

  const targetBtn =
    explicitBtn ||
    (state.mainDownloadBlob === blob && typeof document !== 'undefined'
      ? document.getElementById('download-main-btn')
      : null);
  const prevLabel = targetBtn ? targetBtn.textContent : '';
  if (targetBtn) {
    targetBtn.disabled = true;
    targetBtn.textContent = '⏳ Preparing Download...';
  }

  // Start ad synchronously on tap first (if cooldown elapsed), then stage binary over uncontested network
  let staged = null;
  try {
    await maybeShowTelegramAd();
    staged = await stageTelegramDownload(blob, filename);
  } finally {
    if (targetBtn) {
      targetBtn.disabled = false;
      targetBtn.textContent = prevLabel;
    }
  }

  if (staged && staged.download_url) {
    const wa = global.Telegram && global.Telegram.WebApp;
    let nativeTriggered = false;
    if (wa && typeof wa.downloadFile === 'function') {
      try {
        if (typeof wa.isVersionAtLeast !== 'function' || wa.isVersionAtLeast('8.0')) {
          wa.downloadFile({
            url: staged.download_url,
            file_name: staged.filename || filename,
          });
          nativeTriggered = true;
        }
      } catch (_) {
        nativeTriggered = false;
      }
    }

    if (!nativeTriggered) {
      if (wa && typeof wa.openLink === 'function' && !staged.sent_to_chat) {
        try {
          wa.openLink(staged.download_url);
          nativeTriggered = true;
        } catch (_) {}
      }
      if (!nativeTriggered && !staged.sent_to_chat) {
        performHttpsAttachmentSave(staged.download_url, staged.filename || filename);
      }
    }

    if (targetBtn && staged.sent_to_chat) {
      targetBtn.textContent = nativeTriggered
        ? '✓ Downloading + Sent to Bot Chat!'
        : '✓ Sent to @AudioSliceLabBot Chat!';
      setTimeout(() => {
        if (targetBtn && targetBtn.isConnected) {
          targetBtn.textContent = prevLabel;
        }
      }, 4500);
    }
    return;
  }

  performDirectBlobSave(blob, filename);
}
