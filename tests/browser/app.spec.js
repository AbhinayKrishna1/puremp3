import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const config = JSON.parse(readFileSync('public/config/app-config.json', 'utf8'));
const encoder = readFileSync('node_modules/lamejs/lame.min.js', 'utf8');
const python = process.env.PYTHON || 'python3';
const licenseEnv = {
  ...process.env,
  APP_DATA_DIR: process.env.PUREMP3_E2E_DATA_DIR,
  APP_DB_PATH: path.join(process.env.PUREMP3_E2E_DATA_DIR, 'app.sqlite3'),
};

function wave() {
  const rate = 44100;
  const length = rate * 2;
  const buffer = Buffer.alloc(44 + length * 2);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(length * 2, 40);
  for (let i = 0; i < length; i++) {
    buffer.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / rate) * 12000), 44 + i * 2);
  }
  return { name: 'tone.wav', mimeType: 'audio/wav', buffer };
}

test.beforeEach(async ({ page }) => {
  await page.route('https://cdn.jsdelivr.net/**', (route) => route.fulfill({
    contentType: 'application/javascript',
    headers: { 'Access-Control-Allow-Origin': '*' },
    body: encoder,
  }));
  page.on('pageerror', (error) => { throw error; });
});

test('checkout reports failures and retries payment verification without a second order', async ({ page }) => {
  let orderCount = 0;
  let verificationCount = 0;
  await page.route('https://checkout.razorpay.com/v1/checkout.js', (route) => route.fulfill({
    contentType: 'application/javascript',
    body: `window.Razorpay = class {
      constructor(options) { this.options = options; window.testCheckout = this; }
      on(event, handler) { this[event] = handler; }
      open() {}
    };`,
  }));
  await page.route('**/api/razorpay/create-order', (route) => {
    orderCount += 1;
    return route.fulfill({ json: {
      order_id: 'order_test', key_id: 'rzp_test_example', amount: 9900, currency: 'INR',
    } });
  });
  await page.route('**/api/razorpay/verify-payment', (route) => {
    verificationCount += 1;
    expect(route.request().postDataJSON()).toEqual({
      razorpay_order_id: 'order_test', razorpay_payment_id: 'pay_test', razorpay_signature: 'abc',
    });
    if (verificationCount === 1) return route.fulfill({ status: 500, json: { error: 'Temporary failure' } });
    return route.fulfill({ json: {
      ok: true, token: 'test-token', license_key: 'test-license',
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    } });
  });
  await page.goto('/');
  await page.locator('#pro-header-btn').click();
  await page.locator('#pro-razorpay-btn').click();
  await expect.poll(() => page.evaluate(() => Boolean(window.testCheckout))).toBe(true);
  await page.evaluate(() => window.testCheckout.options.modal.ondismiss());
  await expect(page.locator('#pro-feedback-msg')).toContainText('Checkout closed');
  await page.locator('#pro-razorpay-btn').click();
  await page.evaluate(() => window.testCheckout['payment.failed']({ error: { description: 'Payment declined' } }));
  await expect(page.locator('#pro-feedback-msg')).toContainText('Payment declined');
  await page.locator('#pro-razorpay-btn').click();
  await page.evaluate(() => window.testCheckout.options.handler({
    razorpay_order_id: 'order_test', razorpay_payment_id: 'pay_test', razorpay_signature: 'abc',
  }));
  await expect(page.locator('#pro-feedback-msg')).toContainText('Temporary failure');
  await expect(page.locator('#pro-razorpay-btn')).toBeDisabled();
  await page.reload();
  await page.locator('#pro-header-btn').click();
  await expect(page.locator('#pro-feedback-msg')).toContainText('verification is pending');
  await expect(page.locator('#pro-razorpay-btn')).toBeDisabled();
  await page.locator('#pro-payment-retry-btn').click();
  await expect(page.locator('#pro-feedback-msg')).toContainText('Payment successful');
  await expect(page.locator('#pro-key-input')).toHaveValue('test-license');
  expect(orderCount).toBe(3);
  expect(verificationCount).toBe(2);
});

