// ════════════════════════════════════════════════════════════════════
// SEASONAL FLAIR — core: detection, shared helpers, panel UI, dynamic
// per-holiday loader. Each holiday's effect lives in its own file under
// js/seasonal/ and is only fetched the first time it's actually needed
// (at most one is ever active at a time) — see applyFlair() below.
// ════════════════════════════════════════════════════════════════════
const THEMES = [
  { id:'newyear',      label:"New Year's",        emoji:'🎆' },
  { id:'valentines',   label:"Valentine's Day",   emoji:'💝' },
  { id:'stpatricks',   label:"St. Patrick's Day", emoji:'☘️' },
  { id:'easter',       label:"Easter",            emoji:'🐰' },
  { id:'cincodemayo',  label:"Cinco de Mayo",     emoji:'🌮' },
  { id:'memorialday',  label:"Memorial Day",      emoji:'🇺🇸' },
  { id:'july4',        label:"4th of July",       emoji:'🎇' },
  { id:'halloween',    label:"Halloween",         emoji:'🎃' },
  { id:'thanksgiving', label:"Thanksgiving",      emoji:'🦃' },
  { id:'christmas',    label:"Christmas",         emoji:'🎄' },
];

function detectSeason() {
  const m = new Date().getMonth()+1, d = new Date().getDate();
  if (m===12&&d>=11&&d<=25)            return 'christmas';    // Dec 11–25  (2 weeks)
  if ((m===12&&d>=26)||(m===1&&d<=1))  return 'newyear';      // Dec 26–Jan 1 (7d)
  if (m===2&&d>=8&&d<=14)              return 'valentines';   // Feb 8–14   (7d)
  if (m===3&&d>=11&&d<=17)             return 'stpatricks';   // Mar 11–17  (7d)
  if (m===4&&d>=1&&d<=7)               return 'easter';       // Apr 1–7    (7d)
  if ((m===4&&d>=29)||(m===5&&d<=5))   return 'cincodemayo';  // Apr 29–May 5 (7d)
  if (m===5&&d>=25)                    return 'memorialday';  // May 25–31  (7d)
  if ((m===6&&d>=28)||(m===7&&d<=4))   return 'july4';        // Jun 28–Jul 4 (7d)
  if (m===10&&d>=18)                   return 'halloween';    // Oct 18–31  (2 weeks)
  if (m===11&&d>=20&&d<=26)            return 'thanksgiving'; // Nov 20–26  (7d)
  return null;
}

let sfChoice = localStorage.getItem('sf-choice') ?? 'auto';

function getEffective() {
  if (MQ_CONFIG.enableSeasonalEffects === false) return null; // admin switch
  // Seasonal flair is entirely locked off for guests, regardless of any stored
  // preference from a prior logged-in session — see the panel-disabling below.
  if (typeof isGuestMode === "function" && isGuestMode()) return null;
  if (sfChoice==='off') return null;
  if (sfChoice==='auto') return detectSeason();
  return sfChoice;
}

