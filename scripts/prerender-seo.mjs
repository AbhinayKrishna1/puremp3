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

function renderStaticStripNav(tools, guides, { activeToolId = null, isHome = false, isGuides = false } = {}) {
  let links = `<a href="/" class="strip-tab ${isHome ? 'active' : ''}" data-nav="home">All Tools</a>`;
  links += tools
    .map(
      (t) =>
        `<a href="${escapeHTML(t.slug)}" class="strip-tab ${activeToolId === t.id ? 'active' : ''}" data-tool="${escapeHTML(t.id)}">${escapeHTML(t.shortName)}</a>`
    )
    .join('');
  if (guides && guides.length) {
    links += `<a href="/audio-guides" class="strip-tab ${isGuides ? 'active' : ''}" data-nav="guides">Audio Guides</a>`;
  }
  return `<nav id="tool-strip" class="tool-strip" aria-label="Audio Tools">${links}</nav>`;
}

function renderStaticSidebarNav(tools, guides, { activeToolId = null, activeGuideId = null, isHome = false, isGuidesHub = false } = {}) {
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
  if (guides && guides.length) {
    inner += `<div class="sidebar-group-title">Guides &amp; Tutorials</div>`;
    inner += `<a href="/audio-guides" class="sidebar-nav-btn ${isGuidesHub ? 'active' : ''}" data-nav="guides"><span class="truncate">All Audio Guides</span></a>`;
    inner += guides
      .map(
        (g) =>
          `<a href="${escapeHTML(g.slug)}" class="sidebar-nav-btn ${activeGuideId === g.id ? 'active' : ''}" data-guide="${escapeHTML(g.id)}"><span class="truncate">${escapeHTML(g.shortTitle || g.title)}</span></a>`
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

function renderStaticHomeGuidesHub(guides) {
  if (!guides || !guides.length) return '';
  const cards = guides
    .map(
      (g) => `
      <a href="${escapeHTML(g.slug)}" class="choice-card related-tool-card" data-open-guide="${escapeHTML(g.id)}">
        <div class="guide-meta-row">
          <span class="tool-card-badge">${escapeHTML(g.category || 'Guide')}</span>
          <span class="text-xs text-muted tabular">${escapeHTML(g.readTime || '5 min read')}</span>
        </div>
        <strong class="text-sm">${escapeHTML(g.title)}</strong>
        <div class="text-xs text-muted">${escapeHTML(g.subtitle)}</div>
      </a>`
    )
    .join('');
  return `
    <section id="home-guides-hub" class="guides-hub-section" aria-labelledby="home-guides-heading">
      <header class="guide-header">
        <span class="guide-kicker">Tutorials &amp; Audio Tips</span>
        <h2 id="home-guides-heading">Practical Audio Mixing, Karaoke &amp; Format Guides</h2>
        <p>Step-by-step guides written in plain English for wedding Sangeet medleys, singing practice, lecture cleanup, and everyday phone audio formats.</p>
      </header>
      <div class="related-tools-grid sub-divider">${cards}</div>
    </section>`;
}

function renderSectionsBodyHtml(sections = [], leadParagraphs = []) {
  const introHtml = leadParagraphs.length
    ? `<div class="editorial-prose">${leadParagraphs.map((p) => `<p>${escapeHTML(p)}</p>`).join('')}</div>`
    : '';
  const secHtml = sections
    .map(
      (sec, idx) => `
      <section class="guide-section ${!introHtml && idx === 0 ? 'editorial-section-first' : ''}">
        <div class="guide-section-heading">
          ${sec.kicker ? `<span class="guide-kicker">${escapeHTML(sec.kicker)}</span>` : ''}
          <h2>${escapeHTML(sec.heading)}</h2>
        </div>
        ${
          Array.isArray(sec.paragraphs) && sec.paragraphs.length
            ? `<div class="editorial-prose sub-divider">${sec.paragraphs.map((p) => `<p>${escapeHTML(p)}</p>`).join('')}</div>`
            : ''
        }
        ${
          Array.isArray(sec.bullets) && sec.bullets.length
            ? `<ul class="editorial-bullets">${sec.bullets.map((b) => `<li>${escapeHTML(b)}</li>`).join('')}</ul>`
            : ''
        }
      </section>`
    )
    .join('');
  return introHtml + secHtml;
}

function renderStaticToolGuide(tool, allTools, allGuides) {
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

  const deepSectionsHtml = (guide.sections || [])
    .map(
      (sec) => `
      <section class="guide-section">
        <div class="guide-section-heading">
          ${sec.kicker ? `<span class="guide-kicker">${escapeHTML(sec.kicker)}</span>` : ''}
          <h2>${escapeHTML(sec.heading)}</h2>
        </div>
        <div class="editorial-prose sub-divider">
          ${(sec.paragraphs || []).map((p) => `<p>${escapeHTML(p)}</p>`).join('')}
        </div>
        ${
          Array.isArray(sec.bullets) && sec.bullets.length
            ? `<ul class="editorial-bullets">${sec.bullets.map((b) => `<li>${escapeHTML(b)}</li>`).join('')}</ul>`
            : ''
        }
      </section>`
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

  const relatedGuides = (guide.guideIds || [])
    .map((gid) => (allGuides || []).find((g) => g.id === gid))
    .filter(Boolean);

  const relatedGuidesHtml = relatedGuides.length
    ? `
      <section class="guide-section" aria-labelledby="related-guides-heading">
        <div class="guide-section-heading">
          <span class="guide-kicker">Learn Step by Step</span>
          <h2 id="related-guides-heading">In-Depth Audio Tutorials</h2>
        </div>
        <div class="related-tools-grid">
          ${relatedGuides
            .map(
              (g) => `
            <a href="${escapeHTML(g.slug)}" class="choice-card related-tool-card" data-open-guide="${escapeHTML(g.id)}">
              <div class="row-between">
                <strong class="text-sm">${escapeHTML(g.shortTitle || g.title)}</strong>
              </div>
              <div class="text-xs text-muted">${escapeHTML(g.subtitle)}</div>
            </a>`
            )
            .join('')}
        </div>
      </section>`
    : '';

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
    ${deepSectionsHtml}
    <section class="guide-section" aria-labelledby="tool-faq-heading">
      <div class="guide-section-heading">
        <span class="guide-kicker">Common Questions</span>
        <h2 id="tool-faq-heading">Frequently asked questions</h2>
      </div>
      <div class="guide-faq-grid">${faqsHtml}</div>
    </section>
    ${relatedGuidesHtml}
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
    monetagVerification = '',
    brandName,
    brandTagline,
    footerLinksHtml,
    stripNavHtml,
    sidebarNavHtml,
    robotsDirective = '',
    ogType = 'website',
  }
) {
  let html = template;
  html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHTML(title)}</title>`);
  html = html.replace(
    /<meta property="og:type" content="[^"]*"\s*\/>/,
    `<meta property="og:type" content="${escapeHTML(ogType)}" />`
  );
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
  if (monetagVerification) {
    html = html.replace(
      /<meta id="monetag-verification-meta" name="monetag" content="[^"]*"\s*\/>/,
      `<meta id="monetag-verification-meta" name="monetag" content="${escapeHTML(monetagVerification)}" />`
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

function resetAllViewsAndHeadings(html) {
  let out = html;
  out = out.replace(/<section id="view-home"(?:\s+class="hidden")?>/, '<section id="view-home" class="hidden">');
  out = out.replace(/<section id="view-workspace"(?:\s+class="hidden")?>/, '<section id="view-workspace" class="hidden">');
  out = out.replace(/<section id="view-page"(?:\s+class="hidden")?>/, '<section id="view-page" class="hidden">');
  out = out.replace(
    /<(?:h1|div) id="hero-heading" class="hero-heading">[\s\S]*?<\/(?:h1|div)>/,
    '<div id="hero-heading" class="hero-heading"></div>'
  );
  out = out.replace(
    /<p id="hero-lead" class="hero-lead">[\s\S]*?<\/p>/,
    '<p id="hero-lead" class="hero-lead"></p>'
  );
  out = out.replace(
    /<(?:h1|div) id="ws-title" class="workspace-title">[\s\S]*?<\/(?:h1|div)>/,
    '<div id="ws-title" class="workspace-title"></div>'
  );
  out = out.replace(
    /<(?:h1|div) id="legal-modal-title" class="workspace-title">[\s\S]*?<\/(?:h1|div)>/,
    '<div id="legal-modal-title" class="workspace-title"></div>'
  );
  out = out.replace(
    /<p id="page-subtitle" class="workspace-subtitle">[\s\S]*?<\/p>/,
    '<p id="page-subtitle" class="workspace-subtitle"></p>'
  );
  out = out.replace(
    /<article id="page-article-body" class="editorial-article">[\s\S]*?<\/article>/,
    '<article id="page-article-body" class="editorial-article"></article>'
  );
  return out;
}

function stripHomeDuplicateContentForSubpage(html) {
  let out = resetAllViewsAndHeadings(html);
  out = replaceSlot(out, 'BENTO', '<div id="tools-bento-grid" class="tools-bento-grid"></div>');
  out = replaceSlot(out, 'HOME_GUIDE', '');
  out = replaceSlot(out, 'HOME_GUIDES_HUB', '<section id="home-guides-hub" class="guides-hub-section hidden" aria-labelledby="home-guides-heading"></section>');
  return out;
}

function renderStandalonePageHtml(
  template,
  {
    pageTitleTag,
    h1Title,
    subtitle,
    breadcrumbCat,
    metaDescription,
    fullUrl,
    ogImageUrl,
    jsonLd,
    adsenseClientId,
    monetagVerification = '',
    brandName,
    brandTagline,
    footerLinksHtml,
    stripNavHtml,
    sidebarNavHtml,
    toolCount,
    bodyHtml,
    ogType = 'website',
  }
) {
  let html = injectHeadAndShellSeo(template, {
    title: pageTitleTag,
    description: metaDescription,
    fullUrl,
    ogImageUrl,
    jsonLd,
    adsenseClientId,
    monetagVerification,
    brandName,
    brandTagline,
    footerLinksHtml,
    stripNavHtml,
    sidebarNavHtml,
    ogType,
  });
  html = stripHomeDuplicateContentForSubpage(html);
  html = html.replace(/<section id="view-page"(?:\s+class="hidden")?>/, '<section id="view-page">');
  html = html.replace(
    /<a id="page-breadcrumb-home" class="breadcrumb-link" href="\/">[\s\S]*?<\/a>/,
    `<a id="page-breadcrumb-home" class="breadcrumb-link" href="/">← All ${toolCount} Tools</a>`
  );
  html = html.replace(
    /<span id="page-breadcrumb-cat">[\s\S]*?<\/span>/,
    `<span id="page-breadcrumb-cat">${escapeHTML(breadcrumbCat)}</span>`
  );
  html = html.replace(
    /<(?:h1|div) id="legal-modal-title" class="workspace-title">[\s\S]*?<\/(?:h1|div)>/,
    `<h1 id="legal-modal-title" class="workspace-title">${escapeHTML(h1Title)}</h1>`
  );
  html = html.replace(
    /<p id="page-subtitle" class="workspace-subtitle">[\s\S]*?<\/p>/,
    `<p id="page-subtitle" class="workspace-subtitle">${escapeHTML(subtitle || '')}</p>`
  );
  html = html.replace(
    /<article id="page-article-body" class="editorial-article">[\s\S]*?<\/article>/,
    `<article id="page-article-body" class="editorial-article">${bodyHtml}</article>`
  );
  return html;
}

const publicDir = path.join(root, 'public');
const template = await readFile(path.join(publicDir, 'index.html'), 'utf8');
const config = JSON.parse(await readFile(path.join(publicDir, 'config/app-config.json'), 'utf8'));

const brand = config.brand || {};
const tools = config.tools || [];
const guides = config.guides || [];
const legalPages = config.legalPages || [];
const brandName = brand.name || 'Audio Slice Lab';
const brandTagline = brand.tagline || '';
const siteUrl = (brand.siteUrl || 'https://audioslicelab.com').replace(/\/+$/, '');
const ogImagePath = brand.ogImage || '/images/og-cover.png';
const ogImageUrl = ogImagePath.startsWith('http') ? ogImagePath : `${siteUrl}${ogImagePath}`;
const adsenseClientId = config.monetization?.adsense?.clientId || '';
const monetagVerification = config.monetization?.monetag?.verificationMeta || '';
const footerLinksHtml = [
  ...(guides.length ? ['<a href="/audio-guides">Audio Guides</a>'] : []),
  ...legalPages.map((p) => `<a href="${escapeHTML(p.slug)}" data-legal-id="${escapeHTML(p.id)}">${escapeHTML(p.title)}</a>`),
].join('');

// 1. Pre-render Home index.html (strictly 1 H1, crawlable nav + Bento cards + Guides hub + WebApplication JSON-LD)
const homeTitle = `${brandName} — ${brand.heroHeading || ''}`;
const homeDesc = brand.metaDescription || brand.heroLead || '';
let homeHtml = injectHeadAndShellSeo(template, {
  title: homeTitle,
  description: homeDesc,
  fullUrl: `${siteUrl}/`,
  ogImageUrl,
  jsonLd: buildHomeJsonLd(brand, tools, siteUrl, ogImageUrl),
  adsenseClientId,
  monetagVerification,
  brandName,
  brandTagline,
  footerLinksHtml,
  stripNavHtml: renderStaticStripNav(tools, guides, { isHome: true }),
  sidebarNavHtml: renderStaticSidebarNav(tools, guides, { isHome: true }),
});
homeHtml = resetAllViewsAndHeadings(homeHtml);
homeHtml = homeHtml.replace(/<section id="view-home"(?:\s+class="hidden")?>/, '<section id="view-home">');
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
homeHtml = replaceSlot(homeHtml, 'HOME_GUIDES_HUB', renderStaticHomeGuidesHub(guides));
await writeFile(path.join(publicDir, 'index.html'), homeHtml, 'utf8');

// 2. Pre-render all 13 Tool Pages as flat public/<slug>.html (strictly 1 H1, rich guide sections, full link mesh)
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
    monetagVerification,
    brandName,
    brandTagline,
    footerLinksHtml,
    stripNavHtml: renderStaticStripNav(tools, guides, { activeToolId: tool.id }),
    sidebarNavHtml: renderStaticSidebarNav(tools, guides, { activeToolId: tool.id }),
  });

  toolHtml = stripHomeDuplicateContentForSubpage(toolHtml);
  toolHtml = toolHtml.replace(/<section id="view-workspace"(?:\s+class="hidden")?>/, '<section id="view-workspace">');
  if (tool.id === 'medley' || tool.id === 'voiceover') {
    toolHtml = toolHtml.replace(
      /<div id="single-file-area" class="panel-card(?:\s+hidden)?">/,
      '<div id="single-file-area" class="panel-card hidden">'
    );
  }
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
    `<article id="tool-seo-guide" class="tool-seo-guide" aria-labelledby="tool-guide-heading">${renderStaticToolGuide(tool, tools, guides)}</article>`
  );

  await writeFile(path.join(publicDir, `${cleanName}.html`), toolHtml, 'utf8');
}

// 3. Pre-render Guides Hub (/audio-guides) + all 6 Standalone Tutorial Guides
if (guides.length) {
  const hubCardsHtml = guides
    .map(
      (g) => `
      <a href="${escapeHTML(g.slug)}" class="choice-card related-tool-card" data-open-guide="${escapeHTML(g.id)}">
        <div class="guide-meta-row">
          <span class="tool-card-badge">${escapeHTML(g.category || 'Guide')}</span>
          <span class="text-xs text-muted tabular">${escapeHTML(g.readTime || '5 min read')}</span>
        </div>
        <strong class="text-sm">${escapeHTML(g.title)}</strong>
        <div class="text-xs text-muted">${escapeHTML(g.subtitle)}</div>
      </a>`
    )
    .join('');

  const hubBodyHtml = `
    <header class="guide-header">
      <span class="guide-kicker">Step-by-Step Tutorials</span>
      <h2>Learn Audio Editing, Sangeet Mixing, AI Vocals &amp; Formats</h2>
      <p>Clear, practical guides written in everyday language—no studio jargon required. Pick a topic below to read tips and jump straight into the matching browser tool.</p>
    </header>
    <div class="related-tools-grid sub-divider">${hubCardsHtml}</div>
  `;

  const hubHtml = renderStandalonePageHtml(template, {
    pageTitleTag: `Audio Editing, Mixing & Format Guides — ${brandName}`,
    h1Title: 'Audio Editing, Mixing & Format Guides',
    subtitle:
      'Practical tutorials for wedding Sangeet dance medleys, studio AI karaoke & vocal separation, fixing quiet or one-ear recordings, and shrinking audio files.',
    breadcrumbCat: 'Guides & Tutorials',
    metaDescription:
      'Read step-by-step plain-English guides on mixing wedding Sangeet dance songs, AI vocal removal, fixing quiet or one-ear audio, and converting OPUS/M4A to MP3.',
    fullUrl: `${siteUrl}/audio-guides`,
    ogImageUrl,
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: `Audio Editing, Mixing & Format Guides — ${brandName}`,
      url: `${siteUrl}/audio-guides`,
    },
    adsenseClientId,
    monetagVerification,
    brandName,
    brandTagline,
    footerLinksHtml,
    stripNavHtml: renderStaticStripNav(tools, guides, { isGuides: true }),
    sidebarNavHtml: renderStaticSidebarNav(tools, guides, { isGuidesHub: true }),
    toolCount: tools.length,
    bodyHtml: hubBodyHtml,
  });
  await writeFile(path.join(publicDir, 'audio-guides.html'), hubHtml, 'utf8');

  for (const guide of guides) {
    const cleanName = guide.slug.replace(/^\/+/, '');
    if (!cleanName) continue;
    const fullUrl = `${siteUrl}${guide.slug}`;

    const relatedTools = (guide.relatedToolIds || [])
      .map((tid) => tools.find((t) => t.id === tid))
      .filter(Boolean);

    const relatedHtml = relatedTools.length
      ? `
        <section class="guide-section" aria-labelledby="guide-try-tools-heading">
          <div class="guide-section-heading">
            <span class="guide-kicker">Try It in Your Browser</span>
            <h2 id="guide-try-tools-heading">Tools Mentioned in This Guide</h2>
          </div>
          <div class="related-tools-grid">
            ${relatedTools
              .map(
                (t) => `
              <a href="${escapeHTML(t.slug)}" class="choice-card related-tool-card" data-related-tool="${escapeHTML(t.id)}">
                <div class="row-between">
                  <strong class="text-sm">${escapeHTML(t.shortName)}</strong>
                </div>
                <div class="text-xs text-muted">${escapeHTML(t.subtitle)}</div>
              </a>`
              )
              .join('')}
          </div>
        </section>`
      : '';

    const otherGuides = guides.filter((g) => g.id !== guide.id).slice(0, 3);
    const moreGuidesHtml = otherGuides.length
      ? `
        <section class="guide-section" aria-labelledby="more-guides-heading">
          <div class="guide-section-heading">
            <span class="guide-kicker">Keep Reading</span>
            <h2 id="more-guides-heading">More Audio Guides</h2>
          </div>
          <div class="related-tools-grid">
            ${otherGuides
              .map(
                (g) => `
              <a href="${escapeHTML(g.slug)}" class="choice-card related-tool-card" data-open-guide="${escapeHTML(g.id)}">
                <div class="row-between">
                  <strong class="text-sm">${escapeHTML(g.shortTitle || g.title)}</strong>
                </div>
                <div class="text-xs text-muted">${escapeHTML(g.subtitle)}</div>
              </a>`
              )
              .join('')}
          </div>
        </section>`
      : '';

    const guideBodyHtml = renderSectionsBodyHtml(guide.sections || [], []) + relatedHtml + moreGuidesHtml;

    const guideHtml = renderStandalonePageHtml(template, {
      pageTitleTag: `${guide.title} — ${brandName}`,
      h1Title: guide.title,
      subtitle: guide.subtitle,
      breadcrumbCat: `${guide.category || 'Audio Guide'} • ${guide.readTime || '5 min read'}`,
      metaDescription: guide.metaDescription || guide.subtitle,
      fullUrl,
      ogImageUrl,
      jsonLd: {
        '@context': 'https://schema.org',
        '@graph': [
          {
            '@type': 'Article',
            headline: guide.title,
            description: guide.metaDescription || guide.subtitle,
            image: ogImageUrl,
            url: fullUrl,
            author: { '@type': 'Organization', name: brandName },
            publisher: { '@type': 'Organization', name: brandName },
          },
          {
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: brandName, item: `${siteUrl}/` },
              { '@type': 'ListItem', position: 2, name: 'Audio Guides', item: `${siteUrl}/audio-guides` },
              { '@type': 'ListItem', position: 3, name: guide.shortTitle || guide.title, item: fullUrl },
            ],
          },
        ],
      },
      adsenseClientId,
      monetagVerification,
      brandName,
      brandTagline,
      footerLinksHtml,
      stripNavHtml: renderStaticStripNav(tools, guides, { isGuides: true }),
      sidebarNavHtml: renderStaticSidebarNav(tools, guides, { activeGuideId: guide.id }),
      toolCount: tools.length,
      bodyHtml: guideBodyHtml,
      ogType: 'article',
    });
    await writeFile(path.join(publicDir, `${cleanName}.html`), guideHtml, 'utf8');
  }
}

// 4. Pre-render Standalone Legal & Trust Pages (public/about.html, public/privacy.html, public/terms.html, public/contact.html)
for (const page of legalPages) {
  const cleanName = page.slug.replace(/^\/+/, '');
  if (!cleanName) continue;

  const pageTitleTag = `${page.title} — ${brandName}`;
  const pageDesc =
    page.metaDescription ||
    page.lead ||
    (Array.isArray(page.paragraphs) && page.paragraphs[0]) ||
    `${page.title} for ${brandName}.`;
  const fullUrl = `${siteUrl}${page.slug}`;
  const schemaType = page.id === 'about' ? 'AboutPage' : page.id === 'contact' ? 'ContactPage' : 'WebPage';

  const contactFormHtml = page.isContactForm
    ? `
      <div class="editorial-contact-card">
        <form id="contact-form" class="stack-sm">
          <input id="c-name" type="text" class="input-field" placeholder="Your Name" maxlength="120" required />
          <input id="c-email" type="email" class="input-field" placeholder="Your Email Address" maxlength="160" required />
          <textarea id="c-msg" class="input-field" rows="4" placeholder="Feature request, Pro Pass help, feedback, or inquiry..." maxlength="4000" required></textarea>
          <button id="c-submit-btn" type="submit" class="btn btn-primary">Send Message</button>
          <div id="c-status" class="text-xs"></div>
        </form>
      </div>`
    : '';

  const staticLegalBody = contactFormHtml + renderSectionsBodyHtml(page.sections || [], page.paragraphs || []);

  const legalHtml = renderStandalonePageHtml(template, {
    pageTitleTag,
    h1Title: page.title,
    subtitle: page.lead || (page.paragraphs && page.paragraphs[0]) || '',
    breadcrumbCat: page.kicker || 'Platform & Legal',
    metaDescription: pageDesc.slice(0, 160),
    fullUrl,
    ogImageUrl,
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': schemaType,
      name: pageTitleTag,
      url: fullUrl,
      description: pageDesc.slice(0, 160),
    },
    adsenseClientId,
    monetagVerification,
    brandName,
    brandTagline,
    footerLinksHtml,
    stripNavHtml: renderStaticStripNav(tools, guides),
    sidebarNavHtml: renderStaticSidebarNav(tools, guides),
    toolCount: tools.length,
    bodyHtml: staticLegalBody,
  });

  await writeFile(path.join(publicDir, `${cleanName}.html`), legalHtml, 'utf8');
}

// 5. Generate HTTP 404 page (eliminates Google Search Console Soft-404s via wrangler not_found_handling: "404-page")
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
  monetagVerification,
  brandName,
  brandTagline,
  footerLinksHtml,
  stripNavHtml: renderStaticStripNav(tools, guides),
  sidebarNavHtml: renderStaticSidebarNav(tools, guides),
  robotsDirective: 'noindex, nofollow',
});
notFoundHtml = stripHomeDuplicateContentForSubpage(notFoundHtml);
notFoundHtml = notFoundHtml.replace(/<section id="view-home"(?:\s+class="hidden")?>/, '<section id="view-home">');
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
await writeFile(path.join(publicDir, '404.html'), notFoundHtml, 'utf8');

// 6. Auto-generate clean, standards-compliant sitemap.xml + robots.txt + IndexNow verification file
const sitemapUrls = [
  `${siteUrl}/`,
  ...tools.map((t) => `${siteUrl}${t.slug}`),
  ...(guides.length ? [`${siteUrl}/audio-guides`, ...guides.map((g) => `${siteUrl}${g.slug}`)] : []),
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
  `Pre-rendered SEO HTML for homepage, ${tools.length} tool routes, ${guides.length + 1} guide routes, ${legalPages.length} legal routes, 404.html, and sitemap.xml.`
);
