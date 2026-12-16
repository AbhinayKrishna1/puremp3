import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import worker, { resetWorkerMemoryForTests } from '../../src/worker.js';

function makeEnv(proConfig, overrides = {}) {
  return {
    RAZORPAY_KEY_ID: '  "rzp_test_mockkey123" ',
    RAZORPAY_KEY_SECRET: ' "mock_secret_value_456" ',
    ASSETS: {
      fetch: async () => new Response(JSON.stringify({ monetization: { pro: proConfig } }), { status: 200 }),
    },
    ...overrides,
  };
}

const defaultPro = {
  passDays: 30,
  plans: [
    { id: 'india', countries: ['IN'], amountPaise: 9900 },
    { id: 'global', countries: ['*'], amountPaise: 49900 },
  ],
};

test('worker create-order validates >=100 paise, strips secret quotes, and maps 401/500 errors', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const post = (body, env) =>
    worker.fetch(
      new Request('https://audioslicelab.com/api/razorpay/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://audioslicelab.com' },
        body: JSON.stringify(body),
      }),
      env
    );

  // Unknown plan -> 400
  assert.equal((await post({ plan_id: 'missing' }, makeEnv(defaultPro))).status, 400);

  // Amount < 100 paise -> 500
  const invalidPro = { passDays: 30, plans: [{ id: 'india', amountPaise: 50 }] };
  assert.equal((await post({ plan_id: 'india' }, makeEnv(invalidPro))).status, 500);

  // Auth failure -> 401
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: { description: 'Authentication failed' } }), { status: 401 });
  assert.equal((await post({ plan_id: 'india' }, makeEnv(defaultPro))).status, 401);

  // Provider failure -> 500
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { description: 'Server down' } }), { status: 502 });
  assert.equal((await post({ plan_id: 'india' }, makeEnv(defaultPro))).status, 500);

  // Valid order -> 200 (never leaks secret, strips quotes from key_id)
  globalThis.fetch = async (_url, opts) => {
    const expectedAuth = 'Basic ' + Buffer.from('rzp_test_mockkey123:mock_secret_value_456').toString('base64');
    assert.equal(opts.headers.Authorization, expectedAuth);
    return new Response(JSON.stringify({ id: 'order_Abc12345', amount: 9900, currency: 'INR' }), { status: 200 });
  };
  const okRes = await post({ plan_id: 'india' }, makeEnv(defaultPro));
  assert.equal(okRes.status, 200);
  const okData = await okRes.json();
  assert.equal(okData.order_id, 'order_Abc12345');
  assert.equal(okData.amount, 9900);
  assert.equal(okData.currency, 'INR');
  assert.equal(okData.key_id, 'rzp_test_mockkey123');
  assert.equal('key_secret' in okData, false);
});

