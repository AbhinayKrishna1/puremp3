import { global, state, $ } from './state.js';
import { requestJSON } from './api.js';
import { seedClipsForDuration } from './configuration.js';
import { revokeOldUrls, maybeShowTelegramAd } from './downloads.js';
import { drawWaveform, renderTrimModeUI, renderClipsList, renderMedleyList, bindInteractiveWaveScrubber } from './media.js';
import { updateInspectorSummary, hideError, showError, escapeHTML, applyActiveToolDSP, setProgress } from './processing.js';
import { renderIcon } from './icons.js';
import { refreshSlidingPills } from './hover-fx.js';
import {
  separateStemsSmart,
  abortActiveAiWorker,
  fetchAiQuotaStatus,
  formatAiQuotaBadgeText,
  refreshAiQuotaBadgeDOM,
} from './ai-vocal-client.js';

let searchQuery = '';
let tgToolSwitchCount = 0;

export function isSpaPlainClick(e) {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

export function getDynamicCategories() {
  const unique = [];
  for (const t of state.tools) {
    if (t.category && !unique.includes(t.category)) unique.push(t.category);
  }
  return unique;
}

function setDocumentView(viewName) {
  document.body.dataset.view = viewName;
}

function pushSpaRoute(stateObj, targetPath) {
  if (!global.history || !global.history.pushState) return;
  try {
    if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('asl_tg_miniapp') === '1') {
      const savedHash = sessionStorage.getItem('asl_tg_hash') || '';
      const sep = targetPath.includes('?') ? '&' : '?';
      global.history.pushState(stateObj, '', `${targetPath}${sep}tg=1${savedHash}`);
      return;
    }
  } catch (_) {}
  global.history.pushState(stateObj, '', targetPath);
}

export function renderNavigation() {
  const homeActive = state.view === 'home';
  const guidesActive = state.view === 'page' && state.activePage && state.activePage.kind === 'guide';
  const strip = $('tool-strip');
  let stripHtml = `<a href="/" class="strip-tab ${homeActive ? 'active' : ''}" data-nav="home">${renderIcon('grid', 'ui-icon-sm')} All Tools</a>`;
  stripHtml += state.tools
    .map((t) => {
      const isAct = state.view === 'workspace' && state.activeTool && state.activeTool.id === t.id;
      return `<a href="${escapeHTML(t.slug)}" class="strip-tab ${isAct ? 'active' : ''}" data-tool="${t.id}">${renderIcon(t.icon, 'ui-icon-sm')} ${escapeHTML(t.shortName)}</a>`;
    })
    .join('');
  if (state.guides && state.guides.length) {
    stripHtml += `<a href="/audio-guides" class="strip-tab ${guidesActive ? 'active' : ''}" data-nav="guides">${renderIcon('book', 'ui-icon-sm')} Audio Guides</a>`;
  }
  strip.innerHTML = stripHtml;

  strip.querySelectorAll('[data-nav="home"]').forEach((a) =>
    a.addEventListener('click', (e) => {
      if (!isSpaPlainClick(e)) return;
      e.preventDefault();
      navigateHome();
    })
  );
  strip.querySelectorAll('[data-nav="guides"]').forEach((a) =>
    a.addEventListener('click', (e) => {
      if (!isSpaPlainClick(e)) return;
      e.preventDefault();
      openGuidesHub();
    })
  );
  strip.querySelectorAll('[data-tool]').forEach((a) =>
    a.addEventListener('click', (e) => {
      if (!isSpaPlainClick(e)) return;
      e.preventDefault();
      openTool(a.getAttribute('data-tool'));
    })
  );

  const sidebar = $('desktop-sidebar');
  const groups = getDynamicCategories();
  let sideHtml = `
    <a href="/" class="sidebar-nav-btn ${homeActive ? 'active' : ''}" data-nav="home">
      ${renderIcon('grid', 'ui-icon-sm')} <span class="truncate">All Tools</span>
    </a>
  `;
  for (const grp of groups) {
    sideHtml += `<div class="sidebar-group-title">${escapeHTML(grp)}</div>`;
    sideHtml += state.tools
      .filter((t) => t.category === grp)
      .map((t) => {
        const isAct = state.view === 'workspace' && state.activeTool && state.activeTool.id === t.id;
        return `
          <a href="${escapeHTML(t.slug)}" class="sidebar-nav-btn ${isAct ? 'active' : ''}" data-tool="${t.id}">
            ${renderIcon(t.icon, 'ui-icon-sm')}
            <span class="truncate">${escapeHTML(t.shortName)}</span>
          </a>
        `;
      })
      .join('');
  }
  if (state.guides && state.guides.length) {
    const isHubAct = state.view === 'page' && state.activePage && state.activePage.id === 'audio-guides';
    sideHtml += `<div class="sidebar-group-title">Guides &amp; Tutorials</div>`;
    sideHtml += `
      <a href="/audio-guides" class="sidebar-nav-btn ${isHubAct ? 'active' : ''}" data-nav="guides">
        ${renderIcon('book', 'ui-icon-sm')}
        <span class="truncate">All Audio Guides</span>
      </a>
    `;
    sideHtml += state.guides
      .map((g) => {
        const isGuideAct = state.view === 'page' && state.activePage && state.activePage.id === g.id;
        return `
          <a href="${escapeHTML(g.slug)}" class="sidebar-nav-btn ${isGuideAct ? 'active' : ''}" data-guide="${escapeHTML(g.id)}">
            ${renderIcon('book', 'ui-icon-sm')}
            <span class="truncate">${escapeHTML(g.shortTitle || g.title)}</span>
          </a>
        `;
      })
      .join('');
  }
  sidebar.innerHTML = sideHtml;
  sidebar.querySelectorAll('[data-nav="home"]').forEach((a) =>
    a.addEventListener('click', (e) => {
      if (!isSpaPlainClick(e)) return;
      e.preventDefault();
      navigateHome();
    })
  );
  sidebar.querySelectorAll('[data-nav="guides"]').forEach((a) =>
    a.addEventListener('click', (e) => {
      if (!isSpaPlainClick(e)) return;
      e.preventDefault();
      openGuidesHub();
    })
  );
  sidebar.querySelectorAll('[data-tool]').forEach((a) =>
    a.addEventListener('click', (e) => {
      if (!isSpaPlainClick(e)) return;
      e.preventDefault();
      openTool(a.getAttribute('data-tool'));
    })
  );
  sidebar.querySelectorAll('[data-guide]').forEach((a) =>
    a.addEventListener('click', (e) => {
      if (!isSpaPlainClick(e)) return;
      e.preventDefault();
      openGuide(a.getAttribute('data-guide'));
    })
  );
  refreshSlidingPills();

  // Smoothly center the active mobile strip pill horizontally without scrolling the page vertically
  const activeTab = strip.querySelector('.strip-tab.active');
  if (activeTab && strip.scrollWidth > strip.clientWidth && typeof strip.scrollTo === 'function') {
    const targetLeft = Math.max(
      0,
      activeTab.offsetLeft - strip.clientWidth * 0.5 + activeTab.offsetWidth * 0.5
    );
    strip.scrollTo({ left: targetLeft, behavior: 'smooth' });
  }
}

function renderToolCardsGrid() {
  const q = searchQuery.trim().toLowerCase();
  const filtered = state.tools.filter((t) => {
    const matchesCat = state.categoryFilter === 'All' || t.category === state.categoryFilter;
    if (!matchesCat) return false;
    if (!q) return true;
    const haystack = `${t.shortName} ${t.title} ${t.subtitle} ${t.formats} ${t.category}`.toLowerCase();
    return haystack.includes(q);
  });

  const grid = $('tools-bento-grid');
  if (!filtered.length) {
    grid.innerHTML = `
      <div class="panel-card text-center stack-xs">
        <strong class="text-md">No matching audio tools</strong>
        <span class="text-xs text-muted">Try clearing your search filter or switching categories.</span>
      </div>
    `;
    return;
  }

  grid.innerHTML = filtered
    .map(
      (t, idx) => `
      <a href="${escapeHTML(t.slug)}" class="tool-bento-card" data-open-tool="${t.id}" data-tone="${escapeHTML(t.tone || 'blue')}" data-idx="${idx}">
        <div>
          <div class="row-between">
            <div class="tool-icon-box">${renderIcon(t.icon, 'ui-icon')}</div>
            <span class="tool-card-badge ${t.popular ? 'popular' : ''}">${escapeHTML(t.badge || t.category)}</span>
          </div>
          <h2 class="tool-card-title">${escapeHTML(t.shortName)}</h2>
          <p class="tool-card-desc">${escapeHTML(t.subtitle)}</p>
        </div>
        <div class="tool-card-footer">
          <span>${escapeHTML(t.formats || t.category)}</span>
          <span class="tool-card-arrow">${renderIcon('arrowUpRight', 'ui-icon-sm')}</span>
        </div>
      </a>
    `
    )
    .join('');

  grid.querySelectorAll('[data-open-tool]').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (!isSpaPlainClick(e)) return;
      e.preventDefault();
      openTool(card.getAttribute('data-open-tool'));
    });
  });
}

export function renderHomeDirectory() {
  const categories = ['All', ...getDynamicCategories()];
  const catWrap = $('category-filter');

  catWrap.innerHTML = `
    <div class="cat-pills-group">
      ${categories
        .map(
          (c) =>
            `<button type="button" class="cat-pill ${state.categoryFilter === c ? 'active' : ''}" data-cat="${escapeHTML(c)}" aria-pressed="${state.categoryFilter === c}">${escapeHTML(c)}</button>`
        )
        .join('')}
    </div>
    <div class="directory-search-wrap">
      <span class="directory-search-icon">${renderIcon('search', 'ui-icon-sm')}</span>
      <input id="tool-search-input" type="search" class="directory-search-input" placeholder="Search tools or formats (OPUS, MP4, medley...)" value="${escapeHTML(searchQuery)}" aria-label="Filter audio tools" />
      <kbd class="directory-search-kbd" aria-hidden="true">/</kbd>
    </div>
  `;

  catWrap.querySelectorAll('[data-cat]').forEach((btn) =>
    btn.addEventListener('click', () => {
      state.categoryFilter = btn.getAttribute('data-cat');
      renderHomeDirectory();
    })
  );

  const searchInp = $('tool-search-input');
  if (searchInp) {
    searchInp.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      renderToolCardsGrid();
    });
  }

  renderToolCardsGrid();
  refreshSlidingPills();
}

