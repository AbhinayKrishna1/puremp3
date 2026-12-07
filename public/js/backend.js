import { global, STORAGE_KEYS, state, $ } from './state.js';
import { verifyLicense, requestJSON } from './api.js';
import { renderAdSlots, syncProPricingUI } from './shell.js';
import { drawWaveform } from './media.js';
import { showError } from './processing.js';
import { openProModal } from './dialogs.js';
import { renderIcon } from './icons.js';
import { fetchAiQuotaStatus, refreshAiQuotaBadgeDOM } from './ai-vocal-client.js';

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
  const savedToken = localStorage.getItem(STORAGE_KEYS.proToken);
  if (savedToken) {
    try {
      const verified = await verifyLicense(savedToken);
      if (verified) activateProUI(verified.expires_at);
      else deactivateProUI();
    } catch (error) {
      deactivateProUI();
      showError(`Unable to verify Pro access: ${error.message}`);
    }
  } else {
    renderAdSlots();
  }

  try {
    const data = await requestJSON('/api/stats/summary');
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
  renderAdSlots();
  refreshAiQuotaBadgeDOM();
  fetchAiQuotaStatus();
  scheduleExpiryCheck(expiresAt);
}

export function deactivateProUI() {
  clearTimeout(proExpiryTimer);
  state.isPro = false;
  state.aiQuota = null;
  localStorage.removeItem(STORAGE_KEYS.proToken);
  localStorage.removeItem(STORAGE_KEYS.licenseKey);
  $('pro-header-btn').classList.remove('pro-unlocked');
  syncProPricingUI();
  $('inprogress-ad-slot').classList.remove('hidden');
  $('leaderboard-ad-slot').classList.remove('hidden');
  renderAdSlots();
  refreshAiQuotaBadgeDOM();
  fetchAiQuotaStatus();
}

export async function requireProAccess(reason) {
  const token = localStorage.getItem(STORAGE_KEYS.proToken);
  try {
    const verified = token ? await verifyLicense(token) : null;
    if (!verified) throw new Error(reason || 'Activate a valid Pro license to use batch mode.');
    activateProUI(verified.expires_at);
    return true;
  } catch (error) {
    deactivateProUI();
    openProModal(error.message);
    return false;
  }
}