test('worker verify-payment rejects missing/forged signatures with 400 and unlocks on valid HMAC', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const env = makeEnv(defaultPro);
  const orderId = 'order_Abc12345';
  const paymentId = 'pay_Xyz98765';
  const validSig = crypto
    .createHmac('sha256', 'mock_secret_value_456')
    .update(`${orderId}|${paymentId}`)
    .digest('hex');

  const post = (path, body) =>
    worker.fetch(
      new Request(`https://audioslicelab.com${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://audioslicelab.com' },
        body: JSON.stringify(body),
      }),
      env
    );

  // Missing fields -> 400
  assert.equal((await post('/api/razorpay/verify-payment', {})).status, 400);

  // Forged signature -> 400
  assert.equal(
    (
      await post('/api/razorpay/verify-payment', {
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: '0'.repeat(64),
      })
    ).status,
    400
  );

  // Valid signature + captured payment -> 200
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        id: paymentId,
        order_id: orderId,
        amount: 9900,
        currency: 'INR',
        status: 'captured',
      }),
      { status: 200 }
    );

  const verifyRes = await post('/api/razorpay/verify-payment', {
    razorpay_order_id: orderId,
    razorpay_payment_id: paymentId,
    razorpay_signature: validSig,
  });
  assert.equal(verifyRes.status, 200);
  const verified = await verifyRes.json();
  assert.equal(verified.ok, true);
  assert.match(verified.license_key, /^ASL1-/);

  // Issued ASL1 key activates cleanly
  const actRes = await post('/api/pro/activate', { license_key: verified.license_key });
  assert.equal(actRes.status, 200);
});

test('worker enforces 10 mins/day Free AI quota (402) and 50 mins/day Pro AI quota (429)', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const env = makeEnv({ ...defaultPro, freeAiMinutesPerDay: 10, proAiMinutesPerDay: 50 });

  const postIp = (path, body, ip = '203.0.113.42') =>
    worker.fetch(
      new Request(`https://audioslicelab.com${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://audioslicelab.com',
          'CF-Connecting-IP': ip,
        },
        body: JSON.stringify(body),
      }),
      env
    );

  // Free user: 6 mins (360s) -> 200 OK (4 mins left)
  const free1 = await postIp('/api/ai/authorize', { duration_sec: 360 });
  assert.equal(free1.status, 200);
  const freeData1 = await free1.json();
  assert.equal(freeData1.remaining_sec, 240);

  // Free user: another 5 mins (300s) exceeds 10 mins/day -> 402 Payment Required
  const free2 = await postIp('/api/ai/authorize', { duration_sec: 300 });
  assert.equal(free2.status, 402);
  const freeData2 = await free2.json();
  assert.equal(freeData2.quota_exceeded, true);

  // Issue a valid Pro token via Razorpay verification
  const orderId = 'order_ProQuota1';
  const paymentId = 'pay_ProQuota1';
  const sig = crypto.createHmac('sha256', 'mock_secret_value_456').update(`${orderId}|${paymentId}`).digest('hex');
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({ id: paymentId, order_id: orderId, amount: 9900, currency: 'INR', status: 'captured' }),
      { status: 200 }
    );
  const vRes = await postIp('/api/razorpay/verify-payment', {
    razorpay_order_id: orderId,
    razorpay_payment_id: paymentId,
    razorpay_signature: sig,
  });
  const { token } = await vRes.json();

  // Pro user: 30 mins (1800s) -> 200 OK (20 mins left out of 50m!)
  const pro1 = await postIp('/api/ai/authorize', { duration_sec: 1800, token });
  assert.equal(pro1.status, 200);
  const proData1 = await pro1.json();
  assert.equal(proData1.is_pro, true);
  assert.equal(proData1.remaining_sec, 1200);

  // Pro user: another 25 mins (1500s) exceeds 50m/day -> 429 Too Many Requests
  const pro2 = await postIp('/api/ai/authorize', { duration_sec: 1500, token });
  assert.equal(pro2.status, 429);
});

test('daily AI quota persists across browser close/reopen and cold Worker isolate restarts (Cookie, Receipt & Edge Cache)', async (t) => {
  const originalCaches = globalThis.caches;
  const edgeDiskStore = new Map();
  globalThis.caches = {
    default: {
      match: async (req) => {
        const hit = edgeDiskStore.get(req.url);
        return hit ? hit.clone() : undefined;
      },
      put: async (req, resp) => {
        edgeDiskStore.set(req.url, resp.clone());
      },
    },
  };
  t.after(() => {
    globalThis.caches = originalCaches;
  });

  const env = makeEnv({ ...defaultPro, freeAiMinutesPerDay: 10, proAiMinutesPerDay: 50 });
  resetWorkerMemoryForTests();

  // 1. Free user uses 4 mins (240s) -> 6 mins (360s) remaining
  const authRes = await worker.fetch(
    new Request('https://audioslicelab.com/api/ai/authorize', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://audioslicelab.com',
        'CF-Connecting-IP': '198.51.100.77',
      },
      body: JSON.stringify({ duration_sec: 240 }),
    }),
    env
  );
  assert.equal(authRes.status, 200);
  const setCookie = authRes.headers.get('Set-Cookie') || '';
  assert.match(setCookie, /^asl_ai_free=/);
  const cookiePair = setCookie.split(';')[0];
  const authBody = await authRes.json();
  assert.equal(authBody.remaining_sec, 360);
  assert.ok(authBody.quota_receipt);

  // 2. Simulate closing browser & Worker V8 isolate shutting down completely!
  resetWorkerMemoryForTests();

  // Reopen on same Wi-Fi (Incognito / cleared storage -> Edge Cache still remembers 240s used!)
  const incogStatus = await worker.fetch(
    new Request('https://audioslicelab.com/api/ai/status', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://audioslicelab.com',
        'CF-Connecting-IP': '198.51.100.77',
      },
      body: JSON.stringify({ token: '' }),
    }),
    env
  );
  const incogData = await incogStatus.json();
  assert.equal(incogData.used_sec, 240);
  assert.equal(incogData.remaining_sec, 360);

  // 3. Simulate switching from Wi-Fi to mobile 5G (brand-new IP + wiped Edge Cache + wiped Worker RAM!)
  resetWorkerMemoryForTests();
  edgeDiskStore.clear();

  // Reopening browser sends Cookie / saved receipt -> still remembers 240s used (never resets to 10m)!
  const reopenRes = await worker.fetch(
    new Request('https://audioslicelab.com/api/ai/status', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://audioslicelab.com',
        'CF-Connecting-IP': '203.0.113.99',
        Cookie: cookiePair,
      },
      body: JSON.stringify({ token: '', quota_receipt: authBody.quota_receipt }),
    }),
    env
  );
  const reopenData = await reopenRes.json();
  assert.equal(reopenData.used_sec, 240);
  assert.equal(reopenData.remaining_sec, 360);

  // 4. Forged/tampered receipt is ignored safely
  resetWorkerMemoryForTests();
  edgeDiskStore.clear();
  const forgedRes = await worker.fetch(
    new Request('https://audioslicelab.com/api/ai/status', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://audioslicelab.com',
        'CF-Connecting-IP': '203.0.113.105',
      },
      body: JSON.stringify({ token: '', quota_receipt: authBody.quota_receipt.slice(0, -4) + '0000' }),
    }),
    env
  );
  const forgedData = await forgedRes.json();
  assert.equal(forgedData.used_sec, 0);
});

