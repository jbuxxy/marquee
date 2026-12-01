// ════════════════════════════════════════════════════════════════════
// THEME PICKER — core: theme list/metadata, persistence, the picker panel, and
// applyVisualTheme()'s dispatcher. Each JS-driven theme's own effect code lives in
// js/themes/<id>.js (dark/light/cyberpunk/synthwave/dracula/royal/retrocrt are pure CSS
// and have no JS file). The data-theme attribute itself is already applied by the early
// inline <head> script (avoids a flash of the wrong theme on load) — everything here
// just brings the rest of the page (icon/logo/meta-color/platform palette/particles/
// per-theme effects) in sync with that.
// ════════════════════════════════════════════════════════════════════
const THEME_LIST = [
  { id: "dark",      label: "Dark",            bg: "#08080d", accent: "rgb(41,171,226)" },
  { id: "light",     label: "Light",           bg: "#f0f0f8", accent: "rgb(41,171,226)" },
  { id: "cyberpunk", label: "Cyberpunk",       bg: "#0a0014", accent: "rgb(255,0,170)" },
  { id: "synthwave", label: "Synthwave",       bg: "#1a1025", accent: "rgb(255,110,199)" },
  { id: "nord",      label: "Nord",            bg: "#2e3440", accent: "rgb(136,192,208)" },
  { id: "dracula",   label: "Dracula",         bg: "#160e19", accent: "rgb(176,26,50)" },
  { id: "solarized", label: "Solarized Light", bg: "#fdf6e3", accent: "rgb(42,161,152)" },
  { id: "matrix",    label: "Matrix",          bg: "#030a05", accent: "rgb(0,255,65)" },
  { id: "abyss",     label: "Deep Ocean",      bg: "#04141c", accent: "rgb(45,235,196)" },
  { id: "galaxy",    label: "Galaxy",          bg: "#06040d", accent: "rgb(175,90,255)" },
  { id: "frost",     label: "Frost",           bg: "#e6f2fa", accent: "rgb(74,190,240)" },
  { id: "volcanic",  label: "Volcanic",        bg: "#100604", accent: "rgb(255,86,34)" },
  { id: "royal",     label: "Royal Gold",      bg: "#150a28", accent: "rgb(224,180,70)" },
  { id: "retrocrt",  label: "Retro CRT",       bg: "#f8ecf2", accent: "rgb(0,194,168)" },
  { id: "pixel",     label: "Pixel",           bg: "#0b0e1a", accent: "rgb(255,51,85)" },
  { id: "sakura",    label: "Sakura",          bg: "#1a1220", accent: "rgb(255,158,190)" },
  { id: "firefly",   label: "Firefly Night",   bg: "#0a1408", accent: "rgb(210,255,120)" },
  { id: "noir",      label: "Film Noir",       bg: "#0a0a0a", accent: "rgb(178,32,32)" },
  { id: "pirate",    label: "Jolly Roger",     bg: "#0e141d", accent: "rgb(232,176,84)" },
];
// Admin switch: with extra themes off, only Dark and Light exist on this site.
if (MQ_CONFIG.enableExtraThemes === false) {
  for (let i = THEME_LIST.length - 1; i >= 0; i--) if (!["dark", "light"].includes(THEME_LIST[i].id)) THEME_LIST.splice(i, 1);
}
// Guests only get the two baseline themes — everything else (and Random, which could
// roll into one of them) stays visible but locked in the popup until signed in.
const GUEST_ALLOWED_THEMES = ["dark", "light"];
const THEME_META_COLOR = {
  dark: "#08080d", light: "#f0f0f8", cyberpunk: "#0a0014", synthwave: "#1a1025",
  nord: "#2e3440", dracula: "#160e19", solarized: "#fdf6e3",
  matrix: "#030a05", abyss: "#04141c", galaxy: "#06040d", frost: "#e6f2fa",
  volcanic: "#100604", royal: "#150a28", retrocrt: "#f8ecf2", pixel: "#0b0e1a",
  sakura: "#1a1220", firefly: "#0a1408", noir: "#0a0a0a", pirate: "#0e141d",
};
// Footer theme-icon color — same accent each theme's popup swatch uses (THEME_LIST above).
// Dark and Light share that exact accent value ("Plex blue"), which still reads as
// distinct in practice: the icon sits against each theme's own near-black/near-white
// footer background, so the same blue looks different there without needing its own color.
const THEME_ICON_COLOR = Object.fromEntries(THEME_LIST.map(t => [t.id, t.accent]));
// Film Noir special case (explicit request): the toolbar is fully grayscale in noir, so the
// footer theme icon goes grayscale with it rather than wearing the theme's red signature —
// the red stays reserved for the popup swatch/insights accents, not the toolbar.
THEME_ICON_COLOR.noir = "#c8c4ba";

