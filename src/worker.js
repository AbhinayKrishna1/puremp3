/**
 * Audio Slice Lab — Cloudflare Worker Edge API & Razorpay Instant-Unlock Engine
 * Runs ONLY on /api/* routes (static files stay on free Cloudflare Static Assets CDN).
 * Reads plan amounts & pass duration dynamically from /config/app-config.json (zero hardcoding).
 *
 * Required Encrypted Secrets in Cloudflare Dashboard (Workers -> puremp3 -> Settings -> Variables and secrets):
 *   - RAZORPAY_KEY_ID      (e.g. rzp_test_... or rzp_live_...)
 *   - RAZORPAY_KEY_SECRET  (Secret key from Razorpay Dashboard -> API Keys)
 * Optional:
 *   - APP_HMAC_SECRET      (Custom 32+ char secret; auto-derived from RAZORPAY_KEY_SECRET if omitted)
 */

let edgeConversionsToday = 0;
let edgeDayKey = '';
const aiDailyUsageSec = new Map();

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

function cleanSecret(val) {
  return String(val || '')
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .trim();
}

async function getSigningSecret(env) {
  const custom = cleanSecret(env.APP_HMAC_SECRET);
  if (custom.length >= 32) {
    return custom;
  }
  const rzpSecret = cleanSecret(env.RAZORPAY_KEY_SECRET);
  if (rzpSecret) {
    return await hmacSha256Hex(rzpSecret, 'audioslicelab-pro-license-signing-v1');
  }
  return null;
}