export function syncDocumentSeo({ title, description, canonicalPath, jsonLd }) {
  const brand = (state.config && state.config.brand) || {};
  const siteUrl = (brand.siteUrl || 'https://audioslicelab.com').replace(/\/+$/, '');
  const fullUrl = canonicalPath === '/' ? `${siteUrl}/` : `${siteUrl}${canonicalPath}`;

  document.title = title;

  const metaDesc = $('meta-description');
  if (metaDesc && description) metaDesc.setAttribute('content', description);

  const canonical = $('canonical-link');
  if (canonical) canonical.setAttribute('href', fullUrl);

  const ogTitle = $('og-title');
  if (ogTitle) ogTitle.setAttribute('content', title);

  const ogDesc = $('og-description');
  if (ogDesc && description) ogDesc.setAttribute('content', description);

  const ogUrl = $('og-url');
  if (ogUrl) ogUrl.setAttribute('content', fullUrl);

  const twTitle = $('twitter-title');
  if (twTitle && title) twTitle.setAttribute('content', title);

  const twDesc = $('twitter-description');
  if (twDesc && description) twDesc.setAttribute('content', description);

  const ldScript = $('seo-jsonld');
  if (ldScript && jsonLd) {
    ldScript.textContent = JSON.stringify(jsonLd);
  }
}

function buildHomeJsonLd(brand) {
  const siteUrl = (brand.siteUrl || 'https://audioslicelab.com').replace(/\/+$/, '');
  const ogPath = brand.ogImage || '/images/og-cover.png';
  const ogImageUrl = ogPath.startsWith('http') ? ogPath : `${siteUrl}${ogPath}`;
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
        offers: {
          '@type': 'Offer',
          price: '0',
          priceCurrency: 'INR',
        },
        featureList: state.tools.map((t) => t.title),
      },
    ],
  };
}

function buildToolJsonLd(tool, brand) {
  const siteUrl = (brand.siteUrl || 'https://audioslicelab.com').replace(/\/+$/, '');
  const ogPath = brand.ogImage || '/images/og-cover.png';
  const ogImageUrl = ogPath.startsWith('http') ? ogPath : `${siteUrl}${ogPath}`;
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
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'INR',
      },
    },
    {
      '@type': 'BreadcrumbList',
      itemListElement: [
        {
          '@type': 'ListItem',
          position: 1,
          name: brand.name || 'Audio Slice Lab',
          item: `${siteUrl}/`,
        },
        {
          '@type': 'ListItem',
          position: 2,
          name: tool.title,
          item: fullUrl,
        },
      ],
    },
  ];

  const faqs = tool.seoGuide && Array.isArray(tool.seoGuide.faqs) ? tool.seoGuide.faqs : [];
  if (faqs.length) {
    graph.push({
      '@type': 'FAQPage',
      mainEntity: faqs.map((item) => ({
        '@type': 'Question',
        name: item.q,
        acceptedAnswer: {
          '@type': 'Answer',
          text: item.a,
        },
      })),
    });
  }

  return {
    '@context': 'https://schema.org',
    '@graph': graph,
  };
}

export function renderToolSeoGuide(tool) {
  const container = $('tool-seo-guide');
  if (!container) return;

  const guide = tool && tool.seoGuide;
  if (!guide) {
    container.classList.add('hidden');
    container.innerHTML = '';
    return;
  }

  const stepsHtml = (guide.steps || [])
    .map(
      (step, i) => `
      <li>
        <span class="guide-step-number" aria-hidden="true">${String(i + 1).padStart(2, '0')}</span>
        <h3>${escapeHTML(step.title)}</h3>
        <p>${escapeHTML(step.text)}</p>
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
      (faq) => `
      <section class="guide-faq">
        <h3>${escapeHTML(faq.q)}</h3>
        <p>${escapeHTML(faq.a)}</p>
      </section>`
    )
    .join('');

  const relatedGuides = (guide.guideIds || [])
    .map((gid) => (state.guides || []).find((g) => g.id === gid))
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
                <span class="tool-card-arrow">${renderIcon('arrowUpRight', 'ui-icon-sm')}</span>
              </div>
              <div class="text-xs text-muted">${escapeHTML(g.subtitle)}</div>
            </a>`
            )
            .join('')}
        </div>
      </section>`
    : '';

  const relatedTools = (guide.relatedIds || [])
    .map((rid) => state.tools.find((t) => t.id === rid))
    .filter(Boolean);

  const relatedHtml = relatedTools.length
    ? `
      <section class="guide-section" aria-labelledby="related-tools-heading">
        <div class="guide-section-heading">
          <span class="guide-kicker">Continue Your Workflow</span>
          <h2 id="related-tools-heading">Related Audio Tools</h2>
        </div>
        <div class="related-tools-grid">
          ${relatedTools
            .map(
              (rel) => `
            <a href="${escapeHTML(rel.slug)}" class="choice-card related-tool-card" data-related-tool="${escapeHTML(rel.id)}">
              <div class="row-between">
                <strong class="text-sm">${escapeHTML(rel.shortName)}</strong>
                <span class="tool-card-arrow">${renderIcon('arrowUpRight', 'ui-icon-sm')}</span>
              </div>
              <div class="text-xs text-muted">${escapeHTML(rel.subtitle)}</div>
            </a>`
            )
            .join('')}
        </div>
      </section>`
    : '';

  container.classList.remove('hidden');
  container.innerHTML = `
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

  container.querySelectorAll('[data-related-tool]').forEach((a) => {
    a.addEventListener('click', (e) => {
      if (!isSpaPlainClick(e)) return;
      e.preventDefault();
      openTool(a.getAttribute('data-related-tool'));
    });
  });
  container.querySelectorAll('[data-open-guide]').forEach((a) => {
    a.addEventListener('click', (e) => {
      if (!isSpaPlainClick(e)) return;
      e.preventDefault();
      openGuide(a.getAttribute('data-open-guide'));
    });
  });
}

let activeToolPreviewCleanup = null;

function runToolPreviewCleanup() {
  if (typeof activeToolPreviewCleanup === 'function') {
    const fn = activeToolPreviewCleanup;
    activeToolPreviewCleanup = null;
    fn();
  }
}

function pauseResultAudioPlayer() {
  const player = $('result-audio-player');
  if (player && typeof player.pause === 'function' && !player.paused) {
    player.pause();
  }
}

export function renderHomeGuidesHub() {
  const hubEl = $('home-guides-hub');
  if (!hubEl) return;
  const guides = state.guides || [];
  if (!guides.length) {
    hubEl.classList.add('hidden');
    return;
  }
  hubEl.classList.remove('hidden');
  hubEl.innerHTML = `
    <header class="guide-header">
      <span class="guide-kicker">Tutorials &amp; Audio Tips</span>
      <h2 id="home-guides-heading">Practical Audio Mixing, Karaoke &amp; Format Guides</h2>
      <p>Step-by-step guides written in plain English for wedding Sangeet medleys, singing practice, lecture cleanup, and everyday phone audio formats.</p>
    </header>
    <div class="related-tools-grid sub-divider">
      ${guides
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
        .join('')}
    </div>
  `;
  hubEl.querySelectorAll('[data-open-guide]').forEach((a) => {
    a.addEventListener('click', (e) => {
      if (!isSpaPlainClick(e)) return;
      e.preventDefault();
      openGuide(a.getAttribute('data-open-guide'));
    });
  });
}

export function navigateHome(pushUrl = true) {
  abortActiveAiWorker();
  runToolPreviewCleanup();
  global.PureAudioEngine.stopPreview();
  pauseResultAudioPlayer();
  state.view = 'home';
  state.activePage = null;
  setDocumentView('home');
  $('view-home').classList.remove('hidden');
  $('view-workspace').classList.add('hidden');
  if ($('view-page')) $('view-page').classList.add('hidden');
  if ($('legal-modal-title')) $('legal-modal-title').textContent = '';
  const brand = state.config.brand || {};
  const brandName = brand.name || 'Audio Slice Lab';
  $('hero-heading').textContent = brand.heroHeading || '';
  $('hero-lead').textContent = brand.heroLead || '';
  syncDocumentSeo({
    title: `${brandName} — ${brand.heroHeading || ''}`,
    description: brand.metaDescription || brand.heroLead || '',
    canonicalPath: '/',
    jsonLd: buildHomeJsonLd(brand),
  });
  if (pushUrl) {
    pushSpaRoute({}, '/');
  }
  renderNavigation();
  renderHomeDirectory();
  renderHomeGuidesHub();
  global.scrollTo(0, 0);
}

