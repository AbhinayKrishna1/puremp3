import { STORAGE_KEYS, state, $ } from './state.js';
import { activateLicense, requestJSON } from './api.js';
import { activateProUI, deactivateProUI } from './backend.js';

export function openProModal(customHint) {
  $('pro-modal').classList.remove('hidden');
  const msg = $('pro-feedback-msg');
  const pending = $('pro-payment-retry-btn');
  const pendingHint = pending && !pending.classList.contains('hidden')
    ? 'Payment verification is pending. Retry verification instead of paying again.' : '';
  msg.className = customHint || pendingHint ? 'text-xs text-accent' : 'text-xs';
  msg.textContent = customHint || pendingHint;
}

export async function handleProActivation() {
  const key = $('pro-key-input').value.trim().toUpperCase();
  const msg = $('pro-feedback-msg');
  if (!key) return;

  try {
    const data = await activateLicense(key);
    localStorage.setItem(STORAGE_KEYS.proToken, data.token);
    activateProUI(data.expires_at);
    msg.className = 'text-xs text-success';
    msg.textContent = `✓ Activated: ${data.plan}!`;
    setTimeout(() => $('pro-modal').classList.add('hidden'), 900);
  } catch (error) {
    deactivateProUI();
    msg.className = 'text-xs text-danger';
    msg.textContent = `Unable to activate Pro: ${error.message}`;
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
        <input id="c-name" type="text" class="input-field" placeholder="Your Name" required />
        <input id="c-email" type="email" class="input-field" placeholder="Your Email Address" required />
        <textarea id="c-msg" class="input-field" rows="4" placeholder="Feature request, feedback, or inquiry..." required></textarea>
        <button type="submit" class="btn btn-primary">Send Message</button>
        <div id="c-status" class="text-xs"></div>
      </form>
    `;
    $('contact-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const st = $('c-status');
      try {
        const data = await requestJSON('/api/contact', {
          name: $('c-name').value,
          email: $('c-email').value,
          message: $('c-msg').value,
        });
        st.className = 'text-xs text-success';
        st.textContent = data.message;
      } catch (error) {
        st.className = 'text-xs text-danger';
        st.textContent = `Message not sent: ${error.message}`;
      }
    });
  } else {
    body.innerHTML = (page.paragraphs || []).map((p) => `<p>${p}</p>`).join('');
  }
}
