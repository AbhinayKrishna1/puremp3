/**
 * Apple / Stripe-Style Unified Site-Wide Hover Engine
 * 1. Proximity Luminous Border Ring & Liquid-Glass Surface Sheen (rAF-throttled)
 * 2. Smooth Inertia Sliding Glass Pill across tabs, toolbars, sidebars & menus
 */

const LUMINOUS_SELECTOR = [
  '.tool-bento-card',
  '.choice-card',
  '.guide-steps li',
  '.guide-faq',
  '.clip-row',
  '.hero-dsp-module',
  '.partner-card',
  '.dropzone',
  '.btn',
  '.btn-pro',
  '.icon-btn',
].join(',');

let pointerInitialized = false;
let rafPending = false;
let lastClientX = 0;
let lastClientY = 0;
let scrollingUntilMs = 0;

function rootRemPx() {
  return parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
}

function updateProximityCoordinates() {
  rafPending = false;
  if (performance.now() < scrollingUntilMs) return;

  const rem = rootRemPx();
  const targets = document.querySelectorAll(LUMINOUS_SELECTOR);
  const proximityMargin = 140;

  // Phase 1: Batch ALL DOM geometry reads first (prevents forced synchronous layout thrashing!)
  const toActivate = [];
  const toClear = [];

  for (let i = 0; i < targets.length; i++) {
    const el = targets[i];
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;

    if (
      lastClientX < rect.left - proximityMargin ||
      lastClientX > rect.right + proximityMargin ||
      lastClientY < rect.top - proximityMargin ||
      lastClientY > rect.bottom + proximityMargin
    ) {
      if (el.dataset.near === '1') {
        toClear.push(el);
      }
      continue;
    }

    const rxRem = ((lastClientX - rect.left) / rem).toFixed(3);
    const ryRem = ((lastClientY - rect.top) / rem).toFixed(3);
    toActivate.push({ el, rxRem, ryRem });
  }

  // Phase 2: Batch ALL style mutations together in one clean pass
  for (let i = 0; i < toClear.length; i++) {
    const el = toClear[i];
    el.dataset.near = '0';
    el.style.setProperty('--ring-alpha', '0');
  }
  for (let i = 0; i < toActivate.length; i++) {
    const { el, rxRem, ryRem } = toActivate[i];
    el.style.setProperty('--rx', `${rxRem}rem`);
    el.style.setProperty('--ry', `${ryRem}rem`);
    el.style.setProperty('--ring-alpha', '1');
    el.dataset.near = '1';
  }
}

/**
 * Attaches a gliding frosted-glass hover pill behind interactive items inside a container.
 */
export function attachSlidingGlassPill(container, itemSelector) {
  if (!container) return;
  container.classList.add('sliding-pill-host');

  let pill = container.querySelector(':scope > .sliding-glass-pill');
  if (!pill) {
    pill = document.createElement('span');
    pill.className = 'sliding-glass-pill';
    pill.setAttribute('aria-hidden', 'true');
    container.insertBefore(pill, container.firstChild);
  }

  if (container.dataset.pillBound === '1') return;
  container.dataset.pillBound = '1';

  const getPill = () => container.querySelector(':scope > .sliding-glass-pill');
  let hasMovedOnce = false;

  const moveToItem = (item) => {
    const activePill = getPill();
    if (!activePill || !item || !container.contains(item)) return;
    const rem = rootRemPx();
    const cRect = container.getBoundingClientRect();
    const iRect = item.getBoundingClientRect();

    const xRem = ((iRect.left - cRect.left + container.scrollLeft) / rem).toFixed(3);
    const yRem = ((iRect.top - cRect.top + container.scrollTop) / rem).toFixed(3);
    const wRem = (iRect.width / rem).toFixed(3);
    const hRem = (iRect.height / rem).toFixed(3);

    if (!hasMovedOnce) {
      activePill.style.transition = 'opacity 0.16s ease';
      hasMovedOnce = true;
      requestAnimationFrame(() => {
        activePill.style.transition = '';
      });
    }

    activePill.style.setProperty('--pill-x', `${xRem}rem`);
    activePill.style.setProperty('--pill-y', `${yRem}rem`);
    activePill.style.setProperty('--pill-w', `${wRem}rem`);
    activePill.style.setProperty('--pill-h', `${hRem}rem`);
    activePill.classList.add('visible');
  };

  container.addEventListener('pointerover', (e) => {
    const target = e.target.closest(itemSelector);
    if (target && container.contains(target)) {
      moveToItem(target);
    }
  });

  container.addEventListener('pointerleave', () => {
    const activePill = getPill();
    if (activePill) activePill.classList.remove('visible');
    hasMovedOnce = false;
  });
}

export function refreshSlidingPills() {
  document.querySelectorAll('.cat-pills-group').forEach((el) => attachSlidingGlassPill(el, '.cat-pill'));
  document.querySelectorAll('.segmented-control').forEach((el) => attachSlidingGlassPill(el, '.seg-btn'));
  document.querySelectorAll('.tool-strip').forEach((el) => attachSlidingGlassPill(el, '.strip-tab'));
  document.querySelectorAll('.desktop-sidebar').forEach((el) => attachSlidingGlassPill(el, '.sidebar-nav-btn'));
  document.querySelectorAll('.footer-col-list').forEach((el) => attachSlidingGlassPill(el, 'a, button'));
}

export function initSiteHoverSystem() {
  if (!pointerInitialized) {
    pointerInitialized = true;
    window.addEventListener(
      'scroll',
      () => {
        scrollingUntilMs = performance.now() + 140;
      },
      { passive: true }
    );
    document.addEventListener(
      'pointermove',
      (ev) => {
        if (ev.pointerType === 'touch' || performance.now() < scrollingUntilMs) return;
        lastClientX = ev.clientX;
        lastClientY = ev.clientY;
        if (!rafPending) {
          rafPending = true;
          requestAnimationFrame(updateProximityCoordinates);
        }
      },
      { passive: true }
    );

    document.addEventListener('pointerleave', () => {
      document.querySelectorAll('[data-near="1"]').forEach((el) => {
        el.dataset.near = '0';
        el.style.setProperty('--ring-alpha', '0');
      });
    });
  }

  refreshSlidingPills();
}