export function openTool(toolId, pushUrl = true, preserveLoadedMedia = false) {
  abortActiveAiWorker();
  runToolPreviewCleanup();
  global.PureAudioEngine.stopPreview();
  pauseResultAudioPlayer();
  const tool = state.tools.find((t) => t.id === toolId) || state.tools[0];
  if (!tool) return;

  if (pushUrl) {
    tgToolSwitchCount += 1;
    if (tgToolSwitchCount >= 2) {
      maybeShowTelegramAd();
    }
  }

  if (!preserveLoadedMedia) {
    revokeOldUrls();
    state.files = [];
    state.decodedBuffer = null;
    state.cachedStems = null;
    state.overlayVoiceBuffer = null;
    state.overlayVoiceName = '';
    state.mainDownloadBlob = null;
    state.mainDownloadFilename = '';
    state.lastOutputBuffer = null;
    state.lastOutputBlob = null;
    state.isPlayingFull = false;
    seedClipsForDuration(120);
    if ($('loaded-file-panel')) $('loaded-file-panel').classList.add('hidden');
    if ($('dropzone')) $('dropzone').classList.remove('hidden');
    if ($('batch-files-badge')) $('batch-files-badge').classList.add('hidden');
    if ($('separate-downloads-list')) $('separate-downloads-list').classList.add('hidden');
    if ($('result-chain-bar')) $('result-chain-bar').classList.add('hidden');
    if ($('preview-full-btn')) $('preview-full-btn').textContent = '▶ Play';
    renderClipsList();
  }

  state.activeTool = tool;
  state.activePage = null;
  state.view = 'workspace';
  setDocumentView('workspace');
  state.trimMode = tool.defaultClipsMode || 'full';
  if (tool.id === 'karaoke') {
    state.vocalVolumePct = 0;
    state.musicVolumePct = 100;
  } else if (tool.id === 'vocals') {
    state.vocalVolumePct = 100;
    state.musicVolumePct = 0;
  }

  $('view-home').classList.add('hidden');
  $('view-workspace').classList.remove('hidden');
  if ($('view-page')) $('view-page').classList.add('hidden');
  if ($('legal-modal-title')) $('legal-modal-title').textContent = '';

  $('breadcrumb-cat').textContent = tool.category;
  $('ws-title').textContent = tool.title;
  $('ws-subtitle').textContent = tool.subtitle;
  $('dropzone-formats').textContent = tool.formats;
  $('summary-tool-name').textContent = tool.shortName;

  const brand = state.config.brand || {};
  const brandName = brand.name || 'Audio Slice Lab';
  $('hero-heading').textContent = '';
  $('hero-lead').textContent = '';
  syncDocumentSeo({
    title: `${tool.title} — ${brandName}`,
    description: tool.metaDescription || tool.subtitle || '',
    canonicalPath: tool.slug,
    jsonLd: buildToolJsonLd(tool, brand),
  });

  const isMedley = tool.id === 'medley';
  const isVoiceover = tool.id === 'voiceover';
  const isAiTool = tool.id === 'karaoke' || tool.id === 'vocals';
  $('single-file-area').classList.toggle('hidden', isMedley || isVoiceover);
  $('medley-area').classList.toggle('hidden', !isMedley);
  $('bitrate-selector-box').classList.toggle('hidden', tool.id === 'compress');

  const dz1 = $('dz-badge-1');
  const dz2 = $('dz-badge-2');
  if (dz1 && dz2) {
    dz1.textContent = isAiTool ? 'Studio AI Quality' : '100% Private on Device';
    dz2.textContent = isAiTool ? 'No Login Needed' : 'Instant Browser Speed';
  }
  const t1 = $('inspector-trust-1');
  const t2 = $('inspector-trust-2');
  if (t1 && t2) {
    if (isAiTool) {
      t1.innerHTML = '✓ <strong>Studio AI Quality:</strong> Keeps full drums, bass &amp; clear voice.';
      t2.innerHTML = '✓ <strong>Private &amp; Temporary:</strong> Never saved or shared — no login needed.';
    } else {
      t1.innerHTML = '✓ <strong>100% Private:</strong> Stays on your phone or computer — never uploaded.';
      t2.innerHTML = '✓ <strong>Instant Speed:</strong> Works right inside your browser with zero wait.';
    }
  }

  hideError();
  $('progress-panel').classList.add('hidden');
  $('result-panel').classList.add('hidden');

  renderTrimModeUI();
  renderToolSpecificControls();
  renderMedleyList();
  renderToolSeoGuide(tool);
  updateInspectorSummary();
  renderNavigation();

  if (pushUrl) {
    pushSpaRoute({ toolId: tool.id }, tool.slug);
  }
  requestAnimationFrame(() => drawWaveform());
  global.scrollTo(0, 0);
}

let effectSamplePlaying = false;
let effectSampleSession = 0;

function mountEffectPreviewBar(box, sampleLenSec = 8) {
  const row = document.createElement('div');
  row.className = 'sub-divider row-between';
  row.innerHTML = `
    <span class="text-xs text-muted">Audition this preset on a ${sampleLenSec}s section before exporting</span>
    <button id="preview-effect-sample-btn" type="button" class="btn btn-sm">▶ Hear ${sampleLenSec}s Sample</button>
  `;
  box.appendChild(row);

  const btn = row.querySelector('#preview-effect-sample-btn');
  btn.addEventListener('click', async () => {
    if (!state.decodedBuffer) {
      showError('Select a song or audio file above first to hear a live effect sample.');
      return;
    }
    if (effectSamplePlaying && global.PureAudioEngine.isPreviewPlaying()) {
      effectSampleSession++;
      effectSamplePlaying = false;
      global.PureAudioEngine.stopPreview();
      btn.textContent = `▶ Hear ${sampleLenSec}s Sample`;
      return;
    }
    hideError();
    const mySession = ++effectSampleSession;
    global.PureAudioEngine.stopPreview();
    btn.disabled = true;
    btn.textContent = 'Rendering sample...';
    try {
      const dur = state.decodedBuffer.duration;
      const sampleStart = dur > sampleLenSec + 6 ? Math.min(dur - sampleLenSec - 1, dur * 0.22) : 0;
      const sampleEnd = Math.min(dur, sampleStart + sampleLenSec);
      const rawSlice = global.PureAudioEngine.sliceAudioBuffer(state.decodedBuffer, sampleStart, sampleEnd, 0.02);
      const processedSlice = await applyActiveToolDSP(rawSlice);
      if (mySession !== effectSampleSession) return;
      effectSamplePlaying = true;
      btn.disabled = false;
      btn.textContent = '⏹ Stop Sample';
      global.PureAudioEngine.playBufferSegment(processedSlice, 0, processedSlice.duration, () => {
        if (mySession !== effectSampleSession) return;
        effectSamplePlaying = false;
        btn.textContent = `▶ Hear ${sampleLenSec}s Sample`;
      });
    } catch (err) {
      if (mySession !== effectSampleSession) return;
      effectSamplePlaying = false;
      btn.disabled = false;
      btn.textContent = `▶ Hear ${sampleLenSec}s Sample`;
      showError(err.message || 'Could not render effect preview.');
    }
  });
}

