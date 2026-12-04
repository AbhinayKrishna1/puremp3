import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const defaultRoot = fileURLToPath(new URL('../', import.meta.url));
const rootArgIdx = process.argv.indexOf('--root');
const root = rootArgIdx !== -1 && process.argv[rootArgIdx + 1]
  ? path.resolve(process.argv[rootArgIdx + 1])
  : defaultRoot;

function escapeHTML(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonLd(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c');
}

function buildHomeJsonLd(brand, tools, siteUrl) {
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite',
        name: brand.name || 'Audio Slice Lab',
        url: `${siteUrl}/`,
        description: brand.metaDescription || brand.heroLead || '',
      },
      {
        '@type': 'WebApplication',
        name: brand.name || 'Audio Slice Lab',
        url: `${siteUrl}/`,
        applicationCategory: 'MultimediaApplication',
        operatingSystem: 'Any (Web Browser)',
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'INR' },
        featureList: tools.map((t) => t.title),
      },
    ],
  };
}

function buildToolJsonLd(tool, brand, siteUrl) {
  const fullUrl = `${siteUrl}${tool.slug}`;
  const graph = [
    {
      '@type': 'SoftwareApplication',
      name: tool.title,
      url: fullUrl,
      applicationCategory: 'MultimediaApplication',
      operatingSystem: 'Any (Web Browser)',
      description: tool.metaDescription || tool.subtitle || '',
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'INR' },
    },
    {
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: brand.name || 'Audio Slice Lab', item: `${siteUrl}/` },
        { '@type': 'ListItem', position: 2, name: tool.title, item: fullUrl },
      ],
    },
  ];

  const faqs = tool.seoGuide && Array.isArray(tool.seoGuide.faqs) ? tool.seoGuide.faqs : [];
  if (faqs.length) {
    graph.push({
      '@type': 'FAQPage',
      mainEntity: faqs.map((f) => ({
        '@type': 'Question',
        name: f.q,
        acceptedAnswer: { '@type': 'Answer', text: f.a },
      })),
    });
  }

  return { '@context': 'https://schema.org', '@graph': graph };
}

function renderStaticBentoLinks(tools) {
  return tools
    .map(
      (t, idx) => `
      <a href="${escapeHTML(t.slug)}" class="tool-bento-card" data-open-tool="${escapeHTML(t.id)}" data-tone="${escapeHTML(t.tone || 'blue')}" data-idx="${idx}">
        <div>
          <div class="row-between">
            <span class="tool-card-badge ${t.popular ? 'popular' : ''}">${escapeHTML(t.badge || t.category)}</span>
          </div>
          <h2 class="tool-card-title">${escapeHTML(t.shortName)}</h2>
          <p class="tool-card-desc">${escapeHTML(t.subtitle)}</p>
        </div>
        <div class="tool-card-footer">
          <span>${escapeHTML(t.formats || t.category)}</span>
        </div>
      </a>`
    )
    .join('');
}

function renderStaticToolGuide(tool, allTools) {
  const guide = tool.seoGuide;
  if (!guide) return '';

  const stepsHtml = (guide.steps || [])
    .map(
      (s, i) => `
      <li>
        <span class="guide-step-number" aria-hidden="true">${String(i + 1).padStart(2, '0')}</span>
        <h3>${escapeHTML(s.title)}</h3>
        <p>${escapeHTML(s.text)}</p>
      </li>`
    )
    .join('');

  const faqsHtml = (guide.faqs || [])
    .map(
      (f) => `
      <section class="guide-faq">
        <h3>${escapeHTML(f.q)}</h3>
        <p>${escapeHTML(f.a)}</p>
      </section>`
    )
    .join('');

  const related = (guide.relatedIds || [])
    .map((id) => allTools.find((t) => t.id === id))
    .filter(Boolean);

  const relatedHtml = related.length
    ? `
      <section class="guide-section" aria-labelledby="related-tools-heading">
        <div class="guide-section-heading">
          <span class="guide-kicker">Continue Your Workflow</span>
          <h2 id="related-tools-heading">Related Audio Tools</h2>
        </div>
        <div class="related-tools-grid">
          ${related
            .map(
              (rel) => `
            <a href="${escapeHTML(rel.slug)}" class="choice-card related-tool-card" data-related-tool="${escapeHTML(rel.id)}">
              <div class="row-between">
                <strong class="text-sm">${escapeHTML(rel.shortName)}</strong>
              </div>
              <div class="text-xs text-muted">${escapeHTML(rel.subtitle)}</div>
            </a>`
            )
            .join('')}
        </div>
      </section>`
    : '';

  return `
    <header class="guide-header">
      <span class="guide-kicker">${escapeHTML(guide.kicker || tool.category)}</span>
      <h2 id="tool-guide-heading">${escapeHTML(guide.heading || tool.title)}</h2>
      <p>${escapeHTML(guide.intro || tool.subtitle)}</p>
    </header>
    <section class="guide-section" aria-labelledby="tool-steps-heading">
      <div class="guide-section-heading">
        <span class="guide-kicker">Quick Steps</span>
        <h2 id="tool-steps-heading">How to use ${escapeHTML(tool.shortName)}</h2>
      </div>
      <ol class="guide-steps">${stepsHtml}</ol>
    </section>
    <section class="guide-section" aria-labelledby="tool-faq-heading">
      <div class="guide-section-heading">
        <span class="guide-kicker">Common Questions</span>
        <h2 id="tool-faq-heading">Frequently asked questions</h2>
      </div>
      <div class="guide-faq-grid">${faqsHtml}</div>
    </section>
    ${relatedHtml}
  `;
}

