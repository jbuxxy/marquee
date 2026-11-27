// ════════════════════════════════════════════════════════════════════
// REQUESTS — seerrCache, thumb refresh, Plex-match + TMDB-detail deep-link caches
// ════════════════════════════════════════════════════════════════════
let seerrCache = [];

// Rebuilds every already-rendered request card's poster src from seerrCache's stored
// posterPath, entirely in place — no network round-trip. Called on a Pixel-theme toggle
// (see js/ui/theme.js) instead of a full fetchRequests(true) re-fetch: this section's
// underlying data doesn't need to change for a theme switch, only the desired thumbnail
// resolution does, so hitting Seerr/the digital-dates endpoint again just to flip that
// was slow and, if a second theme switch landed while the first fetch was still in
// flight, could leave the DOM on whichever response happened to resolve last — the
// "struggling to toggle on and off" symptom.
//
// Two separate containers need patching, both keyed differently:
//  - #requests-container (the main ALL/REQUESTED/QUEUED/AVAILABLE grid) — cards carry
//    data-tmdb-id.
//  - #upcoming-strip (the "Coming Soon" strip, built by buildUpcomingStrip()) — a
//    SEPARATE render path with its own diff-and-reuse optimization ("Reuse existing
//    cards keyed by type+tmdbId... instead of wiping and rebuilding", see
//    buildUpcomingStrip above) that patches badge text in place but leaves a reused
//    card's <img> untouched — the same class of bug renderCarousel() had, just in a
//    second place. Its cards carry data-key="type:tmdbId" instead.
// Locked/hidden requests (no tmdbId, no poster to begin with) are harmlessly skipped in
// both.
function refreshRequestThumbs() {
  for (const entry of seerrCache) {
    if (!entry.posterPath || entry.tmdbId == null) continue;
    entry.thumb = `https://image.tmdb.org/t/p/${isPixelTheme() ? "w45" : "w185"}${entry.posterPath}`;
    const gridImg = document.querySelector(`#requests-container [data-tmdb-id="${entry.tmdbId}"] .req-card-cover`);
    if (gridImg) gridImg.src = entry.thumb;
    const upcomingImg = document.querySelector(`#upcoming-strip [data-key="${entry.type}:${entry.tmdbId}"] .req-card-cover`);
    if (upcomingImg) upcomingImg.src = entry.thumb;
  }
}

// ── Deep-link caches (Plex match + TMDB detail) ─────────────────────────────────────
// A request's resolved Plex library match (see fetchPlexMatch below) never changes
// once found — there's no reason to re-run its /api/plex/search query every 5-minute
// refresh, and doing so unthrottled (91 requests as of writing, one per "available"
// request, all fired via Promise.all with no concurrency cap) was heavy enough to bog
// down Plex's response time across the board, including the now-playing marquee's
// much lighter /sessions poll — a quick page reload could even stack a second such
// burst on top of one still draining. Persisted (not just an in-memory Map) since a
// reload wipes module state entirely, and reproducing that exact scenario is what
// this cache mainly needs to prevent.
// Entries expire after 2 weeks — matching js/ui/carousel/recently-added.js's own
// "recently added" window (it literally shows "No new additions in the last two weeks"
// when empty), since that carousel is the only other place a title surfaces once it's
// landed in Plex; the per-title /api/plex/search this cache replaces (see
// fetchPlexMatch) is the only remaining path for one that's aged out of it. Values are
// { result, cachedAt }.
const PLEX_MATCH_CACHE_KEY = "marquee-plex-match-cache";
const PLEX_MATCH_CACHE_TTL = 14 * 24 * 60 * 60 * 1000;
let plexMatchCache = new Map();
try {
  const stored = JSON.parse(localStorage.getItem(PLEX_MATCH_CACHE_KEY) || "{}");
  const now = Date.now();
  for (const [k, v] of Object.entries(stored)) {
    if (v && (now - v.cachedAt) < PLEX_MATCH_CACHE_TTL) plexMatchCache.set(k, v);
  }
} catch {}
function savePlexMatchCache() {
  try { localStorage.setItem(PLEX_MATCH_CACHE_KEY, JSON.stringify(Object.fromEntries(plexMatchCache))); }
  catch {}
}

// TMDB detail lookups (fetchMediaDetail below) — poster/overview/dates for a given
// tmdbId, otherwise refetched from Seerr's own TMDB passthrough on every
// fetchRequests() call (up to ~124 items as of writing, unthrottled via Promise.all).
// This data changes rarely (a title's TMDB metadata is close to static), so it's
// cached the same way as the Plex-match cache above. TTL matches the "Upcoming"
// countdown strip's own 2-month window (see buildUpcomingStrip) rather than the
// carousel's 2 weeks — detail data needs to stay available for as long as an item
// might still show there.
const TMDB_DETAIL_CACHE_KEY = "marquee-tmdb-detail-cache";
const TMDB_DETAIL_CACHE_TTL = 60 * 24 * 60 * 60 * 1000;
let tmdbDetailCache = new Map();
try {
  const stored = JSON.parse(localStorage.getItem(TMDB_DETAIL_CACHE_KEY) || "{}");
  const now = Date.now();
  for (const [k, v] of Object.entries(stored)) {
    if (v && (now - v.cachedAt) < TMDB_DETAIL_CACHE_TTL) tmdbDetailCache.set(k, v);
  }
} catch {}
function saveTmdbDetailCache() {
  try { localStorage.setItem(TMDB_DETAIL_CACHE_KEY, JSON.stringify(Object.fromEntries(tmdbDetailCache))); }
  catch {}
}

// Both caches only ever hold real data from an authenticated session (locked/guest
// responses never populate them) but persist past logout otherwise — on a shared
// browser that leaves real Plex deep-link hrefs and TMDB detail sitting in localStorage
// for a guest to read via devtools. Called from mqLogout() (js/feature/auth.js).
function clearDeepLinkCaches() {
  plexMatchCache = new Map();
  tmdbDetailCache = new Map();
  try { localStorage.removeItem(PLEX_MATCH_CACHE_KEY); } catch {}
  try { localStorage.removeItem(TMDB_DETAIL_CACHE_KEY); } catch {}
}

