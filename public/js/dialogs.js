import { STORAGE_KEYS, state, $ } from './state.js';
import { activateLicense, requestJSON } from './api.js';
import { activateProUI, deactivateProUI } from './backend.js';
import { escapeHTML } from './processing.js';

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

export function openLegal(pageId) {
  const pages = (state.config && state.config.legalPages) || [];
  const page = pages.find((p) => p.id === pageId);
  if (!page) return;

  const modal = $('legal-modal');
  const title = $('legal-modal-title');
  const body = $('legal-modal-body');
  modal.classList.remove('hidden');
  title.textContent = page.title;

  if (page.isContactForm) {
    body.innerHTML = `
      <form id="contact-form" class="stack-sm">
        <input id="c-name" type="text" class="input-field" placeholder="Your Name" maxlength="120" required />
        <input id="c-email" type="email" class="input-field" placeholder="Your Email Address" maxlength="160" required />
        <textarea id="c-msg" class="input-field" rows="4" placeholder="Feature request, feedback, or inquiry..." maxlength="4000" required></textarea>
        <button id="c-submit-btn" type="submit" class="btn btn-primary">Send Message</button>
        <div id="c-status" class="text-xs"></div>
      </form>
    `;
    $('contact-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const st = $('c-status');
      const submitBtn = $('c-submit-btn');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Sending...';
      st.className = 'text-xs text-muted';
      st.textContent = 'Sending your message...';
      try {
        const data = await requestJSON('/api/contact', {
          name: $('c-name').value.trim(),
          email: $('c-email').value.trim(),
          message: $('c-msg').value.trim(),
        });
        st.className = 'text-xs text-success font-semibold';
        st.textContent = data.message;
        $('contact-form').reset();
      } catch (error) {
        st.className = 'text-xs text-danger';
        st.textContent = `Message not sent: ${error.message}`;
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Send Message';
      }
    });
  } else {
    body.innerHTML = (page.paragraphs || []).map((p) => `<p>${escapeHTML(p)}</p>`).join('');
  }
}