test('modules initialize all tools, deep links, legal pages, and persistent theme', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#brand-title')).toHaveText('Audio Slice Lab');
  await expect(page.locator('#brand-mark img')).toHaveAttribute('src', '/images/logo.svg');
  await expect.poll(() => page.locator('#brand-mark img').evaluate((image) => image.naturalWidth)).toBeGreaterThan(0);
  await expect(page.locator('#brand-favicon')).toHaveAttribute('href', '/images/logo.svg');
  await expect(page.locator('#footer-copy')).toContainText('Audio Slice Lab');
  await expect(page).toHaveTitle(/^Audio Slice Lab — /);
  for (const tool of config.tools) {
    await page.locator(`[data-open-tool="${tool.id}"]`).click();
    await expect(page.locator('#ws-title')).toHaveText(tool.title);
    await expect(page).toHaveTitle(`${tool.title} — Audio Slice Lab`);
    await expect(page).toHaveURL(new RegExp(`${tool.slug}$`));
    if (tool !== config.tools.at(-1)) await page.locator('#breadcrumb-home').click();
  }
  await page.reload();
  await expect(page.locator('#ws-title')).toHaveText(config.tools.at(-1).title);
  const oldTheme = await page.locator('html').getAttribute('data-theme');
  await page.locator('#theme-toggle-btn').click();
  await page.reload();
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', oldTheme);
  await page.goto('/privacy');
  await expect(page.locator('#legal-modal-title')).toHaveText('Privacy Policy');
});

test('homepage guide remains readable on desktop and mobile and follows home navigation', async ({ page }) => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 320, height: 800 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/');
    await expect(page.locator('#brand-title')).toHaveText(config.brand.name);
    const guide = page.locator('.home-guide');
    await expect(guide).toBeVisible();
    await expect(guide.getByRole('heading', { name: 'How it works' })).toBeVisible();
    await expect(guide.getByRole('heading', { name: 'Supported formats' })).toBeVisible();
    await expect(guide.getByRole('heading', { name: 'Frequently asked questions' })).toBeVisible();
    await expect(guide.locator('.guide-steps li')).toHaveCount(3);
    await expect(guide.locator('.guide-faq')).toHaveCount(6);
    const words = (await guide.innerText()).trim().split(/\s+/).length;
    expect(words).toBeGreaterThanOrEqual(450);
    expect(words).toBeLessThanOrEqual(550);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    await page.locator('#category-filter').getByRole('button', { name: 'Convert', exact: true }).click();
    await expect(guide).toBeVisible();
    await page.locator('#theme-toggle-btn').click();
    await expect(guide).toBeVisible();
    await page.locator('[data-open-tool="mp4"]').click();
    await expect(guide).toBeHidden();
    await page.locator('#breadcrumb-home').click();
    await expect(guide).toBeVisible();
  }
});

test('real encoder produces a downloadable, non-silent, decodable MP3', async ({ page }) => {
  await page.goto('/mp4-video-to-mp3');
  await page.locator('#file-input').setInputFiles(wave());
  await expect(page.locator('#loaded-meta')).toContainText('Duration:');
  await page.locator('#convert-action-btn').click();
  await expect(page.locator('#result-panel')).toBeVisible();
  await expect(page.locator('#result-title-text')).toContainText('.mp3');
  const decoded = await page.evaluate(async () => {
    const { state } = await import('/js/state.js');
    const blob = state.mainDownloadBlob;
    const context = new AudioContext();
    try {
      const buffer = await context.decodeAudioData(await blob.arrayBuffer());
      const data = buffer.getChannelData(0);
      return { duration: buffer.duration, peak: Math.max(...data.subarray(0, 10000)) };
    } finally {
      await context.close();
    }
  });
  expect(decoded.duration).toBeGreaterThan(1.9);
  expect(decoded.duration).toBeLessThan(2.2);
  expect(decoded.peak).toBeGreaterThan(0.1);
  const downloadEvent = page.waitForEvent('download');
  await page.locator('#download-main-btn').click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toMatch(/\.mp3$/);
  expect(readFileSync(await download.path()).subarray(0, 4).toString()).not.toBe('RIFF');
});

test('encoder loading failure shows an error and never offers a WAV download', async ({ page }) => {
  await page.route('https://cdn.jsdelivr.net/**', (route) => route.abort());
  await page.goto('/mp4-video-to-mp3');
  await page.locator('#file-input').setInputFiles(wave());
  await expect(page.locator('#loaded-meta')).toContainText('Duration:');
  await page.locator('#convert-action-btn').click();
  await expect(page.locator('#error-banner')).toContainText('MP3 encoding is unavailable');
  await expect(page.locator('#result-panel')).toBeHidden();
  await expect(page.locator('#progress-panel')).toBeHidden();
  await expect(page.locator('#convert-action-btn')).toBeEnabled();
});

