import { global, STORAGE_KEYS, state, $ } from './state.js';
import { activateLicense, verifyLicense, requestJSON } from './api.js';
import { renderAdSlots, renderBitrateCards, syncProPricingUI } from './shell.js';
import { drawWaveform } from './media.js';
import { showError, updateInspectorSummary } from './processing.js';
import { openProModal } from './dialogs.js';
import { renderIcon } from './icons.js';
import { fetchAiQuotaStatus, refreshAiQuotaBadgeDOM } from './ai-vocal-client.js';
import { ensureTelegramSdkLoaded, preloadTelegramAdsgram } from './downloads.js';

export function initTelegramMiniAppBridge() {
  try {
    const loc = global.location;
    if (!loc) return;
    const hasTgParam = Boolean(loc.search && new URLSearchParams(loc.search).get('tg') === '1');
    const hasTgHash = Boolean(loc.hash && loc.hash.includes('tgWebAppData'));
    const hasSavedFlag = typeof sessionStorage !== 'undefined' && sessionStorage.getItem('asl_tg_miniapp') === '1';

    if (!hasTgParam && !hasTgHash && !hasSavedFlag && !global.TelegramWebviewProxy) {
      return;
    }

    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem('asl_tg_miniapp', '1');
      if (hasTgHash) {
        sessionStorage.setItem('asl_tg_hash', loc.hash);
      }
    }

    ensureTelegramSdkLoaded();
  } catch (_) {}
}

export function initTheme() {
  const saved = localStorage.getItem(STORAGE_KEYS.theme);
  const prefersDark = global.matchMedia && global.matchMedia('(prefers-color-scheme: dark)').matches;
  applyTheme(saved || (prefersDark ? 'dark' : 'light'));

  $('theme-toggle-btn').addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    localStorage.setItem(STORAGE_KEYS.theme, next);
    drawWaveform();
  });
}

export function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  $('theme-toggle-btn').innerHTML = theme === 'dark' ? renderIcon('sun', 'ui-icon-sm') : renderIcon('moon', 'ui-icon-sm');
}

export async function initBackendState() {
  try {
    if (global.location && global.location.search) {
      if (new URLSearchParams(global.location.search).get('tg') === '1') {
        sessionStorage.setItem('asl_tg_miniapp', '1');
      }
    }
  } catch (_) {}

  const savedToken = localStorage.getItem(STORAGE_KEYS.proToken);
  const savedKey = localStorage.getItem(STORAGE_KEYS.licenseKey);
  if (savedToken || savedKey) {
    try {
      let verified = savedToken ? await verifyLicense(savedToken) : null;
      if (!verified && savedKey) {
        try {
          const reactivated = await activateLicense(savedKey);
          localStorage.setItem(STORAGE_KEYS.proToken, reactivated.token);
          verified = {
            valid: true,
            expires_at: reactivated.expires_at,
            token: reactivated.token,
            license_key: savedKey,
          };
        } catch (keyErr) {
          if (!keyErr.status || keyErr.status >= 500) throw keyErr;
        }
      }
      if (verified) {
        if (verified.token) localStorage.setItem(STORAGE_KEYS.proToken, verified.token);
        if (verified.license_key && !savedKey) localStorage.setItem(STORAGE_KEYS.licenseKey, verified.license_key);
        activateProUI(verified.expires_at);
      } else {
        deactivateProUI({ clearStorage: true });
      }
    } catch (error) {
      deactivateProUI({ clearStorage: false });
      showError(`Unable to verify Pro access: ${error.message}`);
    }
  }

  try {
    const data = await requestJSON('/api/stats/summary');
    if (
      !state.isPro &&
      data &&
      data.pro_session &&
      data.pro_session.valid === true &&
      typeof data.pro_session.token === 'string' &&
      Number(data.pro_session.expires_at) * 1000 > Date.now()
    ) {
      try {
        localStorage.setItem(STORAGE_KEYS.proToken, data.pro_session.token);
        if (data.pro_session.license_key) {
          localStorage.setItem(STORAGE_KEYS.licenseKey, data.pro_session.license_key);
        }
      } catch (_) {}
      activateProUI(data.pro_session.expires_at);
    }
    if (data && typeof data.adsgram_block_id === 'string' && data.adsgram_block_id.trim()) {
      state.adsgramBlockId = data.adsgram_block_id.trim();
      preloadTelegramAdsgram();
    }
    if (data && typeof data.country === 'string' && /^[A-Z]{2}$/.test(data.country)) {
      state.countryCode = data.country;
      try {
        sessionStorage.setItem('asl_geo_country', data.country);
      } catch (_) {}
      syncProPricingUI();
    }
    updateStatsBadge(data.total_conversions || 0);
  } catch (error) {
    console.warn('Usage statistics are unavailable:', error);
  } finally {
    if (!state.isPro) {
      renderAdSlots();
      preloadTelegramAdsgram();
    }
  }
}

