# Deployment

## Requirements and topology

Use Python 3.11+ or Docker with Compose v2 (`--wait` support). Install
`requirements.txt` for native Python deployments; no native FFmpeg installation
is required. For native/static deployments,
run `npm ci && npm run prepare:ffmpeg` once using Node 22+, then deploy the
generated `public/vendor/ffmpeg/` and `public/vendor/ffmpeg-core/` directories
alongside the other public assets. They are gitignored, not committed binaries.
The Docker build prepares these in a separate Node stage; the runtime stays
Python-only. Check that your host supports the approximately 31 MB WASM asset.
Deploy **one app process/replica** with a local persistent SQLite
volume, behind a TLS reverse proxy. Do not put SQLite WAL files on network
filesystems, share a volume across hosts, or horizontally scale this deployment.

The free audio tools can run as static assets, but static Cloudflare assets/Pages
hosting does not implement the APIs. Full licensing, usage counters, and contact
storage require this Python backend at the same origin as the frontend.

For Cloudflare Workers Builds, set the build command to
`npm ci && npm run build:cloudflare`, the deploy command to
`npx wrangler deploy`, and `NODE_VERSION=22` in build environment variables.
The build copies the browser wrapper and worker locally, but configures the
WASM binary to load from pinned jsDelivr because its 31 MB size exceeds the
25 MiB Cloudflare asset limit. The build removes any stale generated local WASM
from the output. If a custom CSP is configured, allow same-origin workers,
`'wasm-unsafe-eval'`, and connections to `https://cdn.jsdelivr.net`. The
single-threaded build does not require COOP/COEP.

## Local Docker smoke check

```sh
docker compose config --quiet
docker compose up --build --wait --wait-timeout 120
curl --fail http://127.0.0.1:8080/api/health
docker compose exec app id
docker compose restart
curl --fail http://127.0.0.1:8080/api/stats/summary
```

The image runs as UID/GID 10001, not root. Compose mounts the named
`puremp3-data` volume at `/data`, makes the root filesystem read-only, drops
capabilities, prohibits privilege escalation, and bounds memory/process/CPU
usage. Only the host loopback interface exposes port 8080.
The image health check verifies a database-backed endpoint.

`docker compose down` stops the app but retains its data volume. Do not use
volume-deleting commands unless you intend to irreversibly lose licenses,
messages, statistics, and the persisted signing secret.

For a bind mount instead of the named volume, create a private directory owned
by UID/GID 10001. Back up existing data and check permissions first; do not make
the directory world-writable to work around ownership errors.

## HTTPS production origin

Set `APP_BASE_URL` to the public origin, without a path or trailing slash:

```sh
APP_BASE_URL=https://audio.example.com docker compose up --build --wait
```

Set this consistently on every subsequent Compose invocation, typically through
a private deployment `.env` file containing `APP_BASE_URL=https://audio.example.com`.
The app validates Host against that exact origin, uses it for sitemap links and
browser Origin checks, and sends HSTS for HTTPS. Accessing it with a different
hostname/port returns 400. Do not set an HTTPS origin before TLS is actually
available. HSTS is one year; validate your domain/TLS deployment first.

Example Nginx server block (replace domain and certificate paths):

```nginx
server {
    listen 443 ssl;
    server_name audio.example.com;
    ssl_certificate /etc/letsencrypt/live/audio.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/audio.example.com/privkey.pem;

    client_max_body_size 64k;
    client_header_timeout 10s;
    client_body_timeout 10s;
    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host audio.example.com;
        proxy_connect_timeout 5s;
        proxy_read_timeout 15s;
        proxy_send_timeout 15s;
    }
}
```

Configure an HTTP-to-HTTPS redirect separately and add appropriate Nginx
`limit_req`/`limit_conn` zones or equivalent edge controls for your traffic.
Block unknown virtual hosts at the edge. Restrict the backend port to loopback
or a private network. Do not expose the data volume through Nginx.

The backend ignores forwarded Host/Proto/client-IP headers. All proxied users
share the proxy IP's built-in limits (10 license POSTs and 60 other POSTs per
minute). Size edge policies and deployment expectations accordingly; don't
disable limits or trust arbitrary forwarded addresses to work around this.

## Environment and CLI

| Setting | Default | Notes |
| --- | --- | --- |
| `HOST`, `PORT` | `127.0.0.1`, `8080` | Container binds `0.0.0.0`; CLI `--host`/`--port` override. Port 0 chooses a free port. |
| `APP_BASE_URL` | Actual bound HTTP origin | Container defaults to `http://127.0.0.1:8080`; set the public HTTPS origin behind a proxy. |
| `APP_PUBLIC_DIR` | Repository `public/` | Trusted static asset root. |
| `APP_CONFIG_PATH` | Public root's `config/app-config.json` | Must contain a valid object. Restart after edits. |
| `APP_DATA_DIR` | Repository `data/` | Container uses `/data`; persist and protect it. |
| `APP_DB_PATH` | Data directory's `app.sqlite3` | Include SQLite `-wal`/`-shm` sidecars in storage planning. |
| `APP_HMAC_SECRET` | Persisted random `/data/.hmac_secret` | Optional secret-manager injection; at least 32 characters, randomly generated, never committed. |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Unset | Configure both for Python checkout; inject privately or use the gitignored `.env`. Compose passes both into the container. |
| `APP_MAX_JSON_BYTES` | `65536` | Allowed range 1-1048576; align the reverse-proxy body limit. |