test('worker enforces CF-IPCountry geo-pricing (IN -> 9900 paise, non-IN -> 49900 paise even if india requested)', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const env = makeEnv(defaultPro);

  // 1. /api/stats/summary returns visitor country from CF-IPCountry
  const sumRes = await worker.fetch(
    new Request('https://audioslicelab.com/api/stats/summary', {
      method: 'GET',
      headers: { 'CF-IPCountry': 'US' },
    }),
    env
  );
  const sumJson = await sumRes.json();
  assert.equal(sumJson.country, 'US');

  // 2. Overseas visitor (US) attempting to order plan_id: "india" is automatically mapped to global (49900 paise)
  let capturedRazorpayBody = null;
  globalThis.fetch = async (_url, opts) => {
    capturedRazorpayBody = JSON.parse(opts.body);
    return new Response(
      JSON.stringify({ id: 'order_GeoUS', amount: capturedRazorpayBody.amount, currency: 'INR' }),
      { status: 200 }
    );
  };

  const usOrderRes = await worker.fetch(
    new Request('https://audioslicelab.com/api/razorpay/create-order', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://audioslicelab.com',
        'CF-IPCountry': 'US',
      },
      body: JSON.stringify({ plan_id: 'india' }),
    }),
    env
  );
  assert.equal(usOrderRes.status, 200);
  const usOrder = await usOrderRes.json();
  assert.equal(usOrder.amount, 49900);
  assert.equal(capturedRazorpayBody.notes.plan_id, 'global');

  // 3. India visitor (IN) gets the ₹99 (9900 paise) plan
  const inOrderRes = await worker.fetch(
    new Request('https://audioslicelab.com/api/razorpay/create-order', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://audioslicelab.com',
        'CF-IPCountry': 'IN',
      },
      body: JSON.stringify({ plan_id: 'india' }),
    }),
    env
  );
  assert.equal(inOrderRes.status, 200);
  const inOrder = await inOrderRes.json();
  assert.equal(inOrder.amount, 9900);
  assert.equal(capturedRazorpayBody.notes.plan_id, 'india');
});

