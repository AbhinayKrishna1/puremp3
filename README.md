# Audio Slice Lab

Config-driven audio editing and MP3 conversion in the browser. Audio is never
uploaded. The Python standard-library backend provides configuration, usage
counters, contact-message storage, and server-validated Pro licenses.

## Run locally

Requires Python 3.11+ and Node 22+. No native FFmpeg installation is needed.
Install the Python dependencies and prepare the browser FFmpeg assets:

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
npm ci
npm run prepare:ffmpeg
.venv/bin/python server.py
# Open http://127.0.0.1:8080 (use this exact origin)
```

These commands are for you to run; dependency declarations alone do not download
the browser engine. Restart an already-running Python server after updating its
CSP headers, then refresh the page.

The app tries the fast native browser decoder first. If that rejects a MOV or
another container/codec, it loads the self-hosted **single-threaded FFmpeg/WASM**
worker on demand and extracts its first audio track, entirely in browser memory.
The approximately 31 MB WASM asset is served from `public/vendor/`, not a
third-party runtime CDN. No audio is uploaded. Node is needed only for asset
preparation, not to run the prepared application; no system FFmpeg is installed.

MOV support still requires an audio track and a codec supported by the bundled
FFmpeg build. Damaged/encrypted files, memory exhaustion, and decoding timeouts
produce explicit errors. Large phone videos can be slow or exceed browser memory.
The worker and temporary files are discarded after each decode. Missing assets
produce a setup error rather than silently pretending the file is supported.

The intermediate PCM/WAV is only an internal decoding step, **not a download
fallback**. Final output remains MP3:

MP3 encoding uses the pinned, integrity-checked lamejs 1.2.1 browser script from
jsDelivr. If the encoder cannot load or fails, conversion reports an error;
it never silently substitutes WAV output.

Customize branding, tools, URLs, DSP presets, legal copy, and plan descriptions
in [app-config.json](public/config/app-config.json). Restart the backend after
editing configuration. Keep configuration trusted: some display fields contain
HTML. Set each plan's `amountPaise` alongside its matching `priceDisplay`;
the Python backend uses the configured amount, not a browser-supplied price.

## Razorpay checkout

Put `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` in a private, gitignored `.env`
file or inject them as environment variables. Environment variables take
precedence. Restart the Python server after changing credentials. The key ID is
public; the secret must remain server-side. Configure automatic capture in
Razorpay: the server issues a Pro license only after validating the signature
and confirming the payment is captured for the stored order and amount.

Use Razorpay test-mode credentials and test payment details to test checkout:
open the Pro dialog, select a plan, pay, and save the displayed Pro key. If
verification fails after payment, retry it in the same browser tab instead of
paying again. Keep the payment ID for support; closing the tab can lose pending
verification details. There is no webhook or automatic recovery if checkout
closes before the browser receives a successful payment response.

This checkout implementation applies to the Python backend. The existing
Cloudflare Worker checkout is not covered by these protections; do not use it
for payments until it has persistent, replay-safe fulfillment.

## Pro licenses

There are no demo keys or offline activation. Issue a license after independently
verifying a purchase:

```sh
python3 server.py issue-license --plan "30-Day Pro Pass" --days 30
python3 server.py revoke-license
# The revoke command prompts privately for the key.
```

Manually issued keys are printed once and stored only as SHA-256 hashes.
Checkout keys are derived from the order and the server signing secret so retries
return the same key; only their hashes are stored. Deliver and retain keys
securely. Signed one-hour access tokens are checked against SQLite on verification
and before batch processing; expiry and revocation fail closed. After a token
expires, enter the license key again. Client-side feature controls are not DRM:
users control their browser and all audio processing is local.

## Daily database cleanup

The running Python service permanently clears **contact messages and usage
counters at midnight UTC** (within 60 seconds under normal operation).
**All licenses are preserved**, including expired/revoked records. Usage totals
therefore describe the current UTC day, not lifetime conversions.

The first rollout schedules the first purge for the next UTC midnight; it does
not immediately wipe existing records. A persisted date marker prevents duplicate
purges after restarts, and missed cleanups run when the service next starts.
Cleanup is transactional; failures roll back, are logged, and retry within one
minute. Restart the backend after updating to enable the scheduler.

This removes database rows, not backup copies or guaranteed forensic remnants
in SQLite/WAL storage. Apply a separate backup retention policy.

## Tests

Requires Node 22+ for asset preparation and development tests.

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python -m unittest discover -s tests -p 'test_*.py' -v
npm ci
npm run prepare:ffmpeg
npm test
npx playwright install chromium
PYTHON=.venv/bin/python npm run test:browser
```

