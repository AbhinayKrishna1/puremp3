# PureMP3 Studio — 100% Dynamic Config-Driven Audio Suite

Zero external packages (`pip` / `npm` / `ffmpeg`) required. Every tool, SEO URL, bitrate option, DSP preset, pricing plan, AdSense slot, and legal page is driven dynamically from one configuration file: `public/config/app-config.json`.

## 1. Run Locally

```bash
python3 server.py
```

Optional CLI flags & environment overrides:
- `--host 0.0.0.0 --port 9000` (or `HOST` / `PORT` env vars; `--port 0` auto-picks any free port)
- `APP_CONFIG_PATH`, `APP_DATA_DIR`, `APP_DB_PATH`, `APP_HMAC_SECRET`, `APP_DEMO_PRO_KEY`

## 2. Customize Anything Without Touching Code
Edit `public/config/app-config.json` to dynamically change:
- **`brand`:** App name, logo image path (`logo`), fallback text mark (`mark`), hero copy, and footer text. Remove `logo` to use the text mark instead.
- **`monetization`:** Pro plans & checkout URLs, demo key (`PUREMP3-PRO-DEMO`), Google AdSense `clientId` + slot IDs, and Affiliate card
- **`audioDefaults`:** Accepted formats, bitrate tiers (`128 / 192 / 320 kbps` or add new tiers), initial clip ratios, medley crossfades, and DSP presets
- **`tools` & `legalPages`:** Add, rename, or reorder tools—both the frontend UI and Python `/sitemap.xml` + SEO URL router update automatically!

## 3. Deploy for ₹0/Month (Cloudflare Pages)
Upload the `public/` directory directly to **Cloudflare Pages** (**Workers & Pages → Upload assets**).
