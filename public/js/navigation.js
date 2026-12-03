import { global, state, $ } from './state.js';
import { drawWaveform, renderTrimModeUI, renderMedleyList } from './media.js';
import { updateInspectorSummary, hideError } from './processing.js';

export function getDynamicCategories() {
  const unique = [];
  for (const t of state.tools) {
    if (t.category && !unique.includes(t.category)) unique.push(t.category);
  }
  return unique;
}

export function renderNavigation() {
  const homeActive = state.view === 'home';
  const strip = $('tool-strip');
  let stripHtml = `<button type="button" class="strip-tab ${homeActive ? 'active' : ''}" data-nav="home">🏠 All ${state.tools.length} Tools</button>`;
  stripHtml += state.tools
    .map((t) => {
      const isAct = state.view === 'workspace' && state.activeTool && state.activeTool.id === t.id;
      return `<button type="button" class="strip-tab ${isAct ? 'active' : ''}" data-tool="${t.id}">${t.icon} ${t.shortName}</button>`;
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
      <span>🏠</span> <span class="truncate">All ${state.tools.length} Tools</span>
    </button>
  `;
  for (const grp of groups) {
    sideHtml += `<div class="sidebar-group-title">${grp}</div>`;
    sideHtml += state.tools
      .filter((t) => t.category === grp)
      .map((t) => {
        const isAct = state.view === 'workspace' && state.activeTool && state.activeTool.id === t.id;
        return `
          <button type="button" class="sidebar-nav-btn ${isAct ? 'active' : ''}" data-tool="${t.id}">
            <span>${t.icon}</span>
            <span class="truncate">${t.shortName}</span>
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
}

export function renderHomeDirectory() {
  const categories = ['All', ...getDynamicCategories()];
  const catWrap = $('category-filter');
  catWrap.innerHTML = categories
    .map(
      (c) =>
        `<button type="button" class="cat-pill ${state.categoryFilter === c ? 'active' : ''}" data-cat="${c}" aria-pressed="${state.categoryFilter === c}">${c}</button>`
    )
    .join('');

  catWrap.querySelectorAll('[data-cat]').forEach((btn) =>
    btn.addEventListener('click', () => {
      state.categoryFilter = btn.getAttribute('data-cat');
      renderHomeDirectory();
    })
  );

  const filtered =
    state.categoryFilter === 'All'
      ? state.tools
      : state.tools.filter((t) => t.category === state.categoryFilter);

  const grid = $('tools-bento-grid');
  grid.innerHTML = filtered
    .map(
      (t) => `
      <article class="tool-bento-card" role="button" tabindex="0" data-open-tool="${t.id}">
        <div class="stack-xs">
          <div class="row-between">
            <div class="tool-icon-box">${t.icon}</div>
            <span class="tool-card-badge ${t.popular ? 'popular' : ''}">${t.badge || t.category}</span>
          </div>
          <h2 class="text-md font-bold">${t.shortName}</h2>
          <p class="text-xs text-secondary">${t.subtitle}</p>
        </div>
        <div class="row-between text-xs font-semibold text-accent">
          <span>Open Studio</span>
          <span>→</span>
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

export function navigateHome(pushUrl = true) {
  global.PureAudioEngine.stopPreview();
  state.view = 'home';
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
      <div class="section-label">📉 Target Maximum File Size</div>
      <div class="choice-grid-auto">
        ${(ad.compressTargetsMB || [])
          .map(
            (item) => `
          <button type="button" class="choice-card ${state.compressTargetMB === item.mb ? 'selected' : ''}" data-target-mb="${item.mb}">
            <div class="text-sm font-bold">${item.label}</div>
            <div class="text-xs text-muted">${item.sub}</div>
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
      <div class="section-label">🔊 Volume Amplification Level (Soft-Clip Protected)</div>
      <div class="choice-grid-auto">
        ${(ad.volumeBoostPresets || [])
          .map(
            (l) => `
          <button type="button" class="choice-card ${state.volumeMultiplier === l.multiplier ? 'selected' : ''}" data-boost="${l.multiplier}">
            <div class="text-sm font-bold">${l.label}</div>
            <div class="text-xs text-muted">${l.sub}</div>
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
      <div class="section-label">⏭️ Minimum Silent Pause Length to Cut</div>
      <div class="choice-grid-auto">
        ${(ad.silencePresets || [])
          .map(
            (o) => `
          <button type="button" class="choice-card ${state.minSilenceSec === o.minSec ? 'selected' : ''}" data-sil="${o.minSec}">
            <div class="text-sm font-bold">${o.label}</div>
            <div class="text-xs text-muted">${o.sub}</div>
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
      <div class="section-label">🎧 Adaptive Dual-Ear Channel Repair</div>
      <div class="text-sm text-secondary">
        Automatically measures left and right channel energy and balances crisp, equal-loudness sound across both ears without halving signal strength.
      </div>
    `;
    return;
  }

  if (id === 'speed') {
    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="section-label">🌊 Playback Speed &amp; Reverb Preset</div>
      <div class="choice-grid-auto">
        ${(ad.speedPresets || [])
          .map(
            (sp) => `
          <button type="button" class="choice-card ${
            state.playbackRate === sp.rate && state.reverbAmount === sp.reverb ? 'selected' : ''
          }" data-rate="${sp.rate}" data-rev="${sp.reverb}">
            <div class="text-sm font-bold">${sp.label}</div>
            <div class="text-xs text-muted">${sp.sub}</div>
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
      <div class="section-label">🔁 Seamless Loop Count</div>
      <div class="choice-grid-compact">
        ${(ad.loopPresets || [])
          .map(
            (n) => `
          <button type="button" class="choice-card text-center ${state.loopCount === n ? 'selected' : ''}" data-loop="${n}">
            <strong class="text-sm">${n}x Loop</strong>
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