test('worker /api/contact delivers real email via CONTACT_EMAIL binding, blocks header injection, and rate-limits spam', async () => {
  resetWorkerMemoryForTests();
  const sentEmails = [];
  const envConfigured = makeEnv(defaultPro, {
    CONTACT_TO_EMAIL: 'owner@example.com',
    CONTACT_EMAIL: {
      send: async (msg) => {
        sentEmails.push(msg);
      },
    },
  });

  // 1. Fails closed (503) if CONTACT_TO_EMAIL is not configured yet
  const unconfRes = await worker.fetch(
    new Request('https://audioslicelab.com/api/contact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://audioslicelab.com' },
      body: JSON.stringify({ name: 'Asha', email: 'asha@example.com', message: 'Love the Sangeet mixer!' }),
    }),
    makeEnv(defaultPro)
  );
  assert.equal(unconfRes.status, 503);

  // 2. Blocks CRLF header injection attempts (400)
  const injectRes = await worker.fetch(
    new Request('https://audioslicelab.com/api/contact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://audioslicelab.com' },
      body: JSON.stringify({
        name: 'Attacker',
        email: 'bad@example.com\r\nBcc: victim@example.com',
        message: 'Spam',
      }),
    }),
    envConfigured
  );
  assert.equal(injectRes.status, 400);

  // 3. Valid Contact Us submission sends email from contact@audioslicelab.com with Reply-To
  const okRes = await worker.fetch(
    new Request('https://audioslicelab.com/api/contact', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://audioslicelab.com',
        'CF-Connecting-IP': '198.51.100.25',
        'CF-IPCountry': 'IN',
      },
      body: JSON.stringify({
        name: 'Rohan Sharma',
        email: 'rohan@example.com',
        message: 'Can I use Pro Pass on both my phone and laptop?',
      }),
    }),
    envConfigured
  );
  assert.equal(okRes.status, 200);
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].from, 'contact@audioslicelab.com');
  assert.equal(sentEmails[0].to, 'owner@example.com');
  assert.match(sentEmails[0].rawMime, /Reply-To: "Rohan Sharma" <rohan@example\.com>/);
  assert.match(sentEmails[0].rawMime, /Can I use Pro Pass on both my phone and laptop\?/);

  // 4. Rate-limits after 5 messages in the same hour from one IP (429)
  for (let i = 0; i < 4; i++) {
    const r = await worker.fetch(
      new Request('https://audioslicelab.com/api/contact', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://audioslicelab.com',
          'CF-Connecting-IP': '198.51.100.25',
        },
        body: JSON.stringify({ name: 'Rohan', email: 'rohan@example.com', message: `Follow-up ${i}` }),
      }),
      envConfigured
    );
    assert.equal(r.status, 200);
  }
  const throttled = await worker.fetch(
    new Request('https://audioslicelab.com/api/contact', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://audioslicelab.com',
        'CF-Connecting-IP': '198.51.100.25',
      },
      body: JSON.stringify({ name: 'Rohan', email: 'rohan@example.com', message: '6th spam message' }),
    }),
    envConfigured
  );
  assert.equal(throttled.status, 429);
});

test('Pro Pass sets HttpOnly asl_pro_pass cookie and auto-restores across cleared localStorage', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const env = makeEnv({ ...defaultPro, freeAiMinutesPerDay: 10, proAiMinutesPerDay: 50 });
  resetWorkerMemoryForTests();

  const orderId = 'order_CookiePersist1';
  const paymentId = 'pay_CookiePersist1';
  const sig = crypto.createHmac('sha256', 'mock_secret_value_456').update(`${orderId}|${paymentId}`).digest('hex');
  const createdSec = Math.floor(Date.now() / 1000) - 3 * 86400; // Bought 3 days ago

  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        id: paymentId,
        order_id: orderId,
        amount: 9900,
        currency: 'INR',
        status: 'captured',
        created_at: createdSec,
      }),
      { status: 200 }
    );

  const verifyRes = await worker.fetch(
    new Request('https://audioslicelab.com/api/razorpay/verify-payment', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://audioslicelab.com' },
      body: JSON.stringify({
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: sig,
      }),
    }),
    env
  );
  assert.equal(verifyRes.status, 200);
  const setCookie = verifyRes.headers.get('Set-Cookie') || '';
  assert.match(setCookie, /^asl_pro_pass=/);
  assert.match(setCookie, /HttpOnly/);
  const cookiePair = setCookie.split(';')[0];

  // Simulate localStorage completely cleared on phone -> GET /api/stats/summary restores token + license_key via cookie!
  const summaryRes = await worker.fetch(
    new Request('https://audioslicelab.com/api/stats/summary', {
      method: 'GET',
      headers: { Cookie: cookiePair, 'CF-IPCountry': 'IN' },
    }),
    env
  );
  assert.equal(summaryRes.status, 200);
  const summaryData = await summaryRes.json();
  assert.equal(summaryData.pro_session?.valid, true);
  assert.equal(summaryData.pro_session?.expires_at, createdSec + 30 * 86400);
  assert.match(summaryData.pro_session?.license_key || '', /^ASL1-/);

  // /api/pro/verify with empty token body also restores from cookie
  const vCookieRes = await worker.fetch(
    new Request('https://audioslicelab.com/api/pro/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://audioslicelab.com', Cookie: cookiePair },
      body: JSON.stringify({ token: '' }),
    }),
    env
  );
  const vCookieData = await vCookieRes.json();
  assert.equal(vCookieData.valid, true);
  assert.ok(vCookieData.token);

  // /api/ai/status with empty token body also honors Pro 50 mins/day via cookie
  const aiRes = await worker.fetch(
    new Request('https://audioslicelab.com/api/ai/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://audioslicelab.com', Cookie: cookiePair },
      body: JSON.stringify({ token: '' }),
    }),
    env
  );
  const aiData = await aiRes.json();
  assert.equal(aiData.is_pro, true);
  assert.equal(aiData.limit_sec, 3000);
});

