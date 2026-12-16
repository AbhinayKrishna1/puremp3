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

import {
  handleTelegramSetup,
  handleTelegramWebhook,
  handleTelegramStageDownload,
  handleTelegramServeDownload,
  resetTelegramDownloadsForTests,
} from './telegram-bot.js';

let edgeConversionsToday = 0;
let edgeDayKey = '';
const aiDailyUsageSec = new Map();
const contactHourlyCount = new Map();
const recoverHourlyCount = new Map();
const PRO_COOKIE_NAME = 'asl_pro_pass';

export function resetWorkerMemoryForTests() {
  aiDailyUsageSec.clear();
  contactHourlyCount.clear();
  recoverHourlyCount.clear();
  resetTelegramDownloadsForTests();
  edgeConversionsToday = 0;
}

function buildProCookieHeaders(token, expiresAtSec, isHttps) {
  const nowSec = Math.floor(Date.now() / 1000);
  const maxAge = Math.max(0, Math.round(Number(expiresAtSec) - nowSec));
  const expUtc = new Date((nowSec + maxAge) * 1000).toUTCString();
  return {
    'Set-Cookie': `${PRO_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; Expires=${expUtc}; HttpOnly; SameSite=Lax${
      isHttps ? '; Secure' : ''
    }`,
  };
}

function clearProCookieHeaders(isHttps) {
  return {
    'Set-Cookie': `${PRO_COOKIE_NAME}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax${
      isHttps ? '; Secure' : ''
    }`,
  };
}

function jsonResponse(status, payload, extraHeaders = null) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(extraHeaders || {}),
  };
  return new Response(JSON.stringify(payload), {
    status,
    headers,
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

async function getQuotaSigningSecret(env) {
  const primary = await getSigningSecret(env);
  if (primary) return primary;
  return await hmacSha256Hex('audioslicelab-edge-quota-fallback-v1', 'daily-ai-quota-hmac');
}

function parseCookieValue(cookieHeader, targetName) {
  if (!cookieHeader) return '';
  const parts = String(cookieHeader).split(';');
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    if (k === targetName) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch (_) {
        return part.slice(eq + 1).trim();
      }
    }
  }
  return '';
}

async function issueSignedQuotaReceipt(dayUtc, actorScope, usedSec, secret) {
  const cleanUsed = Math.max(0, Math.round(Number(usedSec) || 0));
  const payload = `${dayUtc}|${actorScope}|${cleanUsed}`;
  const sig = (await hmacSha256Hex(secret, `AIQ1:${payload}`)).slice(0, 32);
  return `${toBase64Url(payload)}.${sig}`;
}

async function verifySignedQuotaReceipt(rawReceipt, expectedDayUtc, expectedActorScope, secret) {
  if (typeof rawReceipt !== 'string' || !rawReceipt.includes('.')) return 0;
  const dot = rawReceipt.lastIndexOf('.');
  const b64 = rawReceipt.slice(0, dot);
  const sig = rawReceipt.slice(dot + 1);
  if (sig.length !== 32) return 0;
  let payload;
  try {
    payload = fromBase64Url(b64);
  } catch (_) {
    return 0;
  }
  const expectedSig = (await hmacSha256Hex(secret, `AIQ1:${payload}`)).slice(0, 32);
  if (!timingSafeEqualStr(sig, expectedSig)) return 0;
  const [day, scope, secStr] = payload.split('|');
  if (day !== expectedDayUtc || scope !== expectedActorScope) return 0;
  const parsed = Number(secStr);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

async function readEdgeCachedQuotaSec(todayUtc, bucketKey) {
  try {
    const cache = typeof caches !== 'undefined' && caches && caches.default;
    if (!cache) return 0;
    const keyReq = new Request(
      `https://quota-cache.audioslicelab.internal/ai-daily/${todayUtc}/${encodeURIComponent(bucketKey)}`
    );
    const hit = await cache.match(keyReq);
    if (!hit) return 0;
    const data = await hit.json();
    return Math.max(0, Number(data && data.usedSec) || 0);
  } catch (_) {
    return 0;
  }
}

async function writeEdgeCachedQuotaSec(todayUtc, bucketKey, usedSec) {
  try {
    const cache = typeof caches !== 'undefined' && caches && caches.default;
    if (!cache) return;
    const keyReq = new Request(
      `https://quota-cache.audioslicelab.internal/ai-daily/${todayUtc}/${encodeURIComponent(bucketKey)}`
    );
    const resp = new Response(JSON.stringify({ usedSec: Math.round(usedSec) }), {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=90000',
      },
    });
    await cache.put(keyReq, resp);
  } catch (_) {}
}

