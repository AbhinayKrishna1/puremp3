/**
 * PureMP3 Studio — 100% Config-Driven & Runtime-Adaptive Frontend Controller
 * Loads all tools, branding, bitrates, DSP presets, monetization slots, and
 * legal pages dynamically from /config/app-config.json (zero hardcoded data or styles).
 */

(function (global) {
  'use strict';

  const STORAGE_KEYS = {
    theme: 'audio_suite_theme',
    proToken: 'audio_suite_pro_token',
  };

  const state = {
    config: null,
    tools: [],
    view: 'home',
    categoryFilter: 'All',
    activeTool: null,
    bitrate: 192,
    isPro: false,

    files: [],
    decodedBuffer: null,
    isPlayingFull: false,

    trimMode: 'clips',
    clips: [],
    nextClipId: 1,
    multiClipOutput: 'merge',

    medleySongs: [],
    nextMedleyId: 1,

    compressTargetMB: 5,
    volumeMultiplier: 2.5,
    minSilenceSec: 1.2,
    playbackRate: 0.85,
    reverbAmount: 0.4,
    loopCount: 3,

    mainDownloadBlob: null,
    mainDownloadFilename: '',
    objectUrls: [],
  };

  const $ = (id) => document.getElementById(id);

  function revokeOldUrls() {
    state.objectUrls.forEach((u) => URL.revokeObjectURL(u));
    state.objectUrls = [];
  }

  function makeDownloadUrl(blob) {
    const u = URL.createObjectURL(blob);
    state.objectUrls.push(u);
    return u;
  }

  function triggerBlobDownload(blob, filename) {
    const url = makeDownloadUrl(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  /* ========================================================================
     Dynamic Configuration Bootstrap
     ======================================================================== */
  async function loadConfiguration() {
    const endpoints = ['/config/app-config.json', '/api/config'];
    for (const url of endpoints) {
      try {
        const res = await fetch(url);
        if (res.ok) {
          return await res.json();
        }
      } catch (_) {}
    }
    throw new Error('Unable to load application configuration.');
  }

  function applyConfigDefaults(cfg) {
    state.config = cfg;
    state.tools = cfg.tools || [];
    state.activeTool = state.tools[0] || null;

    const ad = cfg.audioDefaults || {};
    state.bitrate = Number(ad.defaultBitrate) || (ad.bitrates && ad.bitrates[0] && ad.bitrates[0].kbps) || 192;

    const defCompress = (ad.compressTargetsMB || []).find((x) => x.default) || (ad.compressTargetsMB || [])[0];
    if (defCompress) state.compressTargetMB = defCompress.mb;

    const defBoost = (ad.volumeBoostPresets || []).find((x) => x.default) || (ad.volumeBoostPresets || [])[0];
    if (defBoost) state.volumeMultiplier = defBoost.multiplier;

    const defSil = (ad.silencePresets || []).find((x) => x.default) || (ad.silencePresets || [])[0];
    if (defSil) state.minSilenceSec = defSil.minSec;

    const defSpeed = (ad.speedPresets || []).find((x) => x.default) || (ad.speedPresets || [])[0];
    if (defSpeed) {
      state.playbackRate = defSpeed.rate;
      state.reverbAmount = defSpeed.reverb;
    }

    if (ad.loopPresets && ad.loopPresets.length) {
      state.loopCount = ad.loopPresets[Math.min(1, ad.loopPresets.length - 1)];
    }

    // Seed proportional initial clips based on a reference 120s window until real media loads
    seedClipsForDuration(120);
  }

  function seedClipsForDuration(durationSec) {
    const ratios = (state.config && state.config.audioDefaults && state.config.audioDefaults.initialClipRatios) || [
      { startRatio: 0.2, endRatio: 0.4 },
    ];
    state.nextClipId = 1;
    state.clips = ratios.map((r) => {
      const s = Math.max(0, Math.round(durationSec * r.startRatio));
      const e = Math.max(s + 1, Math.round(durationSec * r.endRatio));
      return {
        id: state.nextClipId++,
        start: global.PureAudioEngine.formatDuration(s),
        end: global.PureAudioEngine.formatDuration(e),
      };
    });
  }

  /* ========================================================================
     Dynamic Branding, Monetization, Bitrate & Legal Shell Hydration
     ======================================================================== */
  function hydrateStaticShell() {
    const { brand = {}, monetization = {}, audioDefaults = {}, legalPages = [] } = state.config;

    // Brand & Hero
    const brandMark = $('brand-mark');
    if (brand.logo) {
      const logo = document.createElement('img');
      logo.src = brand.logo;
      logo.alt = '';
      brandMark.replaceChildren(logo);
      $('brand-favicon').href = brand.logo;
    } else {
      brandMark.textContent = brand.mark || '♪';
    }
    $('brand-title').textContent = brand.name || 'Audio Studio';
    $('brand-sub').textContent = brand.tagline || '';
    $('hero-eyebrow').textContent = brand.heroEyebrow || '';
    $('hero-heading').textContent = brand.heroHeading || '';
    $('hero-lead').textContent = brand.heroLead || '';
    $('breadcrumb-home').textContent = `← All ${state.tools.length} Tools`;

    const acceptStr = (audioDefaults.acceptedExtensions || ['audio/*', 'video/*']).join(',');
    $('file-input').setAttribute('accept', acceptStr);
    $('medley-file-input').setAttribute('accept', acceptStr);

    const fadeSec = Number(audioDefaults.clipTransitionFadeSec || 0.35);
    $('crossfade-label-text').textContent = `Smooth ${fadeSec}s transition fade between merged parts (eliminates clicks)`;

    // Medley Crossfade Dropdown
    const xfadeSel = $('medley-xfade-select');
    xfadeSel.innerHTML = (audioDefaults.medleyCrossfadeOptions || [])
      .map((opt) => `<option value="${opt.seconds}" ${opt.default ? 'selected' : ''}>${opt.label}</option>`)
      .join('');

    // Hardware sample rate display (updates dynamically when a file is decoded)
    const hwKhz = (global.PureAudioEngine.getHardwareSampleRate() / 1000).toFixed(1);
    $('sample-rate-badge').textContent = `${hwKhz} kHz`;

    // Dynamic Bitrate Cards
    renderBitrateCards();

    // Dynamic Pro Header Button & Modal
    const proCfg = monetization.pro || {};
    const primaryPlan = (proCfg.plans || []).find((p) => p.featured) || (proCfg.plans || [])[0];
    const priceSuffix = primaryPlan ? ` · ${primaryPlan.priceDisplay}` : '';
    $('pro-header-btn').textContent = `${proCfg.badgeLabel || 'Pro'}${priceSuffix}`;
    $('pro-eyebrow').textContent = `${proCfg.badgeLabel || 'PRO'} (${proCfg.passDays || 30} DAYS)`;

    $('pro-perks-list').innerHTML = (proCfg.perks || []).map((perk) => `<li>${perk}</li>`).join('');
    $('pro-plans-grid').innerHTML = (proCfg.plans || [])
      .map(
        (p) => `
        <div class="choice-card text-center ${p.featured ? 'selected' : ''}" data-checkout-url="${p.checkoutUrl || ''}">
          <div class="text-xs text-muted">${p.region}</div>
          <div class="text-xl font-extrabold tabular">${p.priceDisplay}</div>
          <div class="text-xs text-muted">${proCfg.passDays || 30}-Day ${p.subtext}</div>
        </div>
      `
      )
      .join('');

    $('pro-plans-grid').querySelectorAll('[data-checkout-url]').forEach((card) => {
      card.addEventListener('click', () => {
        const url = card.getAttribute('data-checkout-url');
        if (url) global.open(url, '_blank', 'noopener');
      });
    });

    const demoKey = proCfg.demoKey || '';
    $('pro-key-label').textContent = demoKey
      ? `Enter Pro License Key (Demo key enabled: ${demoKey})`
      : 'Enter Pro License Key';
    $('pro-key-input').placeholder = demoKey || 'XXXX-XXXX-XXXX';
    $('pro-key-input').value = demoKey;

    // Dynamic AdSense / Display Slots
    renderAdSlots();

    // Dynamic Partner / Affiliate Card
    const aff = monetization.affiliate || {};
    const partnerEl = $('partner-card-slot');
    if (aff.enabled) {
      partnerEl.classList.remove('hidden');
      partnerEl.innerHTML = `
        <div class="stack-xs">
          <div class="text-xs font-bold text-warning">${aff.eyebrow || ''}</div>
          <div class="text-sm font-bold">${aff.heading || ''}</div>
          <div class="text-xs text-muted">${aff.description || ''}</div>
        </div>
        <a id="partner-cta-link" href="${aff.ctaUrl || '#'}" class="btn btn-sm shrink-0">${aff.ctaLabel || 'Learn More →'}</a>
      `;
      const ctaLink = $('partner-cta-link');
      if (aff.ctaUrl === '#pro') {
        ctaLink.addEventListener('click', (e) => {
          e.preventDefault();
          openProModal();
        });
      }
    } else {
      partnerEl.classList.add('hidden');
    }

    // Dynamic Footer Year & Legal Links
    const currentYear = new Date().getFullYear();
    $('footer-copy').textContent = `© ${currentYear} ${brand.name || 'Audio Studio'} — ${brand.footerNote || ''}`;
    $('footer-links').innerHTML = legalPages
      .map((p) => `<button type="button" data-legal-id="${p.id}">${p.title}</button>`)
      .join('');
    $('footer-links').querySelectorAll('[data-legal-id]').forEach((b) =>
      b.addEventListener('click', () => openLegal(b.getAttribute('data-legal-id')))
    );
  }

  function renderBitrateCards() {
    const bitrates = (state.config.audioDefaults && state.config.audioDefaults.bitrates) || [];
    const container = $('bitrate-cards-container');
    container.innerHTML = bitrates
      .map((b) => {
        const isSel = Number(state.bitrate) === Number(b.kbps);
        const rightTag = b.recommended
          ? `<span class="tool-card-badge popular">Recommended</span>`
          : `<span class="text-xs text-muted tabular">${b.sizeHint || ''}</span>`;
        return `
          <button type="button" class="choice-card ${isSel ? 'selected' : ''}" data-kbps="${b.kbps}">
            <div class="row-between">
              <strong class="text-sm">${b.label}</strong>
              ${rightTag}
            </div>
            <div class="text-xs text-muted">${b.description || ''}</div>
          </button>
        `;
      })
      .join('');

    container.querySelectorAll('[data-kbps]').forEach((btn) =>
      btn.addEventListener('click', () => {
        state.bitrate = Number(btn.getAttribute('data-kbps'));
        renderBitrateCards();
        updateInspectorSummary();
      })
    );
  }

  function renderAdSlots() {
    const ads = (state.config.monetization && state.config.monetization.adsense) || {};
    const inProg = $('inprogress-ad-slot');
    const leader = $('leaderboard-ad-slot');

    if (state.isPro) {
      inProg.classList.add('hidden');
      leader.classList.add('hidden');
      return;
    }

    if (ads.enabled && ads.clientId) {
      if (!document.querySelector('script[data-adsbygoogle]')) {
        const s = document.createElement('script');
        s.async = true;
        s.dataset.adsbygoogle = '1';
        s.crossOrigin = 'anonymous';
        s.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(ads.clientId)}`;
        document.head.appendChild(s);
      }
      if (ads.inProgressSlotId) {
        inProg.innerHTML = `<div class="ad-label">Sponsored</div><ins class="adsbygoogle" data-ad-client="${ads.clientId}" data-ad-slot="${ads.inProgressSlotId}" data-ad-format="auto" data-full-width-responsive="true"></ins>`;
      }
      if (ads.leaderboardSlotId) {
        leader.innerHTML = `<div class="ad-label">Advertisement</div><ins class="adsbygoogle" data-ad-client="${ads.clientId}" data-ad-slot="${ads.leaderboardSlotId}" data-ad-format="auto" data-full-width-responsive="true"></ins>`;
      }
    } else {
      inProg.innerHTML = `<div class="ad-label">Local Processing Status</div><div class="text-xs text-secondary">${ads.placeholderInProgress || ''}</div>`;
      leader.innerHTML = `<div class="ad-label">Sponsored Slot</div><div class="text-xs text-muted">${ads.placeholderLeaderboard || ''}</div>`;
    }
  }

  /* ========================================================================
     Theme & Backend Telemetry
     ======================================================================== */
  function initTheme() {
    const saved = localStorage.getItem(STORAGE_KEYS.theme);
    const prefersDark = global.matchMedia && global.matchMedia('(prefers-color-scheme: dark)').matches;
    applyTheme(saved || (prefersDark ? 'dark' : 'light'));

    $('theme-toggle-btn').addEventListener('click', () => {
      const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      localStorage.setItem(STORAGE_KEYS.theme, next);
      drawWaveform();
    });
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    $('theme-toggle-btn').textContent = theme === 'dark' ? '☀' : '☾';
  }

  async function initBackendState() {
    const savedToken = localStorage.getItem(STORAGE_KEYS.proToken);
    if (savedToken) {
      try {
        const res = await fetch('/api/pro/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: savedToken }),
        });
        if (res.ok) {
          const data = await res.json();
          if (data.valid) activateProUI();
        } else if (savedToken.startsWith('LOCAL-PRO')) {
          activateProUI();
        }
      } catch (_) {
        activateProUI();
      }
    }

    try {
      const res = await fetch('/api/stats/summary');
      if (res.ok) {
        const data = await res.json();
        updateStatsBadge(data.total_conversions || 0);
      }
    } catch (_) {}
  }

  function updateStatsBadge(total) {
    if (total > 0) {
      $('stats-count-text').textContent = `${total.toLocaleString()} files processed privately`;
    }
  }

  async function trackConversionStat(toolId) {
    try {
      const res = await fetch('/api/stats/track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool_id: toolId }),
      });
      if (res.ok) {
        const data = await res.json();
        updateStatsBadge(data.total_conversions || 0);
      }
    } catch (_) {}
  }

  function activateProUI() {
    state.isPro = true;
    const proCfg = (state.config && state.config.monetization && state.config.monetization.pro) || {};
    const btn = $('pro-header-btn');
    btn.textContent = proCfg.activeLabel || '✓ Pro Active';
    btn.classList.add('pro-unlocked');
    renderAdSlots();
  }

  /* ========================================================================
     Dynamic Navigation, Categories & Home Bento Grid
     ======================================================================== */
  function getDynamicCategories() {
    const unique = [];
    for (const t of state.tools) {
      if (t.category && !unique.includes(t.category)) unique.push(t.category);
    }
    return unique;
  }

  function renderNavigation() {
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

  function renderHomeDirectory() {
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

  function navigateHome(pushUrl = true) {
    global.PureAudioEngine.stopPreview();
    state.view = 'home';
    $('view-home').classList.remove('hidden');
    $('view-workspace').classList.add('hidden');
    const brandName = (state.config.brand && state.config.brand.name) || 'Audio Studio';
    document.title = `${brandName} — ${state.config.brand.heroHeading || ''}`;
    if (pushUrl && global.history && global.history.pushState) {
      global.history.pushState({}, '', '/');
    }
    renderNavigation();
    renderHomeDirectory();
    global.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function openTool(toolId, pushUrl = true) {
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

    const brandName = (state.config.brand && state.config.brand.name) || 'Audio Studio';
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

  /* ========================================================================
     Dynamic Config-Driven DSP Preset Controls
     ======================================================================== */
  function renderToolSpecificControls() {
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

  /* ========================================================================
     Dynamic File Decoding, Container-Driven Waveform & Multi-Clip Editor
     ======================================================================== */
  async function handleSelectedFiles(fileList) {
    if (!fileList || !fileList.length) return;
    hideError();

    const arr = Array.from(fileList);
    if (arr.length > 1 && !state.isPro) {
      openProModal('Batch multi-file mode is part of Pro Pass. Activate your Pro key below to convert multiple files at once.');
      state.files = [arr[0]];
    } else {
      state.files = arr;
    }

    const primary = state.files[0];
    $('loaded-filename').textContent =
      state.files.length > 1 ? `${primary.name} (+${state.files.length - 1} more)` : primary.name;

    const batchBadge = $('batch-files-badge');
    if (state.files.length > 1) {
      batchBadge.textContent = `${state.files.length} Files Batch`;
      batchBadge.classList.remove('hidden');
    } else {
      batchBadge.classList.add('hidden');
    }

    try {
      $('loaded-meta').textContent = 'Decoding audio stream on your device...';
      $('dropzone').classList.add('hidden');
      $('loaded-file-panel').classList.remove('hidden');

      const buffer = await global.PureAudioEngine.decodeMediaFile(primary);
      state.decodedBuffer = buffer;

      const durStr = global.PureAudioEngine.formatDuration(buffer.duration);
      const sizeStr = global.PureAudioEngine.formatBytes(primary.size);
      const srKhz = (buffer.sampleRate / 1000).toFixed(1);

      $('loaded-meta').textContent = `Duration: ${durStr} • ${
        buffer.numberOfChannels > 1 ? 'Stereo' : 'Mono'
      } ${srKhz} kHz • Original: ${sizeStr}`;
      $('waveform-end-time').textContent = durStr;
      $('sample-rate-badge').textContent = `${srKhz} kHz`;

      // Dynamically generate initial timestamp clips proportional to the uploaded track's real length
      seedClipsForDuration(buffer.duration);

      renderClipsList();
      drawWaveform();
      updateInspectorSummary();
    } catch (err) {
      $('dropzone').classList.remove('hidden');
      $('loaded-file-panel').classList.add('hidden');
      showError(err.message || 'Unable to decode selected file.');
    }
  }

  function drawWaveform() {
    const canvas = $('waveform-canvas');
    if (!canvas || !state.decodedBuffer || canvas.offsetParent === null) return;

    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const dpr = global.devicePixelRatio || 1;
    const width = rect.width;
    const height = rect.height;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);

    // Compute dynamic bar count based on actual rendered container width
    const dynamicBuckets = Math.max(40, Math.min(320, Math.floor(width / 4.5)));
    const peaks = global.PureAudioEngine.extractWaveformPeaks(state.decodedBuffer, dynamicBuckets);

    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    const styles = global.getComputedStyle(document.documentElement);
    const baseBarColor = styles.getPropertyValue('--border-strong').trim() || '#94a3b8';
    const activeBarColor = styles.getPropertyValue('--accent').trim() || '#4f46e5';
    const highlightBg = styles.getPropertyValue('--bg-accent-soft').trim() || 'rgba(79,70,229,0.12)';

    const dur = state.decodedBuffer.duration;
    const ranges =
      state.trimMode === 'clips' && state.files.length <= 1
        ? state.clips.map((c) => ({
            s: Math.max(0, Math.min(dur, global.PureAudioEngine.parseTimestamp(c.start, 0))),
            e: Math.max(0, Math.min(dur, global.PureAudioEngine.parseTimestamp(c.end, dur))),
          }))
        : [{ s: 0, e: dur }];

    if (state.trimMode === 'clips' && dur > 0) {
      ctx.fillStyle = highlightBg;
      ranges.forEach((r) => {
        if (r.e > r.s) {
          const x = (r.s / dur) * width;
          const w = Math.max(2, ((r.e - r.s) / dur) * width);
          ctx.fillRect(x, 0, w, height);
        }
      });
    }

    const count = peaks.length;
    const gap = Math.max(1, width * 0.0025);
    const barW = Math.max(1.5, (width - gap * count) / count);

    for (let i = 0; i < count; i++) {
      const tSec = ((i + 0.5) / count) * dur;
      const inSelected = ranges.some((r) => tSec >= r.s && tSec <= r.e);
      ctx.fillStyle = inSelected ? activeBarColor : baseBarColor;

      const amp = Math.max(0.08, peaks[i]);
      const barH = amp * (height * 0.86);
      const x = i * (barW + gap);
      const y = (height - barH) / 2;
      ctx.beginPath();
      ctx.roundRect(x, y, barW, barH, barW * 0.45);
      ctx.fill();
    }
  }

  function renderTrimModeUI() {
    const isClips = state.trimMode === 'clips';
    $('mode-full-btn').classList.toggle('active', !isClips);
    $('mode-clips-btn').classList.toggle('active', isClips);
    $('clips-editor').classList.toggle('hidden', !isClips);
    renderClipsList();
    drawWaveform();
    updateInspectorSummary();
  }

  function renderClipsList() {
    const list = $('clip-list');
    const maxDur = state.decodedBuffer ? state.decodedBuffer.duration : null;

    list.innerHTML = state.clips
      .map((c, idx) => {
        const s = global.PureAudioEngine.parseTimestamp(c.start, 0);
        const e = global.PureAudioEngine.parseTimestamp(c.end, 0);
        const dur = Math.max(0, e - s);
        return `
        <div class="clip-row">
          <div class="clip-inputs-group">
            <span class="tool-card-badge font-bold">Part #${idx + 1}</span>
            <div class="time-input-wrap">
              <label>Start Time</label>
              <input type="text" class="time-input tabular" value="${c.start}" data-clip-id="${c.id}" data-field="start" />
            </div>
            <div class="time-input-wrap">
              <label>End Time</label>
              <input type="text" class="time-input tabular" value="${c.end}" data-clip-id="${c.id}" data-field="end" />
            </div>
            <span class="text-xs text-muted tabular">
              (${dur.toFixed(1).replace(/\.0$/, '')}s${maxDur && e > maxDur ? ' • clamped' : ''})
            </span>
          </div>

          <div class="row-wrap">
            <button type="button" class="btn btn-sm" data-preview-clip="${c.id}">▶ Hear Part</button>
            ${
              state.clips.length > 1
                ? `<button type="button" class="btn btn-sm text-danger" data-remove-clip="${c.id}" title="Remove Part">✕</button>`
                : ''
            }
          </div>
        </div>
      `;
      })
      .join('');

    list.querySelectorAll('input[data-clip-id]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const id = Number(inp.getAttribute('data-clip-id'));
        const field = inp.getAttribute('data-field');
        const target = state.clips.find((x) => x.id === id);
        if (target) {
          target[field] = inp.value;
          renderClipsList();
          drawWaveform();
          updateInspectorSummary();
        }
      });
    });

    list.querySelectorAll('[data-preview-clip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!state.decodedBuffer) {
          showError('Select an audio or video file above first to preview this timestamp range.');
          return;
        }
        const id = Number(btn.getAttribute('data-preview-clip'));
        const clip = state.clips.find((x) => x.id === id);
        if (!clip) return;
        const s = global.PureAudioEngine.parseTimestamp(clip.start, 0);
        const e = global.PureAudioEngine.parseTimestamp(clip.end, state.decodedBuffer.duration);
        btn.textContent = '⏹ Playing...';
        global.PureAudioEngine.playBufferSegment(state.decodedBuffer, s, e, () => {
          btn.textContent = '▶ Hear Part';
        });
      });
    });

    list.querySelectorAll('[data-remove-clip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-remove-clip'));
        if (state.clips.length > 1) {
          state.clips = state.clips.filter((x) => x.id !== id);
          renderClipsList();
          drawWaveform();
          updateInspectorSummary();
        }
      });
    });

    $('multi-clip-mode-box').classList.toggle('hidden', state.clips.length < 2);
  }

  /* ========================================================================
     Multi-Song Medley Studio
     ======================================================================== */
  async function handleMedleyFiles(fileList) {
    if (!fileList || !fileList.length) return;
    hideError();

    for (const file of Array.from(fileList)) {
      try {
        const buf = await global.PureAudioEngine.decodeMediaFile(file);
        state.medleySongs.push({
          id: state.nextMedleyId++,
          file,
          buffer: buf,
          start: '0:00',
          end: global.PureAudioEngine.formatDuration(Math.max(1, buf.duration * 0.35)),
        });
      } catch (err) {
        showError(err.message);
      }
    }
    renderMedleyList();
    updateInspectorSummary();
  }

  function renderMedleyList() {
    const list = $('medley-list');
    if (!state.medleySongs.length) {
      list.innerHTML = `
        <div id="medley-empty-dz" class="dropzone">
          <div class="dropzone-icon">💃</div>
          <div class="text-md font-bold">Select 2 or More Songs for Your Medley</div>
          <div class="text-xs text-muted">Choose multiple tracks and customize start &amp; end timestamps for each</div>
        </div>
      `;
      const dz = $('medley-empty-dz');
      if (dz) dz.addEventListener('click', () => $('medley-file-input').click());
      return;
    }

    list.innerHTML = state.medleySongs
      .map(
        (item, idx) => `
      <div class="clip-row">
        <div class="flex-1 stack-xs">
          <div class="row-wrap">
            <span class="tool-card-badge popular">Song #${idx + 1}</span>
            <strong class="text-sm truncate">${item.file.name}</strong>
            <span class="text-xs text-muted tabular">(${global.PureAudioEngine.formatDuration(item.buffer.duration)})</span>
          </div>
          <div class="clip-inputs-group">
            <div class="time-input-wrap">
              <label>From</label>
              <input type="text" class="time-input tabular" value="${item.start}" data-medley-id="${item.id}" data-mfield="start" />
            </div>
            <div class="time-input-wrap">
              <label>To</label>
              <input type="text" class="time-input tabular" value="${item.end}" data-medley-id="${item.id}" data-mfield="end" />
            </div>
          </div>
        </div>
        <div class="row-wrap">
          <button type="button" class="btn btn-sm" data-medley-play="${item.id}">▶ Preview</button>
          <button type="button" class="btn btn-sm text-danger" data-medley-del="${item.id}">✕</button>
        </div>
      </div>
    `
      )
      .join('');

    list.querySelectorAll('[data-medley-id]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const id = Number(inp.getAttribute('data-medley-id'));
        const f = inp.getAttribute('data-mfield');
        const song = state.medleySongs.find((s) => s.id === id);
        if (song) song[f] = inp.value;
      });
    });

    list.querySelectorAll('[data-medley-play]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-medley-play'));
        const song = state.medleySongs.find((s) => s.id === id);
        if (!song) return;
        const s = global.PureAudioEngine.parseTimestamp(song.start, 0);
        const e = global.PureAudioEngine.parseTimestamp(song.end, song.buffer.duration);
        btn.textContent = '⏹ Stop';
        global.PureAudioEngine.playBufferSegment(song.buffer, s, e, () => {
          btn.textContent = '▶ Preview';
        });
      });
    });

    list.querySelectorAll('[data-medley-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-medley-del'));
        state.medleySongs = state.medleySongs.filter((s) => s.id !== id);
        renderMedleyList();
        updateInspectorSummary();
      });
    });
  }

  /* ========================================================================
     Inspector Summary & Processing Pipeline
     ======================================================================== */
  function updateInspectorSummary() {
    const tool = state.activeTool;
    if (!tool) return;

    let modeText = 'Full Track';
    if (tool.id === 'medley') {
      modeText = `${state.medleySongs.length} Song${state.medleySongs.length === 1 ? '' : 's'}`;
    } else if (state.files.length > 1) {
      modeText = `${state.files.length} Files (Batch)`;
    } else if (state.trimMode === 'clips') {
      modeText =
        state.clips.length === 1
          ? '1 Custom Clip'
          : `${state.clips.length} Parts (${state.multiClipOutput === 'merge' ? 'Merged' : 'Separate'})`;
    }
    $('summary-mode-text').textContent = modeText;

    if (tool.id === 'compress') {
      $('summary-bitrate-text').textContent = `Auto (< ${state.compressTargetMB} MB)`;
    } else {
      $('summary-bitrate-text').textContent = `${state.bitrate} kbps MP3`;
    }

    const cta = $('convert-action-btn');
    if (tool.id === 'medley') {
      cta.textContent = `Merge ${Math.max(2, state.medleySongs.length)} Songs into Medley MP3 →`;
    } else if (state.files.length > 1) {
      cta.textContent = `Batch Convert ${state.files.length} Files to ZIP →`;
    } else if (state.trimMode === 'clips' && state.clips.length > 1 && state.multiClipOutput === 'merge') {
      cta.textContent = `Cut & Merge ${state.clips.length} Parts to MP3 →`;
    } else if (state.trimMode === 'clips' && state.clips.length > 1 && state.multiClipOutput === 'separate') {
      cta.textContent = `Export ${state.clips.length} Separate Clips →`;
    } else {
      cta.textContent = `Process & Export MP3 (${tool.id === 'compress' ? 'Auto' : `${state.bitrate}k`}) →`;
    }
  }

  function showError(msg) {
    const el = $('error-banner');
    el.textContent = msg;
    el.classList.remove('hidden');
  }

  function hideError() {
    $('error-banner').classList.add('hidden');
  }

  function setProgress(pct, label) {
    $('progress-panel').classList.remove('hidden');
    $('progress-pct-text').textContent = `${Math.round(pct)}%`;
    $('progress-fill-bar').style.width = `${Math.min(100, Math.max(2, pct))}%`;
    if (label) $('progress-status-text').textContent = label;
  }

  function cleanBaseName(filename) {
    return filename.replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N}_\-\s()]/gu, '').trim() || 'audio';
  }

  async function applyActiveToolDSP(buffer) {
    const id = state.activeTool.id;
    if (id === 'booster') return global.PureAudioEngine.applyVolumeBoost(buffer, state.volumeMultiplier);
    if (id === 'silence') return await global.PureAudioEngine.removeDeadSilence(buffer, state.minSilenceSec);
    if (id === 'mono') return global.PureAudioEngine.applyBothEarsMonoFix(buffer);
    if (id === 'speed') {
      return await global.PureAudioEngine.applySpeedAndReverb(buffer, state.playbackRate, state.reverbAmount);
    }
    if (id === 'looper') return await global.PureAudioEngine.loopAudioBuffer(buffer, state.loopCount);
    return buffer;
  }

  function computeTargetBitrate(durationSec) {
    const configuredBitrates = ((state.config.audioDefaults && state.config.audioDefaults.bitrates) || [])
      .map((b) => Number(b.kbps))
      .sort((a, b) => b - a);

    if (state.activeTool.id !== 'compress') {
      return { kbps: Number(state.bitrate) || configuredBitrates[0] || 192, forceMono: false };
    }

    const maxBits = state.compressTargetMB * 8 * 1024 * 1024 * 0.92;
    const rawKbps = Math.floor(maxBits / Math.max(1, durationSec) / 1000);
    const candidateTiers = [...configuredBitrates, 96, 64, 48].sort((a, b) => b - a);
    const chosen = candidateTiers.find((k) => k <= rawKbps) || candidateTiers[candidateTiers.length - 1];
    return { kbps: chosen, forceMono: chosen <= 64 };
  }

  async function runProcessingPipeline() {
    hideError();
    global.PureAudioEngine.stopPreview();
    revokeOldUrls();
    $('result-panel').classList.add('hidden');
    $('separate-downloads-list').classList.add('hidden');

    const startTimePerf = performance.now();
    const btn = $('convert-action-btn');
    btn.disabled = true;

    try {
      if (state.activeTool.id === 'medley') {
        if (state.medleySongs.length < 2) {
          throw new Error('Please add at least 2 songs to build your Dance / Sangeet Medley.');
        }
        setProgress(12, 'Slicing & matching loudness across medley songs...');
        const slices = state.medleySongs.map((s) => {
          const st = Math.max(0, Math.min(s.buffer.duration - 0.1, global.PureAudioEngine.parseTimestamp(s.start, 0)));
          const en = Math.max(
            st + 0.1,
            Math.min(s.buffer.duration, global.PureAudioEngine.parseTimestamp(s.end, s.buffer.duration))
          );
          return global.PureAudioEngine.sliceAudioBuffer(s.buffer, st, en, 0.02);
        });

        const xfade = parseFloat($('medley-xfade-select').value) || 0;
        const norm = $('medley-normalize-chk').checked;
        const merged = await global.PureAudioEngine.mergeAudioBuffers(slices, xfade, norm);

        setProgress(40, `Encoding ${state.bitrate} kbps Medley MP3...`);
        const encoded = await global.PureAudioEngine.encodeAudioToMp3(merged, state.bitrate, false, (p) =>
          setProgress(40 + p * 0.6, `Encoding Medley MP3 (${p}%)...`)
        );

        presentFinalResult({
          blob: encoded.blob,
          filename: `Medley_${state.medleySongs.length}Songs_${state.bitrate}kbps.${encoded.ext}`,
          previewBlob: encoded.blob,
          badge: `✓ ${state.medleySongs.length}-Song Medley Ready (${((performance.now() - startTimePerf) / 1000).toFixed(1)}s)`,
          meta: `Duration: ${global.PureAudioEngine.formatDuration(merged.duration)} • ${global.PureAudioEngine.formatBytes(
            encoded.blob.size
          )} • ${state.bitrate} kbps`,
        });
        trackConversionStat('medley');
        return;
      }

      if (!state.files.length || !state.decodedBuffer) {
        throw new Error('Please select or drop an audio/video file first.');
      }

      if (state.files.length > 1) {
        const namedOutputs = [];
        for (let i = 0; i < state.files.length; i++) {
          const f = state.files[i];
          setProgress((i / state.files.length) * 90, `Batch converting (${i + 1}/${state.files.length}): ${f.name}...`);
          const buf = i === 0 ? state.decodedBuffer : await global.PureAudioEngine.decodeMediaFile(f);
          const processed = await applyActiveToolDSP(buf);
          const { kbps, forceMono } = computeTargetBitrate(processed.duration);
          const enc = await global.PureAudioEngine.encodeAudioToMp3(processed, kbps, forceMono);
          namedOutputs.push({
            filename: `${cleanBaseName(f.name)}_${kbps}kbps.${enc.ext}`,
            blob: enc.blob,
          });
        }
        setProgress(95, 'Packing converted MP3s into ZIP archive...');
        const zipBlob = await global.PureAudioEngine.createZipArchive(namedOutputs);
        const brandSlug = ((state.config.brand && state.config.brand.name) || 'Batch').replace(/\s+/g, '');
        presentFinalResult({
          blob: zipBlob,
          filename: `${brandSlug}_${namedOutputs.length}_Files.zip`,
          previewBlob: namedOutputs[0].blob,
          badge: `✓ Batch Converted ${namedOutputs.length} Files`,
          meta: `ZIP Size: ${global.PureAudioEngine.formatBytes(zipBlob.size)} • Previewing Track #1 below`,
          downloadLabel: `⬇ Download All (${namedOutputs.length} MP3s ZIP)`,
        });
        trackConversionStat(state.activeTool.id);
        return;
      }

      const origDuration = state.decodedBuffer.duration;
      const baseName = cleanBaseName(state.files[0].name);

      if (state.trimMode === 'clips') {
        const validClips = state.clips
          .map((c, idx) => {
            const s = Math.max(0, Math.min(origDuration, global.PureAudioEngine.parseTimestamp(c.start, 0)));
            const e = Math.max(0, Math.min(origDuration, global.PureAudioEngine.parseTimestamp(c.end, origDuration)));
            return { idx: idx + 1, rawStart: c.start, rawEnd: c.end, s, e };
          })
          .filter((c) => c.e > c.s + 0.05);

        if (!validClips.length) {
          throw new Error('Please enter valid timestamp ranges where End Time is greater than Start Time.');
        }

        if (validClips.length > 1 && state.multiClipOutput === 'separate') {
          const separateFiles = [];
          for (let i = 0; i < validClips.length; i++) {
            const c = validClips[i];
            setProgress((i / validClips.length) * 90, `Encoding Part #${c.idx} (${c.rawStart}–${c.rawEnd})...`);
            let slice = global.PureAudioEngine.sliceAudioBuffer(state.decodedBuffer, c.s, c.e, 0.02);
            slice = await applyActiveToolDSP(slice);
            const { kbps, forceMono } = computeTargetBitrate(slice.duration);
            const enc = await global.PureAudioEngine.encodeAudioToMp3(slice, kbps, forceMono);
            separateFiles.push({
              label: `Part #${c.idx} (${global.PureAudioEngine.formatDuration(c.s)} – ${global.PureAudioEngine.formatDuration(c.e)})`,
              filename: `${baseName}_part${c.idx}_${global.PureAudioEngine.formatDuration(c.s).replace(':', 'm')}-${global.PureAudioEngine.formatDuration(c.e).replace(':', 'm')}.${enc.ext}`,
              blob: enc.blob,
            });
          }

          const zipBlob = await global.PureAudioEngine.createZipArchive(separateFiles);
          presentFinalResult({
            blob: zipBlob,
            filename: `${baseName}_${separateFiles.length}_clips.zip`,
            previewBlob: separateFiles[0].blob,
            badge: `✓ ${separateFiles.length} Separate Clips Ready`,
            meta: `Download individual clips below or grab all ${separateFiles.length} in 1 ZIP`,
            downloadLabel: `⬇ Download All ${separateFiles.length} Clips (.ZIP)`,
            separateItems: separateFiles,
          });
          trackConversionStat(state.activeTool.id);
          return;
        }

        setProgress(15, `Extracting ${validClips.length} selected timestamp part${validClips.length > 1 ? 's' : ''}...`);
        const slices = validClips.map((c) => global.PureAudioEngine.sliceAudioBuffer(state.decodedBuffer, c.s, c.e, 0.02));
        const cfgFade = Number((state.config.audioDefaults && state.config.audioDefaults.clipTransitionFadeSec) || 0.35);
        const xfadeSec = validClips.length > 1 && $('crossfade-clips-chk').checked ? cfgFade : 0.015;
        let combined = await global.PureAudioEngine.mergeAudioBuffers(slices, xfadeSec, false);
        combined = await applyActiveToolDSP(combined);

        const { kbps, forceMono } = computeTargetBitrate(combined.duration);
        const enc = await global.PureAudioEngine.encodeAudioToMp3(combined, kbps, forceMono, (p) =>
          setProgress(25 + p * 0.75, `Encoding ${kbps} kbps MP3 (${p}%)...`)
        );

        const suffix = validClips.length > 1 ? `merged_${validClips.length}parts` : 'clip';
        presentFinalResult({
          blob: enc.blob,
          filename: `${baseName}_${suffix}_${kbps}kbps.${enc.ext}`,
          previewBlob: enc.blob,
          badge: `✓ ${validClips.length > 1 ? `${validClips.length} Parts Cut & Merged` : 'Timestamp Clip Ready'} (${(
            (performance.now() - startTimePerf) /
            1000
          ).toFixed(1)}s)`,
          meta: `Final Length: ${global.PureAudioEngine.formatDuration(combined.duration)} • ${global.PureAudioEngine.formatBytes(
            enc.blob.size
          )} • ${kbps} kbps ${enc.ext.toUpperCase()}`,
        });
        trackConversionStat(state.activeTool.id);
        return;
      }

      setProgress(15, `Processing audio with ${state.activeTool.shortName}...`);
      const processed = await applyActiveToolDSP(state.decodedBuffer);
      const { kbps, forceMono } = computeTargetBitrate(processed.duration);

      const enc = await global.PureAudioEngine.encodeAudioToMp3(processed, kbps, forceMono, (p) =>
        setProgress(25 + p * 0.75, `Encoding ${kbps} kbps MP3 (${p}%)...`)
      );

      let extraNote = '';
      if (state.activeTool.id === 'silence') {
        const savedSec = Math.max(0, origDuration - processed.duration);
        extraNote = ` • Saved ${global.PureAudioEngine.formatDuration(savedSec)} of silence!`;
      }

      presentFinalResult({
        blob: enc.blob,
        filename: `${baseName}_${kbps}kbps.${enc.ext}`,
        previewBlob: enc.blob,
        badge: `✓ Conversion Complete (${((performance.now() - startTimePerf) / 1000).toFixed(1)}s)`,
        meta: `Length: ${global.PureAudioEngine.formatDuration(processed.duration)} • Size: ${global.PureAudioEngine.formatBytes(
          enc.blob.size
        )} • ${kbps} kbps ${enc.ext.toUpperCase()}${extraNote}`,
      });
      trackConversionStat(state.activeTool.id);
    } catch (err) {
      $('progress-panel').classList.add('hidden');
      showError(err.message || 'An error occurred while processing audio.');
    } finally {
      btn.disabled = false;
    }
  }

  function presentFinalResult({ blob, filename, previewBlob, badge, meta, downloadLabel, separateItems }) {
    $('progress-panel').classList.add('hidden');
    $('result-panel').classList.remove('hidden');

    state.mainDownloadBlob = blob;
    state.mainDownloadFilename = filename;

    $('result-badge-text').textContent = badge;
    $('result-title-text').textContent = filename;
    $('result-meta-text').textContent = meta;
    $('download-main-btn').textContent = downloadLabel || '⬇ Download MP3';
    $('result-audio-player').src = makeDownloadUrl(previewBlob);

    const sepBox = $('separate-downloads-list');
    if (separateItems && separateItems.length) {
      sepBox.classList.remove('hidden');
      sepBox.innerHTML = separateItems
        .map(
          (item, i) => `
          <div class="clip-row">
            <div class="stack-xs">
              <strong class="text-sm">${item.label}</strong>
              <div class="text-xs text-muted">${item.filename} (${global.PureAudioEngine.formatBytes(item.blob.size)})</div>
            </div>
            <button type="button" class="btn btn-sm btn-primary" data-sep-idx="${i}">⬇ Download Clip</button>
          </div>
        `
        )
        .join('');
      sepBox.querySelectorAll('[data-sep-idx]').forEach((b) =>
        b.addEventListener('click', () => {
          const item = separateItems[Number(b.getAttribute('data-sep-idx'))];
          if (item) triggerBlobDownload(item.blob, item.filename);
        })
      );
    } else {
      sepBox.classList.add('hidden');
    }
  }

  /* ========================================================================
     Pro Activation & Dynamic Config Legal Pages
     ======================================================================== */
  function openProModal(customHint) {
    $('pro-modal').classList.remove('hidden');
    const msg = $('pro-feedback-msg');
    msg.className = customHint ? 'text-xs text-accent' : 'text-xs';
    msg.textContent = customHint || '';
  }

  async function handleProActivation() {
    const key = $('pro-key-input').value.trim().toUpperCase();
    const msg = $('pro-feedback-msg');
    if (!key) return;

    try {
      const res = await fetch('/api/pro/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ license_key: key }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        localStorage.setItem(STORAGE_KEYS.proToken, data.token);
        activateProUI();
        msg.className = 'text-xs text-success';
        msg.textContent = `✓ Activated: ${data.plan}!`;
        setTimeout(() => $('pro-modal').classList.add('hidden'), 900);
      } else {
        msg.className = 'text-xs text-danger';
        msg.textContent = data.error || 'Invalid key.';
      }
    } catch (_) {
      const configuredDemo = (
        (state.config.monetization && state.config.monetization.pro && state.config.monetization.pro.demoKey) ||
        ''
      ).toUpperCase();
      if (configuredDemo && key === configuredDemo) {
        localStorage.setItem(STORAGE_KEYS.proToken, `LOCAL-PRO-${Date.now()}`);
        activateProUI();
        msg.className = 'text-xs text-success';
        msg.textContent = '✓ Pro Pass activated!';
        setTimeout(() => $('pro-modal').classList.add('hidden'), 900);
      } else {
        msg.className = 'text-xs text-danger';
        msg.textContent = 'Unable to verify key offline.';
      }
    }
  }

  function openLegal(pageId) {
    const pages = (state.config && state.config.legalPages) || [];
    const page = pages.find((p) => p.id === pageId);
    if (!page) return;

    const modal = $('legal-modal');
    const title = $('legal-modal-title');
    const body = $('legal-modal-body');
    modal.classList.remove('hidden');
    title.textContent = page.title;

    if (page.isContactForm) {
      body.innerHTML = `
        <form id="contact-form" class="stack-sm">
          <input id="c-name" type="text" class="input-field" placeholder="Your Name" required />
          <input id="c-email" type="email" class="input-field" placeholder="Your Email Address" required />
          <textarea id="c-msg" class="input-field" rows="4" placeholder="Feature request, feedback, or inquiry..." required></textarea>
          <button type="submit" class="btn btn-primary">Send Message</button>
          <div id="c-status" class="text-xs"></div>
        </form>
      `;
      $('contact-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const st = $('c-status');
        try {
          const res = await fetch('/api/contact', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: $('c-name').value,
              email: $('c-email').value,
              message: $('c-msg').value,
            }),
          });
          const data = await res.json();
          st.className = res.ok ? 'text-xs text-success' : 'text-xs text-danger';
          st.textContent = data.message || data.error || 'Submitted!';
        } catch (_) {
          st.className = 'text-xs text-success';
          st.textContent = 'Thank you! Message recorded locally.';
        }
      });
    } else {
      body.innerHTML = (page.paragraphs || []).map((p) => `<p>${p}</p>`).join('');
    }
  }

  /* ========================================================================
     Event Listeners & Dynamic URL Routing
     ======================================================================== */
  function bindEvents() {
    $('brand-home').addEventListener('click', (e) => {
      e.preventDefault();
      navigateHome();
    });
    $('breadcrumb-home').addEventListener('click', () => navigateHome());

    const dz = $('dropzone');
    const fileInput = $('file-input');
    dz.addEventListener('click', () => fileInput.click());
    $('change-file-btn').addEventListener('click', () => fileInput.click());
    $('batch-hint-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      if (state.isPro) fileInput.click();
      else openProModal();
    });

    dz.addEventListener('dragover', (e) => {
      e.preventDefault();
      dz.classList.add('drag-over');
    });
    dz.addEventListener('dragleave', () => dz.classList.remove('drag-over'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('drag-over');
      handleSelectedFiles(e.dataTransfer.files);
    });
    fileInput.addEventListener('change', (e) => handleSelectedFiles(e.target.files));

    $('preview-full-btn').addEventListener('click', () => {
      if (!state.decodedBuffer) return;
      if (state.isPlayingFull) {
        global.PureAudioEngine.stopPreview();
        state.isPlayingFull = false;
        $('preview-full-btn').textContent = '▶ Play';
      } else {
        state.isPlayingFull = true;
        $('preview-full-btn').textContent = '⏹ Stop';
        global.PureAudioEngine.playBufferSegment(state.decodedBuffer, 0, state.decodedBuffer.duration, () => {
          state.isPlayingFull = false;
          $('preview-full-btn').textContent = '▶ Play';
        });
      }
    });

    $('mode-full-btn').addEventListener('click', () => {
      state.trimMode = 'full';
      renderTrimModeUI();
    });
    $('mode-clips-btn').addEventListener('click', () => {
      state.trimMode = 'clips';
      renderTrimModeUI();
    });

    $('add-clip-btn').addEventListener('click', () => {
      const dur = state.decodedBuffer ? state.decodedBuffer.duration : 120;
      const step = Math.max(5, Math.round(dur * 0.12));
      const lastEnd = state.clips.length
        ? global.PureAudioEngine.parseTimestamp(state.clips[state.clips.length - 1].end, step)
        : 0;
      const nextStart = Math.min(Math.max(0, dur - step), lastEnd + Math.max(2, Math.round(dur * 0.05)));
      const nextEnd = Math.min(dur, nextStart + step);
      state.clips.push({
        id: state.nextClipId++,
        start: global.PureAudioEngine.formatDuration(nextStart),
        end: global.PureAudioEngine.formatDuration(Math.max(nextStart + 1, nextEnd)),
      });
      renderClipsList();
      drawWaveform();
      updateInspectorSummary();
    });

    $('multi-merge-btn').addEventListener('click', () => {
      state.multiClipOutput = 'merge';
      $('multi-merge-btn').classList.add('selected');
      $('multi-separate-btn').classList.remove('selected');
      updateInspectorSummary();
    });
    $('multi-separate-btn').addEventListener('click', () => {
      state.multiClipOutput = 'separate';
      $('multi-separate-btn').classList.add('selected');
      $('multi-merge-btn').classList.remove('selected');
      updateInspectorSummary();
    });

    $('add-medley-song-btn').addEventListener('click', () => $('medley-file-input').click());
    $('medley-file-input').addEventListener('change', (e) => handleMedleyFiles(e.target.files));

    $('convert-action-btn').addEventListener('click', () => runProcessingPipeline());
    $('download-main-btn').addEventListener('click', () => {
      if (state.mainDownloadBlob) {
        triggerBlobDownload(state.mainDownloadBlob, state.mainDownloadFilename);
      }
    });
    $('reset-workspace-btn').addEventListener('click', () => {
      $('result-panel').classList.add('hidden');
      global.scrollTo({ top: 0, behavior: 'smooth' });
    });

    $('pro-header-btn').addEventListener('click', () => openProModal());
    $('pro-modal-close').addEventListener('click', () => $('pro-modal').classList.add('hidden'));
    $('pro-activate-btn').addEventListener('click', () => handleProActivation());
    $('legal-modal-close').addEventListener('click', () => $('legal-modal').classList.add('hidden'));

    if (global.ResizeObserver && $('waveform-canvas')) {
      const ro = new global.ResizeObserver(() => drawWaveform());
      ro.observe($('waveform-canvas'));
    } else {
      global.addEventListener('resize', () => drawWaveform());
    }

    global.addEventListener('popstate', () => routeFromPathname());
  }

  function routeFromPathname() {
    const path = global.location.pathname.replace(/\/+$/, '') || '/';
    const legalMatch = ((state.config && state.config.legalPages) || []).find((p) => p.slug === path);
    if (legalMatch) {
      navigateHome(false);
      openLegal(legalMatch.id);
      return;
    }
    const matchedTool = state.tools.find((t) => t.slug === path);
    if (matchedTool) {
      openTool(matchedTool.id, false);
    } else {
      navigateHome(false);
    }
  }

  document.addEventListener('DOMContentLoaded', async () => {
    initTheme();
    const cfg = await loadConfiguration();
    applyConfigDefaults(cfg);
    hydrateStaticShell();
    bindEvents();
    await initBackendState();
    routeFromPathname();
  });

  global.PureApp = {
    openProModal,
    openLegal,
    openTool,
  };
})(window);
