# PureMP3 Studio

Config-driven audio editing and MP3 conversion in the browser. Audio is never
uploaded. The Python standard-library backend provides configuration, usage
counters, contact-message storage, and server-validated Pro licenses.

## Run locally

Requires Python 3.11+. No Python packages, Node runtime, or FFmpeg are needed
to run the application.

```sh
python3 server.py
# Open http://127.0.0.1:8080 (use this exact origin)
```

MP3 encoding uses the pinned, integrity-checked lamejs 1.2.1 browser script from
jsDelivr. If the encoder cannot load or fails, conversion reports an error;
it never silently substitutes WAV output.

Customize branding, tools, URLs, DSP presets, legal copy, and plan descriptions
in [app-config.json](public/config/app-config.json). Restart the backend after
editing configuration. Keep configuration trusted: some display fields contain
HTML. Pricing and checkout links are presentation only, not payment fulfillment.

## Pro licenses

There are no demo keys or offline activation. Issue a license after independently
verifying a purchase:

```sh
python3 server.py issue-license --plan "30-Day Pro Pass" --days 30
python3 server.py revoke-license
# The revoke command prompts privately for the key.
```

Keys are printed once, stored only as SHA-256 hashes, and must be delivered
securely. Signed one-hour access tokens are checked against SQLite on verification
and before batch processing; expiry and revocation fail closed. After a token
expires, enter the license key again. Client-side feature controls are not DRM:
users control their browser and all audio processing is local.

## Tests

Requires Node 22+ for development tests only.

```sh
python3 -m venv .venv
.venv/bin/python -m unittest discover -s tests -p 'test_*.py' -v
npm ci
npm test
npx playwright install chromium
PYTHON=.venv/bin/python npm run test:browser
```

The HTTP integration tests use temporary databases and ephemeral ports. Chromium
tests run the real backend and encoder with synthetic audio; the pinned encoder
fixture is served from the test-only npm dependency, so tests do not require CDN
access. Browser tests use port 18765 by default (`PUREMP3_TEST_PORT` overrides it)
and clean their temporary data. CI runs Python 3.11/3.14 tests, Node tests,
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

Static hosting (including Cloudflare assets/Pages) can serve the free local
audio tools, but **does not run Python, SQLite, licensing, or contact APIs**.
Deploy the backend/container for the full application. An assets-only Wrangler
configuration is not a full-stack deployment.