Use the same data/config environment for the running service and administration:

```sh
docker compose exec app python server.py issue-license --plan "30-Day Pro Pass" --days 30
docker compose exec app python server.py revoke-license
```

The issuance command prints the random key once. Deliver it securely and keep
an appropriate secure record if you need to revoke it later; the database cannot
recover plaintext keys. The revocation command prompts without echoing the key
or placing it in shell history. There is no HTTP admin API or payment-provider
webhook. Python checkout verifies the signature and checks captured payment
details against a stored order before issuing a license. The database and
signing secret must be backed up together: rotating the signing secret prevents
recovery of previously issued checkout keys from payment retries. If the
browser never receives the payment response, reconcile it manually with
Razorpay. The Cloudflare Worker checkout is not replay-safe and must not be used
for payment fulfillment without a persistent, replay-safe implementation.

Tokens expire after one hour (or earlier if the license expires); users enter
their original key again to reactivate. Revocation is checked on verification
and before each batch. Already-running local work is not remotely stopped.

## Daily retention

The Python service automatically clears all `contact_messages` and `tool_stats`
rows at **00:00 UTC** each day (normally within 60 seconds). All license records,
including revoked/expired licenses, and the signing secret are preserved. No
cron package, system FFmpeg, or additional Python dependency is required.

Restart the service after deploying the update. Initial schema setup records
the current UTC day, so the first purge occurs at the next midnight rather than
immediately. A `daily_cleanup` marker is committed with each purge. After downtime,
the next service startup catches up once; same-day restarts do not delete newer
messages or counters again. Cleanup failures are rolled back, logged, and retried
within one minute. Monitor logs for `Daily UTC cleanup completed` and failures.

Usage summaries now reset daily and are not lifetime statistics. The schedule
is UTC regardless of the host timezone. Logical row deletion does not securely
erase SQLite/WAL remnants or remove data from backups; manage encrypted backup
retention separately.

## Backups, upgrades, and recovery

1. Back up the database using SQLite's online backup API (not a raw copy of only
   the live `.sqlite3` file). For a native deployment, for example:

   ```sh
   .venv/bin/python -c "import sqlite3; source = sqlite3.connect('data/app.sqlite3'); target = sqlite3.connect('/secure-backups/puremp3.sqlite3'); source.backup(target); target.close(); source.close()"
   ```

   Create the backup directory privately beforehand and adapt paths to your
   environment. For containers, run the same API with a mounted private backup
   destination. Alternatively stop the app before taking a filesystem snapshot
   of the entire data volume. Encrypt backups and test restores.
2. Back up the persisted signing secret alongside the database, or preserve the
   external secret-manager version. Restore both to retain existing tokens.
   Never write secrets to public artifacts/logs.
3. Before upgrading, run all README test commands and the Compose smoke check.
   Save the old image/version and a verified backup. New schema initialization
   is additive/idempotent; there is no destructive automatic migration.
4. Rebuild/recreate the app without deleting its data volume. Verify health,
   license activation/verification, contact submission, and a real audio
   conversion. Rebuild regularly for base-image security updates; pin reviewed
   image digests in managed production releases.
5. To roll back, stop the new app, deploy the previous image, and restore the
   matching database/secret snapshot if necessary. Test rollback off production.

The old demo `pro_licenses` table remains unused. Demo keys and old tokens are
invalidated; manually reissue genuine licenses. Do not automatically promote
legacy demo rows or delete old tables without reviewing retained data.

## Troubleshooting

- **400 Invalid Host / 403 Origin:** use the exact configured public origin and
  preserve its Host at the proxy. The health check supplies the configured Host
  even though it connects over container loopback.
- **503 database unavailable:** inspect server logs, volume permissions, free
  disk space, and lock contention. Busy waits are bounded to five seconds.
  Do not ignore SQLite errors or move a live WAL database between hosts.
- **429:** retry after the response's Retry-After interval; review shared proxy
  IP limits and edge abuse controls.
- **MOV/other container cannot decode:** run `npm ci && npm run prepare:ffmpeg`
  and restart the Python server/refresh the browser. Confirm that the same-origin
  worker JS and `ffmpeg-core.wasm` return 200 (WASM must use `application/wasm`),
  and that your proxy preserves the app CSP permitting same-origin workers and
  `wasm-unsafe-eval`. For Cloudflare builds check the jsDelivr WASM request and
  allow that origin in `connect-src`. The single-thread build does not need COOP/COEP.
  Files without audio, unsupported/encrypted codecs, timeouts, and memory
  exhaustion can still fail explicitly. All extraction remains browser-side;
  internal WAV/PCM is never offered as a replacement for MP3 output.
- **MP3 encoding unavailable:** check jsDelivr access, browser CSP/SRI errors,
  and content blockers. A blocked or failed encoder deliberately produces no
  download. No WAV fallback exists.
- **Pro/contact fail on static hosting:** deploy the backend. Network errors
  must not be interpreted as activation or successful message delivery.
- **Ads do not load:** ads are disabled and the default CSP blocks their
  third-party origins. Review security/privacy and explicitly update the policy
  before enabling advertising.