// ── Christmas countdown chip — always active regardless of the selected theme ──
(function() {
  const el = document.getElementById('xmas-countdown');
  if (!el) return;

  function updateCountdown() {
    const now    = new Date();
    const season = getEffective();
    if (season !== 'christmas') { el.style.display = 'none'; return; }

    const xmas = new Date(now.getFullYear(), 11, 25); // Dec 25
    if (now > xmas) { el.style.display = 'none'; return; }

    const ms   = xmas - now;
    const days = Math.floor(ms / 86400000);
    const hrs  = Math.floor((ms % 86400000) / 3600000);
    const mins = Math.floor((ms % 3600000) / 60000);

    const treeSvg = `<svg viewBox="0 0 24 34" width="20" height="28" style="flex-shrink:0;display:block" aria-hidden="true">
      <polygon points="12,6 19,15 5,15" fill="#3aaa47"/>
      <polygon points="12,11 21,22 3,22" fill="#2e8c3a"/>
      <polygon points="12,17 23,30 1,30" fill="#1f6b29"/>
      <rect x="10" y="30" width="4" height="4" rx="1" fill="#7d4a2a"/>
      <ellipse cx="7.5" cy="14.2" rx="3.8" ry="2" fill="white" opacity="0.92"/>
      <ellipse cx="16.5" cy="14.2" rx="3.8" ry="2" fill="white" opacity="0.92"/>
      <ellipse cx="5.5" cy="21.5" rx="4.2" ry="2.1" fill="white" opacity="0.9"/>
      <ellipse cx="12" cy="20.8" rx="3.8" ry="1.9" fill="white" opacity="0.85"/>
      <ellipse cx="18.5" cy="21.5" rx="4.2" ry="2.1" fill="white" opacity="0.9"/>
      <ellipse cx="3.5" cy="29.5" rx="4.5" ry="2.2" fill="white" opacity="0.88"/>
      <ellipse cx="11.5" cy="28.5" rx="4.2" ry="2" fill="white" opacity="0.85"/>
      <ellipse cx="19.5" cy="29" rx="4.5" ry="2.2" fill="white" opacity="0.88"/>
      <polygon points="12,2 13.1,5.5 16.8,5.5 13.9,7.6 15,11 12,9 9,11 10.1,7.6 7.2,5.5 10.9,5.5" fill="#f4d03f"/>
    </svg>`;
    const giftSvg = `<svg viewBox="0 0 28 30" width="20" height="24" style="flex-shrink:0;display:block" aria-hidden="true">
      <rect x="2" y="14" width="24" height="15" rx="2" fill="#b52929"/>
      <rect x="1" y="9" width="26" height="7" rx="2" fill="#d43434"/>
      <rect x="12" y="9" width="4" height="20" fill="#f4d03f"/>
      <rect x="1" y="15" width="26" height="4" fill="#f4d03f"/>
      <ellipse cx="10" cy="9" rx="6" ry="3.2" transform="rotate(-30 10 9)" fill="#f4d03f"/>
      <ellipse cx="18" cy="9" rx="6" ry="3.2" transform="rotate(30 18 9)" fill="#f4d03f"/>
      <circle cx="14" cy="9" r="2.5" fill="#c49a0a"/>
    </svg>`;
    if (days === 0 && hrs === 0) {
      el.innerHTML = treeSvg + `<div class="xmas-text"><div class="xmas-num">Merry Christmas</div><div class="xmas-sub">wishing you joy</div></div>` + giftSvg;
    } else if (days === 0) {
      el.innerHTML = treeSvg + `<div class="xmas-text"><div class="xmas-num">${hrs}h ${mins}m</div><div class="xmas-sub">until Christmas</div></div>` + giftSvg;
    } else {
      el.innerHTML = treeSvg + `<div class="xmas-text"><div class="xmas-num">${days}d ${hrs}h</div><div class="xmas-sub">until Christmas</div></div>` + giftSvg;
    }
    el.style.display = 'flex';
  }

  updateCountdown();
  setInterval(updateCountdown, 60000);
  document.addEventListener('sf-changed', updateCountdown);
  (function scheduleJiggle() {
    setTimeout(() => {
      if (el.style.display !== 'none') {
        el.animate([
          { transform: 'rotate(3deg)' },
          { transform: 'rotate(8deg) scale(1.07)' },
          { transform: 'rotate(-1deg) scale(0.95)' },
          { transform: 'rotate(7.5deg) scale(1.05)' },
          { transform: 'rotate(1deg) scale(0.98)' },
          { transform: 'rotate(5deg) scale(1.02)' },
          { transform: 'rotate(3deg)' },
        ], { duration: 550, easing: 'ease-in-out', fill: 'none' });
      }
      scheduleJiggle();
    }, 4000 + Math.random() * 8000);
  })();
})();

function clearFlair() {
  document.querySelectorAll('.sf-layer').forEach(el => el.remove());
}

// Full-window canvas resize that self-unhooks once the canvas is removed — shared by
// any holiday effect using a full-screen canvas (confetti, fireworks, etc.)
function autoResizeCanvas(canvas) {
  function resize() {
    if (!canvas.isConnected) { window.removeEventListener('resize', resize); return; }
    canvas.width = innerWidth; canvas.height = innerHeight;
  }
  resize();
  window.addEventListener('resize', resize);
}