function pickRandomTheme(excludeId) {
  const choices = excludeId ? THEME_LIST.filter(t => t.id !== excludeId) : THEME_LIST;
  return choices[Math.floor(Math.random() * choices.length)].id;
}

// Per-theme ambient effects: enter() when the theme is applied, exit() when any other is.
const THEME_FX = {
  abyss: {
    enter() { scheduleNextSeaMonsterSwim(4000); scheduleNextSquidPeek(4000); },
    exit()  { stopSeaMonster(); stopSquid(); },
  },
  frost: {
    enter() { scheduleNextWander(4000); },
    exit()  { stopWanderer(); },
  },
  sakura: {
    enter() { mountSakuraVideo(); scheduleNextNinja(4000); updateSakuraLanternGlow(); },
    exit()  { unmountSakuraVideo(); stopNinja(); },
  },
  firefly: {
    enter() { mountFireflyGrass(); scheduleNextFireflyConverge(); },
    exit()  { unmountFireflyGrass(); stopFireflyConverge(); },
  },
  noir: {
    enter() { mountNoirVideo(); updateNoirStreetLayout(); loadNoirPasserbySvgTemplate(); scheduleNextPasserby(4000); initNoirCigarette(); },
    exit()  { unmountNoirVideo(); stopPasserby(); stopNoirCigarette(); },
  },
  pixel: {
    enter() { scheduleNextWalkerWalk(4000); },
    exit()  { stopWalker(); },
  },
  nord: {
    enter() { initNordRuneReveal(); },
  },
  solarized: {
    enter() { initSolarTypewriter(); },
    exit()  { stopSolarTypewriter(); },
  },
  matrix: {
    enter() { initMatrixGlitch(); },
    exit()  { stopMatrixGlitch(); },
  },
  galaxy: {
    enter() { initGalaxyHeroSparkle(); initGalaxyComets(); },
    exit()  { stopGalaxyHeroSparkle(); stopGalaxyComets(); },
  },
  volcanic: {
    enter() { initEmberSparks(); initHeatMirageZone(); },
    exit()  { stopEmberSparks(); stopHeatMirageZone(); },
  },
  pirate: {
    enter() { mountPirateShipVideo(); updatePirateCreatureLayout(); loadPirateParrotSvgTemplate(); capturePirateParrotBaseY(); scheduleNextParrot(4000); },
    exit()  { unmountPirateShipVideo(); stopParrot(); },
  },
};

