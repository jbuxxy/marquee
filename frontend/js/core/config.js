// Site settings, embedded in the page by the server (server/lib/renderIndex.js) as a JSON
// data block, so they're available synchronously to every script with no extra request.
const MQ_CONFIG = (() => {
  try { return JSON.parse(document.getElementById("mq-config").textContent) || {}; }
  catch { return {}; }
})();
const MQ_SERVICES = MQ_CONFIG.services || {};
const serviceEnabled = (key) => !!MQ_SERVICES[key]?.enabled;

// Same-origin API paths — every credential stays on the server.
const JELLYFIN_URL  = "/api/jellyfin";
const PLEX_URL      = "/api/plex";
const ABS_URL       = "/api/abs";
const SEERR_URL     = "/api/seerr";
const TAUTULLI_URL  = "/api/tautulli";
const JELLYSTAT_URL = "/api/jellystat"; // activity stats source for Jellyfin sessions
const GEO_URL       = "/api/geo";
const HOME_URL      = "/api/home-location";
const RECOMMENDATIONS_URL = "/api/recommendations/movies-tv";
const AUDIOBOOK_RECOMMENDATIONS_URL = "/api/recommendations/audiobooks";

// Public addresses for "Open in …" links, from each service's optional public URL in
// /admin. null when not set: callers then show no link rather than a broken one.
const publicUrl = (key) => {
  const u = MQ_SERVICES[key]?.publicUrl;
  return typeof u === "string" && /^https?:\/\//i.test(u) ? u.replace(/\/+$/, "") : null;
};
const PLEX_WEB     = publicUrl("plex");
const JELLYFIN_WEB = publicUrl("jellyfin");
const ABS_WEB      = publicUrl("abs");
const SEERR_WEB    = publicUrl("seerr");
const LLIBRO_WEB   = publicUrl("llibro");
// Plex libraries the admin excluded (Media server → Excluded libraries): kept out of
// Recently Added, recommendations, now playing and the heatmap (search still finds them).
const EXCLUDED_PLEX_SECTIONS = new Set((Array.isArray(MQ_CONFIG?.excludedPlexSections) ? MQ_CONFIG.excludedPlexSections : []).map(String));
const isPlexSectionExcluded = (key) => EXCLUDED_PLEX_SECTIONS.has(String(key));

// DJ Llama (music requests and the Music recommendations): its app's address, if added.
const DJLLAMA_WEB  = (() => {
  const u = (Array.isArray(MQ_CONFIG?.customLinks) ? MQ_CONFIG.customLinks : []).find(l => l.kind === "djllama")?.url;
  return typeof u === "string" && /^https?:\/\//i.test(u) ? u.replace(/\/+$/, "") : null;
})();

// `${base}${path}` when the service has a public URL, else null.
const webLink = (base, path = "") => (base ? `${base}${path}` : null);

// "Open with" apps: an app set (in /admin → Apps) to open audiobooks or music gets those
// links instead of AudioBookShelf / Plexamp. Templates are paths with {placeholders}.
const OPEN_WITH = {};
for (const app of MQ_CONFIG.customLinks || []) {
  for (const [kind, template] of Object.entries(app.openWith || {})) {
    if (!OPEN_WITH[kind]) OPEN_WITH[kind] = { base: app.url.replace(/\/+$/, ""), template, label: app.label };
  }
}
// The app link for this kind ("audiobook" | "music"), or null if no app handles it or a
// value the template needs is missing.
function openWithLink(kind, vars) {
  const h = OPEN_WITH[kind];
  if (!h) return null;
  let missing = false;
  const p = h.template.replace(/\{(\w+)\}/g, (_, k) => {
    if (vars?.[k] == null || vars[k] === "") { missing = true; return ""; }
    return encodeURIComponent(String(vars[k]));
  });
  return missing ? null : h.base + p;
}

// Admin switches that remove a control entirely (this script runs at the end of <body>).
(() => {
  const hide = (sel) => document.querySelectorAll(sel).forEach((el) => el.setAttribute("hidden", ""));
  if (!MQ_CONFIG.enableGeoMap) hide('#np-map-btn, .hm-tab[data-hm-tab="map"]');
  if (MQ_CONFIG.enableSeasonalEffects === false) hide("#seasonal-btn");
  if ((MQ_CONFIG.anonymizeUsers || "optional") !== "optional") hide("#anon-btn");
})();
