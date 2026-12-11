import { global, state, $ } from './state.js';
import { updateInspectorSummary, escapeHTML } from './processing.js';
import { openProModal, openLegal } from './dialogs.js';
import { openTool, openGuide, openGuidesHub, getDynamicCategories, isSpaPlainClick } from './navigation.js';
import { renderIcon } from './icons.js';
import { initSiteHoverSystem } from './hover-fx.js';
import { restoreRazorpayPayment, startRazorpayCheckout } from './razorpay.js';

let currentGeoPlan = null;

function inferVisitorCountryCode() {
  try {
    if (global.location && global.location.search) {
      const override = new URLSearchParams(global.location.search).get('country');
      if (override && /^[a-zA-Z]{2}$/.test(override.trim())) {
        return override.trim().toUpperCase();
      }
    }
  } catch (_) {}
  if (state.countryCode) return state.countryCode;
  try {
    if (typeof sessionStorage !== 'undefined') {
      const cached = sessionStorage.getItem('asl_geo_country');
      if (cached && /^[A-Z]{2}$/.test(cached)) return cached;
    }
  } catch (_) {}
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    if (tz === 'Asia/Kolkata' || tz === 'Asia/Calcutta') return 'IN';
  } catch (_) {}
  return 'US';
}

export function resolveActivePlanForVisitor() {
  const proCfg = (state.config && state.config.monetization && state.config.monetization.pro) || {};
  const plans = proCfg.plans || [];
  if (!plans.length) return { id: 'india', priceDisplay: '₹99', subtext: 'Pass • No Auto-Renew' };

  const cc = inferVisitorCountryCode();
  const exact = plans.find(
    (p) => Array.isArray(p.countries) && p.countries.map((c) => String(c).toUpperCase()).includes(cc)
  );
  const chosen =
    exact ||
    plans.find((p) => Array.isArray(p.countries) && p.countries.includes('*')) ||
    plans.find((p) => p.featured) ||
    plans[0];

  const localized = chosen && chosen.countryDisplays && chosen.countryDisplays[cc];
  return localized ? { ...chosen, ...localized } : chosen;
}

export function syncProPricingUI() {
  const proCfg = (state.config && state.config.monetization && state.config.monetization.pro) || {};
  currentGeoPlan = resolveActivePlanForVisitor();

  const headerBtn = $('pro-header-btn');
  if (headerBtn && !state.isPro) {
    const priceSuffix = currentGeoPlan ? ` · ${currentGeoPlan.priceDisplay}` : '';
    headerBtn.textContent = `${proCfg.badgeLabel || 'Pro'}${priceSuffix}`;
  }

  const gridEl = $('pro-plans-grid');
  if (!gridEl || !currentGeoPlan) return;

  gridEl.classList.remove('choice-grid-2');
  gridEl.innerHTML = `
    <div class="choice-card selected text-center" data-plan-id="${escapeHTML(currentGeoPlan.id)}">
      <div class="text-xs text-muted">${escapeHTML(currentGeoPlan.region || '')}</div>
      <div class="text-xl font-extrabold tabular">${escapeHTML(currentGeoPlan.priceDisplay)}</div>
      <div class="text-xs text-muted">${proCfg.passDays || 30}-Day ${escapeHTML(currentGeoPlan.subtext || '')}</div>
    </div>
  `;

  let payBtn = $('pro-razorpay-btn');
  if (!payBtn) {
    payBtn = document.createElement('button');
    payBtn.id = 'pro-razorpay-btn';
    payBtn.type = 'button';
    payBtn.className = 'btn btn-primary btn-lg w-full sub-divider';
    gridEl.insertAdjacentElement('afterend', payBtn);
    payBtn.addEventListener('click', () => {
      if (currentGeoPlan) startRazorpayCheckout(currentGeoPlan);
    });
  }
  payBtn.textContent =
    currentGeoPlan.buttonLabel || `Pay ${currentGeoPlan.priceDisplay} via Card →`;
  restoreRazorpayPayment();
}

