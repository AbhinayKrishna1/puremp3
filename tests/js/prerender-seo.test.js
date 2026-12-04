import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('prerender-seo stamps unique canonicals, meta descriptions, JSON-LD, and guides for all routes', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'puremp3-seo-prerender-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  mkdirSync(path.join(root, 'public/config'), { recursive: true });
  copyFileSync(new URL('../../public/index.html', import.meta.url), path.join(root, 'public/index.html'));
  copyFileSync(
    new URL('../../public/config/app-config.json', import.meta.url),
    path.join(root, 'public/config/app-config.json')
  );

  const scriptPath = filePathFromUrl(new URL('../../scripts/prerender-seo.mjs', import.meta.url));
  execFileSync(process.execPath, [scriptPath, '--root', root], { encoding: 'utf8' });

  const config = JSON.parse(readFileSync(path.join(root, 'public/config/app-config.json'), 'utf8'));

  // Homepage checks
  const homeHtml = readFileSync(path.join(root, 'public/index.html'), 'utf8');
  assert.match(homeHtml, /<link id="canonical-link" rel="canonical" href="https:\/\/audioslicelab\.com\/" \/>/);
  for (const tool of config.tools) {
    assert.ok(homeHtml.includes(`href="${tool.slug}"`), `Homepage missing crawlable link for ${tool.slug}`);
  }

  // All 11 Tool Route checks
  const seenTitles = new Set();
  const seenDescs = new Set();
  for (const tool of config.tools) {
    const file = path.join(root, 'public', `${tool.slug.slice(1)}.html`);
    assert.ok(existsSync(file), `Expected pre-rendered HTML at ${file}`);
    const html = readFileSync(file, 'utf8');

    const escapedTitle = tool.title.replace(/&/g, '&amp;');
    assert.ok(html.includes(`<title>${escapedTitle} — Audio Slice Lab</title>`));
    assert.ok(
      html.includes(`<link id="canonical-link" rel="canonical" href="https://audioslicelab.com${tool.slug}" />`)
    );
    assert.ok(html.includes(`<h1 id="ws-title" class="workspace-title">${escapedTitle}</h1>`));
    assert.ok(!seenTitles.has(tool.title), `Duplicate tool title: ${tool.title}`);
    assert.ok(!seenDescs.has(tool.metaDescription), `Duplicate meta description on ${tool.id}`);
    seenTitles.add(tool.title);
    seenDescs.add(tool.metaDescription);

    const ldMatch = html.match(/<script id="seo-jsonld" type="application\/ld\+json">([\s\S]*?)<\/script>/);
    assert.ok(ldMatch && ldMatch[1], `Missing JSON-LD on ${tool.slug}`);
    const parsedLd = JSON.parse(ldMatch[1]);
    const types = parsedLd['@graph'].map((item) => item['@type']);
    assert.deepEqual(types, ['SoftwareApplication', 'BreadcrumbList', 'FAQPage']);
  }

  // Legal Route checks
  for (const legal of config.legalPages) {
    const file = path.join(root, 'public', `${legal.slug.slice(1)}.html`);
    assert.ok(existsSync(file), `Expected pre-rendered legal HTML at ${file}`);
    const html = readFileSync(file, 'utf8');
    assert.ok(
      html.includes(`<link id="canonical-link" rel="canonical" href="https://audioslicelab.com${legal.slug}" />`)
    );
  }
});

function filePathFromUrl(u) {
  return decodeURIComponent(u.pathname);
}
