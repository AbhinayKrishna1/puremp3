import { global, state, $ } from './state.js';
import { drawWaveform, renderTrimModeUI, renderMedleyList } from './media.js';
import { updateInspectorSummary, hideError, showError, escapeHTML, applyActiveToolDSP, setProgress } from './processing.js';
import { renderIcon } from './icons.js';
import { refreshSlidingPills } from './hover-fx.js';
import { separateStemsSmart, fetchAiQuotaStatus } from './ai-vocal-client.js';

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

export function navigateHome(pushUrl = true) {
  runToolPreviewCleanup();
  global.PureAudioEngine.stopPreview();
  pauseResultAudioPlayer();
  state.view = 'home';
  setDocumentView('home');
  $('view-home').classList.remove('hidden');
  $('view-workspace').classList.add('hidden');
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
  if (pushUrl && global.history && global.history.pushState) {
    global.history.pushState({}, '', '/');
  }
  renderNavigation();
  renderHomeDirectory();
  global.scrollTo({ top: 0, behavior: 'smooth' });
}

export function openTool(toolId, pushUrl = true) {
  runToolPreviewCleanup();
  global.PureAudioEngine.stopPreview();
  pauseResultAudioPlayer();
  const tool = state.tools.find((t) => t.id === toolId) || state.tools[0];
  if (!tool) return;
  state.activeTool = tool;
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
      <div class="section-label"><span>Dual-Channel Phase &amp; Balance</span></div>
      <div class="text-sm text-secondary">
        Automatically measures left and right channel RMS energy and sums active signal across both ears without halving perceived loudness.
      </div>
    `;
    mountEffectPreviewBar(box);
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

  if (id === 'karaoke' || id === 'vocals') {
    box.classList.remove('hidden');
    const quickPresets = [
      { v: 0, m: 100, label: 'No Voice (Music Only)' },
      { v: 100, m: 0, label: 'No Music (Voice Only)' },
      { v: 25, m: 100, label: 'Karaoke (25% Voice)' },
    ];

    const fmtSec = (s) => global.PureAudioEngine.formatDuration(Math.max(0, Math.floor(s || 0)));
    const proCfg = (state.config && state.config.monetization && state.config.monetization.pro) || {};
    const defaultLimMins = state.isPro
      ? Number(proCfg.proAiMinutesPerDay) || 50
      : Number(proCfg.freeAiMinutesPerDay) || 10;

    const formatQuotaLabel = (q) => {
      if (!q) return `Daily AI Quota: ${defaultLimMins} mins/day (${state.isPro ? 'Pro' : 'Free'})`;
      const remM = (Math.max(0, q.remaining_sec) / 60).toFixed(1).replace(/\.0$/, '');
      const limM = Math.round(q.limit_sec / 60);
      return `${q.is_pro ? 'Pro' : 'Free'} AI Quota: ${remM} / ${limM} mins left today`;
    };

    box.innerHTML = `
      <div class="mixer-header">
        <div>
          <div class="row-wrap">
            <span class="mixer-title">Music &amp; Voice Volume</span>
            <span id="ai-quota-badge" class="tool-card-badge popular tabular">${escapeHTML(formatQuotaLabel(state.aiQuota))}</span>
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
    const quotaBadge = box.querySelector('#ai-quota-badge');

    fetchAiQuotaStatus().then((q) => {
      if (q && quotaBadge) quotaBadge.textContent = formatQuotaLabel(q);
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
      try {
        if (!state.cachedStems || state.cachedStems.sourceBuffer !== state.decodedBuffer) {
          pausedOffset = 0;
          playLiveBtn.textContent = 'AI Separating (0%)...';
          setProgress(2, 'Starting Studio AI Vocal Separator...');
          const separated = await separateStemsSmart(state.decodedBuffer, (pct, label) => {
            playLiveBtn.textContent = `AI Separating (${pct}%)...`;
            setProgress(pct, label || `AI Separating Voice & Music (${pct}%)...`);
          });
          $('progress-panel').classList.add('hidden');
          state.cachedStems = { sourceBuffer: state.decodedBuffer, ...separated };
          if (state.aiQuota && quotaBadge) quotaBadge.textContent = formatQuotaLabel(state.aiQuota);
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
        showError(err.message || 'Unable to prepare live preview.');
      }
    });
    return;
  }

  box.classList.add('hidden');
}