async function loadDynamicProConfig(request, env) {
  if (env.ASSETS && typeof env.ASSETS.fetch === 'function') {
    const cfgUrl = new URL('/config/app-config.json', request.url);
    const res = await env.ASSETS.fetch(new Request(cfgUrl.toString()));
    if (res.ok) {
      const cfg = await res.json();
      return (cfg && cfg.monetization && cfg.monetization.pro) || {};
    }
  }
  return {};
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
  const payloadB64 = toBase64Url(JSON.stringify({ p: planLabel, e: licenseExpiresAt }));
  const sig = await hmacSha256Hex(signingSecret, `SESSION:${payloadB64}`);
  return {
    token: `${payloadB64}.${sig}`,
    expires_at: licenseExpiresAt,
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
      aiDailyUsageSec.clear();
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

    // 1. Create Razorpay Order (Amounts & Pass Days Read Dynamically from app-config.json)
    if (path === '/api/razorpay/create-order') {
      const keyId = cleanSecret(env.RAZORPAY_KEY_ID);
      const keySecret = cleanSecret(env.RAZORPAY_KEY_SECRET);
      if (!keyId || !keySecret) {
        return jsonResponse(503, {
          ok: false,
          error: 'Razorpay keys are not configured yet in Cloudflare Settings -> Variables and secrets.',
        });
      }
      const proCfg = await loadDynamicProConfig(request, env);
      const plans = proCfg.plans || [];
      const planId = String(body.plan_id || '').trim();
      const plan = plans.find((p) => p.id === planId);
      if (!plan) {
        return jsonResponse(400, { ok: false, error: 'Unknown payment plan.' });
      }
      const days = Number(proCfg.passDays);
      const amount = Number(plan.amountPaise);

      if (!Number.isInteger(amount) || amount < 100 || !Number.isInteger(days) || days < 1) {
        return jsonResponse(500, { ok: false, error: 'Payment plan amount must be at least 100 paise.' });
      }

      const label = `${days}-Day Pro Pass (${plan.id})`;
      const authHeader = 'Basic ' + btoa(`${keyId}:${keySecret}`);

      let rzpRes;
      let orderData;
      try {
        rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
          method: 'POST',
          headers: {
            Authorization: authHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            amount,
            currency: 'INR',
            receipt: `asl_${Date.now()}`,
            notes: { plan_id: plan.id, days: String(days) },
          }),
        });
        orderData = await rzpRes.json();
      } catch (_) {
        return jsonResponse(500, { ok: false, error: 'Razorpay order creation failed.' });
      }

      if (rzpRes.status === 401 || rzpRes.status === 403) {
        return jsonResponse(401, {
          ok: false,
          error: (orderData && orderData.error && orderData.error.description) || 'Razorpay authentication failed.',
        });
      }

      if (!rzpRes.ok || !orderData || !orderData.id) {
        return jsonResponse(500, {
          ok: false,
          error: (orderData && orderData.error && orderData.error.description) || 'Unable to initialize Razorpay checkout order.',
        });
      }

      return jsonResponse(200, {
        ok: true,
        key_id: keyId,
        order_id: orderData.id,
        amount: orderData.amount,
        currency: orderData.currency,
        plan_label: label,
      });
    }

    // 2. Verify Razorpay Signature + Captured Status & Auto-Issue Pro Pass
    if (path === '/api/razorpay/verify-payment') {
      const keyId = cleanSecret(env.RAZORPAY_KEY_ID);
      const keySecret = cleanSecret(env.RAZORPAY_KEY_SECRET);
      if (!keyId || !keySecret) {
        return jsonResponse(503, { ok: false, error: 'Payment verification keys are not configured.' });
      }
      const orderId = String(body.razorpay_order_id || '').trim();
      const paymentId = String(body.razorpay_payment_id || '').trim();
      const signature = String(body.razorpay_signature || '').trim().toLowerCase();

      if (!/^order_[A-Za-z0-9]+$/.test(orderId) || !/^pay_[A-Za-z0-9]+$/.test(paymentId) || !/^[a-f0-9]{64}$/.test(signature)) {
        return jsonResponse(400, { ok: false, error: 'Invalid payment verification parameters.' });
      }

      const expectedSig = await hmacSha256Hex(keySecret, `${orderId}|${paymentId}`);
      if (!timingSafeEqualStr(signature, expectedSig.toLowerCase())) {
        return jsonResponse(400, { ok: false, error: 'Payment signature verification failed.' });
      }

      // Fetch authoritative payment state directly from Razorpay API (prevents plan spoofing or uncaptured orders)
      const authHeader = 'Basic ' + btoa(`${keyId}:${keySecret}`);
      let payRes;
      let payment;
      try {
        payRes = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, {
          headers: { Authorization: authHeader },
        });
        payment = await payRes.json();
      } catch (_) {
        return jsonResponse(500, { ok: false, error: 'Unable to verify payment capture status.' });
      }

      if (payRes.status === 401 || payRes.status === 403) {
        return jsonResponse(401, { ok: false, error: 'Razorpay authentication failed.' });
      }
      if (payRes.status >= 500) {
        return jsonResponse(500, { ok: false, error: 'Razorpay payment lookup failed.' });
      }
      if (!payRes.ok || !payment || payment.id !== paymentId || payment.order_id !== orderId || payment.status !== 'captured') {
        return jsonResponse(400, { ok: false, error: 'Payment has not been captured or does not match order.' });
      }

      const proCfg = await loadDynamicProConfig(request, env);
      const matchedPlan = (proCfg.plans || []).find((p) => Number(p.amountPaise) === Number(payment.amount));
      if (!matchedPlan || payment.currency !== 'INR') {
        return jsonResponse(400, { ok: false, error: 'Captured payment amount does not match an active Pro plan.' });
      }

      const days = Number(proCfg.passDays) || 30;
      const planLabel = `${days}-Day Pro Pass (${matchedPlan.id})`;
      const signingSecret = await getSigningSecret(env);
      const now = Math.floor(Date.now() / 1000);
      const licenseExpiresAt = now + days * 86400;
      const licenseKey = await issueSignedLicenseKey(planLabel, licenseExpiresAt, signingSecret);
      const session = await issueSessionToken(planLabel, licenseExpiresAt, signingSecret);

      return jsonResponse(200, {
        ok: true,
        plan: planLabel,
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

    // 5. Daily AI Separation Minute Quota (10 mins/day Free, 50 mins/day Pro)
    if (path === '/api/ai/status' || path === '/api/ai/authorize') {
      const proCfg = await loadDynamicProConfig(request, env);
      const freeMins = Number(proCfg.freeAiMinutesPerDay) || 10;
      const proMins = Number(proCfg.proAiMinutesPerDay) || 50;

      const signingSecret = await getSigningSecret(env);
      const rawToken = typeof body.token === 'string' ? body.token.trim() : '';
      const verifiedPro = signingSecret && rawToken ? await verifySessionToken(rawToken, signingSecret) : null;
      const isPro = Boolean(verifiedPro);

      const clientIp = (request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || 'anon')
        .split(',')[0]
        .trim();
      const bucketKey = isPro ? `pro:${rawToken.slice(-28)}` : `ip:${clientIp}`;
      const limitSec = (isPro ? proMins : freeMins) * 60;
      const usedSec = Number(aiDailyUsageSec.get(bucketKey) || 0);

      if (path === '/api/ai/status') {
        return jsonResponse(200, {
          ok: true,
          is_pro: isPro,
          used_sec: Math.round(usedSec),
          limit_sec: limitSec,
          remaining_sec: Math.max(0, Math.round(limitSec - usedSec)),
        });
      }

      const reqSec = Number(body.duration_sec);
      if (!Number.isFinite(reqSec) || reqSec <= 0 || reqSec > 3300) {
        return jsonResponse(400, { ok: false, error: 'Track duration must be between 1 second and 55 minutes.' });
      }

      if (usedSec + reqSec > limitSec) {
        const remMins = (Math.max(0, limitSec - usedSec) / 60).toFixed(1);
        if (!isPro) {
          return jsonResponse(402, {
            ok: false,
            quota_exceeded: true,
            is_pro: false,
            used_sec: Math.round(usedSec),
            limit_sec: limitSec,
            remaining_sec: Math.max(0, Math.round(limitSec - usedSec)),
            error: `Free daily AI limit (${freeMins} mins/day) reached (${remMins}m left today). Unlock Pro Pass for ${proMins} mins/day!`,
          });
        }
        return jsonResponse(429, {
          ok: false,
          quota_exceeded: true,
          is_pro: true,
          used_sec: Math.round(usedSec),
          limit_sec: limitSec,
          remaining_sec: Math.max(0, Math.round(limitSec - usedSec)),
          error: `Daily ${proMins}-minute Pro AI limit reached (${remMins}m left). Quota resets automatically at midnight UTC.`,
        });
      }

      if (aiDailyUsageSec.size > 10000) aiDailyUsageSec.clear();
      const nextUsed = usedSec + reqSec;
      aiDailyUsageSec.set(bucketKey, nextUsed);

      let ticket = '';
      const modalSecret = cleanSecret(env.MODAL_API_SECRET);
      if (modalSecret) {
        const exp = Math.floor(Date.now() / 1000) + 300;
        const sig = await hmacSha256Hex(modalSecret, `ASL-AI:${exp}`);
        ticket = `${exp}.${sig}`;
      }

      return jsonResponse(200, {
        ok: true,
        is_pro: isPro,
        used_sec: Math.round(nextUsed),
        limit_sec: limitSec,
        remaining_sec: Math.max(0, Math.round(limitSec - nextUsed)),
        ticket,
      });
    }

    return jsonResponse(404, { error: 'API endpoint not found' });
  },
};