// ── Generic floating emoji particles ───────────────────────────
function particles(emojis, opts) {
  opts = opts || {};
  const wrap = document.createElement('div');
  wrap.className = 'sf-layer sf-particles';
  const n = opts.count || 22;
  let anim = 'sfFall';
  if (opts.rise)  anim = 'sfRise';
  else if (opts.drift) anim = 'sfDrift';
  else if (opts.pulse) anim = 'sfPulse';
  else if (opts.rock)  anim = 'sfRock';
  for (let i = 0; i < n; i++) {
    const s = document.createElement('span');
    s.textContent = emojis[Math.floor(Math.random()*emojis.length)];
    const sz  = (opts.minSz||14) + Math.random()*(opts.szRange||12);
    const dur = (opts.minDur||9) + Math.random()*(opts.durRange||8);
    s.style.cssText = `font-size:${sz}px;left:${Math.random()*98}%;animation:${anim} ${dur}s linear ${-(Math.random()*dur)}s infinite;`;
    wrap.appendChild(s);
  }
  document.body.appendChild(wrap);
}

// ── Shared animation loop for js/seasonal/*.js ─────────────────────────
// Runs frame(ts) every animation frame while `el` is in the DOM and the tab is visible;
// onResume (optional) runs when a hidden tab comes back, e.g. to reset a dt clock so
// sprites don't jump. Stops for good — and removes its visibilitychange listener — once
// clearFlair() removes `el`; each effect used to hand-roll this and leaked one listener
// per re-apply. Under prefers-reduced-motion it draws a single still frame instead.
function sfLoop(el, frame, onResume) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    requestAnimationFrame(ts => { if (el.isConnected) frame(ts); });
    return;
  }
  let id = null;
  const stop = () => {
    if (id !== null) cancelAnimationFrame(id);
    id = null;
    document.removeEventListener("visibilitychange", onVis);
  };
  const tick = ts => {
    id = null;
    if (!el.isConnected) { stop(); return; }
    if (document.hidden) return; // onVis restarts it
    frame(ts);
    id = requestAnimationFrame(tick);
  };
  function onVis() {
    if (!el.isConnected) { stop(); return; }
    if (document.hidden || id !== null) return;
    onResume?.();
    id = requestAnimationFrame(tick);
  }
  document.addEventListener("visibilitychange", onVis);
  id = requestAnimationFrame(tick);
}

// ── Dynamic per-holiday loader ────────────────────────────────────────
// Each holiday's init function is defined in js/seasonal/<id>.js as
// window.MarqueeSeasonal.<id> = function() {...}. Only the currently-active
// one (if any) is ever fetched — injected on first use and cached (a Set of
// already-loaded ids) so switching back to a previously-seen holiday via the
// manual override panel doesn't re-fetch it.
window.MarqueeSeasonal = window.MarqueeSeasonal || {};
const _loadedHolidays = new Set();
function applyFlair() {
  clearFlair();
  const key = getEffective();
  if (!key) return;
  if (_loadedHolidays.has(key)) { window.MarqueeSeasonal[key]?.(); return; }
  const s = document.createElement('script');
  s.src = `js/seasonal/${key}.js?v=${document.querySelector('meta[name="mq-build"]')?.content || "1"}`;
  s.onload = () => { _loadedHolidays.add(key); window.MarqueeSeasonal[key]?.(); };
  s.onerror = () => console.warn(`[seasonal] failed to load js/seasonal/${key}.js`);
  document.head.appendChild(s);
}