export function renderToolSpecificControls() {
  runToolPreviewCleanup();
  const box = $('tool-specific-controls');
  const id = state.activeTool.id;
  const ad = state.config.audioDefaults || {};

  if (id === 'compress') {
    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="section-label"><span>Target Maximum File Size</span></div>
      <div class="choice-grid-auto">
        ${(ad.compressTargetsMB || [])
          .map(
            (item) => `
          <button type="button" class="choice-card ${state.compressTargetMB === item.mb ? 'selected' : ''}" data-target-mb="${item.mb}">
            <div class="text-sm font-bold">${escapeHTML(item.label)}</div>
            <div class="text-xs text-muted">${escapeHTML(item.sub)}</div>
          </button>`
          )
          .join('')}
      </div>
    `;
    box.querySelectorAll('[data-target-mb]').forEach((b) =>
      b.addEventListener('click', () => {
        state.compressTargetMB = Number(b.getAttribute('data-target-mb'));
        renderToolSpecificControls();
        updateInspectorSummary();
      })
    );
    return;
  }

  if (id === 'booster') {
    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="section-label"><span>Choose How Much Louder</span></div>
      <div class="choice-grid-auto">
        ${(ad.volumeBoostPresets || [])
          .map(
            (l) => `
          <button type="button" class="choice-card ${state.volumeMultiplier === l.multiplier ? 'selected' : ''}" data-boost="${l.multiplier}">
            <div class="text-sm font-bold">${escapeHTML(l.label)}</div>
            <div class="text-xs text-muted">${escapeHTML(l.sub)}</div>
          </button>`
          )
          .join('')}
      </div>
    `;
    box.querySelectorAll('[data-boost]').forEach((b) =>
      b.addEventListener('click', () => {
        global.PureAudioEngine.stopPreview();
        state.volumeMultiplier = Number(b.getAttribute('data-boost'));
        renderToolSpecificControls();
      })
    );
    mountEffectPreviewBar(box);
    return;
  }

  if (id === 'silence') {
    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="section-label"><span>How Much Empty Silence Should We Cut?</span></div>
      <div class="choice-grid-auto">
        ${(ad.silencePresets || [])
          .map(
            (o) => `
          <button type="button" class="choice-card ${state.minSilenceSec === o.minSec ? 'selected' : ''}" data-sil="${o.minSec}">
            <div class="text-sm font-bold">${escapeHTML(o.label)}</div>
            <div class="text-xs text-muted">${escapeHTML(o.sub)}</div>
          </button>`
          )
          .join('')}
      </div>
    `;
    box.querySelectorAll('[data-sil]').forEach((b) =>
      b.addEventListener('click', () => {
        global.PureAudioEngine.stopPreview();
        state.minSilenceSec = Number(b.getAttribute('data-sil'));
        renderToolSpecificControls();
      })
    );
    mountEffectPreviewBar(box, 12);
    return;
  }

  if (id === 'mono') {
    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="section-label"><span>Automatic Both-Ears Sound Fix</span></div>
      <div class="text-sm text-secondary">
        Automatically finds which side has your voice or music and plays it clearly in both earphones at full volume.
      </div>
    `;
    mountEffectPreviewBar(box);
    return;
  }

  if (id === 'speed') {
    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="section-label"><span>Choose Song Speed &amp; Reverb Style</span></div>
      <div class="choice-grid-auto">
        ${(ad.speedPresets || [])
          .map(
            (sp) => `
          <button type="button" class="choice-card ${
            state.playbackRate === sp.rate && state.reverbAmount === sp.reverb ? 'selected' : ''
          }" data-rate="${sp.rate}" data-rev="${sp.reverb}">
            <div class="text-sm font-bold">${escapeHTML(sp.label)}</div>
            <div class="text-xs text-muted">${escapeHTML(sp.sub)}</div>
          </button>`
          )
          .join('')}
      </div>
    `;
    box.querySelectorAll('[data-rate]').forEach((b) =>
      b.addEventListener('click', () => {
        global.PureAudioEngine.stopPreview();
        state.playbackRate = Number(b.getAttribute('data-rate'));
        state.reverbAmount = Number(b.getAttribute('data-rev'));
        renderToolSpecificControls();
      })
    );
    mountEffectPreviewBar(box);
    return;
  }

  if (id === 'looper') {
    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="section-label"><span>How Many Times Should It Repeat?</span></div>
      <div class="choice-grid-compact">
        ${(ad.loopPresets || [])
          .map(
            (n) => `
          <button type="button" class="choice-card text-center ${state.loopCount === n ? 'selected' : ''}" data-loop="${n}">
            <strong class="text-sm tabular">${n}×</strong>
          </button>`
          )
          .join('')}
      </div>
    `;
    box.querySelectorAll('[data-loop]').forEach((b) =>
      b.addEventListener('click', () => {
        state.loopCount = Number(b.getAttribute('data-loop'));
        renderToolSpecificControls();
      })
    );
    return;
  }

  if (id === 'bass') {
    box.classList.remove('hidden');
    const presets = ad.bassConcertPresets || [
      { id: 'car', label: 'Warm Car & Earphone Bass (+5 dB)', sub: 'Clean deep warmth without muddying vocals' },
      { id: 'dj', label: 'Heavy DJ & Stage Sub-Bass (+9 dB)', sub: 'Punchy club & dhol bass with anti-crackle limiter' },
      { id: 'concert', label: 'Live Concert Stadium Hall', sub: 'Front-row live arena acoustics + concert sub-bass' },
      { id: 'surround8d', label: '8D Moving Concert Surround', sub: '360° headphone concert orbit + warm bass' },
    ];
    box.innerHTML = `
      <div class="section-label"><span>Bass Punch &amp; Live Concert Acoustics</span></div>
      <div class="choice-grid-auto">
        ${presets
          .map(
            (p) => `
          <button type="button" class="choice-card ${state.bassConcertPreset === p.id ? 'selected' : ''}" data-bass-preset="${escapeHTML(p.id)}">
            <div class="text-sm font-bold">${escapeHTML(p.label)}</div>
            <div class="text-xs text-muted">${escapeHTML(p.sub)}</div>
          </button>`
          )
          .join('')}
      </div>
    `;
    box.querySelectorAll('[data-bass-preset]').forEach((b) =>
      b.addEventListener('click', () => {
        global.PureAudioEngine.stopPreview();
        state.bassConcertPreset = b.getAttribute('data-bass-preset');
        renderToolSpecificControls();
      })
    );
    mountEffectPreviewBar(box, 10);
    return;
  }

  if (id === 'voiceover') {
    box.classList.remove('hidden');
    const styles = ad.voiceOverlayStyles || [
      { id: 'singer', label: 'Studio Singer (Warm + Echo)', sub: 'Smooth studio vocal reverb & clarity' },
      { id: 'speech', label: 'Clear Speech / Announcement', sub: 'Crisp dry voice for intros & voiceovers' },
      { id: 'concert', label: 'Live Stage Hall Vocal', sub: 'Rich concert hall ambience for covers' },
    ];
    const hasMusic = Boolean(state.decodedBuffer && state.files.length);
    const musicName = hasMusic ? state.files[0].name : '';
    const musicDurStr = hasMusic ? global.PureAudioEngine.formatDuration(state.decodedBuffer.duration) : '';

    const hasVoice = Boolean(state.overlayVoiceBuffer);
    const voiceDurStr = hasVoice ? global.PureAudioEngine.formatDuration(state.overlayVoiceBuffer.duration) : '';

    box.innerHTML = `
      <input id="vo-music-file-input" type="file" class="hidden" accept="audio/*,video/*,.mp3,.wav,.m4a,.flac,.aac,.ogg,.opus,.mp4,.mov,.webm" />
      <input id="voice-overlay-file-input" type="file" class="hidden" accept="audio/*,video/*,.opus,.ogg,.waptt,.m4a,.mp3,.wav,.aac,.mp4,.mov" />

      <div class="stack-md">
        <!-- STEP 1: BACKGROUND MUSIC -->
        <div id="vo-step1-card" class="voiceover-step-card ${hasMusic ? 'is-complete' : ''}">
          <div class="row-between">
            <div class="stack-xs">
              <span class="guide-kicker">Step 1 of 3</span>
              <div class="text-md font-bold">Background Music or Karaoke Track</div>
            </div>
            ${hasMusic ? `<span class="tool-card-badge popular">✓ Ready</span>` : ''}
          </div>

          ${
            hasMusic
              ? `<div class="voiceover-ready-row">
                   <div class="min-w-0 flex-1">
                     <strong class="text-sm word-break">${escapeHTML(musicName)}</strong>
                     <div class="text-xs text-muted tabular">Duration: ${musicDurStr}</div>
                   </div>
                   <div class="row-wrap">
                     <button id="vo-hear-music-btn" type="button" class="btn btn-sm">▶ Play</button>
                     <button id="vo-pick-music-btn" type="button" class="btn btn-sm">Change Song</button>
                   </div>
                 </div>`
              : `<div class="voiceover-empty-actions">
                   <button id="vo-pick-music-btn" type="button" class="btn btn-primary">
                     ${renderIcon('music', 'ui-icon-sm')} Choose Background Song / Karaoke File
                   </button>
                   <span class="text-xs text-muted">Supports MP3, WAV, M4A, or MP4/MOV video • Need karaoke first? <a href="/vocal-remover-karaoke-maker" id="vo-goto-karaoke" class="text-accent underline">Remove Voice from a Song →</a></span>
                 </div>`
          }
        </div>

        <!-- STEP 2: YOUR VOICE -->
        <div id="vo-step2-card" class="voiceover-step-card ${hasVoice ? 'is-complete' : ''}">
          <div class="row-between">
            <div class="stack-xs">
              <span class="guide-kicker">Step 2 of 3</span>
              <div class="text-md font-bold">Your Singing or Speaking Voice</div>
            </div>
            ${hasVoice ? `<span class="tool-card-badge popular">✓ Ready</span>` : ''}
          </div>

          ${
            hasVoice
              ? `<div class="voiceover-ready-row">
                   <div class="min-w-0 flex-1">
                     <strong class="text-sm word-break">${escapeHTML(state.overlayVoiceName || 'Recorded Voice')}</strong>
                     <div class="text-xs text-muted tabular">Duration: ${voiceDurStr}</div>
                   </div>
                   <div class="row-wrap">
                     <button id="vo-hear-voice-btn" type="button" class="btn btn-sm">▶ Play</button>
                     <button id="vo-mic-record-btn" type="button" class="btn btn-sm">${renderIcon('mic', 'ui-icon-sm')} Re-Record</button>
                     <button id="vo-upload-file-btn" type="button" class="btn btn-sm">Change File</button>
                     <button id="vo-clear-voice-btn" type="button" class="btn btn-sm text-danger" title="Remove Voice">✕</button>
                   </div>
                 </div>`
              : `<div class="voiceover-empty-actions">
                   <div class="row-wrap">
                     <button id="vo-mic-record-btn" type="button" class="btn ${hasMusic ? 'btn-primary' : ''}">
                       ${renderIcon('mic', 'ui-icon-sm')} Record Live with Mic
                     </button>
                     <button id="vo-upload-file-btn" type="button" class="btn">
                       Upload Saved Voice (.m4a, .opus, .mp3)
                     </button>
                   </div>
                   <label class="checkbox-label text-xs">
                     <input id="vo-monitor-music-chk" type="checkbox" class="checkbox-input" checked />
                     <span>Play background music while recording (wear earphones so mic hears only your voice)</span>
                   </label>
                 </div>`
          }
          <div id="vo-decode-hint" class="text-xs text-muted hidden"></div>
        </div>

        <!-- STEP 3: VOLUME CONTROLS & STUDIO VOICE EFFECT (Always visible!) -->
        <div class="voiceover-step-card">
          <div class="row-between">
            <div class="stack-xs">
              <span class="guide-kicker">Step 3 of 3</span>
              <div class="text-md font-bold">Adjust Voice &amp; Music Volume</div>
            </div>
            <button id="vo-preview-mix-btn" type="button" class="btn btn-sm ${hasMusic && hasVoice ? 'btn-primary' : ''}">▶ Hear 10s Mix Preview</button>
          </div>

          <div class="mixer-tracks">
            <div id="vo-voice-row" class="mixer-track ${state.overlayVoicePct === 0 ? 'is-muted' : ''}">
              <button id="vo-mute-voice-btn" type="button" class="mixer-mute-btn" title="Mute or unmute Your Voice" aria-label="Toggle Voice mute">
                ${renderIcon(state.overlayVoicePct === 0 ? 'vocal-off' : 'mic', 'ui-icon-sm')}
              </button>
              <span class="mixer-track-name">Your Voice</span>
              <input id="vo-voice-slider" type="range" min="0" max="200" step="5" value="${state.overlayVoicePct}" class="mixer-range mixer-range-voice" aria-label="Your voice volume percentage" />
              <span id="vo-voice-val" class="mixer-pct mixer-pct-voice tabular">${state.overlayVoicePct}%</span>
            </div>
            <div id="vo-music-row" class="mixer-track ${state.overlayMusicPct === 0 ? 'is-muted' : ''}">
              <button id="vo-mute-music-btn" type="button" class="mixer-mute-btn" title="Mute or unmute Music" aria-label="Toggle Music mute">
                ${renderIcon(state.overlayMusicPct === 0 ? 'volume-off' : 'volume', 'ui-icon-sm')}
              </button>
              <span class="mixer-track-name">Music</span>
              <input id="vo-music-slider" type="range" min="0" max="150" step="5" value="${state.overlayMusicPct}" class="mixer-range" aria-label="Background music volume percentage" />
              <span id="vo-music-val" class="mixer-pct tabular">${state.overlayMusicPct}%</span>
            </div>
          </div>

          <div class="choice-grid-auto sub-divider">
            ${styles
              .map(
                (st) => `
              <button type="button" class="choice-card ${state.overlayVocalStyle === st.id ? 'selected' : ''}" data-vo-style="${escapeHTML(st.id)}">
                <div class="text-sm font-bold">${escapeHTML(st.label)}</div>
                <div class="text-xs text-muted">${escapeHTML(st.sub)}</div>
              </button>`
              )
              .join('')}
          </div>

          <div class="voiceover-offset-row sub-divider stack-xs">
            ${
              hasMusic
                ? `<div class="mini-wave-wrap">
                     <canvas id="vo-offset-wave" class="mini-wave-scrubber" aria-label="Drag green handle to choose where your voice starts"></canvas>
                     <div class="mini-wave-hint">
                       <span>Drag green handle to choose where your voice enters in the song</span>
                       <span id="vo-offset-readout" class="tabular">Entry: ${escapeHTML(state.overlayStartSec)}</span>
                     </div>
                   </div>`
                : ''
            }
            <div class="row-wrap">
              <label for="vo-start-input" class="text-xs font-semibold">Voice Starts At:</label>
              <input id="vo-start-input" type="text" class="time-input tabular" value="${escapeHTML(state.overlayStartSec)}" aria-label="Voice start time in music" />
              <span class="text-xs text-muted">Keep <code>0:00</code> to start right away, or drag the green handle after the song intro</span>
            </div>
          </div>
        </div>
      </div>
    `;

    let activeMicStream = null;
    let activeMediaRecorder = null;
    let recTimerId = null;
    let isCancelledCleanup = false;
    let mixSamplePlaying = false;

    const releaseMicResources = () => {
      if (recTimerId) {
        clearInterval(recTimerId);
        recTimerId = null;
      }
      if (activeMediaRecorder && activeMediaRecorder.state !== 'inactive') {
        try {
          activeMediaRecorder.onstop = null;
          activeMediaRecorder.stop();
        } catch (_) {}
      }
      activeMediaRecorder = null;
      if (activeMicStream) {
        try {
          activeMicStream.getTracks().forEach((t) => t.stop());
        } catch (_) {}
        activeMicStream = null;
      }
    };

    activeToolPreviewCleanup = () => {
      isCancelledCleanup = true;
      mixSamplePlaying = false;
      releaseMicResources();
    };

    const gotoKaraoke = $('vo-goto-karaoke');
    if (gotoKaraoke) {
      gotoKaraoke.addEventListener('click', (e) => {
        if (!isSpaPlainClick(e)) return;
        e.preventDefault();
        openTool('karaoke');
      });
    }

    const musicFileInp = $('vo-music-file-input');
    const pickMusicBtn = $('vo-pick-music-btn');
    const loadMusicFileObj = async (f) => {
      if (!f) return;
      hideError();
      global.PureAudioEngine.stopPreview();
      pickMusicBtn.disabled = true;
      pickMusicBtn.textContent = 'Loading Song...';
      try {
        const buf = await global.PureAudioEngine.decodeMediaFile(f);
        if (isCancelledCleanup) return;
        state.files = [f];
        state.decodedBuffer = buf;
        state.trimMode = 'full';
        $('result-panel').classList.add('hidden');
        renderToolSpecificControls();
        updateInspectorSummary();
      } catch (err) {
        if (isCancelledCleanup) return;
        renderToolSpecificControls();
        showError(err.message || 'Unable to read that music file.');
      }
    };

    pickMusicBtn.addEventListener('click', () => musicFileInp.click());
    musicFileInp.addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      await loadMusicFileObj(f);
    });

    const step1Card = $('vo-step1-card');
    if (step1Card) {
      step1Card.addEventListener('dragover', (e) => e.preventDefault());
      step1Card.addEventListener('drop', (e) => {
        e.preventDefault();
        const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (f) loadMusicFileObj(f);
      });
    }

    const hearMusicBtn = $('vo-hear-music-btn');
    if (hearMusicBtn && state.decodedBuffer) {
      let musicPlaying = false;
      hearMusicBtn.addEventListener('click', () => {
        if (musicPlaying && global.PureAudioEngine.isPreviewPlaying()) {
          musicPlaying = false;
          global.PureAudioEngine.stopPreview();
          hearMusicBtn.textContent = '▶ Play';
          return;
        }
        musicPlaying = true;
        hearMusicBtn.textContent = '⏹ Stop';
        global.PureAudioEngine.playBufferSegment(state.decodedBuffer, 0, state.decodedBuffer.duration, () => {
          musicPlaying = false;
          hearMusicBtn.textContent = '▶ Play';
        });
      });
    }

    const recBtn = $('vo-mic-record-btn');
    const uploadBtn = $('vo-upload-file-btn');
    const fileInp = $('voice-overlay-file-input');

    const loadVoiceFileObj = async (f) => {
      if (!f) return;
      hideError();
      global.PureAudioEngine.stopPreview();
      const hint = $('vo-decode-hint');
      if (hint) {
        hint.textContent = `Loading voice file "${f.name}"...`;
        hint.classList.remove('hidden');
      }
      uploadBtn.disabled = true;
      try {
        const decoded = await global.PureAudioEngine.decodeMediaFile(f);
        if (isCancelledCleanup) return;
        state.overlayVoiceBuffer = decoded;
        state.overlayVoiceName = f.name;
        $('result-panel').classList.add('hidden');
        renderToolSpecificControls();
        updateInspectorSummary();
      } catch (err) {
        if (isCancelledCleanup) return;
        renderToolSpecificControls();
        showError(err.message || 'Could not decode that voice recording.');
      }
    };

    uploadBtn.addEventListener('click', () => fileInp.click());
    fileInp.addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      await loadVoiceFileObj(f);
    });

    const step2Card = $('vo-step2-card');
    if (step2Card) {
      step2Card.addEventListener('dragover', (e) => e.preventDefault());
      step2Card.addEventListener('drop', (e) => {
        e.preventDefault();
        const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (f) loadVoiceFileObj(f);
      });
    }

    recBtn.addEventListener('click', async () => {
      hideError();
      if (activeMediaRecorder && activeMediaRecorder.state === 'recording') {
        global.PureAudioEngine.stopPreview();
        activeMediaRecorder.stop();
        return;
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
        showError('Microphone recording is not supported in this browser. Tap Upload Saved Voice instead.');
        return;
      }

      try {
        global.PureAudioEngine.stopPreview();
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true },
        });
        if (isCancelledCleanup) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        activeMicStream = stream;

        const mimeCandidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
        const chosenMime =
          typeof MediaRecorder.isTypeSupported === 'function'
            ? mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || ''
            : '';
        const recorder = chosenMime ? new MediaRecorder(stream, { mimeType: chosenMime }) : new MediaRecorder(stream);
        activeMediaRecorder = recorder;

        const chunks = [];
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };

        const startOffset = global.PureAudioEngine.parseTimestamp(state.overlayStartSec, 0);
        const monitorChk = $('vo-monitor-music-chk');
        const playBacking = (!monitorChk || monitorChk.checked) && Boolean(state.decodedBuffer);

        recorder.onstop = async () => {
          global.PureAudioEngine.stopPreview();
          releaseMicResources();
          if (isCancelledCleanup || !chunks.length) return;
          recBtn.disabled = true;
          recBtn.classList.remove('btn-record-active');
          recBtn.textContent = 'Saving Voice...';
          try {
            const blobType = recorder.mimeType || chosenMime || 'audio/webm';
            const ext = blobType.includes('mp4') ? 'm4a' : blobType.includes('ogg') ? 'ogg' : 'webm';
            const recFile = new File(chunks, `Mic_Recording.${ext}`, { type: blobType });
            const decoded = await global.PureAudioEngine.decodeMediaFile(recFile);
            if (isCancelledCleanup) return;
            state.overlayVoiceBuffer = decoded;
            state.overlayVoiceName = 'Live Mic Recording';
            $('result-panel').classList.add('hidden');
            renderToolSpecificControls();
            updateInspectorSummary();
          } catch (err) {
            if (isCancelledCleanup) return;
            renderToolSpecificControls();
            showError(`Could not decode microphone audio: ${err.message || err}`);
          }
        };

        const startedAtMs = Date.now();
        recorder.start(250);
        if (playBacking) {
          global.PureAudioEngine.playBufferSegment(
            state.decodedBuffer,
            Math.min(startOffset, Math.max(0, state.decodedBuffer.duration - 0.5)),
            state.decodedBuffer.duration
          );
        }

        recBtn.classList.add('btn-record-active');
        recBtn.textContent = '⏹ Stop Recording (0:00)';
        recTimerId = setInterval(() => {
          const elapsedSec = Math.floor((Date.now() - startedAtMs) / 1000);
          recBtn.textContent = `⏹ Stop Recording (${global.PureAudioEngine.formatDuration(elapsedSec)})`;
          if (elapsedSec >= 600 && activeMediaRecorder && activeMediaRecorder.state === 'recording') {
            activeMediaRecorder.stop();
          }
        }, 500);
      } catch (err) {
        releaseMicResources();
        showError('Microphone access was blocked. Allow microphone permission in your browser address bar, or tap Upload Saved Voice.');
      }
    });

    const hearVoiceBtn = $('vo-hear-voice-btn');
    if (hearVoiceBtn && state.overlayVoiceBuffer) {
      let voiceOnlyPlaying = false;
      hearVoiceBtn.addEventListener('click', () => {
        if (voiceOnlyPlaying && global.PureAudioEngine.isPreviewPlaying()) {
          voiceOnlyPlaying = false;
          global.PureAudioEngine.stopPreview();
          hearVoiceBtn.textContent = '▶ Play';
          return;
        }
        voiceOnlyPlaying = true;
        hearVoiceBtn.textContent = '⏹ Stop';
        global.PureAudioEngine.playBufferSegment(state.overlayVoiceBuffer, 0, state.overlayVoiceBuffer.duration, () => {
          voiceOnlyPlaying = false;
          hearVoiceBtn.textContent = '▶ Play';
        });
      });
    }

    const clearVoiceBtn = $('vo-clear-voice-btn');
    if (clearVoiceBtn) {
      clearVoiceBtn.addEventListener('click', () => {
        global.PureAudioEngine.stopPreview();
        state.overlayVoiceBuffer = null;
        state.overlayVoiceName = '';
        renderToolSpecificControls();
        updateInspectorSummary();
      });
    }

    let savedVoicePct = state.overlayVoicePct || 120;
    let savedMusicPct = state.overlayMusicPct || 75;

    const setVoRangeFill = (el, val, maxVal) => {
      if (!el) return;
      const ratio = Math.max(0, Math.min(100, (Number(val) / maxVal) * 100));
      el.style.setProperty('--fill', `${ratio.toFixed(1)}%`);
    };

    const syncVoSlidersUI = () => {
      const vSl = $('vo-voice-slider');
      const mSl = $('vo-music-slider');
      vSl.value = String(state.overlayVoicePct);
      setVoRangeFill(vSl, state.overlayVoicePct, 200);
      $('vo-voice-val').textContent = `${state.overlayVoicePct}%`;
      $('vo-voice-row').classList.toggle('is-muted', state.overlayVoicePct === 0);
      $('vo-mute-voice-btn').innerHTML = renderIcon(state.overlayVoicePct === 0 ? 'vocal-off' : 'mic', 'ui-icon-sm');

      mSl.value = String(state.overlayMusicPct);
      setVoRangeFill(mSl, state.overlayMusicPct, 150);
      $('vo-music-val').textContent = `${state.overlayMusicPct}%`;
      $('vo-music-row').classList.toggle('is-muted', state.overlayMusicPct === 0);
      $('vo-mute-music-btn').innerHTML = renderIcon(state.overlayMusicPct === 0 ? 'volume-off' : 'volume', 'ui-icon-sm');
    };

    syncVoSlidersUI();

    $('vo-voice-slider').addEventListener('input', (e) => {
      state.overlayVoicePct = Number(e.target.value);
      if (state.overlayVoicePct > 0) savedVoicePct = state.overlayVoicePct;
      syncVoSlidersUI();
    });
    $('vo-music-slider').addEventListener('input', (e) => {
      state.overlayMusicPct = Number(e.target.value);
      if (state.overlayMusicPct > 0) savedMusicPct = state.overlayMusicPct;
      syncVoSlidersUI();
    });
    $('vo-mute-voice-btn').addEventListener('click', () => {
      state.overlayVoicePct = state.overlayVoicePct > 0 ? 0 : savedVoicePct || 120;
      syncVoSlidersUI();
    });
    $('vo-mute-music-btn').addEventListener('click', () => {
      state.overlayMusicPct = state.overlayMusicPct > 0 ? 0 : savedMusicPct || 75;
      syncVoSlidersUI();
    });

    box.querySelectorAll('[data-vo-style]').forEach((b) =>
      b.addEventListener('click', () => {
        global.PureAudioEngine.stopPreview();
        state.overlayVocalStyle = b.getAttribute('data-vo-style');
        renderToolSpecificControls();
      })
    );

    const startInp = $('vo-start-input');
    const voOffsetWave = $('vo-offset-wave');
    const redrawVoWave =
      state.decodedBuffer && voOffsetWave
        ? bindInteractiveWaveScrubber(voOffsetWave, state.decodedBuffer, {
            mode: 'marker',
            getMarker: () => ({
              markerSec: global.PureAudioEngine.parseTimestamp(state.overlayStartSec, 0),
              spanSec: state.overlayVoiceBuffer ? state.overlayVoiceBuffer.duration : 10,
            }),
            onChange: (sec) => {
              const fmt = global.PureAudioEngine.formatDuration(sec);
              state.overlayStartSec = fmt;
              if (startInp) startInp.value = fmt;
              const ro = $('vo-offset-readout');
              if (ro) ro.textContent = `Entry: ${fmt}`;
              updateInspectorSummary();
            },
          })
        : null;

    if (startInp) {
      const syncStartOffset = (e) => {
        state.overlayStartSec = e.target.value.trim() || '0:00';
        const ro = $('vo-offset-readout');
        if (ro) ro.textContent = `Entry: ${state.overlayStartSec}`;
        if (redrawVoWave) redrawVoWave();
        updateInspectorSummary();
      };
      startInp.addEventListener('input', syncStartOffset);
      startInp.addEventListener('change', syncStartOffset);
    }

    const previewMixBtn = $('vo-preview-mix-btn');
    if (previewMixBtn) {
      previewMixBtn.addEventListener('click', async () => {
        if (!state.decodedBuffer) {
          showError('Step 1: Choose a background song or karaoke file first.');
          return;
        }
        if (!state.overlayVoiceBuffer) {
          showError('Step 2: Record your voice with the mic or upload a voice file first.');
          return;
        }
        if (mixSamplePlaying && global.PureAudioEngine.isPreviewPlaying()) {
          mixSamplePlaying = false;
          global.PureAudioEngine.stopPreview();
          previewMixBtn.textContent = '▶ Hear 10s Mix Preview';
          return;
        }
        hideError();
        global.PureAudioEngine.stopPreview();
        previewMixBtn.disabled = true;
        previewMixBtn.textContent = 'Mixing preview...';
        try {
          const rawStartVal = ($('vo-start-input') && $('vo-start-input').value) || state.overlayStartSec;
          const startOffset = global.PureAudioEngine.parseTimestamp(rawStartVal, 0);
          state.overlayStartSec = rawStartVal.trim() || '0:00';
          const winStart = Math.max(0, Math.min(Math.max(0, state.decodedBuffer.duration - 2), startOffset - 1));
          const winEnd = Math.min(state.decodedBuffer.duration, winStart + 10);
          const musicSlice = global.PureAudioEngine.sliceAudioBuffer(state.decodedBuffer, winStart, winEnd, 0.02);
          const voiceSliceDur = Math.min(state.overlayVoiceBuffer.duration, 10);
          const voiceSlice = global.PureAudioEngine.sliceAudioBuffer(state.overlayVoiceBuffer, 0, voiceSliceDur, 0.015);
          const relVoiceOffset = Math.max(0, startOffset - winStart);
          const sampleMix = await global.PureAudioEngine.mixVoiceOverMusic(musicSlice, voiceSlice, {
            voicePct: state.overlayVoicePct,
            musicPct: state.overlayMusicPct,
            vocalStyle: state.overlayVocalStyle,
            startOffsetSec: relVoiceOffset,
          });
          if (isCancelledCleanup) return;
          mixSamplePlaying = true;
          previewMixBtn.disabled = false;
          previewMixBtn.textContent = '⏹ Stop Preview';
          global.PureAudioEngine.playBufferSegment(sampleMix, 0, sampleMix.duration, () => {
            mixSamplePlaying = false;
            previewMixBtn.textContent = '▶ Hear 10s Mix Preview';
          });
        } catch (err) {
          previewMixBtn.disabled = false;
          previewMixBtn.textContent = '▶ Hear 10s Mix Preview';
          showError(err.message || 'Unable to preview voice mix.');
        }
      });
    }
    return;
  }

  if (id === 'karaoke' || id === 'vocals') {
    box.classList.remove('hidden');
    const quickPresets = [
      { v: 0, m: 100, label: 'No Voice (Music Only)' },
      { v: 100, m: 0, label: 'No Music (Voice Only)' },
      { v: 25, m: 100, label: 'Karaoke (25% Voice)' },
    ];

    const fmtSec = (s) => global.PureAudioEngine.formatDuration(Math.max(0, Math.floor(s || 0)));

    box.innerHTML = `
      <div class="mixer-header">
        <div>
          <div class="row-wrap">
            <span class="mixer-title">Music &amp; Voice Volume</span>
            <span id="ai-quota-badge" class="tool-card-badge popular tabular">${escapeHTML(formatAiQuotaBadgeText())}</span>
          </div>
          <div id="stem-live-hint" class="mixer-sub">Slide to set how much Music and Voice you want in your output MP3</div>
        </div>
        <button id="play-live-stems-btn" type="button" class="btn btn-sm btn-primary">▶ Listen Preview</button>
      </div>

      <div class="mixer-tracks">
        <div id="music-track-row" class="mixer-track ${state.musicVolumePct === 0 ? 'is-muted' : ''}">
          <button id="mute-music-btn" type="button" class="mixer-mute-btn" title="Mute or unmute Music" aria-label="Toggle Music mute">
            ${renderIcon(state.musicVolumePct === 0 ? 'volume-off' : 'volume', 'ui-icon-sm')}
          </button>
          <span class="mixer-track-name">Music</span>
          <input id="music-pct-slider" type="range" min="0" max="150" step="1" value="${state.musicVolumePct}" class="mixer-range" aria-label="Music volume percentage" />
          <span id="music-pct-val" class="mixer-pct tabular">${state.musicVolumePct}%</span>
        </div>

        <div id="voice-track-row" class="mixer-track ${state.vocalVolumePct === 0 ? 'is-muted' : ''}">
          <button id="mute-voice-btn" type="button" class="mixer-mute-btn" title="Mute or unmute Voice" aria-label="Toggle Voice mute">
            ${renderIcon(state.vocalVolumePct === 0 ? 'vocal-off' : 'mic', 'ui-icon-sm')}
          </button>
          <span class="mixer-track-name">Voice</span>
          <input id="vocal-pct-slider" type="range" min="0" max="150" step="1" value="${state.vocalVolumePct}" class="mixer-range mixer-range-voice" aria-label="Voice volume percentage" />
          <span id="vocal-pct-val" class="mixer-pct mixer-pct-voice tabular">${state.vocalVolumePct}%</span>
        </div>
      </div>

      <div id="mixer-seek-box" class="mixer-seek-bar hidden">
        <span id="mixer-cur-time" class="tabular">0:00</span>
        <input id="mixer-seek-slider" type="range" min="0" max="100" step="0.5" value="0" class="mixer-range" aria-label="Seek live preview position" />
        <span id="mixer-end-time" class="tabular">0:00</span>
      </div>

      <div class="mixer-pills">
        ${quickPresets
          .map((qp) => {
            const active = state.vocalVolumePct === qp.v && state.musicVolumePct === qp.m;
            return `<button type="button" class="mixer-pill ${active ? 'active' : ''}" data-stem-v="${qp.v}" data-stem-m="${qp.m}">${escapeHTML(qp.label)}</button>`;
          })
          .join('')}
      </div>
    `;

    const vSlider = box.querySelector('#vocal-pct-slider');
    const mSlider = box.querySelector('#music-pct-slider');
    const vVal = box.querySelector('#vocal-pct-val');
    const mVal = box.querySelector('#music-pct-val');
    const vRow = box.querySelector('#voice-track-row');
    const mRow = box.querySelector('#music-track-row');
    const muteVoiceBtn = box.querySelector('#mute-voice-btn');
    const muteMusicBtn = box.querySelector('#mute-music-btn');
    const presetCards = box.querySelectorAll('[data-stem-v]');
    const playLiveBtn = box.querySelector('#play-live-stems-btn');
    const liveHint = box.querySelector('#stem-live-hint');
    const seekBox = box.querySelector('#mixer-seek-box');
    const seekSlider = box.querySelector('#mixer-seek-slider');
    const curTimeEl = box.querySelector('#mixer-cur-time');
    const endTimeEl = box.querySelector('#mixer-end-time');

    fetchAiQuotaStatus().then((q) => {
      if (q) refreshAiQuotaBadgeDOM(q);
    });

    let lastNonZeroVoice = state.vocalVolumePct > 0 ? state.vocalVolumePct : 100;
    let lastNonZeroMusic = state.musicVolumePct > 0 ? state.musicVolumePct : 100;
    let liveStemPlaying = false;
    let isDraggingSeek = false;
    let playSessionId = 0;
    let playStartOffset = 0;
    let pausedOffset = 0;
    let playStartedWallMs = 0;
    let seekTimer = null;

    const clearSeekTimer = () => {
      if (seekTimer) {
        clearInterval(seekTimer);
        seekTimer = null;
      }
    };

    activeToolPreviewCleanup = () => {
      playSessionId++;
      liveStemPlaying = false;
      clearSeekTimer();
    };

    const getCurrentElapsedSec = (totalDur) => {
      if (!liveStemPlaying) return pausedOffset;
      const hwPos = global.PureAudioEngine.getPreviewPositionSec
        ? global.PureAudioEngine.getPreviewPositionSec()
        : null;
      if (hwPos !== null) return Math.min(totalDur, hwPos);
      return Math.min(totalDur, playStartOffset + (Date.now() - playStartedWallMs) / 1000);
    };

    const syncSliderFill = (sliderEl, pct, maxVal = 150) => {
      const ratio = Math.max(0, Math.min(100, (pct / maxVal) * 100));
      sliderEl.style.setProperty('--fill', `${ratio.toFixed(1)}%`);
    };

    const syncMixControls = (userChanged = false) => {
      if (state.vocalVolumePct > 0) lastNonZeroVoice = state.vocalVolumePct;
      if (state.musicVolumePct > 0) lastNonZeroMusic = state.musicVolumePct;

      vVal.textContent = `${state.vocalVolumePct}%`;
      mVal.textContent = `${state.musicVolumePct}%`;
      vSlider.value = String(state.vocalVolumePct);
      mSlider.value = String(state.musicVolumePct);
      syncSliderFill(vSlider, state.vocalVolumePct, 150);
      syncSliderFill(mSlider, state.musicVolumePct, 150);

      vRow.classList.toggle('is-muted', state.vocalVolumePct === 0);
      mRow.classList.toggle('is-muted', state.musicVolumePct === 0);
      muteVoiceBtn.innerHTML = renderIcon(state.vocalVolumePct === 0 ? 'vocal-off' : 'mic', 'ui-icon-sm');
      muteMusicBtn.innerHTML = renderIcon(state.musicVolumePct === 0 ? 'volume-off' : 'volume', 'ui-icon-sm');

      presetCards.forEach((card) => {
        const match =
          Number(card.getAttribute('data-stem-v')) === state.vocalVolumePct &&
          Number(card.getAttribute('data-stem-m')) === state.musicVolumePct;
        card.classList.toggle('active', match);
      });

      global.PureAudioEngine.setLiveStemVolumes(state.vocalVolumePct, state.musicVolumePct);

      if (userChanged && !liveStemPlaying && !$('result-panel').classList.contains('hidden') && liveHint) {
        liveHint.textContent = 'Volume updated — click Process & Export MP3 on the right to save a new MP3';
      }
    };

    syncMixControls(false);

    vSlider.addEventListener('input', () => {
      state.vocalVolumePct = Number(vSlider.value);
      syncMixControls(true);
    });
    mSlider.addEventListener('input', () => {
      state.musicVolumePct = Number(mSlider.value);
      syncMixControls(true);
    });

    muteVoiceBtn.addEventListener('click', () => {
      state.vocalVolumePct = state.vocalVolumePct === 0 ? lastNonZeroVoice : 0;
      syncMixControls(true);
    });
    muteMusicBtn.addEventListener('click', () => {
      state.musicVolumePct = state.musicVolumePct === 0 ? lastNonZeroMusic : 0;
      syncMixControls(true);
    });

    presetCards.forEach((card) => {
      card.addEventListener('click', () => {
        state.vocalVolumePct = Number(card.getAttribute('data-stem-v'));
        state.musicVolumePct = Number(card.getAttribute('data-stem-m'));
        syncMixControls(true);
      });
    });

    const startLivePlaybackFrom = (offsetSec) => {
      if (!state.cachedStems) return;
      const { vocalBuffer, musicBuffer } = state.cachedStems;
      const totalDur = vocalBuffer.duration;

      // Advance session ID & stop any previous source BEFORE setting new UI state so old onEnded never overwrites us!
      const sessionId = ++playSessionId;
      clearSeekTimer();
      global.PureAudioEngine.stopPreview();

      playStartOffset = Math.max(0, Math.min(Math.max(0, totalDur - 0.1), offsetSec));
      pausedOffset = playStartOffset;
      playStartedWallMs = Date.now();
      liveStemPlaying = true;
      playLiveBtn.textContent = '⏸ Pause Preview';
      seekBox.classList.remove('hidden');
      seekSlider.max = String(totalDur);
      endTimeEl.textContent = fmtSec(totalDur);
      curTimeEl.textContent = fmtSec(playStartOffset);
      seekSlider.value = String(playStartOffset);
      syncSliderFill(seekSlider, playStartOffset, totalDur || 1);

      global.PureAudioEngine.playDualStemPreview(
        vocalBuffer,
        musicBuffer,
        state.vocalVolumePct,
        state.musicVolumePct,
        playStartOffset,
        totalDur,
        () => {
          if (sessionId !== playSessionId) return;
          const reachedEnd = Date.now() - playStartedWallMs >= (totalDur - playStartOffset - 0.25) * 1000;
          pausedOffset = reachedEnd ? 0 : getCurrentElapsedSec(totalDur);
          liveStemPlaying = false;
          clearSeekTimer();
          playLiveBtn.textContent = '▶ Listen Preview';
          if (reachedEnd) {
            curTimeEl.textContent = '0:00';
            seekSlider.value = '0';
            syncSliderFill(seekSlider, 0, totalDur || 1);
          }
        }
      );

      seekTimer = setInterval(() => {
        if (sessionId !== playSessionId || !liveStemPlaying) {
          clearSeekTimer();
          return;
        }
        if (isDraggingSeek) return;
        const cur = getCurrentElapsedSec(totalDur);
        pausedOffset = cur;
        curTimeEl.textContent = fmtSec(cur);
        seekSlider.value = String(cur);
        syncSliderFill(seekSlider, cur, totalDur || 1);
      }, 200);
    };

    seekSlider.addEventListener('pointerdown', () => {
      isDraggingSeek = true;
    });
    seekSlider.addEventListener('input', () => {
      isDraggingSeek = true;
      const target = Number(seekSlider.value);
      pausedOffset = target;
      curTimeEl.textContent = fmtSec(target);
      if (state.cachedStems) {
        syncSliderFill(seekSlider, target, state.cachedStems.vocalBuffer.duration || 1);
      }
    });
    seekSlider.addEventListener('change', () => {
      isDraggingSeek = false;
      const target = Number(seekSlider.value);
      pausedOffset = target;
      if (state.cachedStems) {
        startLivePlaybackFrom(target);
      }
    });

    playLiveBtn.addEventListener('click', async () => {
      if (!state.decodedBuffer) {
        showError('Select an audio or video file above first to listen and adjust Music & Voice.');
        return;
      }
      if (liveStemPlaying && global.PureAudioEngine.isPreviewPlaying()) {
        const totalDur = state.cachedStems ? state.cachedStems.vocalBuffer.duration : 0;
        pausedOffset = getCurrentElapsedSec(totalDur);
        playSessionId++;
        liveStemPlaying = false;
        clearSeekTimer();
        global.PureAudioEngine.stopPreview();
        playLiveBtn.textContent = '▶ Listen Preview';
        return;
      }
      hideError();
      playLiveBtn.disabled = true;
      const mainActionBtn = $('convert-action-btn');
      if (mainActionBtn) mainActionBtn.disabled = true;
      try {
        if (!state.cachedStems || state.cachedStems.sourceBuffer !== state.decodedBuffer) {
          const tgPreviewAdPromise = maybeShowTelegramAd();
          pausedOffset = 0;
          playLiveBtn.textContent = 'AI Separating (0%)...';
          setProgress(2, 'Starting Studio AI Vocal Separator...');
          const separated = await separateStemsSmart(state.decodedBuffer, (pct, label) => {
            playLiveBtn.textContent = `AI Separating (${pct}%)...`;
            setProgress(pct, label || `AI Separating Voice & Music (${pct}%)...`);
          });
          await tgPreviewAdPromise;
          $('progress-panel').classList.add('hidden');
          state.cachedStems = { sourceBuffer: state.decodedBuffer, ...separated };
          refreshAiQuotaBadgeDOM();
        }
        playLiveBtn.disabled = false;
        if (liveHint) {
          liveHint.textContent = state.cachedStems.isAiSeparated
            ? 'AI Separated! Move Music or Voice slider live while listening — 0 wait when exporting MP3!'
            : 'Move the Music or Voice slider while listening to hear changes live!';
        }
        const totalDur = state.cachedStems.vocalBuffer.duration;
        const resumeAt = pausedOffset >= totalDur - 0.25 ? 0 : pausedOffset;
        startLivePlaybackFrom(resumeAt);
      } catch (err) {
        $('progress-panel').classList.add('hidden');
        liveStemPlaying = false;
        clearSeekTimer();
        playLiveBtn.disabled = false;
        playLiveBtn.textContent = '▶ Listen Preview';
        if (!(err && err.isCancelled)) {
          showError(err.message || 'Unable to prepare live preview.');
        }
      } finally {
        if (mainActionBtn) mainActionBtn.disabled = false;
      }
    });
    return;
  }

  box.classList.add('hidden');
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

