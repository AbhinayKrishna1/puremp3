import { global, state, $ } from './state.js';
import { drawWaveform, renderTrimModeUI, renderMedleyList } from './media.js';
import { updateInspectorSummary, hideError, escapeHTML } from './processing.js';
import { renderIcon } from './icons.js';
import { refreshSlidingPills } from './hover-fx.js';

let searchQuery = '';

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

export function renderNavigation() {
  const homeActive = state.view === 'home';
  const strip = $('tool-strip');
  let stripHtml = `<a href="/" class="strip-tab ${homeActive ? 'active' : ''}" data-nav="home">${renderIcon('grid', 'ui-icon-sm')} All Tools</a>`;
  stripHtml += state.tools
    .map((t) => {
      const isAct = state.view === 'workspace' && state.activeTool && state.activeTool.id === t.id;
      return `<a href="${escapeHTML(t.slug)}" class="strip-tab ${isAct ? 'active' : ''}" data-tool="${t.id}">${renderIcon(t.icon, 'ui-icon-sm')} ${escapeHTML(t.shortName)}</a>`;
    })
    .join('');
  strip.innerHTML = stripHtml;

  strip.querySelectorAll('[data-nav="home"]').forEach((a) =>
    a.addEventListener('click', (e) => {
      if (!isSpaPlainClick(e)) return;
      e.preventDefault();
      navigateHome();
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
  sidebar.innerHTML = sideHtml;
  sidebar.querySelectorAll('[data-nav="home"]').forEach((a) =>
    a.addEventListener('click', (e) => {
      if (!isSpaPlainClick(e)) return;
      e.preventDefault();
      navigateHome();
    })
  );
  sidebar.querySelectorAll('[data-tool]').forEach((a) =>
    a.addEventListener('click', (e) => {
      if (!isSpaPlainClick(e)) return;
      e.preventDefault();
      openTool(a.getAttribute('data-tool'));
    })
  );
  refreshSlidingPills();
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

  const ldScript = $('seo-jsonld');
  if (ldScript && jsonLd) {
    ldScript.textContent = JSON.stringify(jsonLd);
  }
}

function buildHomeJsonLd(brand) {
  const siteUrl = (brand.siteUrl || 'https://audioslicelab.com').replace(/\/+$/, '');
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
  const fullUrl = `${siteUrl}${tool.slug}`;
  const graph = [
    {
      '@type': 'SoftwareApplication',
      name: tool.title,
      url: fullUrl,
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

  const faqsHtml = (guide.faqs || [])
    .map(
      (faq) => `
      <section class="guide-faq">
        <h3>${escapeHTML(faq.q)}</h3>
        <p>${escapeHTML(faq.a)}</p>
      </section>`
    )
    .join('');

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

    <section class="guide-section" aria-labelledby="tool-faq-heading">
      <div class="guide-section-heading">
        <span class="guide-kicker">Common Questions</span>
        <h2 id="tool-faq-heading">Frequently asked questions</h2>
      </div>
      <div class="guide-faq-grid">${faqsHtml}</div>
    </section>
    ${relatedHtml}
  `;

  container.querySelectorAll('[data-related-tool]').forEach((a) => {
    a.addEventListener('click', (e) => {
      if (!isSpaPlainClick(e)) return;
      e.preventDefault();
      openTool(a.getAttribute('data-related-tool'));
    });
  });
}

export function navigateHome(pushUrl = true) {
  global.PureAudioEngine.stopPreview();
  state.view = 'home';
  setDocumentView('home');
  $('view-home').classList.remove('hidden');
  $('view-workspace').classList.add('hidden');
  const brand = state.config.brand || {};
  const brandName = brand.name || 'Audio Slice Lab';
  syncDocumentSeo({
    title: `${brandName} — ${brand.heroHeading || ''}`,
    description: brand.metaDescription || brand.heroLead || '',
    canonicalPath: '/',
    jsonLd: buildHomeJsonLd(brand),
  });
  if (pushUrl && global.history && global.history.pushState) {
    global.history.pushState({}, '', '/');
  }
  renderNavigation();
  renderHomeDirectory();
  global.scrollTo({ top: 0, behavior: 'smooth' });
}

export function openTool(toolId, pushUrl = true) {
  global.PureAudioEngine.stopPreview();
  const tool = state.tools.find((t) => t.id === toolId) || state.tools[0];
  if (!tool) return;
  state.activeTool = tool;
  state.view = 'workspace';
  setDocumentView('workspace');
  state.trimMode = tool.defaultClipsMode || 'full';

  $('view-home').classList.add('hidden');
  $('view-workspace').classList.remove('hidden');

  $('breadcrumb-cat').textContent = tool.category;
  $('ws-title').textContent = tool.title;
  $('ws-subtitle').textContent = tool.subtitle;
  $('dropzone-formats').textContent = tool.formats;
  $('summary-tool-name').textContent = tool.shortName;

  const brand = state.config.brand || {};
  const brandName = brand.name || 'Audio Slice Lab';
  syncDocumentSeo({
    title: `${tool.title} — ${brandName}`,
    description: tool.metaDescription || tool.subtitle || '',
    canonicalPath: tool.slug,
    jsonLd: buildToolJsonLd(tool, brand),
  });

  const isMedley = tool.id === 'medley';
  $('single-file-area').classList.toggle('hidden', isMedley);
  $('medley-area').classList.toggle('hidden', !isMedley);
  $('bitrate-selector-box').classList.toggle('hidden', tool.id === 'compress');

  hideError();
  $('progress-panel').classList.add('hidden');
  $('result-panel').classList.add('hidden');

  renderTrimModeUI();
  renderToolSpecificControls();
  renderMedleyList();
  renderToolSeoGuide(tool);
  updateInspectorSummary();
  renderNavigation();

  if (pushUrl && global.history && global.history.pushState) {
    global.history.pushState({ toolId: tool.id }, '', tool.slug);
  }
  requestAnimationFrame(() => drawWaveform());
  global.scrollTo({ top: 0, behavior: 'smooth' });
}

export function renderToolSpecificControls() {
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
      <div class="section-label"><span>Output Gain &amp; Soft-Clip Limiter</span></div>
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
        state.volumeMultiplier = Number(b.getAttribute('data-boost'));
        renderToolSpecificControls();
      })
    );
    return;
  }

  if (id === 'silence') {
    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="section-label"><span>Minimum Pause Threshold</span></div>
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
        state.minSilenceSec = Number(b.getAttribute('data-sil'));
        renderToolSpecificControls();
      })
    );
    return;
  }

  if (id === 'mono') {
    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="section-label"><span>Dual-Channel Phase &amp; Balance</span></div>
      <div class="text-sm text-secondary">
        Automatically measures left and right channel RMS energy and sums active signal across both ears without halving perceived loudness.
      </div>
    `;
    return;
  }

  if (id === 'speed') {
    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="section-label"><span>Playback Rate &amp; Convolution Space</span></div>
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
        state.playbackRate = Number(b.getAttribute('data-rate'));
        state.reverbAmount = Number(b.getAttribute('data-rev'));
        renderToolSpecificControls();
      })
    );
    return;
  }

  if (id === 'looper') {
    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="section-label"><span>Cycle Multiplier</span></div>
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

  if (id === 'karaoke') {
    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="section-label"><span>Vocal Cancellation Depth &amp; Sub-Bass Crossover</span></div>
      <div class="choice-grid-auto">
        ${(ad.vocalRemovePresets || [])
          .map(
            (kp) => `
          <button type="button" class="choice-card ${state.vocalRemoveMode === kp.mode ? 'selected' : ''}" data-kmode="${escapeHTML(kp.mode)}">
            <div class="text-sm font-bold">${escapeHTML(kp.label)}</div>
            <div class="text-xs text-muted">${escapeHTML(kp.sub)}</div>
          </button>`
          )
          .join('')}
      </div>
    `;
    box.querySelectorAll('[data-kmode]').forEach((b) =>
      b.addEventListener('click', () => {
        state.vocalRemoveMode = b.getAttribute('data-kmode');
        renderToolSpecificControls();
      })
    );
    return;
  }

  if (id === 'vocals') {
    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="section-label"><span>Vocal Isolation &amp; Background Music Suppression</span></div>
      <div class="choice-grid-auto">
        ${(ad.vocalIsolatePresets || [])
          .map(
            (vp) => `
          <button type="button" class="choice-card ${state.vocalIsolateMode === vp.mode ? 'selected' : ''}" data-vmode="${escapeHTML(vp.mode)}">
            <div class="text-sm font-bold">${escapeHTML(vp.label)}</div>
            <div class="text-xs text-muted">${escapeHTML(vp.sub)}</div>
          </button>`
          )
          .join('')}
      </div>
    `;
    box.querySelectorAll('[data-vmode]').forEach((b) =>
      b.addEventListener('click', () => {
        state.vocalIsolateMode = b.getAttribute('data-vmode');
        renderToolSpecificControls();
      })
    );
    return;
  }

  box.classList.add('hidden');
}
