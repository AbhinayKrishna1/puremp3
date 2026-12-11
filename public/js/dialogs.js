import { STORAGE_KEYS, state, $ } from './state.js';
import { activateLicense, recoverProPass } from './api.js';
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

function finalizeUnlockedPass(data, explicitKey = '') {
  localStorage.setItem(STORAGE_KEYS.proToken, data.token);
  const resolvedKey = data.license_key || explicitKey;
  if (resolvedKey) {
    localStorage.setItem(STORAGE_KEYS.licenseKey, resolvedKey);
    const inputEl = $('pro-key-input');
    if (inputEl) inputEl.value = resolvedKey;
  }
  activateProUI(data.expires_at);
  syncCopyKeyButton();
  const recoverPanel = $('pro-recover-panel');
  if (recoverPanel) recoverPanel.classList.add('hidden');
}

export async function handleProActivation() {
  const inputEl = $('pro-key-input');
  const btn = $('pro-activate-btn');
  const raw = inputEl.value.trim();
  const msg = $('pro-feedback-msg');
  if (!raw) return;

  btn.disabled = true;
  try {
    if (/^(pay|order)_[A-Za-z0-9]{8,32}$/.test(raw)) {
      const data = await recoverProPass({ payment_id: raw });
      finalizeUnlockedPass(data);
      const daysLeft = Math.max(1, Math.ceil((data.expires_at * 1000 - Date.now()) / 86400000));
      msg.className = 'text-xs text-success font-semibold';
      msg.textContent = `✓ Pass restored (${daysLeft} days remaining)! Your Pro Key is saved above.`;
      return;
    }
    const key = raw.toUpperCase();
    const data = await activateLicense(key);
    finalizeUnlockedPass(data, key);
    msg.className = 'text-xs text-success';
    msg.textContent = `✓ Activated: ${data.plan}!`;
    setTimeout(() => $('pro-modal').classList.add('hidden'), 900);
  } catch (error) {
    deactivateProUI({ clearStorage: true });
    msg.className = 'text-xs text-danger';
    msg.textContent = `Unable to activate Pro: ${error.message}`;
  } finally {
    btn.disabled = false;
  }
}

export async function handleProPassRecovery() {
  const phoneEl = $('pro-recover-phone');
  const proofEl = $('pro-recover-proof');
  const btn = $('pro-recover-submit-btn');
  const msg = $('pro-feedback-msg');
  if (!btn || !msg) return;

  const phone = (phoneEl && phoneEl.value.trim()) || '';
  const proof = (proofEl && proofEl.value.trim()) || '';

  if (!proof && !phone) {
    msg.className = 'text-xs text-danger';
    msg.textContent = 'Enter your 10-digit mobile number plus your 12-digit UPI Ref/UTR, checkout email, or pay_... ID.';
    return;
  }

  btn.disabled = true;
  msg.className = 'text-xs text-accent';
  msg.textContent = 'Checking your recent Razorpay payment...';

  try {
    const payload = /^(pay|order)_[A-Za-z0-9]{8,32}$/.test(proof)
      ? { payment_id: proof }
      : { phone, proof };
    const data = await recoverProPass(payload);
    finalizeUnlockedPass(data);
    const daysLeft = Math.max(1, Math.ceil((data.expires_at * 1000 - Date.now()) / 86400000));
    msg.className = 'text-xs text-success font-semibold';
    msg.textContent = `✓ Pro Pass restored! Active for ${daysLeft} more day${daysLeft === 1 ? '' : 's'}. Tap Copy Key above to back it up.`;
  } catch (error) {
    msg.className = 'text-xs text-danger';
    msg.textContent = error.message || 'Could not find a matching pass.';
  } finally {
    btn.disabled = false;
  }
}

export function openLegal(pageId, pushUrl = true) {
  openLegalPage(pageId, pushUrl);
}