function activateStandalonePageView({ id, kind, breadcrumbCat, title, subtitle, slug, metaDescription, jsonLd, bodyHtml, pushUrl }) {
  abortActiveAiWorker();
  runToolPreviewCleanup();
  global.PureAudioEngine.stopPreview();
  pauseResultAudioPlayer();
  state.view = 'page';
  state.activePage = { id, kind };
  setDocumentView('page');

  $('view-home').classList.add('hidden');
  $('view-workspace').classList.add('hidden');
  $('view-page').classList.remove('hidden');

  $('hero-heading').textContent = '';
  $('hero-lead').textContent = '';
  $('ws-title').textContent = '';

  $('page-breadcrumb-home').textContent = `← All ${state.tools.length} Tools`;
  $('page-breadcrumb-cat').textContent = breadcrumbCat;
  $('legal-modal-title').textContent = title;
  $('page-subtitle').textContent = subtitle || '';
  $('page-article-body').innerHTML = bodyHtml;

  const brand = (state.config && state.config.brand) || {};
  const brandName = brand.name || 'Audio Slice Lab';
  syncDocumentSeo({
    title: `${title} — ${brandName}`,
    description: metaDescription || subtitle || title,
    canonicalPath: slug,
    jsonLd,
  });

  renderNavigation();
  if (pushUrl) {
    pushSpaRoute({ pageId: id, kind }, slug);
  }
  global.scrollTo(0, 0);
}