export function updateStatsBadge(total) {
  if (total > 0) {
    $('stats-count-text').textContent = `${total.toLocaleString()} files processed privately today (UTC)`;
  }
}

export async function trackConversionStat(toolId) {
  try {
    const data = await requestJSON('/api/stats/track', { tool_id: toolId });
    updateStatsBadge(data.total_conversions || 0);
  } catch (error) {
    console.warn('Could not record conversion statistics:', error);
  }
}

let proExpiryTimer;

const MAX_TIMEOUT_MS = 2147483647; // Avoid 32-bit signed int overflow on >24.8-day passes

function scheduleExpiryCheck(expiresAt) {
  clearTimeout(proExpiryTimer);
  const remainingMs = Math.max(0, expiresAt * 1000 - Date.now());
  if (remainingMs <= 0) {
    deactivateProUI();
    return;
  }
  proExpiryTimer = setTimeout(() => {
    if (Date.now() >= expiresAt * 1000) deactivateProUI();
    else scheduleExpiryCheck(expiresAt);
  }, Math.min(MAX_TIMEOUT_MS, remainingMs));
}

export function activateProUI(expiresAt) {
  state.isPro = true;
  state.aiQuota = null;
  const proCfg = (state.config && state.config.monetization && state.config.monetization.pro) || {};
  const btn = $('pro-header-btn');
  btn.textContent = proCfg.activeLabel || '✓ Pro Active';
  btn.classList.add('pro-unlocked');
  const resUpsell = $('result-pro-upsell');
  if (resUpsell) resUpsell.classList.add('hidden');
  renderBitrateCards();
  renderAdSlots();
  refreshAiQuotaBadgeDOM();
  fetchAiQuotaStatus();
  scheduleExpiryCheck(expiresAt);
}

export function deactivateProUI(options = {}) {
  const clearStorage = options.clearStorage !== false;
  clearTimeout(proExpiryTimer);
  state.isPro = false;
  state.aiQuota = null;
  if (clearStorage) {
    localStorage.removeItem(STORAGE_KEYS.proToken);
    localStorage.removeItem(STORAGE_KEYS.licenseKey);
  }
  const bitrates = (state.config && state.config.audioDefaults && state.config.audioDefaults.bitrates) || [];
  const curMeta = bitrates.find((b) => Number(b.kbps) === Number(state.bitrate));
  if (curMeta && curMeta.proOnly) {
    state.bitrate = Number(state.config?.audioDefaults?.defaultBitrate) || 192;
    updateInspectorSummary();
  }
  $('pro-header-btn').classList.remove('pro-unlocked');
  syncProPricingUI();
  renderBitrateCards();
  $('inprogress-ad-slot').classList.remove('hidden');
  $('leaderboard-ad-slot').classList.remove('hidden');
  renderAdSlots();
  refreshAiQuotaBadgeDOM();
  fetchAiQuotaStatus();
}

export async function requireProAccess(reason) {
  const token = localStorage.getItem(STORAGE_KEYS.proToken);
  const savedKey = localStorage.getItem(STORAGE_KEYS.licenseKey);
  try {
    let verified = token ? await verifyLicense(token) : null;
    if (!verified && savedKey) {
      try {
        const reactivated = await activateLicense(savedKey);
        localStorage.setItem(STORAGE_KEYS.proToken, reactivated.token);
        verified = {
          valid: true,
          expires_at: reactivated.expires_at,
          token: reactivated.token,
          license_key: savedKey,
        };
      } catch (keyErr) {
        if (!keyErr.status || keyErr.status >= 500) throw keyErr;
      }
    }
    if (!verified) {
      deactivateProUI({ clearStorage: true });
      openProModal(reason || 'Activate a valid Pro license to use batch mode.');
      return false;
    }
    if (verified.token) localStorage.setItem(STORAGE_KEYS.proToken, verified.token);
    if (verified.license_key && !savedKey) localStorage.setItem(STORAGE_KEYS.licenseKey, verified.license_key);
    activateProUI(verified.expires_at);
    return true;
  } catch (error) {
    deactivateProUI({ clearStorage: false });
    openProModal(error.message);
    return false;
  }
}
