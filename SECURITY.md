# Security policy

Report vulnerabilities privately through
[GitHub private vulnerability reporting](https://github.com/AbhinayKrishna1/puremp3/security/advisories/new)
if enabled. Otherwise contact the repository maintainers privately to arrange
a secure channel. Do not publish live license keys, access tokens, database
files, contact messages, or signing secrets in issues.

## Trust boundaries

- Media decoding, DSP, MP3 encoding, and ZIP creation run locally in the browser.
  The backend has no audio-upload endpoint. Supported media formats depend on
  the browser's decoders. Do not process untrusted media in an outdated browser.
- The public configuration is trusted operator-controlled content. Some fields
  render as HTML or URLs; never populate them from customers or an untrusted CMS.
  Never put credentials or license keys in public configuration.
- The backend, filesystem administrators, and TLS reverse proxy are trusted.
  There is no remote license-administration endpoint. Filesystem access allows
  issuing/revoking licenses and reading contact messages.
- Pro licensing validates entitlements, not payment. An operator must verify
  payment before issuing a key. There is no demo key, auto-provisioning,
  client-only activation, or offline verification fallback.
- All audio features are delivered as JavaScript. A user can modify browser
  code/state to bypass local UI gates. This design cannot enforce unbypassable
  paid audio processing; genuinely protected services would require separate
  server-side authorization on every protected operation.

## Implemented controls

- Random 256-bit license keys; only SHA-256 hashes stored in the new `licenses`
  table. Access tokens contain a key hash, deadline, and full HMAC-SHA256
  signature, not the raw key. Tokens last at most one hour and verification
  checks the database for revocation and license expiry. Batch actions reverify.
  There is no token renewal endpoint; reactivation requires the original key.
- Signing secrets persist privately in the data directory unless supplied via
  `APP_HMAC_SECRET` (minimum 32 characters). Startup refuses weak/unreadable
  secrets instead of silently generating a replacement.
- SQLite connections have bounded busy waits, close explicitly, roll back failed
  transactions, and use parameterized SQL. WAL supports concurrent requests.
  The database and newly created secret files have mode 0600; newly created
  data directories have mode 0700. Existing directories need operator review.
  Startup rejects database/data paths inside the public static directory.
- API bodies require JSON objects, a single valid Content-Length, valid UTF-8,
  and no duplicate fields/non-finite constants. Bodies are bounded (64 KiB by
  default), field types/lengths and tool IDs are checked, and invalid input is
  rejected rather than silently coerced or truncated.
- Static paths are URL-decoded and resolved before containment checks. Hidden
  paths, traversal, backslashes, and symlinks outside the public directory are
  rejected. Unknown paths return 404, not a success-shaped SPA response.
- Exact canonical Host validation; same-origin checks for browser mutations;
  no CORS allow-all responses. Forwarded Host/Proto are never trusted.
  CSP, nosniff, anti-framing, referrer, and permissions headers apply to success
  and error responses; configured HTTPS origins receive HSTS.
- License POSTs share a 10/minute per-address limit; other POSTs share 60/minute.
  Rate-window storage is bounded and request sockets time out after 10 seconds.
  Forwarded client addresses are not trusted. Behind a proxy, users therefore
  share the proxy's limits. Limits reset on restart and do not replace edge
  abuse protection.
- Encoder script version and subresource integrity are pinned. The default CSP
  permits only same-origin scripts and jsDelivr, same-origin API connections,
  and blob media. Inline styles remain allowed for dynamic waveform/progress UI.
  AdSense is disabled by default and blocked by this CSP: enabling third-party
  ads requires a deliberate CSP/privacy review as well as configuration changes.

## Operations and residual risks

Use the [deployment guide](docs/DEPLOYMENT.md). Do not expose the standard-library
HTTP server directly to the Internet; terminate TLS, limit concurrent connections,
request sizes/rates, and slow clients at a reverse proxy/firewall. This is a
single-instance SQLite application, not a distributed authentication service.
Usage counters are unauthenticated approximate telemetry, not billing evidence.
Contact submission is unauthenticated and may receive spam; apply edge controls.

The browser stores its bearer token in local storage, so same-origin XSS or a
compromised extension can steal it. Do not embed untrusted scripts or HTML.
Clear browser storage on shared devices. HTTPS is required in production.
The jsDelivr request exposes ordinary network metadata to that third party,
but does not send audio. Keep legal/privacy copy accurate for your deployment.

Protect and encrypt backups; they contain contact names, email addresses,
messages, license hashes, and the signing secret. Define a contact-message
retention/deletion policy before collecting real messages. Do not expose the
data directory through a static server or include it in images/commits.

Legacy `pro_licenses` records are not trusted or migrated, and old demo/signed
tokens no longer work. Existing tables are retained to avoid deleting operator
data. Reissue legitimate licenses and handle legacy data under your retention
policy. Rotate a compromised signing secret and restart the service to invalidate
all outstanding tokens; revoke compromised license keys separately.