test('worker /api/pro/recover restores passes by Payment ID or Phone + UPI RRN/Email with exact remaining expiry and blocks guessing', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const env = makeEnv(defaultPro);
  resetWorkerMemoryForTests();

  const nowSec = Math.floor(Date.now() / 1000);
  const bought4DaysAgo = nowSec - 4 * 86400;
  const expired35DaysAgo = nowSec - 35 * 86400;

  const mockPayments = [
    {
      id: 'pay_Recent99PassAbc',
      order_id: 'order_Recent99OrderAbc',
      amount: 9900,
      currency: 'INR',
      status: 'captured',
      created_at: bought4DaysAgo,
      contact: '+91 98765 43210',
      email: 'customer@example.com',
      vpa: '9876543210@ybl',
      acquirer_data: { rrn: '434519283746' },
    },
    {
      id: 'pay_OldExpiredPass99',
      order_id: 'order_OldExpiredOrder',
      amount: 9900,
      currency: 'INR',
      status: 'captured',
      created_at: expired35DaysAgo,
      contact: '+919999988888',
      email: 'old@example.com',
      acquirer_data: { rrn: '111122223333' },
    },
  ];

  globalThis.fetch = async (reqUrl) => {
    const u = String(reqUrl);
    if (u.includes('/v1/payments/pay_Recent99PassAbc')) {
      return new Response(JSON.stringify(mockPayments[0]), { status: 200 });
    }
    if (u.includes('/v1/payments/pay_OldExpiredPass99')) {
      return new Response(JSON.stringify(mockPayments[1]), { status: 200 });
    }
    if (u.includes('/v1/payments?')) {
      return new Response(JSON.stringify({ items: mockPayments }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: { description: 'Not found' } }), { status: 404 });
  };

  const recover = (body, ip = '203.0.113.88') =>
    worker.fetch(
      new Request('https://audioslicelab.com/api/pro/recover', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://audioslicelab.com',
          'CF-Connecting-IP': ip,
        },
        body: JSON.stringify(body),
      }),
      env
    );

  // 1. Direct Payment ID recovery -> exact remaining 26-day expiry (bought4DaysAgo + 30d)
  const r1 = await recover({ payment_id: 'pay_Recent99PassAbc' }, '203.0.113.10');
  assert.equal(r1.status, 200);
  const d1 = await r1.json();
  assert.equal(d1.ok, true);
  assert.equal(d1.expires_at, bought4DaysAgo + 30 * 86400);
  assert.match(d1.license_key, /^ASL1-/);
  assert.match(r1.headers.get('Set-Cookie') || '', /^asl_pro_pass=/);

  // 2. Phone + 12-digit GPay/PhonePe UPI RRN recovery -> 200 OK
  const r2 = await recover({ phone: '9876543210', proof: '4345 1928 3746' }, '203.0.113.11');
  assert.equal(r2.status, 200);
  const d2 = await r2.json();
  assert.equal(d2.expires_at, bought4DaysAgo + 30 * 86400);

  // 3. Phone + Checkout Email recovery -> 200 OK
  const r3 = await recover({ phone: '+91-9876543210', proof: 'Customer@Example.com' }, '203.0.113.12');
  assert.equal(r3.status, 200);

  // 4. Rejects phone-derived VPA guessing (9876543210@ybl) -> 404
  const rGuess = await recover({ phone: '9876543210', proof: '9876543210@ybl' }, '203.0.113.13');
  assert.equal(rGuess.status, 404);

  // 5. Rejects expired pass (>30 days old) -> 400
  const rExp = await recover({ payment_id: 'pay_OldExpiredPass99' }, '203.0.113.14');
  assert.equal(rExp.status, 400);

  // 6. Enforces 6 attempts/hr IP rate limit -> 429
  for (let i = 0; i < 6; i++) {
    await recover({ payment_id: 'pay_NonExistent1234' }, '203.0.113.99');
  }
  const rLimited = await recover({ payment_id: 'pay_Recent99PassAbc' }, '203.0.113.99');
  assert.equal(rLimited.status, 429);
});