export function openGuidesHub(pushUrl = true) {
  const brand = (state.config && state.config.brand) || {};
  const siteUrl = (brand.siteUrl || 'https://audioslicelab.com').replace(/\/+$/, '');
  const guides = state.guides || [];

  const cardsHtml = guides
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

  const bodyHtml = `
    <header class="guide-header">
      <span class="guide-kicker">Step-by-Step Tutorials</span>
      <h2>Learn Audio Editing, Sangeet Mixing, AI Vocals &amp; Formats</h2>
      <p>Clear, practical guides written in everyday language—no studio jargon required. Pick a topic below to read tips and jump straight into the matching browser tool.</p>
    </header>
    <div class="related-tools-grid sub-divider">${cardsHtml}</div>
  `;

  activateStandalonePageView({
    id: 'audio-guides',
    kind: 'guide',
    breadcrumbCat: 'Guides & Tutorials',
    title: 'Audio Editing, Mixing & Format Guides',
    subtitle: 'Practical tutorials for wedding Sangeet dance medleys, studio AI karaoke & vocal separation, fixing quiet or one-ear recordings, and shrinking audio files.',
    slug: '/audio-guides',
    metaDescription: 'Read step-by-step plain-English guides on mixing wedding Sangeet dance songs, AI vocal removal, fixing quiet or one-ear audio, and converting OPUS/M4A to MP3.',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: `Audio Editing, Mixing & Format Guides — ${brand.name || 'Audio Slice Lab'}`,
      url: `${siteUrl}/audio-guides`,
    },
    bodyHtml,
    pushUrl,
  });

  $('page-article-body').querySelectorAll('[data-open-guide]').forEach((a) => {
    a.addEventListener('click', (e) => {
      if (!isSpaPlainClick(e)) return;
      e.preventDefault();
      openGuide(a.getAttribute('data-open-guide'));
    });
  });
}

