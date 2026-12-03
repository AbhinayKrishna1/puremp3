/**
 * Audio Slice Lab — Cloudflare Worker Edge API & Razorpay Instant-Unlock Engine
 * Runs ONLY on /api/* routes (static files stay on free Cloudflare Static Assets CDN).
 *
 * Required Encrypted Secrets in Cloudflare Dashboard (Workers -> puremp3 -> Settings -> Variables and secrets):
 *   - RAZORPAY_KEY_ID      (e.g. rzp_test_... or rzp_live_...)
 *   - RAZORPAY_KEY_SECRET  (Secret key from Razorpay Dashboard -> API Keys)
 * Optional:
 *   - APP_HMAC_SECRET      (Custom 32+ char secret; auto-derived from RAZORPAY_KEY_SECRET if omitted)
 */

const PLANS = {
  india: { amountPaise: 9900, currency: 'INR', label: '30-Day Pro Pass (India)', days: 30 },
  global: { amountPaise: 42500, currency: 'INR', label: '30-Day Pro Pass (Global)', days: 30 },
};

const TOKEN_TTL_SEC = 30 * 86400;
let edgeConversionsToday = 0;
let edgeDayKey = '';

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function toBase64Url(str) {
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64url) {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return atob(padded + '='.repeat(padLen));
}

async function hmacSha256Hex(secret, message) {
  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, enc.encode(message));
  return bytesToHex(new Uint8Array(sig));
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function getSigningSecret(env) {
  if (env.APP_HMAC_SECRET && env.APP_HMAC_SECRET.length >= 32) {
    return env.APP_HMAC_SECRET;
  }
  if (env.RAZORPAY_KEY_SECRET) {
    return await hmacSha256Hex(env.RAZORPAY_KEY_SECRET, 'audioslicelab-pro-license-signing-v1');
  }
  return null;
}