test('Telegram bot /api/telegram/setup registers webhook & commands and /api/telegram/webhook answers commands, prompts, and audio drops securely', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const botToken = '123456789:AAFakeTelegramBotTokenValue987654';
  const env = makeEnv(defaultPro, {
    TELEGRAM_BOT_TOKEN: ` "${botToken}" `,
    ADSGRAM_BLOCK_ID: 'int-9876',
    ASSETS: {
      fetch: async () =>
        new Response(
          JSON.stringify({
            brand: { siteUrl: 'https://audioslicelab.com' },
            monetization: { pro: defaultPro },
          }),
          { status: 200 }
        ),
    },
  });

  const tgCalls = [];
  let registeredSecret = '';
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    const method = u.split('/').pop();
    const payload = opts && opts.body ? JSON.parse(opts.body) : {};
    tgCalls.push({ method, payload });
    if (method === 'getMe') {
      return new Response(JSON.stringify({ ok: true, result: { username: 'AudioSliceLabBot' } }), { status: 200 });
    }
    if (method === 'setWebhook') {
      registeredSecret = payload.secret_token;
      return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
  };

  // 1. Setup registers webhook, 11 commands, and Open Studio Mini App button without leaking token
  const setupRes = await worker.fetch(new Request('https://audioslicelab.com/api/telegram/setup'), env);
  assert.equal(setupRes.status, 200);
  const setupData = await setupRes.json();
  assert.equal(setupData.ok, true);
  assert.equal(setupData.bot_username, '@AudioSliceLabBot');
  assert.equal(setupData.commands_registered, 11);
  assert.equal(JSON.stringify(setupData).includes(botToken), false);
  assert.ok(registeredSecret.length >= 32);

  // 2. Rejects unsigned/forged webhook requests with 401
  const badHook = await worker.fetch(
    new Request('https://audioslicelab.com/api/telegram/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'wrong' },
      body: JSON.stringify({ message: { chat: { id: 42, type: 'private' }, text: '/start' } }),
    }),
    env
  );
  assert.equal(badHook.status, 401);

  const postHook = (update) =>
    worker.fetch(
      new Request('https://audioslicelab.com/api/telegram/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': registeredSecret,
        },
        body: JSON.stringify(update),
      }),
      env
    );

  // 3. /start sends private web_app Mini App keyboard (?tg=1)
  tgCalls.length = 0;
  const startRes = await postHook({
    message: { chat: { id: 101, type: 'private' }, from: { first_name: 'Abhinay' }, text: '/start' },
  });
  assert.equal(startRes.status, 200);
  assert.equal(tgCalls[0].method, 'sendMessage');
  assert.match(tgCalls[0].payload.text, /Abhinay/);
  assert.equal(
    tgCalls[0].payload.reply_markup.inline_keyboard[0][0].web_app.url,
    'https://audioslicelab.com/vocal-remover-karaoke-maker?tg=1'
  );

  // 4. Natural-language prompt matches Sangeet Medley tool
  tgCalls.length = 0;
  await postHook({
    message: {
      chat: { id: 101, type: 'private' },
      from: { first_name: 'Abhinay' },
      text: 'how can I combine songs for wedding sangeet dance?',
    },
  });
  assert.equal(
    tgCalls[0].payload.reply_markup.inline_keyboard[0][0].web_app.url,
    'https://audioslicelab.com/dance-song-mashup-maker?tg=1'
  );

  // 5. Forwarded voice note suggests voice tools
  tgCalls.length = 0;
  await postHook({
    message: {
      chat: { id: 101, type: 'private' },
      from: { first_name: 'Abhinay' },
      voice: { file_id: 'voice_123', duration: 12 },
    },
  });
  assert.match(tgCalls[0].payload.text, /voice note/);
  assert.equal(
    tgCalls[0].payload.reply_markup.inline_keyboard[0][0].web_app.url,
    'https://audioslicelab.com/whatsapp-opus-to-mp3?tg=1'
  );
});

