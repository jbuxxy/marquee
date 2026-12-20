// ════════════════════════════════════════════════════════════════════
// HELPERS — shared across app.js, nowplaying.js, map.js, heatmap.js
// ════════════════════════════════════════════════════════════════════

// HTML-escape user-derived strings (Plex/Tautulli usernames, metadata) before innerHTML —
// matches the escaping already applied to usernames in nowplaying.js/feature/map.js.
// Escapes all five HTML-significant characters, so the result is safe in text and in
// both single- and double-quoted attributes.
function escapeHtml(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// Title Case for error text shown in the UI, including messages passed through from the
// proxy or Seerr. Small words stay lowercase unless first or right after a colon; words
// already holding capitals (4K, TV, mediaId) are left as they are. " — " becomes ": ".
const _TITLE_SMALL = new Set(["a","an","and","as","at","but","by","for","from","in","into","nor","of","on","or","per","the","to","via","vs","with"]);
function titleCaseMessage(msg) {
  const text = String(msg ?? "").replace(/_/g, " ").replace(/\s+[—–-]\s+/g, ": ").trim().replace(/[.!]+$/, "");
  let first = true;
  return text.split(/(\s+)/).map(tok => {
    if (!tok || /^\s+$/.test(tok)) return tok;
    const m = tok.match(/^([^A-Za-z0-9]*)([A-Za-z0-9][\w'’]*)(.*)$/);
    if (!m) return tok;
    const [, pre, word, post] = m;
    const lower = word.toLowerCase();
    const out = word !== lower ? word
      : (!first && _TITLE_SMALL.has(lower)) ? lower
      : word[0].toUpperCase() + word.slice(1);
    first = /:$/.test(post);
    return pre + out + post;
  }).join("");
}

// ── Lazy CDN loading (map libraries) ─────────────────────────────────
// One promise per URL, so two features asking for the same library at once (live map +
// heatmap geo tab) share a single <script> instead of loading Leaflet twice — a second
// copy replaced window.L and silently dropped the L.heatLayer plugin. Every URL is
// version-pinned and SRI-checked: these scripts run with full page access.
const _assetLoads = new Map();
function loadAssetOnce(url, integrity) {
  if (_assetLoads.has(url)) return _assetLoads.get(url);
  const p = new Promise((resolve, reject) => {
    const isCss = /\.css(\?|$)/.test(url);
    const el = document.createElement(isCss ? "link" : "script");
    if (isCss) { el.rel = "stylesheet"; el.href = url; } else { el.src = url; }
    if (integrity) { el.integrity = integrity; el.crossOrigin = "anonymous"; }
    el.onload = () => resolve();
    el.onerror = () => { _assetLoads.delete(url); reject(new Error("failed to load " + url)); };
    document.head.appendChild(el);
  });
  _assetLoads.set(url, p);
  return p;
}

const _CDN = "https://cdn.jsdelivr.net/npm/";
const MAP_LIBS = {
  leafletCss:  [_CDN + "leaflet@1.9.4/dist/leaflet.css", "sha384-sHL9NAb7lN7rfvG5lfHpm643Xkcjzp4jFvuavGOndn6pjVqS6ny56CAt3nsEVT4H"],
  leafletJs:   [_CDN + "leaflet@1.9.4/dist/leaflet.js", "sha384-cxOPjt7s7Iz04uaHJceBmS+qpjv2JkIHNVcuOrM+YHwZOmJGBXI00mdUXEq65HTH"],
  maplibreCss: [_CDN + "maplibre-gl@5.6.0/dist/maplibre-gl.css", "sha384-Nq6PQ+9vJPvw7U/VfDELyrWoGQMsy0gi6QShhaSrGzkpF5KkM40csg2leky+YMTd"],
  maplibreJs:  [_CDN + "maplibre-gl@5.6.0/dist/maplibre-gl.js", "sha384-GfxBM9x46BaAFxtCq39Fxir8fNZ4VDnwgfi6Kzi5/F1tAFsm0amuuV8kd+Pxzuf/"],
  bridgeJs:    [_CDN + "@maplibre/maplibre-gl-leaflet@0.1.3/leaflet-maplibre-gl.js", "sha384-LIxE/QjpJKC2A91yD40ZisdYtFbgAjl58jqpo9/MUZNgwhqsTfzwrTlqv6nDdzzB"],
  heatJs:      [_CDN + "leaflet.heat@0.2.0/dist/leaflet-heat.js", "sha384-mFKkGiGvT5vo1fEyGCD3hshDdKmW3wzXW/x+fWriYJArD0R3gawT6lMvLboM22c0"],
};

// Leaflet (markers, popups, clustering) + MapLibre GL (WebGL-rendered vector basemap)
// joined by the official maplibre-gl-leaflet bridge. The bridge must load after both.
function ensureMapLibs() {
  return Promise.all([
    loadAssetOnce(...MAP_LIBS.leafletCss), loadAssetOnce(...MAP_LIBS.maplibreCss),
    loadAssetOnce(...MAP_LIBS.leafletJs), loadAssetOnce(...MAP_LIBS.maplibreJs),
  ]).then(() => loadAssetOnce(...MAP_LIBS.bridgeJs));
}

// Basemap: OpenFreeMap vector styles — keyless (CARTO's raster CDN started serving an
// "API KEY REQUIRED" tile for every request) and drawn by MapLibre on the GPU.
const BASEMAP_STYLE_DARK  = "https://tiles.openfreemap.org/styles/dark";
const BASEMAP_STYLE_LIGHT = "https://tiles.openfreemap.org/styles/positron";
const BASEMAP_ATTR = '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a> &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OSM</a>';

function basemapStyleFor(isLight) { return isLight ? BASEMAP_STYLE_LIGHT : BASEMAP_STYLE_DARK; }

function createBasemapLayer(isLight) {
  const style = basemapStyleFor(isLight);
  const layer = L.maplibreGL({ style, attribution: BASEMAP_ATTR, interactive: false });
  layer._bfxStyle = style;
  return layer;
}

// Swap dark/light basemap in place (no-op if already on that style).
function setBasemapTheme(layer, isLight) {
  const style = basemapStyleFor(isLight);
  if (!layer || layer._bfxStyle === style) return;
  layer._bfxStyle = style;
  layer.getMaplibreMap?.()?.setStyle(style);
}

// ── Rare-sighting theme creatures ───────────────────────────────────
// Shared lifecycle for the "every so often, something crosses the screen" sprites (sea
// monster, squid, frost wanderer, noir passerby, ninja, Walker): a timer fires launch(),
// the sprite's CSS animation plays, and its animationend clears the run classes and
// schedules the next sighting. Each theme file used to repeat this ~35-line block.
//   endAnims: animation names that mark a finished run
//   classes:  run classes removed on finish/stop
//   launch:   starts a run (picks direction/position, adds a run class)
//   onInit(el) / onStop(el) / onColdStart(): optional per-creature extras
function createCreatureCycle({ selector, theme, endAnims, classes, launch, randomDelay, onInit, onStop, onColdStart }) {
  let timer = null;
  const el = () => document.querySelector(selector);
  function schedule(delayMs = randomDelay()) {
    clearTimeout(timer);
    timer = setTimeout(() => { timer = null; if (el()) launch(); }, delayMs);
  }
  function stop() {
    clearTimeout(timer);
    timer = null;
    const e = el();
    if (e) e.classList.remove(...classes);
    onStop?.(e);
  }
  function init() {
    const e = el();
    if (!e) return;
    e.addEventListener("animationend", ev => {
      if (!endAnims.includes(ev.animationName)) return;
      e.classList.remove(...classes);
      schedule(randomDelay());
    });
    onInit?.(e);
    // Already on this theme at load: first sighting a few seconds in, after the page settles
    if (document.documentElement.getAttribute("data-theme") === theme) {
      onColdStart?.();
      schedule(4000);
    }
  }
  return { schedule, stop, init };
}

// ── Delegated UI actions (no inline on* handlers) ────────────────────
// Markup declares behaviour with data attributes instead of onclick/onerror strings, so the
// page can run under a Content-Security-Policy that forbids inline script:
//   data-action="fnName"   click → window[fnName](...), allowlisted below
//   data-arg="x"           one argument (numeric strings become numbers)
//   data-pass-el           pass the clicked element as the first argument
//   data-stop              preventDefault + stopPropagation first
//   data-img-fallback      what a broken <img> does: hide | hide-show-next | fail-item |
//                          icon (+ data-fallback-icon / data-fallback-style) | logo
const UI_ACTIONS = new Set([
  "toggleNpExpand", "dismissNowPlaying", "reviveNowPlaying", "expandSearch",
  "toggleCarouselSection", "switchCarousel", "scrollCarousel", "scrollUpcomingTrack",
  "filterReqTab", "scrollReqTrack", "switchRecPill", "scrollRecTrack",
  "switchDetailTab", "closeStreamDetail", "closeMediaDetail",
  "handleRecRequestClick", "handleMediaInfoClick",
]);
document.addEventListener("click", e => {
  const el = e.target.closest?.("[data-action]");
  if (!el || !UI_ACTIONS.has(el.dataset.action)) return;
  const fn = window[el.dataset.action];
  if (typeof fn !== "function") return;
  // stopImmediatePropagation: these buttons sit inside carousel links, and deeplink.js
  // also listens on document. This listener registers first (helpers.js loads before
  // everything else), so it can keep the link handler from also firing.
  if (el.hasAttribute("data-stop")) { e.preventDefault(); e.stopImmediatePropagation(); }
  const args = [];
  if (el.hasAttribute("data-pass-el")) args.push(el);
  if (el.dataset.arg !== undefined) args.push(/^-?\d+$/.test(el.dataset.arg) ? Number(el.dataset.arg) : el.dataset.arg);
  fn(...args);
});
// <img> error events don't bubble, so this listens in the capture phase.
document.addEventListener("error", e => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.dataset.imgFallback) return;
  switch (img.dataset.imgFallback) {
    case "hide": img.style.display = "none"; break;
    case "hide-show-next":
      img.style.display = "none";
      if (img.nextElementSibling) img.nextElementSibling.style.display = "flex";
      break;
    case "fail-item": img.closest(".carousel-item")?.classList.add("img-failed"); break;
    case "icon": {
      const i = document.createElement("i");
      i.className = `ti ${img.dataset.fallbackIcon || "ti-photo-off"}`;
      if (img.dataset.fallbackStyle) i.style.cssText = img.dataset.fallbackStyle;
      img.replaceWith(i);
      break;
    }
    case "logo": {
      const d = document.createElement("div");
      d.className = "logo-fallback";
      d.textContent = MQ_CONFIG.siteName || "Marquee";
      img.parentElement?.replaceWith(d);
      break;
    }
  }
}, true);

// Runs `fn` once the DOM is parsed — either immediately (script loaded after parsing
// finished) or on DOMContentLoaded. Used by every js/themes/*.js file's cold-load hook.
function onReady(fn) {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", fn);
  } else {
    fn();
  }
}

// Nord theme's rune-reveal effect (css/layout-divider-headers.css, [data-theme="nord"]
// rune rules) reads
// a `data-rune` attribute for its default "illegible until hover" display. Static labels
// have it hardcoded in index.html; dynamic text (greeting in app.js, request-card titles
// in requests.js) computes it at render time via this shared helper. Lives in helpers.js
// (loaded before theme.js/core/app.js/feature/requests.js) since theme.js's applyVisualTheme() can run
// synchronously from its own init IIFE before app.js has executed — a theme.js call site
// needs this function to already exist regardless of script load order.
function latinToRunic(str) {
  const RUNE_MAP = {
    a: "ᚨ", b: "ᛒ", c: "ᚲ", d: "ᛞ", e: "ᛖ", f: "ᚠ", g: "ᚷ", h: "ᚺ", i: "ᛁ", j: "ᛃ",
    k: "ᚲ", l: "ᛚ", m: "ᛗ", n: "ᚾ", o: "ᛟ", p: "ᛈ", q: "ᚲ", r: "ᚱ", s: "ᛊ", t: "ᛏ",
    u: "ᚢ", v: "ᚢ", w: "ᚹ", x: "ᚲᛊ", y: "ᛁ", z: "ᛉ",
  };
  return str.split("").map(ch => RUNE_MAP[ch.toLowerCase()] || ch).join("");
}

// "Series — SxxExx — Episode" title, shared by the Jellyfin and Plex session fetchers
function formatEpisodeTitle(seriesName, seasonNum, episodeNum, episodeName) {
  const se = (seasonNum != null && episodeNum != null)
    ? `S${String(seasonNum).padStart(2,"0")}E${String(episodeNum).padStart(2,"0")}`
    : "";
  return se ? `${seriesName} — ${se} — ${episodeName}` : `${seriesName} — ${episodeName}`;
}

// app.plex.tv desktop "details" web link, shared by search results and the recently-added carousel
function plexWebDetailsUrl(machineId, detailsKey) {
  return machineId && detailsKey
    ? `https://app.plex.tv/desktop#!/server/${machineId}/details?key=${encodeURIComponent(detailsKey)}`
    : webLink(PLEX_WEB, "/web");
}

// One-time migration from the old single shared "np-anon" key (pre-2026-07), which
// defaulted anon mode ON for everyone — including a signed-in user who'd never touched
// the toggle. The default for signed-in users is now OFF (guests stay forced on
// regardless, see isAnonMode() below, no stored choice involved there), so an untouched
// key needs to actually resolve to the new default rather than quietly keeping the old
// one — but a PRIOR EXPLICIT choice ("0" or "1") still needs to carry over unchanged.
// Copying the raw value across (not just presence) handles both: an old explicit "1"
// (anon deliberately left on) still reads as on under the new key/semantics, an old
// explicit "0" still reads as off, and only the untouched (absent) case moves to the
// new off-by-default.
(function migrateAnonKey() {
  try {
    const legacy = localStorage.getItem("np-anon");
    if (legacy !== null) {
      if (localStorage.getItem("np-anon-auth") === null) localStorage.setItem("np-anon-auth", legacy);
      localStorage.removeItem("np-anon");
    }
  } catch {}
})();
// Shared anon helper — session-scoped cache keeps the same funny name for the same user
// across the live bar, map, and insights so they stay in sync.
// Cache is cleared on every anon toggle so toggling can't be used to identify users.
// Admin policy (site.anonymizeUsers): "always" / "never" override the visitor's toggle;
// "optional" leaves it to them. Guests get server-side pseudonyms either way.
const ANON_POLICY = MQ_CONFIG.anonymizeUsers || "optional";
function isAnonMode() {
  if (ANON_POLICY === "always") return true;
  if (ANON_POLICY === "never") return false;
  if (typeof isGuestMode === "function" && isGuestMode()) return true; // guests: forced on, toggle inert — no persisted guest-side choice to store, the toggle is inert for them (see nowplaying.js's anon-btn handler)
  return localStorage.getItem("np-anon-auth") === "1";
}
const _anonCache = new Map();
function maskedUser(realUser) {
  if (!isAnonMode()) return realUser || "Stream";
  const pool = typeof ANON_NAMES !== "undefined" ? ANON_NAMES : ["Mystery Guest"];
  const key = realUser || "";
  if (!_anonCache.has(key)) {
    _anonCache.set(key, pool[Math.floor(Math.random() * pool.length)]);
  }
  return _anonCache.get(key);
}
function clearAnonCache() {
  _anonCache.clear();
  // Signal map.js (and anything else listening) that names have rotated
  document.dispatchEvent(new Event("anon-rotate"));
}

// Names stay fixed for the whole page session; cache clears only on anon toggle

function setDot(id, online) {
  const dot = document.getElementById("dot-" + id);
  if (!dot) return;
  dot.classList.remove("online","offline");
  dot.classList.add(online ? "online" : "offline");
}

function fetchT(url, opts, ms = 6000) {
  return fetch(url, { ...opts, signal: AbortSignal.timeout(ms) });
}

// Double-submit CSRF cookie (see lib/auth.js's setCsrfCookie/verifyCsrf, set on every
// successful login) — not HttpOnly, specifically so this can read it and echo it back
// in the x-csrf-token header on state-changing requests like POST /api/seerr/request.
function getCsrfCookie() {
  const match = document.cookie.match(/(?:^|; )(?:__Host-)?marquee_visitor_csrf=([^;]*)/);
  return match ? decodeURIComponent(match[1]) : null;
}

// Classifies themes as "light-family" (wants light map tiles / light canvas accents) vs.
// everything else. CSS mirrors this via the .theme-light-family class (toggled in
// js/ui/theme.js, duplicated inline in index.html for pre-paint). Keep all three in sync.
const LIGHT_FAMILY_THEMES = new Set(["light", "solarized", "frost", "retrocrt"]);
function isLightFamilyTheme(theme) {
  return LIGHT_FAMILY_THEMES.has(theme ?? document.documentElement.dataset.theme);
}

// ── FUZZY TITLE MATCHING — shared by js/feature/search.js ──────────────────────
// Standard edit-distance DP. Titles/words here are short (movie/show/track
// names), so the O(n*m) cost is a non-issue at search-box scale.
function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row.push(a[i - 1] === b[j - 1]
        ? prev[j - 1]
        : 1 + Math.min(prev[j - 1], prev[j], row[j - 1]));
    }
    prev = row;
  }
  return prev[b.length];
}