// ── Panel UI ──────────────────────────────────────────────────
(function() {
  const panel = document.createElement('div');
  panel.className = 'seasonal-panel';

  function addOpt(id, emoji, label) {
    const opt = document.createElement('div');
    opt.className = 'seasonal-opt';
    opt.dataset.sid = id;
    opt.innerHTML = `<span class="so-em">${emoji}</span><span>${label}</span>`;
    opt.addEventListener('click', e => {
      e.stopPropagation();
      if (typeof isGuestMode === "function" && isGuestMode()) return; // locked off for guests
      sfChoice = id;
      try { localStorage.setItem('sf-choice', sfChoice); } catch {}
      applyFlair(); updateBtn(); syncPanel();
      document.dispatchEvent(new Event('sf-changed'));
      panel.classList.remove('open');
    });
    panel.appendChild(opt);
  }

  addOpt('auto','🗓','Auto (follow calendar)');
  const sep1 = document.createElement('div'); sep1.className='seasonal-sep'; panel.appendChild(sep1);
  THEMES.forEach(t => addOpt(t.id, t.emoji, t.label));
  const sep2 = document.createElement('div'); sep2.className='seasonal-sep'; panel.appendChild(sep2);
  addOpt('off','✕','Off');
  document.body.appendChild(panel);

  function syncPanel() {
    const guest = typeof isGuestMode === "function" && isGuestMode();
    // Guests are always effectively "off" (see getEffective()) regardless of whatever
    // choice is persisted from a prior logged-in session — the panel should reflect
    // what's actually happening, not the dormant stored preference.
    const displayedChoice = guest ? 'off' : sfChoice;
    panel.querySelectorAll('.seasonal-opt').forEach(o => {
      o.classList.toggle('sel', o.dataset.sid === displayedChoice);
      o.classList.toggle('guest-locked', guest);
    });
  }
  function updateBtn() {
    const btn = document.getElementById('seasonal-btn');
    if (!btn) return;
    const s = getEffective();
    btn.classList.toggle('active', sfChoice !== 'off');
    const t = THEMES.find(x => x.id === s);
    btn.title = t ? `Seasonal: ${t.label}` : sfChoice === 'auto' ? 'Seasonal: Auto' : 'Seasonal flair';
  }

  const btn = document.getElementById('seasonal-btn');
  if (btn) {
    btn.addEventListener('click', e => {
      // No stopPropagation here on purpose — see the document listener below. Stopping
      // propagation would keep this click from ever reaching another panel's own
      // close-on-outside-click listener (e.g. the theme panel's), so opening this panel
      // while that one was open used to leave it stuck open — clicking any other toggle
      // button counts as "outside" for every panel except its own.
      const opening = !panel.classList.contains('open');
      if (opening) {
        syncPanel();
        const r = btn.getBoundingClientRect();
        panel.style.bottom = (window.innerHeight - r.top + 6) + 'px';
        panel.style.right  = (window.innerWidth  - r.right) + 'px';
      }
      panel.classList.toggle('open');
    });
  }
  // Closes on any click that isn't on this button or inside this panel — this button no
  // longer stopPropagation()s its own click, so checking the target (instead of just
  // relying on propagation never reaching here) is what makes the button's own click not
  // immediately re-close the panel it just opened.
  document.addEventListener('click', e => {
    if (panel.contains(e.target) || btn?.contains(e.target)) return;
    panel.classList.remove('open');
  });

  applyFlair();
  updateBtn();
  syncPanel();

  window._seasonalToggle = () => {
    if (typeof isGuestMode === "function" && isGuestMode()) return; // locked off for guests
    if (sfChoice !== 'off') {
      try { localStorage.setItem('sf-last-active', sfChoice); } catch {}
      panel.querySelector('[data-sid="off"]')?.click();
    } else {
      const last = localStorage.getItem('sf-last-active') || 'auto';
      panel.querySelector(`[data-sid="${last}"]`)?.click();
    }
  };

  // Re-sync the panel's locked/unlocked look and re-apply flair the instant login
  // state flips — a guest who just signed in shouldn't have to close/reopen the
  // panel to see their prior seasonal choice usable again (and vice versa on logout).
  document.addEventListener('mq-auth-changed', () => {
    applyFlair(); updateBtn(); syncPanel();
    // Force-closed for the same reason js/ui/theme.js's equivalent handler does: left however
    // it was, a panel that happened to be open when auth flipped (e.g. a session-expiry
    // logout, not a click the outside-click listener below would've caught) keeps its
    // "open" class stuck true — the next button click then reads "already open" and just
    // toggles it off instead of opening it, so it takes an extra click to actually reopen.
    panel.classList.remove('open');
  });
})();