test('Telegram Mini App /api/telegram/stage-download stages HTTPS attachment and sends MP3 to verified user chat', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const botToken = '9110813114:AAFakeDownloadBotTokenForTest123';
  const env = makeEnv(defaultPro, {
    TELEGRAM_BOT_TOKEN: botToken,
    ASSETS: {
      fetch: async () =>
        new Response(
          JSON.stringify({
            brand: { siteUrl: 'https://audioslicelab.com' },
            monetization: { pro: defaultPro },
          }),
          { status: 200 }
        ),
    },
  });

  const sentForms = [];
  globalThis.fetch = async (url, opts) => {
    const method = String(url).split('/').pop();
    sentForms.push({ method, body: opts.body });
    return new Response(JSON.stringify({ ok: true, result: { message_id: 55 } }), { status: 200 });
  };

  // Sign Telegram WebApp initData using official HMAC-SHA256("WebAppData", botToken)
  const nowSec = Math.floor(Date.now() / 1000);
  const userJson = JSON.stringify({ id: 778899, first_name: 'Abhinay' });
  const rawParams = new URLSearchParams({
    auth_date: String(nowSec),
    query_id: 'AAHdF6IQAAAAAN0XohDhrOrc',
    user: userJson,
  });
  const pairs = Array.from(rawParams.entries()).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const dataCheckString = pairs.map(([k, v]) => `${k}=${v}`).join('\n');
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const validHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
  rawParams.set('hash', validHash);

  const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0xff, 0xfb, 0x90, 0x64]);

  // 1. Valid signed initData stages file AND sends MP3 directly to user's bot chat
  const stageRes = await worker.fetch(
    new Request('https://audioslicelab.com/api/telegram/stage-download?filename=song_karaoke_192kbps.mp3', {
      method: 'POST',
      headers: {
        Origin: 'https://audioslicelab.com',
        'Content-Type': 'audio/mpeg',
        'X-Telegram-Init-Data': rawParams.toString(),
      },
      body: mp3Bytes,
    }),
    env
  );
  assert.equal(stageRes.status, 200);
  const stageData = await stageRes.json();
  assert.equal(stageData.ok, true);
  assert.equal(stageData.sent_to_chat, true);
  assert.equal(sentForms.length, 1);
  assert.equal(sentForms[0].method, 'sendAudio');
  assert.equal(sentForms[0].body.get('chat_id'), '778899');
  assert.match(stageData.download_url, /^https:\/\/audioslicelab\.com\/api\/telegram\/download\/[a-f0-9]{32}\/song_karaoke_192kbps\.mp3$/);

  // 2. HEAD + GET serve exact binary attachment for Telegram.WebApp.downloadFile()
  const headRes = await worker.fetch(new Request(stageData.download_url, { method: 'HEAD' }), env);
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('Content-Disposition'), 'attachment; filename="song_karaoke_192kbps.mp3"');

  const dlRes = await worker.fetch(new Request(stageData.download_url), env);
  assert.equal(dlRes.status, 200);
  assert.equal(dlRes.headers.get('Content-Type'), 'audio/mpeg');
  const downloaded = new Uint8Array(await dlRes.arrayBuffer());
  assert.deepEqual(Array.from(downloaded), Array.from(mp3Bytes));

  // 3. Forged initData never calls sendAudio, but still stages HTTPS download link
  sentForms.length = 0;
  const forgedParams = new URLSearchParams(rawParams);
  forgedParams.set('hash', '0'.repeat(64));
  const stageRes2 = await worker.fetch(
    new Request('https://audioslicelab.com/api/telegram/stage-download?filename=clip.mp3', {
      method: 'POST',
      headers: {
        Origin: 'https://audioslicelab.com',
        'X-Telegram-Init-Data': forgedParams.toString(),
      },
      body: mp3Bytes,
    }),
    env
  );
  const stageData2 = await stageRes2.json();
  assert.equal(stageData2.ok, true);
  assert.equal(stageData2.sent_to_chat, false);
  assert.equal(sentForms.length, 0);
});