export function openGuide(guideId, pushUrl = true) {
  const guide = (state.guides || []).find((g) => g.id === guideId);
  if (!guide) {
    openGuidesHub(pushUrl);
    return;
  }
  const brand = (state.config && state.config.brand) || {};
  const siteUrl = (brand.siteUrl || 'https://audioslicelab.com').replace(/\/+$/, '');
  const fullUrl = `${siteUrl}${guide.slug}`;

  const relatedTools = (guide.relatedToolIds || [])
    .map((tid) => state.tools.find((t) => t.id === tid))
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
                <span class="tool-card-arrow">${renderIcon('arrowUpRight', 'ui-icon-sm')}</span>
              </div>
              <div class="text-xs text-muted">${escapeHTML(t.subtitle)}</div>
            </a>`
            )
            .join('')}
        </div>
      </section>`
    : '';

  const otherGuides = (state.guides || []).filter((g) => g.id !== guide.id).slice(0, 3);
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
                <span class="tool-card-arrow">${renderIcon('arrowUpRight', 'ui-icon-sm')}</span>
              </div>
              <div class="text-xs text-muted">${escapeHTML(g.subtitle)}</div>
            </a>`
            )
            .join('')}
        </div>
      </section>`
    : '';

  const bodyHtml = renderSectionsBodyHtml(guide.sections || [], []) + relatedHtml + moreGuidesHtml;

  activateStandalonePageView({
    id: guide.id,
    kind: 'guide',
    breadcrumbCat: `${guide.category || 'Audio Guide'} • ${guide.readTime || '5 min read'}`,
    title: guide.title,
    subtitle: guide.subtitle,
    slug: guide.slug,
    metaDescription: guide.metaDescription || guide.subtitle,
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'Article',
          headline: guide.title,
          description: guide.metaDescription || guide.subtitle,
          url: fullUrl,
          author: { '@type': 'Organization', name: brand.name || 'Audio Slice Lab' },
          publisher: { '@type': 'Organization', name: brand.name || 'Audio Slice Lab' },
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: brand.name || 'Audio Slice Lab', item: `${siteUrl}/` },
            { '@type': 'ListItem', position: 2, name: 'Audio Guides', item: `${siteUrl}/audio-guides` },
            { '@type': 'ListItem', position: 3, name: guide.shortTitle || guide.title, item: fullUrl },
          ],
        },
      ],
    },
    bodyHtml,
    pushUrl,
  });

  const articleEl = $('page-article-body');
  articleEl.querySelectorAll('[data-related-tool]').forEach((a) => {
    a.addEventListener('click', (e) => {
      if (!isSpaPlainClick(e)) return;
      e.preventDefault();
      openTool(a.getAttribute('data-related-tool'));
    });
  });
  articleEl.querySelectorAll('[data-open-guide]').forEach((a) => {
    a.addEventListener('click', (e) => {
      if (!isSpaPlainClick(e)) return;
      e.preventDefault();
      openGuide(a.getAttribute('data-open-guide'));
    });
  });
}

