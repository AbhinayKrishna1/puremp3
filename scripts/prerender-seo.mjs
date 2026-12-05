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

function replaceSlot(html, slotName, innerHtml) {
  const re = new RegExp(`<!-- SEO:${slotName} -->[\\s\\S]*?<!-- \\/SEO:${slotName} -->`);
  if (re.test(html)) {
    return html.replace(re, `<!-- SEO:${slotName} -->${innerHtml}<!-- /SEO:${slotName} -->`);
  }
  return html;
}

function buildHomeJsonLd(brand, tools, siteUrl, ogImageUrl) {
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
        image: ogImageUrl,
        applicationCategory: 'MultimediaApplication',
        operatingSystem: 'Any (Web Browser)',
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'INR' },
        featureList: tools.map((t) => t.title),
      },
    ],
  };
}

function buildToolJsonLd(tool, brand, siteUrl, ogImageUrl) {
  const fullUrl = `${siteUrl}${tool.slug}`;
  const graph = [
    {
      '@type': 'SoftwareApplication',
      name: tool.title,
      url: fullUrl,
      image: ogImageUrl,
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

function renderStaticStripNav(tools, activeToolId = null, isHome = false) {
  let links = `<a href="/" class="strip-tab ${isHome ? 'active' : ''}" data-nav="home">All Tools</a>`;
  links += tools
    .map(
      (t) =>
        `<a href="${escapeHTML(t.slug)}" class="strip-tab ${activeToolId === t.id ? 'active' : ''}" data-tool="${escapeHTML(t.id)}">${escapeHTML(t.shortName)}</a>`
    )
    .join('');
  return `<nav id="tool-strip" class="tool-strip" aria-label="Audio Tools">${links}</nav>`;
}

function renderStaticSidebarNav(tools, activeToolId = null, isHome = false) {
  const categories = [];
  for (const t of tools) {
    if (t.category && !categories.includes(t.category)) categories.push(t.category);
  }
  let inner = `<a href="/" class="sidebar-nav-btn ${isHome ? 'active' : ''}" data-nav="home"><span class="truncate">All Tools</span></a>`;
  for (const cat of categories) {
    inner += `<div class="sidebar-group-title">${escapeHTML(cat)}</div>`;
    inner += tools
      .filter((t) => t.category === cat)
      .map(
        (t) =>
          `<a href="${escapeHTML(t.slug)}" class="sidebar-nav-btn ${activeToolId === t.id ? 'active' : ''}" data-tool="${escapeHTML(t.id)}"><span class="truncate">${escapeHTML(t.shortName)}</span></a>`
      )
      .join('');
  }
  return `<aside id="desktop-sidebar" class="desktop-sidebar" aria-label="Tool Directory">${inner}</aside>`;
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

function injectHeadAndShellSeo(
  template,
  {
    title,
    description,
    fullUrl,
    ogImageUrl,
    jsonLd,
    adsenseClientId,
    brandName,
    brandTagline,
    footerLinksHtml,
    stripNavHtml,
    sidebarNavHtml,
    robotsDirective = '',
  }
) {
  let html = template;
  html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHTML(title)}</title>`);
  html = html.replace(
    /<meta id="meta-description" name="description" content="[^"]*"\s*\/>/,
    `<meta id="meta-description" name="description" content="${escapeHTML(description)}" />`
  );
  html = html.replace(/<meta name="robots" content="[^"]*"\s*\/>\s*/g, '');
  if (robotsDirective) {
    html = html.replace(
      /<link id="canonical-link"/,
      `<meta name="robots" content="${escapeHTML(robotsDirective)}" />\n  <link id="canonical-link"`
    );
  }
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
  html = html.replace(
    /<meta id="og-image" property="og:image" content="[^"]*"\s*\/>/,
    `<meta id="og-image" property="og:image" content="${escapeHTML(ogImageUrl)}" />`
  );
  html = html.replace(
    /<meta id="og-image-alt" property="og:image:alt" content="[^"]*"\s*\/>/,
    `<meta id="og-image-alt" property="og:image:alt" content="${escapeHTML(title)}" />`
  );
  html = html.replace(
    /<meta id="twitter-title" name="twitter:title" content="[^"]*"\s*\/>/,
    `<meta id="twitter-title" name="twitter:title" content="${escapeHTML(title)}" />`
  );
  html = html.replace(
    /<meta id="twitter-description" name="twitter:description" content="[^"]*"\s*\/>/,
    `<meta id="twitter-description" name="twitter:description" content="${escapeHTML(description)}" />`
  );
  html = html.replace(
    /<meta id="twitter-image" name="twitter:image" content="[^"]*"\s*\/>/,
    `<meta id="twitter-image" name="twitter:image" content="${escapeHTML(ogImageUrl)}" />`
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
  html = html.replace(
    /<div id="brand-title" class="brand-title">[\s\S]*?<\/div>/,
    `<div id="brand-title" class="brand-title">${escapeHTML(brandName)}</div>`
  );
  html = html.replace(
    /<div id="brand-sub" class="brand-sub">[\s\S]*?<\/div>/,
    `<div id="brand-sub" class="brand-sub">${escapeHTML(brandTagline)}</div>`
  );
  if (stripNavHtml) {
    html = replaceSlot(html, 'STRIP', stripNavHtml);
  }
  if (sidebarNavHtml) {
    html = replaceSlot(html, 'SIDEBAR', sidebarNavHtml);
  }
  if (footerLinksHtml) {
    html = replaceSlot(
      html,
      'FOOTER_LINKS',
      `<div id="footer-links" class="footer-links">${footerLinksHtml}</div>`
    );
  }
  return html;
}

function stripHomeDuplicateContentForSubpage(html) {
  let out = html;
  out = out.replace(/<section id="view-home"(?:\s+class="hidden")?>/, '<section id="view-home" class="hidden">');
  out = out.replace(
    /<(?:h1|div) id="hero-heading" class="hero-heading">[\s\S]*?<\/(?:h1|div)>/,
    '<div id="hero-heading" class="hero-heading"></div>'
  );
  out = out.replace(
    /<p id="hero-lead" class="hero-lead">[\s\S]*?<\/p>/,
    '<p id="hero-lead" class="hero-lead"></p>'
  );
  out = replaceSlot(out, 'BENTO', '<div id="tools-bento-grid" class="tools-bento-grid"></div>');
  out = replaceSlot(out, 'HOME_GUIDE', '');
  return out;
}

const publicDir = path.join(root, 'public');
const template = await readFile(path.join(publicDir, 'index.html'), 'utf8');
const config = JSON.parse(await readFile(path.join(publicDir, 'config/app-config.json'), 'utf8'));

const brand = config.brand || {};
const tools = config.tools || [];
const legalPages = config.legalPages || [];
const brandName = brand.name || 'Audio Slice Lab';
const brandTagline = brand.tagline || '';
const siteUrl = (brand.siteUrl || 'https://audioslicelab.com').replace(/\/+$/, '');
const ogImagePath = brand.ogImage || '/images/og-cover.png';
const ogImageUrl = ogImagePath.startsWith('http') ? ogImagePath : `${siteUrl}${ogImagePath}`;
const adsenseClientId = config.monetization?.adsense?.clientId || '';
const footerLinksHtml = legalPages
  .map((p) => `<a href="${escapeHTML(p.slug)}" data-legal-id="${escapeHTML(p.id)}">${escapeHTML(p.title)}</a>`)
  .join('');

// 1. Pre-render Home index.html (single H1, crawlable nav + Bento cards + WebApplication JSON-LD)
const homeTitle = `${brandName} — ${brand.heroHeading || ''}`;
const homeDesc = brand.metaDescription || brand.heroLead || '';
let homeHtml = injectHeadAndShellSeo(template, {
  title: homeTitle,
  description: homeDesc,
  fullUrl: `${siteUrl}/`,
  ogImageUrl,
  jsonLd: buildHomeJsonLd(brand, tools, siteUrl, ogImageUrl),
  adsenseClientId,
  brandName,
  brandTagline,
  footerLinksHtml,
  stripNavHtml: renderStaticStripNav(tools, null, true),
  sidebarNavHtml: renderStaticSidebarNav(tools, null, true),
});
homeHtml = homeHtml.replace(/<section id="view-home"(?:\s+class="hidden")?>/, '<section id="view-home">');
homeHtml = homeHtml.replace(/<section id="view-workspace"(?:\s+class="hidden")?>/, '<section id="view-workspace" class="hidden">');
homeHtml = homeHtml.replace(
  /<(?:h1|div) id="hero-heading" class="hero-heading">[\s\S]*?<\/(?:h1|div)>/,
  `<h1 id="hero-heading" class="hero-heading">${escapeHTML(brand.heroHeading || '')}</h1>`
);
homeHtml = homeHtml.replace(
  /<p id="hero-lead" class="hero-lead">[\s\S]*?<\/p>/,
  `<p id="hero-lead" class="hero-lead">${escapeHTML(brand.heroLead || '')}</p>`
);
homeHtml = replaceSlot(
  homeHtml,
  'BENTO',
  `<div id="tools-bento-grid" class="tools-bento-grid">${renderStaticBentoLinks(tools)}</div>`
);
// Ensure hidden #ws-title on homepage is a <div> so homepage has strictly 1 <h1>
homeHtml = homeHtml.replace(
  /<(?:h1|div) id="ws-title" class="workspace-title">[\s\S]*?<\/(?:h1|div)>/,
  '<div id="ws-title" class="workspace-title"></div>'
);
await writeFile(path.join(publicDir, 'index.html'), homeHtml, 'utf8');

// 2. Pre-render all Tool Pages as flat public/<slug>.html (strictly 1 <h1>, zero homepage boilerplate, full link mesh)
for (const tool of tools) {
  const cleanName = tool.slug.replace(/^\/+/, '');
  if (!cleanName) continue;

  const toolTitle = `${tool.title} — ${brandName}`;
  const toolDesc = tool.metaDescription || tool.subtitle || '';
  const fullUrl = `${siteUrl}${tool.slug}`;

  let toolHtml = injectHeadAndShellSeo(template, {
    title: toolTitle,
    description: toolDesc,
    fullUrl,
    ogImageUrl,
    jsonLd: buildToolJsonLd(tool, brand, siteUrl, ogImageUrl),
    adsenseClientId,
    brandName,
    brandTagline,
    footerLinksHtml,
    stripNavHtml: renderStaticStripNav(tools, tool.id, false),
    sidebarNavHtml: renderStaticSidebarNav(tools, tool.id, false),
  });

  toolHtml = stripHomeDuplicateContentForSubpage(toolHtml);
  toolHtml = toolHtml.replace(/<section id="view-workspace"(?:\s+class="hidden")?>/, '<section id="view-workspace">');
  toolHtml = toolHtml.replace(
    /<a id="breadcrumb-home" class="breadcrumb-link" href="\/">[\s\S]*?<\/a>/,
    `<a id="breadcrumb-home" class="breadcrumb-link" href="/">← All ${tools.length} Tools</a>`
  );
  toolHtml = toolHtml.replace(
    /<span id="breadcrumb-cat">[\s\S]*?<\/span>/,
    `<span id="breadcrumb-cat">${escapeHTML(tool.category)}</span>`
  );
  toolHtml = toolHtml.replace(
    /<(?:h1|div) id="ws-title" class="workspace-title">[\s\S]*?<\/(?:h1|div)>/,
    `<h1 id="ws-title" class="workspace-title">${escapeHTML(tool.title)}</h1>`
  );
  toolHtml = toolHtml.replace(
    /<p id="ws-subtitle" class="workspace-subtitle">[\s\S]*?<\/p>/,
    `<p id="ws-subtitle" class="workspace-subtitle">${escapeHTML(tool.subtitle)}</p>`
  );
  toolHtml = toolHtml.replace(
    /<div id="dropzone-formats" class="text-sm text-muted stack-xs">[\s\S]*?<\/div>/,
    `<div id="dropzone-formats" class="text-sm text-muted stack-xs">${escapeHTML(tool.formats || '')}</div>`
  );
  toolHtml = toolHtml.replace(
    /<article id="tool-seo-guide" class="tool-seo-guide" aria-labelledby="tool-guide-heading">[\s\S]*?<\/article>/,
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

  let legalHtml = injectHeadAndShellSeo(template, {
    title: pageTitle,
    description: pageDesc.slice(0, 160),
    fullUrl,
    ogImageUrl,
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: pageTitle,
      url: fullUrl,
      description: pageDesc.slice(0, 160),
    },
    adsenseClientId,
    brandName,
    brandTagline,
    footerLinksHtml,
    stripNavHtml: renderStaticStripNav(tools, null, false),
    sidebarNavHtml: renderStaticSidebarNav(tools, null, false),
  });

  legalHtml = stripHomeDuplicateContentForSubpage(legalHtml);
  legalHtml = legalHtml.replace(
    /<(?:h1|div) id="ws-title" class="workspace-title">[\s\S]*?<\/(?:h1|div)>/,
    '<div id="ws-title" class="workspace-title"></div>'
  );

  const staticLegalBody = page.isContactForm
    ? `<p>Have a question, feature request, or licensing inquiry regarding ${escapeHTML(brandName)}? Send us a message below.</p>`
    : (page.paragraphs || []).map((p) => `<p>${escapeHTML(p)}</p>`).join('');

  legalHtml = legalHtml.replace(
    /<div id="legal-modal" class="modal-backdrop(?:\s+hidden)?" role="dialog" aria-modal="true">/,
    '<div id="legal-modal" class="modal-backdrop" role="dialog" aria-modal="true">'
  );
  legalHtml = legalHtml.replace(
    /<h2 id="legal-modal-title" class="text-lg font-extrabold">[\s\S]*?<\/h2>/,
    `<h2 id="legal-modal-title" class="text-lg font-extrabold">${escapeHTML(page.title)}</h2>`
  );
  legalHtml = legalHtml.replace(
    /<div id="legal-modal-body" class="stack-sm text-sm text-secondary sub-divider">[\s\S]*?<\/div>/,
    `<div id="legal-modal-body" class="stack-sm text-sm text-secondary sub-divider">${staticLegalBody}</div>`
  );

  await writeFile(path.join(publicDir, `${cleanName}.html`), legalHtml, 'utf8');
}

// 4. Generate HTTP 404 page (eliminates Google Search Console Soft-404s via wrangler not_found_handling: "404-page")
let notFoundHtml = injectHeadAndShellSeo(template, {
  title: `Page Not Found (404) — ${brandName}`,
  description: `The requested page could not be found on ${brandName}. Explore all ${tools.length} free online audio & MP3 tools below.`,
  fullUrl: `${siteUrl}/404`,
  ogImageUrl,
  jsonLd: {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: `Page Not Found — ${brandName}`,
    url: `${siteUrl}/`,
  },
  adsenseClientId,
  brandName,
  brandTagline,
  footerLinksHtml,
  stripNavHtml: renderStaticStripNav(tools, null, false),
  sidebarNavHtml: renderStaticSidebarNav(tools, null, false),
  robotsDirective: 'noindex, nofollow',
});
notFoundHtml = notFoundHtml.replace(/<section id="view-home"(?:\s+class="hidden")?>/, '<section id="view-home">');
notFoundHtml = notFoundHtml.replace(/<section id="view-workspace"(?:\s+class="hidden")?>/, '<section id="view-workspace" class="hidden">');
notFoundHtml = notFoundHtml.replace(
  /<(?:h1|div) id="hero-heading" class="hero-heading">[\s\S]*?<\/(?:h1|div)>/,
  '<h1 id="hero-heading" class="hero-heading">Page Not Found (404)</h1>'
);
notFoundHtml = notFoundHtml.replace(
  /<p id="hero-lead" class="hero-lead">[\s\S]*?<\/p>/,
  `<p id="hero-lead" class="hero-lead">That link does not exist or may have moved. Choose any of our ${tools.length} audio &amp; vocal tools below.</p>`
);
notFoundHtml = replaceSlot(
  notFoundHtml,
  'BENTO',
  `<div id="tools-bento-grid" class="tools-bento-grid">${renderStaticBentoLinks(tools)}</div>`
);
notFoundHtml = replaceSlot(notFoundHtml, 'HOME_GUIDE', '');
notFoundHtml = notFoundHtml.replace(
  /<(?:h1|div) id="ws-title" class="workspace-title">[\s\S]*?<\/(?:h1|div)>/,
  '<div id="ws-title" class="workspace-title"></div>'
);
await writeFile(path.join(publicDir, '404.html'), notFoundHtml, 'utf8');

// 5. Auto-generate clean, standards-compliant sitemap.xml + robots.txt + IndexNow verification file
const sitemapUrls = [
  `${siteUrl}/`,
  ...tools.map((t) => `${siteUrl}${t.slug}`),
  ...legalPages.map((p) => `${siteUrl}${p.slug}`),
];
const sitemapXml = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ...sitemapUrls.map((loc) => `  <url>\n    <loc>${escapeHTML(loc)}</loc>\n  </url>`),
  '</urlset>',
  '',
].join('\n');
await writeFile(path.join(publicDir, 'sitemap.xml'), sitemapXml, 'utf8');

const robotsTxt = `User-agent: *\nAllow: /\n\nSitemap: ${siteUrl}/sitemap.xml\n`;
await writeFile(path.join(publicDir, 'robots.txt'), robotsTxt, 'utf8');

const indexNowKey = String(brand.indexNowKey || '').trim();
if (/^[a-f0-9]{16,64}$/i.test(indexNowKey)) {
  await writeFile(path.join(publicDir, `${indexNowKey}.txt`), `${indexNowKey}\n`, 'utf8');
}

console.log(
  `Pre-rendered SEO HTML for homepage, ${tools.length} tool routes, ${legalPages.length} legal routes, 404.html, and sitemap.xml.`
);