test('native decoding failures use the browser fallback before MP3 encoding', async ({ page }) => {
  await page.addInitScript(() => {
    const nativeDecode = AudioContext.prototype.decodeAudioData;
    let first = true;
    AudioContext.prototype.decodeAudioData = function (...args) {
      if (first) {
        first = false;
        return Promise.reject(new Error('Native container unsupported'));
      }
      return nativeDecode.apply(this, args);
    };
  });
  await page.route('**/js/ffmpeg-decoder.js', (route) => route.fulfill({
    contentType: 'application/javascript',
    body: `export async function decodeWithFFmpeg(bytes, name, onStatus) {
      window.fallbackFilename = name;
      onStatus('Extracting audio with browser FFmpeg...');
      return bytes;
    }`,
  }));
  await page.goto('/mp4-video-to-mp3');
  await page.locator('#file-input').setInputFiles({ ...wave(), name: 'container.mov' });
  await expect(page.locator('#loaded-meta')).toContainText('Duration:');
  expect(await page.evaluate(() => window.fallbackFilename)).toBe('container.mov');
  await page.locator('#convert-action-btn').click();
  await expect(page.locator('#result-title-text')).toContainText('.mp3');
});

test('unprepared FFmpeg assets give an actionable error instead of pretending MOV decoded', async ({ page }) => {
  await page.addInitScript(() => {
    AudioContext.prototype.decodeAudioData = async () => { throw new Error('Unsupported container'); };
  });
  await page.route('**/vendor/ffmpeg/index.js', (route) => route.fulfill({
    status: 404, contentType: 'text/plain', body: 'Not prepared',
  }));
  await page.goto('/mp4-video-to-mp3');
  await page.locator('#file-input').setInputFiles({ ...wave(), name: 'container.mov' });
  await expect(page.locator('#error-banner')).toContainText('npm ci && npm run prepare:ffmpeg');
  await expect(page.locator('#result-panel')).toBeHidden();
});

test('real FFmpeg worker extracts MOV audio and the app produces MP3', async ({ page }) => {
  test.skip(!existsSync('public/vendor/ffmpeg/index.js') ||
    (!existsSync('public/vendor/ffmpeg-core/ffmpeg-core.wasm') &&
     !existsSync('node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.wasm')),
    'Run npm ci && npm run prepare:ffmpeg to enable the real WASM integration test.');
  test.setTimeout(120000);
  if (existsSync('node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.wasm')) {
    await page.route('https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm/ffmpeg-core.wasm',
      (route) => route.fulfill({
        contentType: 'application/wasm',
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: readFileSync('node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.wasm'),
      }));
  }
  await page.goto('/mp4-video-to-mp3');
  const mov = await page.evaluate(async (wav) => {
    const { FFmpeg } = await import('/vendor/ffmpeg/index.js');
    const { wasmURL } = await import('/vendor/ffmpeg-core/wasm-url.js');
    const ffmpeg = new FFmpeg();
    try {
      await ffmpeg.load({
        coreURL: new URL('/vendor/ffmpeg-core/ffmpeg-core.js', location.href).href,
        wasmURL,
      });
      await ffmpeg.writeFile('tone.wav', new Uint8Array(wav));
      const code = await ffmpeg.exec(['-i', 'tone.wav', '-c:a', 'pcm_s16le', '-f', 'mov', 'tone.mov'], 30000);
      if (code !== 0) throw new Error('Could not generate the MOV test fixture');
      return Array.from(await ffmpeg.readFile('tone.mov'));
    } finally {
      ffmpeg.terminate();
    }
  }, [...wave().buffer]);
  await page.evaluate(() => {
    const nativeDecode = AudioContext.prototype.decodeAudioData;
    window.nativeDecodeAttempts = 0;
    AudioContext.prototype.decodeAudioData = function (...args) {
      if (++window.nativeDecodeAttempts === 1) return Promise.reject(new Error('Native MOV unsupported'));
      return nativeDecode.apply(this, args);
    };
  });
  await page.locator('#file-input').setInputFiles({
    name: 'real-container.mov', mimeType: 'video/quicktime', buffer: Buffer.from(mov),
  });
  await expect(page.locator('#loaded-meta')).toContainText('Duration:', { timeout: 60000 });
  expect(await page.evaluate(() => window.nativeDecodeAttempts)).toBe(2);
  await page.locator('#convert-action-btn').click();
  await expect(page.locator('#result-title-text')).toContainText('.mp3');
  const peak = await page.evaluate(async () => {
    const { state } = await import('/js/state.js');
    const context = new AudioContext();
    try {
      const decoded = await context.decodeAudioData(await state.mainDownloadBlob.arrayBuffer());
      return Math.max(...decoded.getChannelData(0).subarray(0, 10000));
    } finally {
      await context.close();
    }
  });
  expect(peak).toBeGreaterThan(0.1);
});