// Pure visual application (DOM attribute + icon/logo/meta-color/platform palette/
// particles/sea-monster) — no persistence. Split out from setTheme() below so the
// "random" mode can apply a concrete rolled theme here while still persisting the
// choice "random" itself, not whatever theme happened to get rolled.
function applyVisualTheme(theme) {
  const prev = document.documentElement.getAttribute("data-theme");
  if (prev === theme) return;
  document.documentElement.setAttribute("data-theme", theme);
  document.documentElement.classList.toggle("theme-light-family", isLightFamilyTheme(theme));
  // On iOS WebKit (Safari, and Chrome-on-iOS — Apple requires every iOS browser to run on
  // WebKit) part of the page can keep showing the PREVIOUS theme's background/decor
  // indefinitely after a switch: a stuck GPU compositing layer that a plain [data-theme]
  // rule rematch doesn't reliably invalidate. This is the same underlying class of bug
  // @property'ing --bg/--text-md above was written to fix, but that trick only helps
  // custom-property-driven values, and there are plenty of per-theme layers (.theme-fx,
  // decorative background elements, etc.) whose background/animation swaps via plain
  // attribute-selector rematch instead. Rather than guess which specific element WebKit
  // decided to cache, force a synchronous reflow of the WHOLE page — toggling `display`
  // on <body> tears down and rebuilds every compositing layer under it in one shot, so
  // everything repaints against whichever [data-theme] rules actually match right now.
  // Purely synchronous (no yield back to the event loop between the two style writes), so
  // there's no blank-frame flash even though body is technically unrendered mid-call.
  // display:none removes body from the render tree entirely, which also drops the page's
  // scroll offset — save/restore it around the toggle or every theme switch would jerk
  // the user back to the top (this switcher lives in the footer, so it's normally used
  // while scrolled well down the page).
  const scrollX = window.scrollX, scrollY = window.scrollY;
  document.body.style.display = "none";
  void document.body.offsetHeight;
  document.body.style.display = "";
  window.scrollTo(scrollX, scrollY);
  updateThemeIcon(theme);
  applyPlatformPaletteForTheme(theme);
  window.MarqueeParticles?.setTheme?.(theme);
  // Each theme's ambient creatures/effects start when it becomes active and stop for
  // every other theme. Handlers are looked up at call time: they're defined in
  // js/themes/*.js, which load after this file, so a theme applied while the page is
  // still loading (a rolled random theme, a sign-in) waits for them. One theme's effect
  // failing never stops the others.
  const runThemeFx = () => {
    const current = document.documentElement.getAttribute("data-theme");
    for (const [name, fx] of Object.entries(THEME_FX)) {
      try { if (name === current) fx.enter(); else fx.exit?.(); }
      catch (err) { console.warn(`theme effects (${name}):`, err); }
    }
  };
  if (document.readyState === "loading") {
    if (!applyVisualTheme._fxPending) {
      applyVisualTheme._fxPending = true;
      document.addEventListener("DOMContentLoaded", () => { applyVisualTheme._fxPending = false; runThemeFx(); }, { once: true });
    }
  } else runThemeFx();

  // Poster URLs are only rebuilt at render time (see isPixelTheme() call sites in
  // js/ui/carousel/recently-added.js, js/ui/carousel/media-detail.js, js/feature/recommendations.js,
  // js/feature/requests.js, js/feature/service-status.js) — a
  // grid that already finished rendering before this theme switch is holding stale
  // full-resolution (or stale small-resolution, switching away) URLs until something
  // actually repaints it. Force that repaint here, but only when crossing the
  // pixel/non-pixel boundary — every other theme switch has nothing to gain from it.
  const wasPixel = prev === "pixel", isPixel = theme === "pixel";
  if (wasPixel !== isPixel) {
    if (typeof carouselData !== "undefined" && typeof renderCarousel === "function") {
      // renderCarousel() diffs against the currently-rendered .carousel-item elements
      // and deliberately REUSES them (same node, "zero flicker or re-fetch") whenever
      // the item list itself hasn't changed — which it hasn't, a theme switch doesn't
      // add/remove/reorder any movies. That fast path was silently eating this refresh
      // entirely: switching into Pixel could leave carousels un-pixelated, and switching
      // away could leave the small pixelated thumbnails stuck. Clearing the rendered
      // items first (right before calling renderCarousel, not touching its normal
      // behavior any other time) leaves it nothing to match against, so every item goes
      // through the "genuinely new" path instead and picks up the current isPixelTheme()
      // value while rebuilding.
      const track = document.getElementById("carousel-track");
      track?.querySelectorAll(":scope > .carousel-item").forEach(el => el.remove());
      renderCarousel(activeCategory, carouselData[activeCategory]);
    }
    if (typeof renderRecBucket === "function") renderRecBucket(recActiveBucket);
    // Not fetchRequests(true) — that re-hits Seerr/the digital-dates endpoint over the
    // network just to change a thumbnail size, and if a second theme switch landed
    // before the first fetch resolved, the DOM ended up wherever the last response
    // happened to land rather than reliably matching the current theme (the "struggling
    // to toggle on and off" bug). refreshRequestThumbs() rewrites every already-rendered
    // card's poster src in place from data already in seerrCache — instant, no network,
    // no race.
    if (typeof refreshRequestThumbs === "function") refreshRequestThumbs();
    if (typeof updateNowPlayingBar === "function") updateNowPlayingBar();
  }
}

// Guest and signed-in browsing each get their OWN persisted theme choice — logging out
// needs to fall back to Dark (mqLogout(), js/feature/auth.js) without touching the signed-in
// pick that should come back on the next login, and Random is only ever a signed-in
// default, never something a guest lands on. The old single shared key ("marquee-theme")
// is migrated by the early inline <head> script (index.html) before this file ever runs.
const THEME_AUTH_KEY = "marquee-theme-auth";
const THEME_GUEST_KEY = "marquee-theme-guest";

function loadGuestThemeChoice() {
  const stored = localStorage.getItem(THEME_GUEST_KEY);
  return GUEST_ALLOWED_THEMES.includes(stored) ? stored : "dark";
}

// A missing key means this browser has never had a signed-in session make an explicit
// pick — including the very first login ever. Per feedback that first login should land
// on Random (not inherit whatever the guest default happened to be), so this both resolves
// AND — the first time — assigns/persists "random" right here, same as an explicit pick.
function loadOrInitAuthThemeChoice() {
  let stored = localStorage.getItem(THEME_AUTH_KEY);
  if (stored === null) {
    stored = "random";
    try { localStorage.setItem(THEME_AUTH_KEY, stored); } catch {}
  }
  return stored;
}