// Word-preserving version of search.js's normStr() — same lowercase/diacritic-fold/
// leading-article-strip rules, but kept as space-separated tokens (normStr concatenates
// everything, which throws away the word boundaries this needs).
function fuzzyNormWords(s) {
  let v = (s ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  v = v.replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  v = v.replace(/^(the|an?)\s+/, "") || v;
  return v.split(" ").filter(Boolean);
}

// One query word vs. one title word → a match "grade" (higher = better) or 0 for no match.
// - Numeric words (sequel numbers: "2", "3"...) require an exact match only — fuzzing these
//   is actively harmful in a library full of numbered sequels ("Toy Story 3" must not match
//   "Toy Story 2").
// - Short words (<=3 chars) also require exact/substring only — edit-distance 1 against "it"
//   or "is" matches far too much unrelated text to be useful.
function wordMatchGrade(qWord, tWord) {
  if (qWord === tWord) return 3;
  const qIsNumeric = /^\d+$/.test(qWord);
  if (qIsNumeric) return 0; // already failed exact-match above; no fuzzing for numbers
  if (tWord.includes(qWord)) return 2;
  if (qWord.length <= 3) return 0;
  const threshold = qWord.length <= 5 ? 1 : 2;
  return levenshtein(qWord, tWord) <= threshold ? 1 : 0;
}

// Every query word must match SOME title word (any order), via exact → substring → fuzzy
// edit-distance, in that preference order. Returns a score (higher = better match) so callers
// can rank results; an exact full-title match gets the max score so it always outranks partial/
// fuzzy hits and survives any later top-N truncation.
function fuzzyTitleMatch(title, query) {
  const qWords = fuzzyNormWords(query);
  if (!qWords.length) return { match: true, score: 0 };
  const tWords = fuzzyNormWords(title);
  if (!tWords.length) return { match: false, score: -Infinity };

  let score = 0;
  for (const qWord of qWords) {
    let best = 0;
    for (const tWord of tWords) best = Math.max(best, wordMatchGrade(qWord, tWord));
    if (best === 0) return { match: false, score: -Infinity };
    score += best;
  }
  const isExactFullTitle = qWords.join(" ") === tWords.join(" ");
  return { match: true, score: isExactFullTitle ? score + 1000 : score };
}

// Runs `items` through `fn` with at most `limit` in flight at once. Promise.all() has no
// such cap — used by js/feature/requests.js as a floor under its Plex/Jellyfin-match and
// TMDB-detail caches, so a cold cache (first-ever visit, or a big batch of newly-available
// items) can't reproduce the unthrottled-burst problem those caches exist to prevent.
async function runWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