function getRequestCountryCode(request) {
  const raw = String(
    request.headers.get('CF-IPCountry') || (request.cf && request.cf.country) || ''
  )
    .trim()
    .toUpperCase();
  if (!/^[A-Z]{2}$/.test(raw) || raw === 'XX' || raw === 'T1') return '';
  return raw;
}

function resolveGeoPlan(plans, requestedPlanId, countryCode) {
  if (!Array.isArray(plans) || !plans.length) return null;
  if (countryCode) {
    const exactMatch = plans.find(
      (p) => Array.isArray(p.countries) && p.countries.map((c) => String(c).toUpperCase()).includes(countryCode)
    );
    if (exactMatch) return exactMatch;
    const wildcardMatch = plans.find((p) => Array.isArray(p.countries) && p.countries.includes('*'));
    if (wildcardMatch) return wildcardMatch;
  }
  return plans.find((p) => p.id === requestedPlanId) || null;
}

async function loadSiteBaseUrl(request, env) {
  if (env.ASSETS && typeof env.ASSETS.fetch === 'function') {
    try {
      const cfgUrl = new URL('/config/app-config.json', request.url);
      const res = await env.ASSETS.fetch(new Request(cfgUrl.toString()));
      if (res.ok) {
        const cfg = await res.json();
        const configured = cfg && cfg.brand && cfg.brand.siteUrl;
        if (typeof configured === 'string' && configured.startsWith('https://')) {
          return configured.replace(/\/+$/, '');
        }
      }
    } catch (_) {}
  }
  return 'https://audioslicelab.com';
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

function sanitizeHeaderToken(str, maxLen = 120) {
  return String(str || '')
    .replace(/[\r\n\0]+/g, ' ')
    .replace(/["<>\\]/g, '')
    .trim()
    .slice(0, maxLen);
}

function buildContactMimeMessage({ fromAddr, toAddr, visitorName, visitorEmail, subject, bodyText }) {
  const msgId = `<${crypto.randomUUID()}@audioslicelab.com>`;
  const dateHdr = new Date().toUTCString();
  const safeName = sanitizeHeaderToken(visitorName, 100) || 'Website Visitor';
  const safeReply = sanitizeHeaderToken(visitorEmail, 160);
  const safeSubj = sanitizeHeaderToken(subject, 160);
  const normalizedBody = String(bodyText || '').replace(/\r?\n/g, '\r\n');

  return [
    `From: "Audio Slice Lab Contact" <${fromAddr}>`,
    `To: <${toAddr}>`,
    `Reply-To: "${safeName}" <${safeReply}>`,
    `Subject: ${safeSubj}`,
    `Message-ID: ${msgId}`,
    `Date: ${dateHdr}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    normalizedBody,
    '',
  ].join('\r\n');
}

async function dispatchContactEmail(env, { visitorName, visitorEmail, message, country, clientIp }) {
  const toEmail = cleanSecret(env.CONTACT_TO_EMAIL);
  const fromEmail = cleanSecret(env.CONTACT_FROM_EMAIL) || 'contact@audioslicelab.com';
  const subject = `[Audio Slice Lab] Message from ${sanitizeHeaderToken(visitorName, 80)}`;
  const bodyText = [
    `New Contact Us message from Audio Slice Lab (https://audioslicelab.com)`,
    `------------------------------------------------------------------`,
    `Name:    ${visitorName}`,
    `Email:   ${visitorEmail}`,
    `Country: ${country || 'Unknown'}`,
    `IP:      ${clientIp || 'Unknown'}`,
    `Time:    ${new Date().toISOString()}`,
    `------------------------------------------------------------------`,
    '',
    message,
  ].join('\n');

  if (env.CONTACT_EMAIL && typeof env.CONTACT_EMAIL.send === 'function' && toEmail) {
    const rawMime = buildContactMimeMessage({
      fromAddr: fromEmail,
      toAddr: toEmail,
      visitorName,
      visitorEmail,
      subject,
      bodyText,
    });
    let emailMsgObj = null;
    try {
      const cfEmailMod = await import('cloudflare:email');
      if (cfEmailMod && typeof cfEmailMod.EmailMessage === 'function') {
        emailMsgObj = new cfEmailMod.EmailMessage(fromEmail, toEmail, rawMime);
      }
    } catch (_) {
      emailMsgObj = null;
    }

    if (emailMsgObj) {
      await env.CONTACT_EMAIL.send(emailMsgObj);
    } else {
      await env.CONTACT_EMAIL.send({
        from: fromEmail,
        to: toEmail,
        replyTo: visitorEmail,
        subject,
        text: bodyText,
        rawMime,
      });
    }
    return true;
  }

  const resendKey = cleanSecret(env.RESEND_API_KEY);
  if (resendKey && toEmail) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: cleanSecret(env.CONTACT_FROM_EMAIL) || 'Audio Slice Lab <onboarding@resend.dev>',
        to: [toEmail],
        reply_to: visitorEmail,
        subject,
        text: bodyText,
      }),
    });
    if (!res.ok) {
      throw new Error(`Email gateway returned HTTP ${res.status}`);
    }
    return true;
  }

  return false;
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

    if (
      (request.method === 'GET' || request.method === 'HEAD') &&
      path.startsWith('/api/telegram/download/')
    ) {
      return await handleTelegramServeDownload({
        path,
        method: request.method,
        jsonResponse,
      });
    }

    if (request.method === 'GET') {
      if (path === '/api/health') {
        return jsonResponse(200, {
          status: 'ok',
          razorpay_configured: Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET),
          telegram_configured: Boolean(env.TELEGRAM_BOT_TOKEN),
        });
      }
      if (path === '/api/telegram/setup') {
        const siteUrl = await loadSiteBaseUrl(request, env);
        return await handleTelegramSetup({
          env,
          siteUrl,
          cleanSecret,
          hmacSha256Hex,
          jsonResponse,
        });
      }
      if (path === '/api/stats/summary') {
        const country = getRequestCountryCode(request);
        const adsgramBlockId = cleanSecret(env.ADSGRAM_BLOCK_ID);
        const cookieToken = parseCookieValue(request.headers.get('Cookie'), PRO_COOKIE_NAME);
        let proSession = null;
        if (cookieToken) {
          const signingSecret = await getSigningSecret(env);
          const verified = signingSecret ? await verifySessionToken(cookieToken, signingSecret) : null;
          if (verified) {
            const derivedKey = await issueSignedLicenseKey(verified.plan, verified.expires_at, signingSecret);
            proSession = {
              valid: true,
              plan: verified.plan,
              expires_at: verified.expires_at,
              token: cookieToken,
              license_key: derivedKey,
            };
          }
        }
        return jsonResponse(200, {
          total_conversions: edgeConversionsToday,
          by_tool: {},
          country,
          ...(adsgramBlockId ? { adsgram_block_id: adsgramBlockId } : {}),
          ...(proSession ? { pro_session: proSession } : {}),
        });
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

    if (path === '/api/telegram/stage-download') {
      const siteUrl = await loadSiteBaseUrl(request, env);
      return await handleTelegramStageDownload({
        request,
        url,
        env,
        siteUrl,
        cleanSecret,
        timingSafeEqualStr,
        jsonResponse,
      });
    }

    const body = await readJson(request);
    if (!body) {
      return jsonResponse(400, { ok: false, error: 'Valid JSON request body required' });
    }

    if (path === '/api/telegram/webhook') {
      const siteUrl = await loadSiteBaseUrl(request, env);
      return await handleTelegramWebhook({
        request,
        body,
        env,
        siteUrl,
        cleanSecret,
        hmacSha256Hex,
        timingSafeEqualStr,
        jsonResponse,
      });
    }

    if (path === '/api/stats/track') {
      edgeConversionsToday += 1;
      return jsonResponse(200, { ok: true, total_conversions: edgeConversionsToday });
    }

    if (path === '/api/contact') {
      const name = String(body.name || '').trim();
      const email = String(body.email || '').trim();
      const message = String(body.message || '').trim();
      if (
        !name ||
        name.length > 120 ||
        !email ||
        email.length > 160 ||
        !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) ||
        /[\r\n\0]/.test(name) ||
        /[\r\n\0]/.test(email) ||
        !message ||
        message.length > 4000
      ) {
        return jsonResponse(400, { ok: false, error: 'Please provide a valid name, email, and message.' });
      }

      const clientIp = (request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || 'anon')
        .split(',')[0]
        .trim();
      const hourBucket = `${new Date().toISOString().slice(0, 13)}|${clientIp}`;
      const sentThisHour = Number(contactHourlyCount.get(hourBucket) || 0);
      if (sentThisHour >= 5) {
        return jsonResponse(429, {
          ok: false,
          error: 'Too many messages sent recently. Please wait a little while before sending another.',
        });
      }

      const country = getRequestCountryCode(request);
      try {
        const delivered = await dispatchContactEmail(env, {
          visitorName: name,
          visitorEmail: email,
          message,
          country,
          clientIp,
        });
        if (!delivered) {
          return jsonResponse(503, {
            ok: false,
            error: 'Contact email destination (CONTACT_TO_EMAIL) is not configured in Cloudflare Settings yet.',
          });
        }
      } catch (err) {
        return jsonResponse(502, {
          ok: false,
          error: 'Could not deliver your message right now. Please try again shortly.',
        });
      }

      if (contactHourlyCount.size > 5000) contactHourlyCount.clear();
      contactHourlyCount.set(hourBucket, sentThisHour + 1);

      return jsonResponse(200, {
        ok: true,
        message: 'Thank you! Your message has been received.',
      });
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
      const countryCode = getRequestCountryCode(request);
      const plan = resolveGeoPlan(plans, planId, countryCode);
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
      const baseCreated = Number(payment.created_at);
      const licenseExpiresAt = (Number.isFinite(baseCreated) && baseCreated > 0 ? baseCreated : now) + days * 86400;
      const licenseKey = await issueSignedLicenseKey(planLabel, licenseExpiresAt, signingSecret);
      const session = await issueSessionToken(planLabel, licenseExpiresAt, signingSecret);

      return jsonResponse(
        200,
        {
          ok: true,
          plan: planLabel,
          license_key: licenseKey,
          license_expires_at: licenseExpiresAt,
          token: session.token,
          expires_at: session.expires_at,
        },
        buildProCookieHeaders(session.token, session.expires_at, url.protocol === 'https:')
      );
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
      return jsonResponse(
        200,
        {
          ok: true,
          plan: verifiedKey.plan,
          expires_at: session.expires_at,
          token: session.token,
        },
        buildProCookieHeaders(session.token, session.expires_at, url.protocol === 'https:')
      );
    }

    // 3b. Self-Serve Recover Purchased Pro Pass via Razorpay Payment ID, Order ID, or Phone + UPI Ref / Email
    if (path === '/api/pro/recover') {
      const keyId = cleanSecret(env.RAZORPAY_KEY_ID);
      const keySecret = cleanSecret(env.RAZORPAY_KEY_SECRET);
      const signingSecret = await getSigningSecret(env);
      if (!keyId || !keySecret || !signingSecret) {
        return jsonResponse(503, { ok: false, error: 'Payment recovery service is not configured yet.' });
      }

      const clientIp = (request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || 'anon')
        .split(',')[0]
        .trim();
      const hourBucket = `${new Date().toISOString().slice(0, 13)}|${clientIp}`;
      const attemptsThisHour = Number(recoverHourlyCount.get(hourBucket) || 0);
      if (attemptsThisHour >= 6) {
        return jsonResponse(429, {
          ok: false,
          error: 'Too many recovery attempts recently. Please wait a little while before trying again.',
        });
      }
      if (recoverHourlyCount.size > 5000) recoverHourlyCount.clear();
      recoverHourlyCount.set(hourBucket, attemptsThisHour + 1);

      const rawDirectId = String(body.payment_id || body.order_id || '').trim();
      const rawPhone = String(body.phone || '').trim();
      const rawProof = String(body.proof || '').trim();

      const directCandidate = /^((pay|order)_[A-Za-z0-9]{8,32})$/.test(rawDirectId)
        ? rawDirectId
        : /^((pay|order)_[A-Za-z0-9]{8,32})$/.test(rawProof)
          ? rawProof
          : '';

      const proCfg = await loadDynamicProConfig(request, env);
      const days = Number(proCfg.passDays) || 30;
      const validAmounts = new Set((proCfg.plans || []).map((p) => Number(p.amountPaise)).filter((n) => n > 0));
      const nowSec = Math.floor(Date.now() / 1000);
      const minCreatedSec = nowSec - days * 86400;
      const authHeader = 'Basic ' + btoa(`${keyId}:${keySecret}`);

      let matchedPayment = null;

      if (directCandidate.startsWith('pay_')) {
        try {
          const rRes = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(directCandidate)}`, {
            headers: { Authorization: authHeader },
          });
          if (rRes.status === 401 || rRes.status === 403) {
            return jsonResponse(401, { ok: false, error: 'Payment gateway authentication failed.' });
          }
          if (rRes.ok) {
            const p = await rRes.json();
            if (p && p.id === directCandidate && p.status === 'captured' && p.currency === 'INR' && validAmounts.has(Number(p.amount))) {
              matchedPayment = p;
            }
          }
        } catch (_) {
          return jsonResponse(502, { ok: false, error: 'Could not reach Razorpay right now. Please try again shortly.' });
        }
      } else if (directCandidate.startsWith('order_')) {
        try {
          const rRes = await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(directCandidate)}/payments`, {
            headers: { Authorization: authHeader },
          });
          if (rRes.status === 401 || rRes.status === 403) {
            return jsonResponse(401, { ok: false, error: 'Payment gateway authentication failed.' });
          }
          if (rRes.ok) {
            const data = await rRes.json();
            const items = (data && Array.isArray(data.items) && data.items) || [];
            matchedPayment =
              items.find((p) => p && p.status === 'captured' && p.currency === 'INR' && validAmounts.has(Number(p.amount))) || null;
          }
        } catch (_) {
          return jsonResponse(502, { ok: false, error: 'Could not reach Razorpay right now. Please try again shortly.' });
        }
      } else {
        const phoneDigits = rawPhone.replace(/\D+/g, '');
        const cleanProof = rawProof.trim();
        if (phoneDigits.length < 10 || cleanProof.length < 6) {
          return jsonResponse(400, {
            ok: false,
            error: 'Enter your 10-digit mobile number plus your 12-digit UPI Ref/UTR number, checkout email, or Razorpay Payment ID (pay_...).',
          });
        }
        const phoneTail = phoneDigits.slice(-10);
        const proofIsAddr = cleanProof.includes('@');
        const proofLower = cleanProof.toLowerCase();
        const proofRef = cleanProof.replace(/[\s-]+/g, '').toLowerCase();

        if (!proofIsAddr && !/^[a-z0-9]{8,32}$/.test(proofRef)) {
          return jsonResponse(400, {
            ok: false,
            error: 'Enter a valid 12-digit UPI Ref/UTR number, checkout email, or Razorpay Payment ID (pay_...).',
          });
        }

        try {
          for (let page = 0; page < 5; page++) {
            const skip = page * 100;
            const listUrl = `https://api.razorpay.com/v1/payments?from=${minCreatedSec}&count=100&skip=${skip}`;
            const rRes = await fetch(listUrl, { headers: { Authorization: authHeader } });
            if (rRes.status === 401 || rRes.status === 403) {
              return jsonResponse(401, { ok: false, error: 'Payment gateway authentication failed.' });
            }
            if (!rRes.ok) {
              return jsonResponse(502, { ok: false, error: 'Could not verify recent payments right now. Please try again.' });
            }
            const data = await rRes.json();
            const items = (data && Array.isArray(data.items) && data.items) || [];
            for (const p of items) {
              if (!p || p.status !== 'captured' || p.currency !== 'INR' || !validAmounts.has(Number(p.amount))) continue;
              const pDigits = String(p.contact || '').replace(/\D+/g, '');
              if (pDigits.length < 10 || pDigits.slice(-10) !== phoneTail) continue;

              let proofMatches = false;
              if (proofIsAddr) {
                const pEmail = String(p.email || '').trim().toLowerCase();
                if (pEmail && pEmail !== 'void@razorpay.com' && pEmail === proofLower) {
                  proofMatches = true;
                } else {
                  const pVpa = String(p.vpa || '').trim().toLowerCase();
                  const vpaUser = pVpa.split('@')[0] || '';
                  if (pVpa && pVpa === proofLower && !/^\+?\d+$/.test(vpaUser) && !vpaUser.includes(phoneTail)) {
                    proofMatches = true;
                  }
                }
              } else {
                const acq = p.acquirer_data || {};
                const candidates = [acq.rrn, acq.upi_transaction_id, acq.bank_transaction_id, acq.auth_code]
                  .map((v) => String(v || '').replace(/[\s-]+/g, '').toLowerCase())
                  .filter((v) => v.length >= 6);
                if (candidates.includes(proofRef) || String(p.id || '').toLowerCase() === `pay_${proofRef}`) {
                  proofMatches = true;
                }
              }

              if (proofMatches) {
                matchedPayment = p;
                break;
              }
            }
            if (matchedPayment || items.length < 100) break;
          }
        } catch (_) {
          return jsonResponse(502, { ok: false, error: 'Could not reach Razorpay right now. Please try again shortly.' });
        }
      }

      if (!matchedPayment) {
        return jsonResponse(404, {
          ok: false,
          error: 'No matching active Pro Pass payment found in the last 30 days. Double-check your UPI Ref/UTR, email, or pay_... ID.',
        });
      }

      const createdSec = Number(matchedPayment.created_at);
      if (!Number.isFinite(createdSec) || createdSec <= 0) {
        return jsonResponse(500, { ok: false, error: 'Payment timestamp could not be verified.' });
      }
      const licenseExpiresAt = createdSec + days * 86400;
      if (licenseExpiresAt <= nowSec) {
        return jsonResponse(400, {
          ok: false,
          error: 'This Pro Pass has completed its 30-day validity period.',
        });
      }

      const matchedPlan = (proCfg.plans || []).find((p) => Number(p.amountPaise) === Number(matchedPayment.amount));
      const planLabel = `${days}-Day Pro Pass (${(matchedPlan && matchedPlan.id) || 'pro'})`;
      const licenseKey = await issueSignedLicenseKey(planLabel, licenseExpiresAt, signingSecret);
      const session = await issueSessionToken(planLabel, licenseExpiresAt, signingSecret);

      return jsonResponse(
        200,
        {
          ok: true,
          plan: planLabel,
          license_key: licenseKey,
          license_expires_at: licenseExpiresAt,
          token: session.token,
          expires_at: session.expires_at,
        },
        buildProCookieHeaders(session.token, session.expires_at, url.protocol === 'https:')
      );
    }

    // 4. Verify Active Session Token (with automatic HttpOnly Cookie Fallback & Refresh)
    if (path === '/api/pro/verify') {
      const signingSecret = await getSigningSecret(env);
      if (!signingSecret) {
        return jsonResponse(200, { valid: false });
      }
      const bodyToken = typeof body.token === 'string' ? body.token.trim() : '';
      const cookieToken = parseCookieValue(request.headers.get('Cookie'), PRO_COOKIE_NAME);
      let activeToken = bodyToken;
      let verified = bodyToken ? await verifySessionToken(bodyToken, signingSecret) : null;
      if (!verified && cookieToken && cookieToken !== bodyToken) {
        verified = await verifySessionToken(cookieToken, signingSecret);
        if (verified) activeToken = cookieToken;
      }
      if (verified) {
        const derivedKey = await issueSignedLicenseKey(verified.plan, verified.expires_at, signingSecret);
        return jsonResponse(
          200,
          {
            valid: true,
            plan: verified.plan,
            expires_at: verified.expires_at,
            token: activeToken,
            license_key: derivedKey,
          },
          buildProCookieHeaders(activeToken, verified.expires_at, url.protocol === 'https:')
        );
      }
      return jsonResponse(
        200,
        { valid: false },
        cookieToken ? clearProCookieHeaders(url.protocol === 'https:') : null
      );
    }

    // 5. Daily AI Separation Minute Quota (10 mins/day Free, 50 mins/day Pro)
    if (path === '/api/ai/status' || path === '/api/ai/authorize') {
      const proCfg = await loadDynamicProConfig(request, env);
      const freeMins = Number(proCfg.freeAiMinutesPerDay) || 10;
      const proMins = Number(proCfg.proAiMinutesPerDay) || 50;

      const signingSecret = await getSigningSecret(env);
      const quotaSecret = await getQuotaSigningSecret(env);
      const bodyToken = typeof body.token === 'string' ? body.token.trim() : '';
      const cookieToken = parseCookieValue(request.headers.get('Cookie'), PRO_COOKIE_NAME);
      const rawToken = bodyToken || cookieToken;
      let verifiedPro = signingSecret && rawToken ? await verifySessionToken(rawToken, signingSecret) : null;
      let effectiveProToken = rawToken;
      if (!verifiedPro && signingSecret && bodyToken && cookieToken && cookieToken !== bodyToken) {
        verifiedPro = await verifySessionToken(cookieToken, signingSecret);
        if (verifiedPro) effectiveProToken = cookieToken;
      }
      const isPro = Boolean(verifiedPro);

      const clientIp = (request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || 'anon')
        .split(',')[0]
        .trim();
      const proScopeId = isPro ? (await hmacSha256Hex(quotaSecret, effectiveProToken)).slice(0, 20) : '';
      const actorScope = isPro ? `pro:${proScopeId}` : 'free';
      const bucketKey = isPro ? `pro:${proScopeId}` : `ip:${clientIp}`;
      const memKey = `${todayUtc}|${bucketKey}`;
      const cookieName = isPro ? 'asl_ai_pro' : 'asl_ai_free';
      const limitSec = (isPro ? proMins : freeMins) * 60;

      const memUsed = Number(aiDailyUsageSec.get(memKey) || 0);
      const edgeUsed = await readEdgeCachedQuotaSec(todayUtc, bucketKey);
      const cookieRaw = parseCookieValue(request.headers.get('Cookie'), cookieName);
      const cookieUsed = cookieRaw
        ? await verifySignedQuotaReceipt(cookieRaw, todayUtc, actorScope, quotaSecret)
        : 0;
      const receiptRaw = typeof body.quota_receipt === 'string' ? body.quota_receipt.trim() : '';
      const receiptUsed = receiptRaw
        ? await verifySignedQuotaReceipt(receiptRaw, todayUtc, actorScope, quotaSecret)
        : 0;

      const usedSec = Math.max(memUsed, edgeUsed, cookieUsed, receiptUsed);
      if (usedSec > memUsed) aiDailyUsageSec.set(memKey, usedSec);
      if (usedSec > edgeUsed) await writeEdgeCachedQuotaSec(todayUtc, bucketKey, usedSec);

      const buildQuotaHeaders = (receipt) => ({
        'Set-Cookie': `${cookieName}=${encodeURIComponent(receipt)}; Path=/api/ai; Max-Age=90000; HttpOnly; SameSite=Lax${
          url.protocol === 'https:' ? '; Secure' : ''
        }`,
      });

      if (path === '/api/ai/status') {
        const receipt = await issueSignedQuotaReceipt(todayUtc, actorScope, usedSec, quotaSecret);
        return jsonResponse(
          200,
          {
            ok: true,
            day: todayUtc,
            is_pro: isPro,
            used_sec: Math.round(usedSec),
            limit_sec: limitSec,
            remaining_sec: Math.max(0, Math.round(limitSec - usedSec)),
            quota_receipt: receipt,
          },
          buildQuotaHeaders(receipt)
        );
      }

      const reqSec = Number(body.duration_sec);
      if (!Number.isFinite(reqSec) || reqSec <= 0 || reqSec > 3300) {
        return jsonResponse(400, { ok: false, error: 'Track duration must be between 1 second and 55 minutes.' });
      }

      if (usedSec + reqSec > limitSec) {
        const receipt = await issueSignedQuotaReceipt(todayUtc, actorScope, usedSec, quotaSecret);
        const remMins = (Math.max(0, limitSec - usedSec) / 60).toFixed(1);
        if (!isPro) {
          return jsonResponse(
            402,
            {
              ok: false,
              quota_exceeded: true,
              day: todayUtc,
              is_pro: false,
              used_sec: Math.round(usedSec),
              limit_sec: limitSec,
              remaining_sec: Math.max(0, Math.round(limitSec - usedSec)),
              quota_receipt: receipt,
              error: `Free daily AI limit (${freeMins} mins/day) reached (${remMins}m left today). Unlock Pro Pass for ${proMins} mins/day!`,
            },
            buildQuotaHeaders(receipt)
          );
        }
        return jsonResponse(
          429,
          {
            ok: false,
            quota_exceeded: true,
            day: todayUtc,
            is_pro: true,
            used_sec: Math.round(usedSec),
            limit_sec: limitSec,
            remaining_sec: Math.max(0, Math.round(limitSec - usedSec)),
            quota_receipt: receipt,
            error: `Daily ${proMins}-minute Pro AI limit reached (${remMins}m left). Quota resets automatically at midnight UTC.`,
          },
          buildQuotaHeaders(receipt)
        );
      }

      if (aiDailyUsageSec.size > 10000) aiDailyUsageSec.clear();
      const nextUsed = usedSec + reqSec;
      aiDailyUsageSec.set(memKey, nextUsed);
      await writeEdgeCachedQuotaSec(todayUtc, bucketKey, nextUsed);
      const nextReceipt = await issueSignedQuotaReceipt(todayUtc, actorScope, nextUsed, quotaSecret);

      return jsonResponse(
        200,
        {
          ok: true,
          day: todayUtc,
          is_pro: isPro,
          used_sec: Math.round(nextUsed),
          limit_sec: limitSec,
          remaining_sec: Math.max(0, Math.round(limitSec - nextUsed)),
          quota_receipt: nextReceipt,
        },
        buildQuotaHeaders(nextReceipt)
      );
    }

    return jsonResponse(404, { error: 'API endpoint not found' });
  },
};