// themeChoice is what's actually PERSISTED/selected — either a real theme id or the
// "random" sentinel — deliberately kept separate from the DOM's data-theme attribute,
// which always holds a real theme id (there's no [data-theme="random"] CSS to match).
// When the choice is "random", data-theme holds whichever concrete theme got rolled
// this load while themeChoice stays "random", so the picker still shows Random as
// selected (not whatever theme it happens to have landed on) and every fresh load/
// visit rolls again instead of sticking on one pick.
let themeChoice = (typeof isGuestMode === "function" && isGuestMode())
  ? loadGuestThemeChoice()
  : loadOrInitAuthThemeChoice();

function setTheme(theme) {
  const guest = typeof isGuestMode === "function" && isGuestMode();
  try { localStorage.setItem(guest ? THEME_GUEST_KEY : THEME_AUTH_KEY, theme); } catch {}
  themeChoice = theme;
  if (theme === "random") {
    applyVisualTheme(pickRandomTheme(document.documentElement.getAttribute("data-theme")));
  } else {
    applyVisualTheme(theme);
  }
  syncThemePanel();
}

(function() {
  // The early inline <head> script already rolled a concrete theme for "random" mode
  // and applied it as data-theme before first paint — do NOT roll again here, or the
  // page visibly switches (Dark → whatever got rolled) once this script runs. Every
  // other theme-dependent bit of the page (particles in js/ui/effects.js, platform
  // palette in js/feature/nowplaying.js, and each js/themes/<id>.js file's own "IfActive"
  // cold-load hook) already reads data-theme directly at load instead of waiting on
  // applyVisualTheme, so just syncing the icon/panel to whatever landed is enough here.
  updateThemeIcon(themeChoice === "random"
    ? (document.documentElement.getAttribute("data-theme") || "dark")
    : themeChoice);
})();

// Picker panel — built the same way js/ui/seasonal.js builds .seasonal-panel: a single
// fixed-position dropdown created once, positioned off its trigger button on open.
const themePanel = document.createElement("div");
themePanel.className = "theme-panel";

// "Random" — listed first with a divider beneath it, same pattern as the seasonal
// panel's "Auto" option. Unlike a normal pick, this is a persistent MODE (dataset.tid
// "random", matched against themeChoice in syncThemePanel below, same as every other
// option) — picking it rolls a theme now, stays selected/checked on Random rather than
// on whatever got rolled, and rolls again on every future load/visit. The actual
// default on a fresh signed-in visit (no stored choice at all) is "random", resolved by
// the early inline <head> script (index.html) in step with loadOrInitAuthThemeChoice()
// below — guests still default to "dark".
const randomOpt = document.createElement("div");
randomOpt.className = "theme-opt";
randomOpt.dataset.tid = "random";
// theme-opt-current holds a "— <landed theme>" suffix, filled in by syncThemePanel()
// whenever Random is the active mode, so the popup shows not just that Random is picked
// but which concrete theme it actually landed on this load/session.
randomOpt.innerHTML = `<span class="theme-swatch theme-swatch-random"></span><span>Random (Default)</span><span class="theme-opt-current"></span>`;
randomOpt.addEventListener("click", e => {
  e.stopPropagation();
  if (typeof isGuestMode === "function" && isGuestMode()) return; // could roll a locked theme — blocked for guests
  setTheme("random");
  themePanel.classList.remove("open");
});
themePanel.appendChild(randomOpt);
const themeSep = document.createElement("div");
themeSep.className = "theme-sep";
themePanel.appendChild(themeSep);

THEME_LIST.forEach(t => {
  const opt = document.createElement("div");
  opt.className = "theme-opt";
  opt.dataset.tid = t.id;
  opt.innerHTML = `<span class="theme-swatch" style="background:linear-gradient(135deg, ${t.bg} 50%, ${t.accent} 50%)"></span><span>${t.label}</span>`;
  opt.addEventListener("click", e => {
    e.stopPropagation();
    if (typeof isGuestMode === "function" && isGuestMode() && !GUEST_ALLOWED_THEMES.includes(t.id)) return;
    setTheme(t.id);
    themePanel.classList.remove("open");
  });
  themePanel.appendChild(opt);
});
document.body.appendChild(themePanel);

