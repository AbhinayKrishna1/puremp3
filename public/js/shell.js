import { global, state, $ } from './state.js';
import { updateInspectorSummary, escapeHTML } from './processing.js';
import { openProModal, openLegal } from './dialogs.js';
import { requireProAccess } from './backend.js';
import { openTool, openGuide, openGuidesHub, getDynamicCategories, isSpaPlainClick } from './navigation.js';
import { renderIcon } from './icons.js';
import { initSiteHoverSystem } from './hover-fx.js';
import { restoreRazorpayPayment, startRazorpayCheckout } from './razorpay.js';
import { isTelegramMiniAppSession } from './downloads.js';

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

  // Upgrade Dropzone Icon & Badges cleanly without emojis or jargon
  const dzIcon = document.querySelector('#dropzone .dropzone-icon');
  if (dzIcon) dzIcon.innerHTML = renderIcon('upload', 'ui-icon');
  document.querySelectorAll('#dropzone .tool-card-badge:not(.interactive)').forEach((el, idx) => {
    el.textContent = idx === 0 ? 'Private & Secure' : 'Fast Browser Speed';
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

  $('pro-key-label').textContent = 'Have a Pro Key or Payment ID?';
  $('pro-key-input').placeholder = 'ASL1-... or pay_...';

  const adsMeta = $('adsense-account-meta');
  if (adsMeta && monetization.adsense && monetization.adsense.clientId) {
    adsMeta.setAttribute('content', monetization.adsense.clientId);
  }
  const monetagMeta = $('monetag-verification-meta');
  if (monetagMeta && monetization.monetag && monetization.monetag.verificationMeta) {
    monetagMeta.setAttribute('content', monetization.monetag.verificationMeta);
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
  const canvas = document.createElement('canvas');
  canvas.className = 'ambient-smoke-canvas';
  stage.appendChild(canvas);
  document.body.insertBefore(stage, document.body.firstChild);

  if (typeof canvas.getContext !== 'function') return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const reducedMotion =
    global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Low-res internal buffer (~420x260 max) gives natural silky volumetric smoke blur at <0.15ms/frame
  const plumes = [
    { yBase: 0.18, amp: 0.09, freq: 1.3, speed: 0.42, phase: 0.0, thick: 46, role: 'sky', alpha: 0.16 },
    { yBase: 0.34, amp: 0.11, freq: 1.7, speed: -0.34, phase: 2.1, thick: 54, role: 'teal', alpha: 0.13 },
    { yBase: 0.62, amp: 0.1, freq: 1.4, speed: 0.31, phase: 4.2, thick: 50, role: 'sky', alpha: 0.12 },
    { yBase: 0.8, amp: 0.08, freq: 1.9, speed: -0.38, phase: 1.1, thick: 44, role: 'amber', alpha: 0.11 },
  ];

  // Deterministic gentle rising stage-haze motes
  const motes = Array.from({ length: 22 }, (_, i) => ({
    x: ((i * 37 + 13) % 97) / 97,
    y: ((i * 53 + 29) % 89) / 89,
    r: 1.4 + (i % 4) * 0.85,
    vy: 0.018 + (i % 5) * 0.006,
    swayAmp: 0.018 + (i % 3) * 0.009,
    swayFreq: 0.6 + (i % 4) * 0.28,
    phase: i * 1.7,
    role: i % 3 === 0 ? 'sky' : i % 3 === 1 ? 'teal' : 'amber',
  }));

  const getPalette = () => {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    return isDark
      ? {
          sky: [56, 189, 248],
          teal: [45, 212, 191],
          amber: [251, 191, 36],
          boost: 1.0,
        }
      : {
          sky: [2, 132, 199],
          teal: [13, 148, 136],
          amber: [217, 119, 6],
          boost: 0.72,
        };
  };

  let lastDrawMs = 0;
  let rafId = null;
  let isScrolling = false;
  let scrollIdleTimer = null;
  let lockedVw = 0;
  let lockedVh = 0;

  const renderSmokeFrame = (tSec) => {
    const vw = Math.max(320, global.innerWidth || 1280);
    const vh = Math.max(320, global.innerHeight || 800);
    // Ignore <140px vertical URL-bar retract/expand on mobile so GPU canvas never reallocates mid-scroll
    if (!lockedVw || Math.abs(vw - lockedVw) > 8 || Math.abs(vh - lockedVh) > 140) {
      lockedVw = vw;
      lockedVh = vh;
      const cw = Math.min(360, Math.max(200, Math.round(vw * 0.24)));
      const ch = Math.min(220, Math.max(140, Math.round(vh * 0.24)));
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
    }

    const cw = canvas.width;
    const ch = canvas.height;
    ctx.clearRect(0, 0, cw, ch);
    const pal = getPalette();

    // 1. Flowing, curling smokey vapor ribbons across the background
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const segs = 24;

    for (const p of plumes) {
      const rgb = pal[p.role];
      const baseAlpha = p.alpha * pal.boost;

      for (let pass = 0; pass < 2; pass++) {
        const widthScale = pass === 0 ? 1.18 : 0.48;
        const passAlpha = pass === 0 ? baseAlpha * 0.62 : baseAlpha * 0.95;
        const grad = ctx.createLinearGradient(0, 0, cw, 0);
        grad.addColorStop(0, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0)`);
        grad.addColorStop(0.22, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${passAlpha})`);
        grad.addColorStop(0.55, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${passAlpha * 1.18})`);
        grad.addColorStop(0.82, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${passAlpha})`);
        grad.addColorStop(1, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0)`);

        ctx.beginPath();
        for (let i = 0; i <= segs; i++) {
          const u = i / segs;
          const x = u * cw;
          const curl1 = Math.sin(u * Math.PI * 2 * p.freq + tSec * p.speed + p.phase);
          const curl2 = 0.5 * Math.cos(u * Math.PI * 2 * (p.freq * 1.6) - tSec * (p.speed * 0.8) + p.phase);
          const y = (p.yBase + (curl1 + curl2) * p.amp * 0.72) * ch;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = grad;
        ctx.lineWidth = p.thick * widthScale * (ch / 210);
        ctx.stroke();
      }
    }

    // 2. Gently rising & swaying smokey stage-light wisps / motes
    for (const m of motes) {
      const rgb = pal[m.role];
      const yNorm = (((m.y - tSec * m.vy) % 1) + 1) % 1;
      const xNorm = m.x + Math.sin(tSec * m.swayFreq + m.phase) * m.swayAmp;
      const edgeFade = Math.sin(Math.PI * yNorm);
      const pulse = 0.65 + 0.35 * Math.sin(tSec * 1.4 + m.phase);
      const alpha = edgeFade * pulse * 0.45 * pal.boost;
      if (alpha <= 0.02) continue;

      const px = xNorm * cw;
      const py = yNorm * ch;
      const glowR = m.r * 3.8;
      const radGrad = ctx.createRadialGradient(px, py, 0, px, py, glowR);
      radGrad.addColorStop(0, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${Math.min(0.72, alpha * 1.4)})`);
      radGrad.addColorStop(0.4, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha * 0.45})`);
      radGrad.addColorStop(1, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0)`);
      ctx.fillStyle = radGrad;
      ctx.beginPath();
      ctx.arc(px, py, glowR, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  const loop = (nowMs) => {
    rafId = null;
    if (document.hidden || isScrolling) return;
    if (nowMs - lastDrawMs >= 42) {
      lastDrawMs = nowMs;
      renderSmokeFrame(nowMs * 0.001);
    }
    if (!reducedMotion) {
      rafId = requestAnimationFrame(loop);
    }
  };

  const startOrWake = () => {
    if (reducedMotion) {
      renderSmokeFrame(2.5);
      return;
    }
    if (rafId === null && !document.hidden && !isScrolling) {
      rafId = requestAnimationFrame(loop);
    }
  };

  // Yield 100% of GPU frame budget during active finger/trackpad scrolling for 120Hz silk
  global.addEventListener(
    'scroll',
    () => {
      isScrolling = true;
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (scrollIdleTimer !== null) clearTimeout(scrollIdleTimer);
      scrollIdleTimer = setTimeout(() => {
        scrollIdleTimer = null;
        isScrolling = false;
        startOrWake();
      }, 140);
    },
    { passive: true }
  );

  document.addEventListener('visibilitychange', startOrWake);
  if (global.MutationObserver) {
    const mo = new global.MutationObserver(() => {
      if (reducedMotion) renderSmokeFrame(2.5);
      else startOrWake();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }
  startOrWake();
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
  if (!container) return;
  container.innerHTML = bitrates
    .map((b) => {
      const isSel = Number(state.bitrate) === Number(b.kbps);
      const lockedPro = Boolean(b.proOnly && !state.isPro);
      const rightTag = lockedPro
        ? `<span class="tool-card-badge interactive">Pro HD</span>`
        : b.recommended
          ? `<span class="tool-card-badge popular">Default</span>`
          : `<span class="text-xs text-muted tabular">${escapeHTML(b.sizeHint || '')}</span>`;
      return `
        <button type="button" class="choice-card ${isSel ? 'selected' : ''}" data-kbps="${b.kbps}" data-pro-kbps="${lockedPro ? '1' : '0'}">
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
    btn.addEventListener('click', async () => {
      const targetKbps = Number(btn.getAttribute('data-kbps'));
      const meta = bitrates.find((x) => Number(x.kbps) === targetKbps);
      if (meta && meta.proOnly && !state.isPro) {
        const unlocked = await requireProAccess(
          '320 kbps Studio HD Master quality is part of Pro Pass (128 kbps & 192 kbps MP3 are always free!).'
        );
        if (!unlocked) return;
      }
      state.bitrate = targetKbps;
      renderBitrateCards();
      updateInspectorSummary();
    })
  );
}

export function renderAdSlots() {
  const monetization = state.config.monetization || {};
  const ads = monetization.adsense || {};
  const monetag = monetization.monetag || {};
  const aff = monetization.affiliate || {};
  const inProg = $('inprogress-ad-slot');
  const leader = $('leaderboard-ad-slot');
  const partnerEl = $('partner-card-slot');

  if (state.isPro) {
    inProg.classList.add('hidden');
    leader.classList.add('hidden');
    if (partnerEl) partnerEl.classList.add('hidden');
    const mtScript = document.querySelector('script[data-monetag-vignette]');
    if (mtScript) mtScript.remove();
    return;
  }

  if (partnerEl) {
    partnerEl.classList.toggle('hidden', !aff.enabled);
  }

  if (
    monetag.enabled &&
    monetag.vignetteZoneId &&
    monetag.vignetteScriptSrc &&
    !isTelegramMiniAppSession() &&
    !document.querySelector('script[data-monetag-vignette]')
  ) {
    const ms = document.createElement('script');
    ms.async = true;
    ms.dataset.monetagVignette = '1';
    ms.dataset.zone = String(monetag.vignetteZoneId);
    ms.src = String(monetag.vignetteScriptSrc);
    (document.body || document.documentElement).appendChild(ms);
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
