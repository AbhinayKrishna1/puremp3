/**
 * Submits all canonical Audio Slice Lab URLs from app-config.json to IndexNow
 * (instant indexing across Bing, DuckDuckGo, ChatGPT Search, Perplexity, and Yandex).
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const config = JSON.parse(await readFile(path.join(root, 'public/config/app-config.json'), 'utf8'));

const brand = config.brand || {};
const siteUrl = (brand.siteUrl || 'https://audioslicelab.com').replace(/\/+$/, '');
const key = String(brand.indexNowKey || '').trim();
if (!key) {
  console.error('No brand.indexNowKey configured in app-config.json');
  process.exit(1);
}

const host = new URL(siteUrl).host;
const urlList = [
  `${siteUrl}/`,
  ...(config.tools || []).map((t) => `${siteUrl}${t.slug}`),
  ...(config.legalPages || []).map((p) => `${siteUrl}${p.slug}`),
];

const res = await fetch('https://api.indexnow.org/indexnow', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json; charset=utf-8' },
  body: JSON.stringify({
    host,
    key,
    keyLocation: `${siteUrl}/${key}.txt`,
    urlList,
  }),
});

console.log(`IndexNow response: HTTP ${res.status} (${urlList.length} URLs submitted for ${host})`);
if (!res.ok && res.status !== 202) {
  process.exit(1);
}