// Compares against themeChoice (the persisted mode), not the DOM's data-theme attribute
// — while in "random" mode those two deliberately disagree (data-theme is whichever
// concrete theme got rolled this load; themeChoice stays "random"), and it's the
// Random option that should show as selected in that case, not that concrete theme's.
function syncThemePanel() {
  const guest = typeof isGuestMode === "function" && isGuestMode();
  // While Random is active, data-theme holds whichever concrete theme actually landed —
  // surface that on the Random row itself ("Random — Nord") so the popup shows what's
  // actually on screen, not just that Random is the active mode.
  const landedId = document.documentElement.getAttribute("data-theme");
  const landed = themeChoice === "random" && THEME_LIST.find(t => t.id === landedId);
  randomOpt.querySelector(".theme-opt-current").textContent = landed ? `— ${landed.label}` : "";
  themePanel.querySelectorAll(".theme-opt").forEach(o => {
    o.classList.toggle("sel", o.dataset.tid === themeChoice);
    o.classList.toggle("guest-locked", guest && !GUEST_ALLOWED_THEMES.includes(o.dataset.tid));
  });
}
syncThemePanel();

// Re-derives themeChoice from whichever key matches the CURRENT guest/signed-in state
// (they're independent — see THEME_AUTH_KEY/THEME_GUEST_KEY above) and applies it. Covers
// a guest arriving with the signed-in key's exotic theme not applicable to them, an owner
// logging out (falls back to the guest key, which mqLogout() in js/feature/auth.js resets to
// Dark), and — via loadOrInitAuthThemeChoice()'s first-run assignment — a brand new
// signed-in session landing on Random.
//
// js/feature/auth.js's checkSession() dispatches "mq-auth-changed" every time it resolves, even
// when the session check just reconfirms the exact guest/signed-in state the <head> script
// already guessed from cache — which is the common case on every load. Without the guard
// below, that fired a second, completely gratuitous re-roll of Random a few hundred ms
// after the page settled on its first one: a visible switch even after the initial
// dark-flash bug (head script vs. this file's startup IIFE, above) was fixed, since this
// listener never even looks at whether guest/signed-in actually flipped.
let lastEnforcedGuest = typeof isGuestMode === "function" && isGuestMode();
function enforceGuestTheme() {
  const guest = typeof isGuestMode === "function" && isGuestMode();
  if (guest === lastEnforcedGuest) return;
  lastEnforcedGuest = guest;
  themeChoice = guest ? loadGuestThemeChoice() : loadOrInitAuthThemeChoice();
  syncThemePanel();
  // Force-close rather than leave it however it was: if the panel happened to be open
  // when auth flipped (e.g. a session-expiry logout, not a click the outside-click
  // listener below would've caught), its "open" class would otherwise stay stuck true
  // with nothing having closed it — the next click on the button then reads "already
  // open" and just toggles it off instead of opening it, so opening it back up takes an
  // extra second click.
  themePanel.classList.remove("open");
  if (guest) {
    applyVisualTheme(GUEST_ALLOWED_THEMES.includes(themeChoice) ? themeChoice : "dark");
  } else if (themeChoice === "random") {
    applyVisualTheme(pickRandomTheme(null));
  } else {
    applyVisualTheme(themeChoice);
  }
}
document.addEventListener("mq-auth-changed", enforceGuestTheme);
// The session check (auth.js, which loads first) can finish before this file loads: its
// "mq-auth-changed" then fired with no listener, and the page kept the theme painted for
// the stale state (e.g. Dark for a guest, though the visitor is signed in with Light).
// Catch up now.
if (document.documentElement.dataset.paintGuest && document.documentElement.dataset.paintGuest !== String(lastEnforcedGuest)) {
  lastEnforcedGuest = document.documentElement.dataset.paintGuest === "true";
  enforceGuestTheme();
}

const themeBtn = document.getElementById("theme-btn");
if (themeBtn) {
  themeBtn.addEventListener("click", e => {
    // No stopPropagation here on purpose — see the document listener below. Stopping
    // propagation would keep this click from ever reaching another panel's own
    // close-on-outside-click listener (e.g. the seasonal panel's), leaving that panel
    // stuck open if it was already showing — clicking any other toggle button counts as
    // "outside" for every panel except its own.
    const opening = !themePanel.classList.contains("open");
    if (opening) {
      syncThemePanel();
      const r = themeBtn.getBoundingClientRect();
      themePanel.style.bottom = (window.innerHeight - r.top + 6) + "px";
      themePanel.style.right  = (window.innerWidth - r.right) + "px";
    }
    themePanel.classList.toggle("open");
  });
}

// Closes on any click that isn't on this button or inside this panel — this button no
// longer stopPropagation()s its own click, so checking the target (instead of just
// relying on propagation never reaching here) is what makes the button's own click not
// immediately re-close the panel it just opened.
document.addEventListener("click", e => {
  if (themePanel.contains(e.target) || themeBtn?.contains(e.target)) return;
  themePanel.classList.remove("open");
});
