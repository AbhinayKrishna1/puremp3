/**
 * On-demand Razorpay Checkout loader & instant cryptographic Pro unlock handler.
 */

import { global, STORAGE_KEYS, state, $ } from './state.js';
import { requestJSON } from './api.js';
import { activateProUI } from './backend.js';
import { syncCopyKeyButton } from './dialogs.js';

let sdkPromise = null;
const PENDING_PAYMENT_KEY = 'razorpay-pending-payment';

function showPendingPayment() {
  const pending = sessionStorage.getItem(PENDING_PAYMENT_KEY);
  const payBtn = $('pro-razorpay-btn');
  let retryBtn = $('pro-payment-retry-btn');
  if (!retryBtn && payBtn) {
    retryBtn = document.createElement('button');
    retryBtn.id = 'pro-payment-retry-btn';
    retryBtn.type = 'button';
    retryBtn.className = 'btn w-full';
    retryBtn.textContent = 'Retry payment verification';
    retryBtn.addEventListener('click', verifyPendingPayment);
    payBtn.insertAdjacentElement('afterend', retryBtn);
  }
  if (retryBtn) retryBtn.classList.toggle('hidden', !pending);
  if (payBtn) payBtn.disabled = Boolean(pending);
  if (pending) {
    const msg = $('pro-feedback-msg');
    msg.className = 'text-xs text-danger';
    msg.textContent = 'Payment verification is pending. Retry verification instead of paying again.';
  }
}

export function restoreRazorpayPayment() {
  showPendingPayment();
}

async function verifyPendingPayment() {
  const msg = $('pro-feedback-msg');
  const retryBtn = $('pro-payment-retry-btn');
  const pending = sessionStorage.getItem(PENDING_PAYMENT_KEY);
  if (!pending) return;
  retryBtn.disabled = true;
  msg.className = 'text-xs text-accent';
  msg.textContent = 'Verifying payment...';
  try {
    const verified = await requestJSON('/api/razorpay/verify-payment', JSON.parse(pending));
    if (verified.ok !== true || typeof verified.token !== 'string'
        || typeof verified.license_key !== 'string' || !Number.isFinite(verified.expires_at)) {
      throw new Error('The server returned an invalid payment response.');
    }
    localStorage.setItem(STORAGE_KEYS.proToken, verified.token);
    localStorage.setItem(STORAGE_KEYS.licenseKey, verified.license_key);
    activateProUI(verified.expires_at);
    $('pro-key-input').value = verified.license_key;
    syncCopyKeyButton();
    sessionStorage.removeItem(PENDING_PAYMENT_KEY);
    showPendingPayment();
    msg.className = 'text-xs text-success font-semibold';
    msg.textContent = '✓ Payment successful! Pro is unlocked. Save your Pro Key above to use on other devices.';
  } catch (error) {
    msg.className = 'text-xs text-danger';
    msg.textContent = `Verification failed: ${error.message}. Retry verification; do not pay again.`;
  } finally {
    retryBtn.disabled = false;
  }
}

function loadRazorpaySdk() {
  if (global.Razorpay) return Promise.resolve(global.Razorpay);
  if (sdkPromise) return sdkPromise;

  sdkPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => {
      if (global.Razorpay) resolve(global.Razorpay);
      else {
        sdkPromise = null;
        reject(new Error('Razorpay Checkout SDK did not initialize.'));
      }
    };
    script.onerror = () => {
      sdkPromise = null;
      reject(new Error('Could not load Razorpay Checkout SDK. Check your internet connection.'));
    };
    document.head.appendChild(script);
  });

  return sdkPromise;
}

export async function startRazorpayCheckout(plan) {
  const msg = $('pro-feedback-msg');
  const payBtn = $('pro-razorpay-btn');

  if (plan && plan.checkoutUrl) {
    global.open(plan.checkoutUrl, '_blank', 'noopener');
    return;
  }

  try {
    if (payBtn) payBtn.disabled = true;
    msg.className = 'text-xs text-muted';
    msg.textContent = 'Initializing secure Razorpay checkout...';

    const [RazorpayCtor, order] = await Promise.all([
      loadRazorpaySdk(),
      requestJSON('/api/razorpay/create-order', { plan_id: (plan && plan.id) || 'india' }),
    ]);

    const brandName = (state.config && state.config.brand && state.config.brand.name) || 'Audio Slice Lab';

    let paymentFailed = false;
    const rzp = new RazorpayCtor({
      key: order.key_id,
      amount: order.amount,
      currency: order.currency,
      name: brandName,
      description: order.plan_label || '30-Day Pro Pass',
      order_id: order.order_id,
      theme: { color: '#0284c7' },
      modal: {
        ondismiss: () => {
          if (!sessionStorage.getItem(PENDING_PAYMENT_KEY) && !paymentFailed) {
            if (payBtn) payBtn.disabled = false;
            msg.className = 'text-xs text-muted';
            msg.textContent = 'Checkout closed. If you were charged, contact support before retrying.';
          }
        },
      },
      handler: async (paymentResp) => {
        sessionStorage.setItem(PENDING_PAYMENT_KEY, JSON.stringify({
          razorpay_order_id: paymentResp.razorpay_order_id,
          razorpay_payment_id: paymentResp.razorpay_payment_id,
          razorpay_signature: paymentResp.razorpay_signature,
        }));
        showPendingPayment();
        await verifyPendingPayment();
      },
    });

    rzp.on('payment.failed', (failResp) => {
      paymentFailed = true;
      if (payBtn) payBtn.disabled = false;
      const desc = failResp && failResp.error && failResp.error.description;
      msg.className = 'text-xs text-danger';
      msg.textContent = desc ? `Payment not completed: ${desc}` : 'Payment could not be completed.';
    });

    msg.textContent = '';
    rzp.open();
  } catch (err) {
    if (payBtn) payBtn.disabled = false;
    msg.className = 'text-xs text-danger';
    msg.textContent = err.message || 'Unable to start Razorpay checkout.';
  }
}
