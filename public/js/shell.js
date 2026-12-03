import { global, state, $ } from './state.js';
import { updateInspectorSummary } from './processing.js';
import { openProModal, openLegal } from './dialogs.js';

export function hydrateStaticShell() {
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
  $('brand-title').textContent = brand.name || 'Audio Slice Lab';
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

  $('pro-key-label').textContent = 'Enter Pro License Key';
  $('pro-key-input').placeholder = 'PM3-...';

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
  $('footer-copy').textContent = `© ${currentYear} ${brand.name || 'Audio Slice Lab'} — ${brand.footerNote || ''}`;
  $('footer-links').innerHTML = legalPages
    .map((p) => `<button type="button" data-legal-id="${p.id}">${p.title}</button>`)
    .join('');
  $('footer-links').querySelectorAll('[data-legal-id]').forEach((b) =>
    b.addEventListener('click', () => openLegal(b.getAttribute('data-legal-id')))
  );
}

export function renderBitrateCards() {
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

export function renderAdSlots() {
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
      inProg.classList.remove('hidden');
      inProg.innerHTML = `<div class="ad-label">Sponsored</div><ins class="adsbygoogle" data-ad-client="${ads.clientId}" data-ad-slot="${ads.inProgressSlotId}" data-ad-format="auto" data-full-width-responsive="true"></ins>`;
      try { (window.adsbygoogle = window.adsbygoogle || []).push({}); } catch (_) {}
    } else {
      inProg.classList.add('hidden');
    }
    if (ads.leaderboardSlotId) {
      leader.classList.remove('hidden');
      leader.innerHTML = `<div class="ad-label">Advertisement</div><ins class="adsbygoogle" data-ad-client="${ads.clientId}" data-ad-slot="${ads.leaderboardSlotId}" data-ad-format="auto" data-full-width-responsive="true"></ins>`;
      try { (window.adsbygoogle = window.adsbygoogle || []).push({}); } catch (_) {}
    } else {
      leader.classList.add('hidden');
    }
  } else {
    inProg.innerHTML = `<div class="ad-label">Local Processing Status</div><div class="text-xs text-secondary">${ads.placeholderInProgress || ''}</div>`;
    leader.innerHTML = `<div class="ad-label">Sponsored Slot</div><div class="text-xs text-muted">${ads.placeholderLeaderboard || ''}</div>`;
  }
}