function utf8ToUpperHex(str) {
  return Array.from(new TextEncoder().encode(str), (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

function upperHexToUtf8(hex) {
  if (!/^[0-9A-F]+$/.test(hex) || hex.length % 2 !== 0) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Issues a stateless, case-insensitive cryptographically signed 30-day portable License Key (ASL1-...)
 * so buyers can unlock Pro across laptop & phone without needing an external database.
 */
async function issueSignedLicenseKey(planLabel, expiresAtSec, signingSecret) {
  const payloadHex = utf8ToUpperHex(JSON.stringify({ p: planLabel, e: expiresAtSec }));
  const sigHex = (await hmacSha256Hex(signingSecret, `LICENSE:${payloadHex}`)).slice(0, 32).toUpperCase();
  return `ASL1-${payloadHex}.${sigHex}`;
}

async function verifySignedLicenseKey(rawKey, signingSecret) {
  const trimmed = String(rawKey || '').trim().toUpperCase();
  if (!trimmed.startsWith('ASL1-') || !trimmed.includes('.')) return null;
  const body = trimmed.slice(5);
  const dotIdx = body.lastIndexOf('.');
  if (dotIdx <= 0) return null;

  const payloadHex = body.slice(0, dotIdx);
  const providedSig = body.slice(dotIdx + 1);
  const expectedSig = (await hmacSha256Hex(signingSecret, `LICENSE:${payloadHex}`)).slice(0, 32).toUpperCase();

  if (!timingSafeEqualStr(providedSig, expectedSig)) return null;

  try {
    const jsonStr = upperHexToUtf8(payloadHex);
    if (!jsonStr) return null;
    const parsed = JSON.parse(jsonStr);
    const now = Math.floor(Date.now() / 1000);
    if (!parsed || typeof parsed.p !== 'string' || !Number.isFinite(parsed.e) || parsed.e <= now) {
      return null;
    }
    return { plan: parsed.p, licenseExpiresAt: parsed.e };
  } catch (_) {
    return null;
  }
}

async function issueSessionToken(planLabel, licenseExpiresAt, signingSecret) {
  const now = Math.floor(Date.now() / 1000);
  const tokenExp = Math.min(licenseExpiresAt, now + TOKEN_TTL_SEC);
  const payloadB64 = toBase64Url(JSON.stringify({ p: planLabel, e: tokenExp, le: licenseExpiresAt }));
  const sig = await hmacSha256Hex(signingSecret, `SESSION:${payloadB64}`);
  return {
    token: `${payloadB64}.${sig}`,
    expires_at: tokenExp,
  };
}

async function verifySessionToken(token, signingSecret) {
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  const expected = await hmacSha256Hex(signingSecret, `SESSION:${payloadB64}`);
  if (!timingSafeEqualStr(sig, expected)) return null;

  try {
    const parsed = JSON.parse(fromBase64Url(payloadB64));
    const now = Math.floor(Date.now() / 1000);
    if (!parsed || !Number.isFinite(parsed.e) || parsed.e <= now) return null;
    return { plan: parsed.p || 'Pro Pass', expires_at: parsed.e };
  } catch (_) {
    return null;
  }
}

async function readJson(request) {
  try {
    const data = await request.json();
    return data && typeof data === 'object' ? data : null;
  } catch (_) {
    return null;
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (!path.startsWith('/api/')) {
      return env.ASSETS.fetch(request);
    }

    const todayUtc = new Date().toISOString().slice(0, 10);
    if (edgeDayKey !== todayUtc) {
      edgeDayKey = todayUtc;
      edgeConversionsToday = 0;
    }

    if (request.method === 'GET') {
      if (path === '/api/health') {
        return jsonResponse(200, {
          status: 'ok',
          razorpay_configured: Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET),
        });
      }
      if (path === '/api/stats/summary') {
        return jsonResponse(200, { total_conversions: edgeConversionsToday, by_tool: {} });
      }
      return jsonResponse(404, { error: 'API endpoint not found' });
    }

    if (request.method !== 'POST') {
      return jsonResponse(405, { error: 'Method not allowed' });
    }

    const origin = request.headers.get('Origin');
    if (origin && origin !== url.origin) {
      return jsonResponse(403, { ok: false, error: 'Cross-origin requests are not allowed' });
    }

    const body = await readJson(request);
    if (!body) {
      return jsonResponse(400, { ok: false, error: 'Valid JSON request body required' });
    }

    if (path === '/api/stats/track') {
      edgeConversionsToday += 1;
      return jsonResponse(200, { ok: true, total_conversions: edgeConversionsToday });
    }

    if (path === '/api/contact') {
      const name = String(body.name || '').trim();
      const email = String(body.email || '').trim();
      const message = String(body.message || '').trim();
      if (!name || !email.includes('@') || !message) {
        return jsonResponse(400, { ok: false, error: 'Please provide a valid name, email, and message.' });
      }
      return jsonResponse(200, { ok: true, message: 'Thank you! Your message has been received.' });
    }

    // 1. Create Razorpay Order
    if (path === '/api/razorpay/create-order') {
      if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
        return jsonResponse(503, {
          ok: false,
          error: 'Razorpay keys are not configured yet in Cloudflare Settings -> Variables and secrets.',
        });
      }
      const planId = body.plan_id === 'global' ? 'global' : 'india';
      const plan = PLANS[planId];

      const authHeader = 'Basic ' + btoa(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`);
      const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: plan.amountPaise,
          currency: plan.currency,
          receipt: `asl_${Date.now()}`,
          notes: { plan_id: planId, product: 'Audio Slice Lab Pro Pass' },
        }),
      });

      const orderData = await rzpRes.json();
      if (!rzpRes.ok || !orderData.id) {
        return jsonResponse(502, {
          ok: false,
          error: (orderData.error && orderData.error.description) || 'Unable to initialize Razorpay checkout order.',
        });
      }

      return jsonResponse(200, {
        ok: true,
        key_id: env.RAZORPAY_KEY_ID,
        order_id: orderData.id,
        amount: orderData.amount,
        currency: orderData.currency,
        plan_label: plan.label,
      });
    }

    // 2. Verify Razorpay Payment Signature & Auto-Issue 30-Day Pro Pass
    if (path === '/api/razorpay/verify-payment') {
      if (!env.RAZORPAY_KEY_SECRET) {
        return jsonResponse(503, { ok: false, error: 'Payment verification secret is not configured.' });
      }
      const orderId = String(body.razorpay_order_id || '').trim();
      const paymentId = String(body.razorpay_payment_id || '').trim();
      const signature = String(body.razorpay_signature || '').trim().toLowerCase();
      const planId = body.plan_id === 'global' ? 'global' : 'india';
      const plan = PLANS[planId];

      if (!orderId || !paymentId || !signature) {
        return jsonResponse(400, { ok: false, error: 'Missing Razorpay payment verification parameters.' });
      }

      const expectedSig = await hmacSha256Hex(env.RAZORPAY_KEY_SECRET, `${orderId}|${paymentId}`);
      if (!timingSafeEqualStr(signature, expectedSig.toLowerCase())) {
        return jsonResponse(400, { ok: false, error: 'Payment signature verification failed.' });
      }

      const signingSecret = await getSigningSecret(env);
      const now = Math.floor(Date.now() / 1000);
      const licenseExpiresAt = now + plan.days * 86400;
      const licenseKey = await issueSignedLicenseKey(plan.label, licenseExpiresAt, signingSecret);
      const session = await issueSessionToken(plan.label, licenseExpiresAt, signingSecret);

      return jsonResponse(200, {
        ok: true,
        plan: plan.label,
        license_key: licenseKey,
        license_expires_at: licenseExpiresAt,
        token: session.token,
        expires_at: session.expires_at,
      });
    }

    // 3. Activate Portable Pro Key (ASL1-...)
    if (path === '/api/pro/activate') {
      const signingSecret = await getSigningSecret(env);
      if (!signingSecret) {
        return jsonResponse(503, { ok: false, error: 'License verification secret is not configured on Cloudflare yet.' });
      }
      const rawKey = String(body.license_key || '').trim();
      const verifiedKey = await verifySignedLicenseKey(rawKey, signingSecret);
      if (!verifiedKey) {
        return jsonResponse(400, { ok: false, error: 'Invalid or expired Pro license key.' });
      }
      const session = await issueSessionToken(verifiedKey.plan, verifiedKey.licenseExpiresAt, signingSecret);
      return jsonResponse(200, {
        ok: true,
        plan: verifiedKey.plan,
        expires_at: session.expires_at,
        token: session.token,
      });
    }

    // 4. Verify Active Session Token
    if (path === '/api/pro/verify') {
      const signingSecret = await getSigningSecret(env);
      if (!signingSecret) {
        return jsonResponse(200, { valid: false });
      }
      const verified = await verifySessionToken(body.token, signingSecret);
      return jsonResponse(200, { valid: Boolean(verified), ...(verified || {}) });
    }

    return jsonResponse(404, { error: 'API endpoint not found' });
  },
};