The HTTP integration tests use temporary databases and ephemeral ports. Chromium
tests run the real backend and encoder with synthetic audio; the pinned encoder
fixture is served from the test-only npm dependency, so tests do not require CDN
access. Browser tests use port 18765 by default (`PUREMP3_TEST_PORT` overrides it)
and clean their temporary data. The real MOV/WASM integration test generates a
MOV fixture in the browser, extracts its audio, and checks non-silent MP3 output.
It is explicitly skipped if browser assets have not been prepared; mock fallback
and missing-asset tests still run. CI prepares assets and runs that real test.
CI runs Python 3.11/3.14 tests, Node tests,
Chromium integration tests, and a Docker Compose persistence/health smoke test.

## Code layout

- [app.js](public/js/app.js): bootstrap only.
- [state.js](public/js/state.js), [configuration.js](public/js/configuration.js):
  shared state and defaults.
- [shell.js](public/js/shell.js), [navigation.js](public/js/navigation.js),
  [events.js](public/js/events.js): shell, tool views, routing, and event binding.
- [media.js](public/js/media.js), [processing.js](public/js/processing.js),
  [downloads.js](public/js/downloads.js): selection, waveform/clip editors,
  processing orchestration, and object-URL lifecycle.
- [api.js](public/js/api.js), [backend.js](public/js/backend.js),
  [dialogs.js](public/js/dialogs.js): API transport, license/theme/telemetry state,
  and Pro/legal/contact dialogs.
- [audio-engine.js](public/js/audio-engine.js): standalone Web Audio DSP, MP3,
  and ZIP engine; preserves the `PureAudioEngine` browser API.
- [ffmpeg-decoder.js](public/js/ffmpeg-decoder.js): lazy browser-only decode
  fallback with serialized workers, timeouts, and in-memory cleanup.
- [prepare-ffmpeg.mjs](scripts/prepare-ffmpeg.mjs): copies pinned npm browser
  modules and WASM into generated, gitignored static assets.
- [server.py](server.py): HTTP API, SQLite transactions, and local license CLI.

Modules use native ES imports without a bundler. Cross-module functions are
invoked after bootstrap; shared mutable state lives only in the state module.

## Deployment and security

```sh
docker compose up --build --wait
# Open http://127.0.0.1:8080
```

See [deployment instructions](docs/DEPLOYMENT.md) for HTTPS, persistent storage,
configuration, backups, upgrades, and license administration, and the
[security policy](SECURITY.md) for the trust model and reporting.

### Cloudflare build

For a Git-connected Worker, use **Workers & Pages → your Worker → Settings →
Builds**:

- Build command: `npm ci && npm run build:cloudflare`
- Deploy command: `npx wrangler deploy`
- Build environment variable: `NODE_VERSION=22`

Commit and push these changes to trigger a build. The build prepares the wrapper
and worker from npm and serves the oversized WASM from pinned jsDelivr because
Cloudflare static assets have a 25 MiB per-file limit. It removes only the
generated local `public/vendor/ffmpeg-core/ffmpeg-core.wasm` if present.
The CDN receives network metadata but no selected audio. A custom CSP must allow
`connect-src https://cdn.jsdelivr.net` alongside `'self'`; workers must be allowed
from `'self'` and WASM compilation allowed via `'wasm-unsafe-eval'`.

Static hosting (including Cloudflare assets/Pages) can serve the free local
audio tools, but **does not run Python, SQLite, licensing, or contact APIs**.
Deploy the backend/container for the full application. An assets-only Wrangler
configuration is not a full-stack deployment.

The stock `@ffmpeg/core` package declares GPL-2.0-or-later; the JS wrapper is MIT.
Review upstream licenses and corresponding-source obligations before distributing
public builds. Generated notices do not replace those obligations. See the
[upstream licensing FAQ](https://ffmpegwasm.netlify.app/docs/faq/#what-is-the-license-of-ffmpegwasm).