export function hydrateStaticShell() {
  const { brand = {}, monetization = {}, audioDefaults = {}, legalPages = [] } = state.config;

  // Brand & Hero
  const brandMark = $('brand-mark');
  if (brand.logo) {
    const logo = document.createElement('img');
    logo.src = brand.logo;
    logo.alt = '';
    brandMark.replaceChildren(logo);
    const fav = $('brand-favicon');
    if (fav) fav.href = brand.logo;
  } else {
    brandMark.textContent = brand.mark || 'ASL';
  }

  $('brand-title').textContent = brand.name || 'Audio Slice Lab';
  $('brand-sub').textContent = brand.tagline || '';
  $('hero-eyebrow').innerHTML = `${renderIcon('shield', 'ui-icon-sm')} <span>${escapeHTML(brand.heroEyebrow || '')}</span>`;
  $('hero-heading').textContent = brand.heroHeading || '';
  $('hero-lead').textContent = brand.heroLead || '';
  mountAmbientSmokeStage();
  mountHeroSpectrumModule();
  $('breadcrumb-home').textContent = `← All ${state.tools.length} Tools`;
  if ($('page-breadcrumb-home')) {
    $('page-breadcrumb-home').textContent = `← All ${state.tools.length} Tools`;
  }

  // Upgrade Dropzone Icon & Badges cleanly without emojis
  const dzIcon = document.querySelector('#dropzone .dropzone-icon');
  if (dzIcon) dzIcon.innerHTML = renderIcon('upload', 'ui-icon');
  document.querySelectorAll('#dropzone .tool-card-badge:not(.interactive)').forEach((el, idx) => {
    el.textContent = idx === 0 ? 'Zero Server Upload' : 'Instant Local DSP';
  });
  const trimHeading = document.querySelector('#trim-section .text-md.font-bold');
  if (trimHeading) trimHeading.textContent = 'Audio Range Selection';
  const medleyHeading = document.querySelector('#medley-area .section-label > span');
  if (medleyHeading) medleyHeading.textContent = 'Multi-Track Medley Sequence';

  const acceptStr = (audioDefaults.acceptedExtensions || ['audio/*', 'video/*']).join(',');
  $('file-input').setAttribute('accept', acceptStr);
  $('medley-file-input').setAttribute('accept', acceptStr);

  const fadeSec = Number(audioDefaults.clipTransitionFadeSec || 0.35);
  $('crossfade-label-text').textContent = `Smooth ${fadeSec}s crossfade between merged segments (prevents clicks)`;

  const xfadeSel = $('medley-xfade-select');
  xfadeSel.innerHTML = (audioDefaults.medleyCrossfadeOptions || [])
    .map((opt) => `<option value="${opt.seconds}" ${opt.default ? 'selected' : ''}>${escapeHTML(opt.label)}</option>`)
    .join('');

  const hwKhz = (global.PureAudioEngine.getHardwareSampleRate() / 1000).toFixed(1);
  $('sample-rate-badge').textContent = `${hwKhz} kHz`;

  renderBitrateCards();

  // Pro Header Button & Modal (Single Country-Matched Plan)
  const proCfg = monetization.pro || {};
  $('pro-eyebrow').textContent = `${proCfg.badgeLabel || 'PRO'} (${proCfg.passDays || 30} DAYS)`;
  $('pro-perks-list').innerHTML = (proCfg.perks || []).map((perk) => `<li>${escapeHTML(perk)}</li>`).join('');
  syncProPricingUI();

  $('pro-key-label').textContent = 'Already have a Pro Key? Enter to activate';
  $('pro-key-input').placeholder = 'ASL1-... or PM3-...';

  const adsMeta = $('adsense-account-meta');
  if (adsMeta && monetization.adsense && monetization.adsense.clientId) {
    adsMeta.setAttribute('content', monetization.adsense.clientId);
  }

  $('inprogress-ad-slot').classList.add('hidden');
  $('leaderboard-ad-slot').classList.add('hidden');

  // Partner / Workflow Card
  const aff = monetization.affiliate || {};
  const partnerEl = $('partner-card-slot');
  if (aff.enabled && !state.isPro) {
    partnerEl.classList.remove('hidden');
    partnerEl.innerHTML = `
      <div class="stack-xs">
        <div class="text-xs font-bold text-muted">${escapeHTML(aff.eyebrow || '')}</div>
        <div class="text-sm font-bold">${escapeHTML(aff.heading || '')}</div>
        <div class="text-xs text-muted">${escapeHTML(aff.description || '')}</div>
      </div>
      <a id="partner-cta-link" href="${escapeHTML(aff.ctaUrl || '#')}" class="btn btn-sm shrink-0">${escapeHTML(aff.ctaLabel || 'Learn More →')}</a>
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

  // Enterprise Multi-Column Sitemap Footer + Legal Row
  renderEnterpriseFooter(brand, legalPages);
  bindGlobalSearchShortcut();
  initSiteHoverSystem();
}

function mountAmbientSmokeStage() {
  if (document.querySelector('.ambient-smoke-stage')) return;
  const stage = document.createElement('div');
  stage.className = 'ambient-smoke-stage';
  stage.setAttribute('aria-hidden', 'true');
  stage.innerHTML = `
    <span class="smoke-plume smoke-plume-sky"></span>
    <span class="smoke-plume smoke-plume-teal"></span>
    <span class="smoke-plume smoke-plume-amber"></span>
    <span class="smoke-plume smoke-plume-deep"></span>
    <span class="smoke-wisp wisp-1"></span>
    <span class="smoke-wisp wisp-2"></span>
    <span class="smoke-wisp wisp-3"></span>
    <span class="smoke-wisp wisp-4"></span>
    <span class="smoke-wisp wisp-5"></span>
    <span class="smoke-wisp wisp-6"></span>
  `;
  document.body.insertBefore(stage, document.body.firstChild);
}

function mountHeroSpectrumModule() {
  const hero = document.querySelector('.home-hero');
  if (!hero || hero.querySelector('.hero-dsp-module')) return;

  const copyCol = document.createElement('div');
  copyCol.className = 'hero-copy-col';
  while (hero.firstChild) {
    copyCol.appendChild(hero.firstChild);
  }
  hero.appendChild(copyCol);

  const dsp = document.createElement('aside');
  dsp.className = 'hero-dsp-module';
  dsp.setAttribute('aria-hidden', 'true');

  dsp.innerHTML = `
    <div class="dsp-module-header">
      <span>Studio Audio Suite</span>
      <span class="dsp-live-badge"><span class="status-dot"></span> ${state.tools.length} Tools Live</span>
    </div>
    <div class="dsp-wave-stage">
      <canvas class="dsp-wave-canvas"></canvas>
    </div>
    <div class="dsp-specs-row">
      <span>AI Karaoke</span>
      <span>•</span>
      <span>Sing &amp; Mix</span>
      <span>•</span>
      <span>DJ Bass</span>
      <span>•</span>
      <span>320k MP3</span>
    </div>
  `;

  hero.appendChild(dsp);

  const canvas = dsp.querySelector('.dsp-wave-canvas');
  if (!canvas || typeof canvas.getContext !== 'function') return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const ribbons = [
    { speed: 1.55, cycles: 2.35, amp: 0.68, phase: 0.0, strokeAlpha: 0.92, fillAlpha: 0.16, role: 'sky' },
    { speed: -1.15, cycles: 1.75, amp: 0.52, phase: 1.9, strokeAlpha: 0.82, fillAlpha: 0.13, role: 'teal' },
    { speed: 0.85, cycles: 3.15, amp: 0.38, phase: 3.7, strokeAlpha: 0.72, fillAlpha: 0.1, role: 'amber' },
  ];

  let rafId = null;
  let inViewport = true;
  const reducedMotion =
    global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const getPalette = () => {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    return isDark
      ? {
          sky: [56, 189, 248],
          teal: [52, 211, 153],
          amber: [251, 191, 36],
          line: 'rgba(255, 255, 255, 0.07)',
        }
      : {
          sky: [2, 132, 199],
          teal: [5, 150, 105],
          amber: [217, 119, 6],
          line: 'rgba(15, 23, 42, 0.07)',
        };
  };

  const drawFrame = (tSec) => {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dpr = Math.min(2, global.devicePixelRatio || 1);
    const w = rect.width;
    const h = rect.height;
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const midY = h * 0.5;
    const pal = getPalette();

    // Center studio zero-crossing guide line
    ctx.beginPath();
    ctx.strokeStyle = pal.line;
    ctx.lineWidth = 1;
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();

    const steps = Math.max(48, Math.min(110, Math.round(w / 3)));
    for (const r of ribbons) {
      const rgb = pal[r.role];
      const breathe = 0.78 + 0.22 * Math.sin(tSec * 1.1 + r.phase);
      const maxAmp = h * 0.42 * r.amp * breathe;

      // Glowing soft fill toward center axis
      ctx.beginPath();
      ctx.moveTo(0, midY);
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const x = u * w;
        // Taper envelope smoothly at both edges so ribbons emerge from zero cleanly
        const env = Math.pow(Math.sin(Math.PI * u), 1.35);
        const w1 = Math.sin(u * Math.PI * 2 * r.cycles + tSec * r.speed + r.phase);
        const w2 = 0.35 * Math.sin(u * Math.PI * 2 * (r.cycles * 1.9) - tSec * (r.speed * 0.7) + r.phase);
        const y = midY + (w1 + w2) * 0.74 * maxAmp * env;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(w, midY);
      ctx.closePath();
      const grad = ctx.createLinearGradient(0, midY - maxAmp, 0, midY + maxAmp);
      grad.addColorStop(0, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${r.fillAlpha})`);
      grad.addColorStop(0.5, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.02)`);
      grad.addColorStop(1, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${r.fillAlpha})`);
      ctx.fillStyle = grad;
      ctx.fill();

      // Crisp harmonic crest stroke
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const x = u * w;
        const env = Math.pow(Math.sin(Math.PI * u), 1.35);
        const w1 = Math.sin(u * Math.PI * 2 * r.cycles + tSec * r.speed + r.phase);
        const w2 = 0.35 * Math.sin(u * Math.PI * 2 * (r.cycles * 1.9) - tSec * (r.speed * 0.7) + r.phase);
        const y = midY + (w1 + w2) * 0.74 * maxAmp * env;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${r.strokeAlpha})`;
      ctx.lineWidth = 1.65;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
    }
  };

  const shouldAnimate = () =>
    !reducedMotion && inViewport && !document.hidden && state.view === 'home';

  const tick = (nowMs) => {
    rafId = null;
    drawFrame(nowMs * 0.001);
    if (shouldAnimate()) {
      rafId = requestAnimationFrame(tick);
    }
  };

  const ensureLoop = () => {
    if (reducedMotion) {
      drawFrame(1.4);
      return;
    }
    if (rafId === null && shouldAnimate()) {
      rafId = requestAnimationFrame(tick);
    }
  };

  if (global.IntersectionObserver) {
    const io = new global.IntersectionObserver((entries) => {
      inViewport = Boolean(entries[0] && entries[0].isIntersecting);
      ensureLoop();
    });
    io.observe(dsp);
  }
  document.addEventListener('visibilitychange', ensureLoop);
  if (global.MutationObserver) {
    const mo = new global.MutationObserver(() => {
      if (reducedMotion) drawFrame(1.4);
      else ensureLoop();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    mo.observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
  }

  requestAnimationFrame((t) => {
    drawFrame(t * 0.001);
    ensureLoop();
  });
}

let shortcutBound = false;
function bindGlobalSearchShortcut() {
  if (shortcutBound) return;
  shortcutBound = true;
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && state.view === 'home') {
      const tag = (document.activeElement && document.activeElement.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const inp = $('tool-search-input');
      if (inp) {
        e.preventDefault();
        inp.focus();
      }
    }
  });
}

function renderEnterpriseFooter(brand, legalPages) {
  const footerEl = document.querySelector('.site-footer');
  if (footerEl && !footerEl.querySelector('.footer-directory')) {
    const dir = document.createElement('div');
    dir.className = 'footer-directory';

    const cats = getDynamicCategories();
    const catCols = cats
      .map((cat) => {
        const links = state.tools
          .filter((t) => t.category === cat)
          .map((t) => `<li><a href="${escapeHTML(t.slug)}" data-footer-tool="${t.id}">${escapeHTML(t.shortName)}</a></li>`)
          .join('');
        return `
          <div>
            <div class="footer-col-title">${escapeHTML(cat)}</div>
            <ul class="footer-col-list">${links}</ul>
          </div>
        `;
      })
      .join('');

    const guides = state.guides || [];
    const guidesCol = guides.length
      ? `
        <div>
          <div class="footer-col-title">Guides &amp; Tutorials</div>
          <ul class="footer-col-list">
            <li><a href="/audio-guides" data-footer-guides-hub="1">All Audio Guides</a></li>
            ${guides
              .map(
                (g) =>
                  `<li><a href="${escapeHTML(g.slug)}" data-footer-guide="${escapeHTML(g.id)}">${escapeHTML(g.shortTitle || g.title)}</a></li>`
              )
              .join('')}
          </ul>
        </div>
      `
      : '';

    const legalCol = `
      <div>
        <div class="footer-col-title">Platform &amp; Legal</div>
        <ul class="footer-col-list">
          ${legalPages.map((p) => `<li><a href="${escapeHTML(p.slug)}" data-footer-legal="${escapeHTML(p.id)}">${escapeHTML(p.title)}</a></li>`).join('')}
        </ul>
      </div>
    `;

    dir.innerHTML = catCols + guidesCol + legalCol;
    footerEl.insertBefore(dir, footerEl.firstChild);

    dir.querySelectorAll('[data-footer-tool]').forEach((a) => {
      a.addEventListener('click', (e) => {
        if (!isSpaPlainClick(e)) return;
        e.preventDefault();
        openTool(a.getAttribute('data-footer-tool'));
      });
    });
    dir.querySelectorAll('[data-footer-guides-hub]').forEach((a) => {
      a.addEventListener('click', (e) => {
        if (!isSpaPlainClick(e)) return;
        e.preventDefault();
        openGuidesHub();
      });
    });
    dir.querySelectorAll('[data-footer-guide]').forEach((a) => {
      a.addEventListener('click', (e) => {
        if (!isSpaPlainClick(e)) return;
        e.preventDefault();
        openGuide(a.getAttribute('data-footer-guide'));
      });
    });
    dir.querySelectorAll('[data-footer-legal]').forEach((a) => {
      a.addEventListener('click', (e) => {
        if (!isSpaPlainClick(e)) return;
        e.preventDefault();
        openLegal(a.getAttribute('data-footer-legal'));
      });
    });
  }

  const currentYear = new Date().getFullYear();
  $('footer-copy').textContent = `© ${currentYear} ${brand.name || 'Audio Slice Lab'} — ${brand.footerNote || ''}`;
  $('footer-links').innerHTML = legalPages
    .map((p) => `<a href="${escapeHTML(p.slug)}" data-legal-id="${escapeHTML(p.id)}">${escapeHTML(p.title)}</a>`)
    .join('');
  $('footer-links').querySelectorAll('[data-legal-id]').forEach((a) =>
    a.addEventListener('click', (e) => {
      if (!isSpaPlainClick(e)) return;
      e.preventDefault();
      openLegal(a.getAttribute('data-legal-id'));
    })
  );
}

export function renderBitrateCards() {
  const bitrates = (state.config.audioDefaults && state.config.audioDefaults.bitrates) || [];
  const container = $('bitrate-cards-container');
  container.innerHTML = bitrates
    .map((b) => {
      const isSel = Number(state.bitrate) === Number(b.kbps);
      const rightTag = b.recommended
        ? `<span class="tool-card-badge popular">Default</span>`
        : `<span class="text-xs text-muted tabular">${escapeHTML(b.sizeHint || '')}</span>`;
      return `
        <button type="button" class="choice-card ${isSel ? 'selected' : ''}" data-kbps="${b.kbps}">
          <div class="row-between">
            <strong class="text-sm tabular">${escapeHTML(b.label)}</strong>
            ${rightTag}
          </div>
          <div class="text-xs text-muted">${escapeHTML(b.description || '')}</div>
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

