import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import worker from '../../src/worker.js';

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
    { id: 'india', amountPaise: 9900 },
    { id: 'global', amountPaise: 49900 },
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

  const env = makeEnv(
    { ...defaultPro, freeAiMinutesPerDay: 10, proAiMinutesPerDay: 50 },
    { MODAL_API_SECRET: 'modal_super_secret_123' }
  );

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
  assert.match(freeData1.ticket, /^\d+\.[a-f0-9]{64}$/);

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