function injectHeadSeo(template, { title, description, fullUrl, jsonLd, adsenseClientId, footerLinksHtml }) {
  let html = template;
  html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHTML(title)}</title>`);
  html = html.replace(
    /<meta id="meta-description" name="description" content="[^"]*"\s*\/>/,
    `<meta id="meta-description" name="description" content="${escapeHTML(description)}" />`
  );
  html = html.replace(
    /<link id="canonical-link" rel="canonical" href="[^"]*"\s*\/>/,
    `<link id="canonical-link" rel="canonical" href="${escapeHTML(fullUrl)}" />`
  );
  html = html.replace(
    /<meta id="og-title" property="og:title" content="[^"]*"\s*\/>/,
    `<meta id="og-title" property="og:title" content="${escapeHTML(title)}" />`
  );
  html = html.replace(
    /<meta id="og-description" property="og:description" content="[^"]*"\s*\/>/,
    `<meta id="og-description" property="og:description" content="${escapeHTML(description)}" />`
  );
  html = html.replace(
    /<meta id="og-url" property="og:url" content="[^"]*"\s*\/>/,
    `<meta id="og-url" property="og:url" content="${escapeHTML(fullUrl)}" />`
  );
  if (adsenseClientId) {
    html = html.replace(
      /<meta id="adsense-account-meta" name="google-adsense-account" content="[^"]*"\s*\/>/,
      `<meta id="adsense-account-meta" name="google-adsense-account" content="${escapeHTML(adsenseClientId)}" />`
    );
  }
  html = html.replace(
    /<script id="seo-jsonld" type="application\/ld\+json">[\s\S]*?<\/script>/,
    `<script id="seo-jsonld" type="application/ld+json">${safeJsonLd(jsonLd)}</script>`
  );
  if (footerLinksHtml) {
    html = html.replace(
      '<div id="footer-links" class="footer-links"></div>',
      `<div id="footer-links" class="footer-links">${footerLinksHtml}</div>`
    );
  }
  return html;
}

const publicDir = path.join(root, 'public');
const template = await readFile(path.join(publicDir, 'index.html'), 'utf8');
const config = JSON.parse(await readFile(path.join(publicDir, 'config/app-config.json'), 'utf8'));

const brand = config.brand || {};
const tools = config.tools || [];
const legalPages = config.legalPages || [];
const brandName = brand.name || 'Audio Slice Lab';
const siteUrl = (brand.siteUrl || 'https://audioslicelab.com').replace(/\/+$/, '');
const adsenseClientId = config.monetization?.adsense?.clientId || '';
const footerLinksHtml = legalPages
  .map((p) => `<a href="${escapeHTML(p.slug)}" data-legal-id="${escapeHTML(p.id)}">${escapeHTML(p.title)}</a>`)
  .join('');

// 1. Pre-render Home index.html (with crawlable h1 + 11 <a href> tool cards + WebApplication JSON-LD)
const homeTitle = `${brandName} — ${brand.heroHeading || ''}`;
const homeDesc = brand.metaDescription || brand.heroLead || '';
let homeHtml = injectHeadSeo(template, {
  title: homeTitle,
  description: homeDesc,
  fullUrl: `${siteUrl}/`,
  jsonLd: buildHomeJsonLd(brand, tools, siteUrl),
  adsenseClientId,
  footerLinksHtml,
});
homeHtml = homeHtml.replace(
  '<h1 id="hero-heading" class="hero-heading"></h1>',
  `<h1 id="hero-heading" class="hero-heading">${escapeHTML(brand.heroHeading || '')}</h1>`
);
homeHtml = homeHtml.replace(
  '<p id="hero-lead" class="hero-lead"></p>',
  `<p id="hero-lead" class="hero-lead">${escapeHTML(brand.heroLead || '')}</p>`
);
homeHtml = homeHtml.replace(
  '<div id="tools-bento-grid" class="tools-bento-grid"></div>',
  `<div id="tools-bento-grid" class="tools-bento-grid">${renderStaticBentoLinks(tools)}</div>`
);
await writeFile(path.join(publicDir, 'index.html'), homeHtml, 'utf8');

// 2. Pre-render all 11 Tool Pages as flat public/<slug>.html (HTTP 200 clean URLs on Cloudflare Static Assets)
for (const tool of tools) {
  const cleanName = tool.slug.replace(/^\/+/, '');
  if (!cleanName) continue;

  const toolTitle = `${tool.title} — ${brandName}`;
  const toolDesc = tool.metaDescription || tool.subtitle || '';
  const fullUrl = `${siteUrl}${tool.slug}`;

  let toolHtml = injectHeadSeo(template, {
    title: toolTitle,
    description: toolDesc,
    fullUrl,
    jsonLd: buildToolJsonLd(tool, brand, siteUrl),
    adsenseClientId,
    footerLinksHtml,
  });

  toolHtml = toolHtml.replace('<section id="view-home">', '<section id="view-home" class="hidden">');
  toolHtml = toolHtml.replace('<section id="view-workspace" class="hidden">', '<section id="view-workspace">');
  toolHtml = toolHtml.replace(
    '<a id="breadcrumb-home" class="breadcrumb-link" href="/"></a>',
    `<a id="breadcrumb-home" class="breadcrumb-link" href="/">← All ${tools.length} Tools</a>`
  );
  toolHtml = toolHtml.replace(
    '<span id="breadcrumb-cat"></span>',
    `<span id="breadcrumb-cat">${escapeHTML(tool.category)}</span>`
  );
  toolHtml = toolHtml.replace(
    '<h1 id="ws-title" class="workspace-title"></h1>',
    `<h1 id="ws-title" class="workspace-title">${escapeHTML(tool.title)}</h1>`
  );
  toolHtml = toolHtml.replace(
    '<p id="ws-subtitle" class="workspace-subtitle"></p>',
    `<p id="ws-subtitle" class="workspace-subtitle">${escapeHTML(tool.subtitle)}</p>`
  );
  toolHtml = toolHtml.replace(
    '<article id="tool-seo-guide" class="tool-seo-guide" aria-labelledby="tool-guide-heading"></article>',
    `<article id="tool-seo-guide" class="tool-seo-guide" aria-labelledby="tool-guide-heading">${renderStaticToolGuide(tool, tools)}</article>`
  );

  await writeFile(path.join(publicDir, `${cleanName}.html`), toolHtml, 'utf8');
}

// 3. Pre-render Legal Pages (public/privacy.html, public/terms.html, etc.)
for (const page of legalPages) {
  const cleanName = page.slug.replace(/^\/+/, '');
  if (!cleanName) continue;

  const pageTitle = `${page.title} — ${brandName}`;
  const pageDesc =
    (Array.isArray(page.paragraphs) && page.paragraphs[0]) ||
    `${page.title} for ${brandName} — private browser-based audio engineering suite.`;
  const fullUrl = `${siteUrl}${page.slug}`;

  let legalHtml = injectHeadSeo(template, {
    title: pageTitle,
    description: pageDesc.slice(0, 160),
    fullUrl,
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: pageTitle,
      url: fullUrl,
      description: pageDesc.slice(0, 160),
    },
    adsenseClientId,
    footerLinksHtml,
  });

  const staticLegalBody = page.isContactForm
    ? `<p>Have a question, feature request, or licensing inquiry regarding ${escapeHTML(brandName)}? Send us a message below.</p>`
    : (page.paragraphs || []).map((p) => `<p>${escapeHTML(p)}</p>`).join('');

  legalHtml = legalHtml.replace(
    '<div id="legal-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true">',
    '<div id="legal-modal" class="modal-backdrop" role="dialog" aria-modal="true">'
  );
  legalHtml = legalHtml.replace(
    '<h2 id="legal-modal-title" class="text-lg font-extrabold"></h2>',
    `<h2 id="legal-modal-title" class="text-lg font-extrabold">${escapeHTML(page.title)}</h2>`
  );
  legalHtml = legalHtml.replace(
    '<div id="legal-modal-body" class="stack-sm text-sm text-secondary sub-divider"></div>',
    `<div id="legal-modal-body" class="stack-sm text-sm text-secondary sub-divider">${staticLegalBody}</div>`
  );

  await writeFile(path.join(publicDir, `${cleanName}.html`), legalHtml, 'utf8');
}

console.log(`Pre-rendered SEO HTML for homepage, ${tools.length} tool routes, and ${legalPages.length} legal routes.`);
