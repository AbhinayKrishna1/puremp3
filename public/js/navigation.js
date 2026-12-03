import { global, state, $ } from './state.js';
import { drawWaveform, renderTrimModeUI, renderMedleyList } from './media.js';
import { updateInspectorSummary, hideError, escapeHTML } from './processing.js';
import { renderIcon } from './icons.js';
import { refreshSlidingPills } from './hover-fx.js';

let searchQuery = '';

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
  let stripHtml = `<button type="button" class="strip-tab ${homeActive ? 'active' : ''}" data-nav="home">${renderIcon('grid', 'ui-icon-sm')} All Tools</button>`;
  stripHtml += state.tools
    .map((t) => {
      const isAct = state.view === 'workspace' && state.activeTool && state.activeTool.id === t.id;
      return `<button type="button" class="strip-tab ${isAct ? 'active' : ''}" data-tool="${t.id}">${renderIcon(t.icon, 'ui-icon-sm')} ${escapeHTML(t.shortName)}</button>`;
    })
    .join('');
  strip.innerHTML = stripHtml;

  strip.querySelectorAll('[data-nav="home"]').forEach((b) => b.addEventListener('click', () => navigateHome()));
  strip.querySelectorAll('[data-tool]').forEach((b) =>
    b.addEventListener('click', () => openTool(b.getAttribute('data-tool')))
  );

  const sidebar = $('desktop-sidebar');
  const groups = getDynamicCategories();
  let sideHtml = `
    <button type="button" class="sidebar-nav-btn ${homeActive ? 'active' : ''}" data-nav="home">
      ${renderIcon('grid', 'ui-icon-sm')} <span class="truncate">All Tools</span>
    </button>
  `;
  for (const grp of groups) {
    sideHtml += `<div class="sidebar-group-title">${escapeHTML(grp)}</div>`;
    sideHtml += state.tools
      .filter((t) => t.category === grp)
      .map((t) => {
        const isAct = state.view === 'workspace' && state.activeTool && state.activeTool.id === t.id;
        return `
          <button type="button" class="sidebar-nav-btn ${isAct ? 'active' : ''}" data-tool="${t.id}">
            ${renderIcon(t.icon, 'ui-icon-sm')}
            <span class="truncate">${escapeHTML(t.shortName)}</span>
          </button>
        `;
      })
      .join('');
  }
  sidebar.innerHTML = sideHtml;
  sidebar.querySelectorAll('[data-nav="home"]').forEach((b) => b.addEventListener('click', () => navigateHome()));
  sidebar.querySelectorAll('[data-tool]').forEach((b) =>
    b.addEventListener('click', () => openTool(b.getAttribute('data-tool')))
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
      <article class="tool-bento-card" role="button" tabindex="0" data-open-tool="${t.id}" data-tone="${escapeHTML(t.tone || 'blue')}" data-idx="${idx}">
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
      </article>
    `
    )
    .join('');

  grid.querySelectorAll('[data-open-tool]').forEach((card) => {
    const open = () => openTool(card.getAttribute('data-open-tool'));
    card.addEventListener('click', open);
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open();
      }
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

export function navigateHome(pushUrl = true) {
  global.PureAudioEngine.stopPreview();
  state.view = 'home';
  setDocumentView('home');
  $('view-home').classList.remove('hidden');
  $('view-workspace').classList.add('hidden');
  const brandName = (state.config.brand && state.config.brand.name) || 'Audio Slice Lab';
  document.title = `${brandName} — ${state.config.brand.heroHeading || ''}`;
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

  const brandName = (state.config.brand && state.config.brand.name) || 'Audio Slice Lab';
  document.title = `${tool.title} — ${brandName}`;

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

  box.classList.add('hidden');
}