export function openLegalPage(pageId, pushUrl = true) {
  const pages = (state.config && state.config.legalPages) || [];
  const page = pages.find((p) => p.id === pageId);
  if (!page) return;

  const brand = (state.config && state.config.brand) || {};
  const siteUrl = (brand.siteUrl || 'https://audioslicelab.com').replace(/\/+$/, '');
  const fullUrl = `${siteUrl}${page.slug}`;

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

  const bodyHtml = contactFormHtml + renderSectionsBodyHtml(page.sections || [], page.paragraphs || []);
  const schemaType = page.id === 'about' ? 'AboutPage' : page.id === 'contact' ? 'ContactPage' : 'WebPage';

  activateStandalonePageView({
    id: page.id,
    kind: 'legal',
    breadcrumbCat: page.kicker || 'Platform & Legal',
    title: page.title,
    subtitle: page.lead || (page.paragraphs && page.paragraphs[0]) || '',
    slug: page.slug,
    metaDescription: page.metaDescription || page.lead || page.title,
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': schemaType,
      name: `${page.title} — ${brand.name || 'Audio Slice Lab'}`,
      url: fullUrl,
      description: page.metaDescription || page.lead || page.title,
    },
    bodyHtml,
    pushUrl,
  });

  if (page.isContactForm && $('contact-form')) {
    $('contact-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const st = $('c-status');
      const submitBtn = $('c-submit-btn');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Sending...';
      st.className = 'text-xs text-muted';
      st.textContent = 'Sending your message...';
      try {
        const data = await requestJSON('/api/contact', {
          name: $('c-name').value.trim(),
          email: $('c-email').value.trim(),
          message: $('c-msg').value.trim(),
        });
        st.className = 'text-xs text-success font-semibold';
        st.textContent = data.message;
        $('contact-form').reset();
      } catch (error) {
        st.className = 'text-xs text-danger';
        st.textContent = `Message not sent: ${error.message}`;
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Send Message';
      }
    });
  }
}
