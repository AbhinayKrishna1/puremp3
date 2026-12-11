import { STORAGE_KEYS, state, $ } from './state.js';
import { activateLicense } from './api.js';
import { activateProUI, deactivateProUI } from './backend.js';
import { openLegalPage } from './navigation.js';

export function syncCopyKeyButton() {
  const copyBtn = $('pro-copy-key-btn');
  const inputEl = $('pro-key-input');
  if (!copyBtn || !inputEl) return;
  const val = inputEl.value.trim();
  const hasSavedOrValid = Boolean(val && (state.isPro || /^(ASL1|PM3)-/i.test(val)));
  copyBtn.classList.toggle('hidden', !hasSavedOrValid);
}

export function openProModal(customHint) {
  $('pro-modal').classList.remove('hidden');
  const inputEl = $('pro-key-input');
  if (inputEl && !inputEl.value.trim()) {
    try {
      const savedKey = localStorage.getItem(STORAGE_KEYS.licenseKey);
      if (savedKey && state.isPro) inputEl.value = savedKey;
    } catch (_) {}
  }
  syncCopyKeyButton();
  const msg = $('pro-feedback-msg');
  const pending = $('pro-payment-retry-btn');
  const pendingHint = pending && !pending.classList.contains('hidden')
    ? 'Payment verification is pending. Retry verification instead of paying again.' : '';
  msg.className = customHint || pendingHint ? 'text-xs text-accent' : 'text-xs';
  msg.textContent = customHint || pendingHint;
}

export async function handleProActivation() {
  const inputEl = $('pro-key-input');
  const btn = $('pro-activate-btn');
  const key = inputEl.value.trim().toUpperCase();
  const msg = $('pro-feedback-msg');
  if (!key) return;

  btn.disabled = true;
  try {
    const data = await activateLicense(key);
    localStorage.setItem(STORAGE_KEYS.proToken, data.token);
    localStorage.setItem(STORAGE_KEYS.licenseKey, key);
    activateProUI(data.expires_at);
    syncCopyKeyButton();
    msg.className = 'text-xs text-success';
    msg.textContent = `✓ Activated: ${data.plan}!`;
    setTimeout(() => $('pro-modal').classList.add('hidden'), 900);
  } catch (error) {
    deactivateProUI();
    msg.className = 'text-xs text-danger';
    msg.textContent = `Unable to activate Pro: ${error.message}`;
  } finally {
    btn.disabled = false;
  }
}

export function openLegal(pageId, pushUrl = true) {
  openLegalPage(pageId, pushUrl);
}
