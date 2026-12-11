import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('prerender-seo stamps unique canonicals, single H1s, link mesh, JSON-LD, 404, and sitemap for all routes', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'puremp3-seo-prerender-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  mkdirSync(path.join(root, 'public/config'), { recursive: true });
  copyFileSync(new URL('../../public/index.html', import.meta.url), path.join(root, 'public/index.html'));
  copyFileSync(
    new URL('../../public/config/app-config.json', import.meta.url),
    path.join(root, 'public/config/app-config.json')
  );

  const scriptPath = filePathFromUrl(new URL('../../scripts/prerender-seo.mjs', import.meta.url));
  // Run twice to prove 100% idempotency across repeated builds
  execFileSync(process.execPath, [scriptPath, '--root', root], { encoding: 'utf8' });
  const firstRunHome = readFileSync(path.join(root, 'public/index.html'), 'utf8');
  execFileSync(process.execPath, [scriptPath, '--root', root], { encoding: 'utf8' });

  const config = JSON.parse(readFileSync(path.join(root, 'public/config/app-config.json'), 'utf8'));

  // Homepage checks (strictly 1 H1, OG image, crawlable tool links, idempotent output)
  const homeHtml = readFileSync(path.join(root, 'public/index.html'), 'utf8');
  assert.equal(homeHtml, firstRunHome, 'prerender-seo.mjs must be idempotent across repeated runs');
  assert.equal((homeHtml.match(/<h1\b/g) || []).length, 1, 'Homepage must have strictly 1 <h1>');
  assert.match(homeHtml, /<link id="canonical-link" rel="canonical" href="https:\/\/audioslicelab\.com\/" \/>/);
  assert.ok(homeHtml.includes('property="og:image" content="https://audioslicelab.com/images/og-cover.png"'));
  assert.ok(homeHtml.includes('name="twitter:card" content="summary_large_image"'));
  for (const tool of config.tools) {
    assert.ok(homeHtml.includes(`href="${tool.slug}"`), `Homepage missing crawlable link for ${tool.slug}`);
  }

  // All 13 Tool Route checks (strictly 1 H1, zero homepage guide duplication, full sidebar/strip link mesh)
  const seenTitles = new Set();
  const seenDescs = new Set();
  for (const tool of config.tools) {
    const file = path.join(root, 'public', `${tool.slug.slice(1)}.html`);
    assert.ok(existsSync(file), `Expected pre-rendered HTML at ${file}`);
    const html = readFileSync(file, 'utf8');

    const escapedTitle = tool.title.replace(/&/g, '&amp;');
    assert.equal((html.match(/<h1\b/g) || []).length, 1, `Tool page ${tool.slug} must have strictly 1 <h1>`);
    assert.ok(!html.includes('class="home-guide"'), `Tool page ${tool.slug} must not duplicate homepage guide`);
    assert.ok(!html.includes('class="tool-bento-card"'), `Tool page ${tool.slug} must not duplicate homepage Bento cards`);
    assert.ok(html.includes(`<title>${escapedTitle} — Audio Slice Lab</title>`));
    assert.ok(
      html.includes(`<link id="canonical-link" rel="canonical" href="https://audioslicelab.com${tool.slug}" />`)
    );
    assert.ok(html.includes(`<h1 id="ws-title" class="workspace-title">${escapedTitle}</h1>`));
    for (const sibling of config.tools) {
      assert.ok(html.includes(`href="${sibling.slug}"`), `Tool page ${tool.slug} missing internal nav link to ${sibling.slug}`);
    }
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

  // Legal Route, Guides Hub, 6 Tutorial Guides, 404, Sitemap, IndexNow & AdSense Publisher checks
  assert.ok(homeHtml.includes('name="google-adsense-account" content="ca-pub-5964832942219527"'));
  assert.ok(homeHtml.includes('href="/privacy"'));
  assert.ok(homeHtml.includes('href="/audio-guides"'));

  const stripTagsToWords = (markup) =>
    markup
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&[a-z0-9#]+;/gi, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean).length;

  for (const tool of config.tools) {
    const file = path.join(root, 'public', `${tool.slug.slice(1)}.html`);
    const html = readFileSync(file, 'utf8');
    const guideMatch = html.match(/<article id="tool-seo-guide"[^>]*>([\s\S]*?)<\/article>/);
    assert.ok(guideMatch && stripTagsToWords(guideMatch[1]) >= 420, `Tool guide on ${tool.slug} is too thin for AdSense`);
  }

  // Guides Hub + 6 Standalone Tutorial Guides
  const hubHtml = readFileSync(path.join(root, 'public/audio-guides.html'), 'utf8');
  assert.equal((hubHtml.match(/<h1\b/g) || []).length, 1, 'Guides hub must have strictly 1 <h1>');
  assert.ok(hubHtml.includes('<link id="canonical-link" rel="canonical" href="https://audioslicelab.com/audio-guides" />'));

  assert.ok(Array.isArray(config.guides) && config.guides.length >= 6, 'Expected at least 6 standalone editorial guides');
  for (const guide of config.guides) {
    const file = path.join(root, 'public', `${guide.slug.slice(1)}.html`);
    assert.ok(existsSync(file), `Expected pre-rendered guide HTML at ${file}`);
    const html = readFileSync(file, 'utf8');
    const escapedTitle = guide.title.replace(/&/g, '&amp;');
    assert.equal((html.match(/<h1\b/g) || []).length, 1, `Guide page ${guide.slug} must have strictly 1 <h1>`);
    assert.ok(!html.includes('class="home-guide"'), `Guide page ${guide.slug} must not duplicate homepage guide`);
    assert.ok(html.includes(`<h1 id="legal-modal-title" class="workspace-title">${escapedTitle}</h1>`));
    assert.ok(
      html.includes(`<link id="canonical-link" rel="canonical" href="https://audioslicelab.com${guide.slug}" />`)
    );
    const articleMatch = html.match(/<article id="page-article-body"[^>]*>([\s\S]*?)<\/article>/);
    assert.ok(
      articleMatch && stripTagsToWords(articleMatch[1]) >= 550,
      `Tutorial ${guide.slug} must contain substantial original editorial content`
    );
  }

  // Standalone Legal & Publisher Trust Pages
  for (const legal of config.legalPages) {
    const file = path.join(root, 'public', `${legal.slug.slice(1)}.html`);
    assert.ok(existsSync(file), `Expected pre-rendered legal HTML at ${file}`);
    const html = readFileSync(file, 'utf8');
    const escapedTitle = legal.title.replace(/&/g, '&amp;');
    assert.equal((html.match(/<h1\b/g) || []).length, 1, `Legal page ${legal.slug} must have strictly 1 <h1>`);
    assert.ok(!html.includes('class="home-guide"'), `Legal page ${legal.slug} must not duplicate homepage guide`);
    assert.ok(!html.includes('id="legal-modal"'), `Legal page ${legal.slug} must be standalone, not a popup modal`);
    assert.ok(
      html.includes(`<link id="canonical-link" rel="canonical" href="https://audioslicelab.com${legal.slug}" />`)
    );
    assert.ok(html.includes('name="google-adsense-account" content="ca-pub-5964832942219527"'));
    assert.ok(html.includes(`<h1 id="legal-modal-title" class="workspace-title">${escapedTitle}</h1>`));
    if (!legal.isContactForm) {
      const articleMatch = html.match(/<article id="page-article-body"[^>]*>([\s\S]*?)<\/article>/);
      assert.ok(
        articleMatch && stripTagsToWords(articleMatch[1]) >= 350,
        `Legal page ${legal.slug} must have substantial publisher documentation`
      );
    }
  }
  const privacyHtml = readFileSync(path.join(root, 'public/privacy.html'), 'utf8');
  assert.ok(privacyHtml.includes('Google AdSense'));
  assert.ok(privacyHtml.includes('adssettings.google.com'));

  const notFoundHtml = readFileSync(path.join(root, 'public/404.html'), 'utf8');
  assert.ok(notFoundHtml.includes('name="robots" content="noindex, nofollow"'));
  assert.equal((notFoundHtml.match(/<h1\b/g) || []).length, 1);

  const sitemapXml = readFileSync(path.join(root, 'public/sitemap.xml'), 'utf8');
  assert.ok(sitemapXml.includes('<loc>https://audioslicelab.com/</loc>'));
  assert.ok(sitemapXml.includes('<loc>https://audioslicelab.com/audio-guides</loc>'));
  for (const tool of config.tools) {
    assert.ok(sitemapXml.includes(`<loc>https://audioslicelab.com${tool.slug}</loc>`));
  }
  for (const guide of config.guides) {
    assert.ok(sitemapXml.includes(`<loc>https://audioslicelab.com${guide.slug}</loc>`));
  }
  for (const legal of config.legalPages) {
    assert.ok(sitemapXml.includes(`<loc>https://audioslicelab.com${legal.slug}</loc>`));
  }

  const indexNowKey = config.brand.indexNowKey;
  assert.ok(indexNowKey && existsSync(path.join(root, 'public', `${indexNowKey}.txt`)));
});

function filePathFromUrl(u) {
  return decodeURIComponent(u.pathname);
}