export function renderAdSlots() {
  const monetization = state.config.monetization || {};
  const ads = monetization.adsense || {};
  const aff = monetization.affiliate || {};
  const inProg = $('inprogress-ad-slot');
  const leader = $('leaderboard-ad-slot');
  const partnerEl = $('partner-card-slot');

  if (state.isPro) {
    inProg.classList.add('hidden');
    leader.classList.add('hidden');
    if (partnerEl) partnerEl.classList.add('hidden');
    return;
  }

  if (partnerEl) {
    partnerEl.classList.toggle('hidden', !aff.enabled);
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
      inProg.classList.remove('hidden');
      if (!inProg.querySelector('ins.adsbygoogle')) {
        inProg.innerHTML = `<div class="ad-label">Sponsored</div><ins class="adsbygoogle" data-ad-client="${ads.clientId}" data-ad-slot="${ads.inProgressSlotId}" data-ad-format="auto" data-full-width-responsive="true"></ins>`;
        try { (window.adsbygoogle = window.adsbygoogle || []).push({}); } catch (_) {}
      }
    } else {
      inProg.classList.add('hidden');
    }
    if (ads.leaderboardSlotId) {
      leader.classList.remove('hidden');
      if (!leader.querySelector('ins.adsbygoogle')) {
        leader.innerHTML = `<div class="ad-label">Advertisement</div><ins class="adsbygoogle" data-ad-client="${ads.clientId}" data-ad-slot="${ads.leaderboardSlotId}" data-ad-format="auto" data-full-width-responsive="true"></ins>`;
        try { (window.adsbygoogle = window.adsbygoogle || []).push({}); } catch (_) {}
      }
    } else {
      leader.classList.add('hidden');
    }
  } else {
    inProg.classList.add('hidden');
    leader.classList.add('hidden');
  }
}