test('offline verification and demo activation fail closed', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('audio_suite_pro_token', 'LOCAL-PRO-123'));
  await page.route('**/api/pro/**', (route) => route.abort());
  await page.goto('/');
  await expect(page.locator('#error-banner')).toContainText('Unable to verify Pro access');
  await expect(page.locator('#pro-header-btn')).not.toHaveClass(/pro-unlocked/);
  await page.locator('#pro-header-btn').click();
  await page.locator('#pro-key-input').fill('PUREMP3-PRO-DEMO');
  await page.locator('#pro-activate-btn').click();
  await expect(page.locator('#pro-feedback-msg')).toContainText('Unable to activate Pro');
  await expect(page.locator('#pro-header-btn')).not.toHaveClass(/pro-unlocked/);
  expect(await page.evaluate(() => localStorage.getItem('audio_suite_pro_token'))).toBeNull();
});

test('issued licenses unlock batch ZIPs and revocation blocks the next batch', async ({ page }) => {
  const key = execFileSync(python, ['server.py', 'issue-license'], { env: licenseEnv, encoding: 'utf8' }).trim();
  await page.goto('/mp4-video-to-mp3');
  await page.locator('#pro-header-btn').click();
  await page.locator('#pro-key-input').fill(key);
  await page.locator('#pro-activate-btn').click();
  await expect(page.locator('#pro-header-btn')).toHaveClass(/pro-unlocked/);
  await expect(page.locator('#pro-modal')).toBeHidden();
  const files = [wave(), { ...wave(), name: 'second.wav' }];
  await page.locator('#file-input').setInputFiles(files);
  await expect(page.locator('#loaded-meta')).toContainText('Duration:');
  await page.locator('#convert-action-btn').click();
  await expect(page.locator('#result-title-text')).toContainText('.zip');
  execFileSync(python, ['-c', 'import sys, server; assert server.revoke_license(sys.stdin.read().strip())'],
    { env: licenseEnv, input: key });
  await page.locator('#convert-action-btn').click();
  await expect(page.locator('#pro-modal')).toBeVisible();
  await expect(page.locator('#pro-header-btn')).not.toHaveClass(/pro-unlocked/);
  await expect(page.locator('#result-panel')).toBeHidden();
});

test('Pro UI expires at the server token deadline', async ({ page }) => {
  await page.route('**/api/pro/activate', (route) => route.fulfill({
    json: { ok: true, token: 'test-only-token', plan: 'Test', expires_at: Math.floor(Date.now() / 1000) + 2 },
  }));
  await page.goto('/');
  await page.locator('#pro-header-btn').click();
  await page.locator('#pro-key-input').fill('test-only');
  await page.locator('#pro-activate-btn').click();
  await expect(page.locator('#pro-header-btn')).toHaveClass(/pro-unlocked/);
  await expect(page.locator('#pro-header-btn')).not.toHaveClass(/pro-unlocked/, { timeout: 5000 });
});

test('contact failures are not reported as success and retry reaches the backend', async ({ page }) => {
  await page.goto('/contact');
  await page.locator('#c-name').fill('Browser Test');
  await page.locator('#c-email').fill('test@example.com');
  await page.locator('#c-msg').fill('Integration test feedback');
  await page.route('**/api/contact', (route) => route.abort());
  await page.locator('#contact-form button').click();
  await expect(page.locator('#c-status')).toContainText('Message not sent');
  await page.unroute('**/api/contact');
  await page.locator('#contact-form button').click();
  await expect(page.locator('#c-status')).toContainText('Your message has been received');
});

test('clip inputs and media names stay text across re-rendering', async ({ page }) => {
  await page.goto('/multi-part-mp3-cutter');
  const payload = '"><img src=x onerror=alert(1)>';
  await page.locator('[data-clip-id="1"][data-field="start"]').fill(payload);
  await page.locator('#add-clip-btn').click();
  await expect(page.locator('#clip-list img')).toHaveCount(0);
  await expect(page.locator('[data-clip-id="1"][data-field="start"]')).toHaveValue(payload);
  await page.goto('/dance-song-mashup-maker');
  await page.locator('#medley-file-input').setInputFiles({ ...wave(), name: `${payload}.wav` });
  await expect(page.locator('#medley-list strong')).toHaveText(`${payload}.wav`);
  await expect(page.locator('#medley-list img')).toHaveCount(0);
});

test('multi-clip separate output still produces a ZIP with individual MP3s', async ({ page }) => {
  await page.goto('/multi-part-mp3-cutter');
  await expect(page.locator('#ws-title')).toHaveText(config.tools[0].title);
  await page.locator('#file-input').setInputFiles(wave());
  await expect(page.locator('#loaded-meta')).toContainText('Duration:');
  await page.locator('#multi-separate-btn').click();
  await page.locator('#convert-action-btn').click();
  await expect(page.locator('#result-title-text')).toContainText('.zip');
  await expect(page.locator('[data-sep-idx]')).toHaveCount(2);
});
