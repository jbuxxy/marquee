// ════════════════════════════════════════════════════════════════════
// ACTIVITY SOURCES — everything that reports live streams.
//
// Plex, Jellyfin and AudioBookShelf are built in; any app with an activity feed
// (server/lib/activity.js) joins them. The server lists them in MQ_CONFIG.activity, in
// waveform order. Each app gets its own slot in every registry the now-playing code uses
// (allStreams, svcMeta, SVC_RGB, ACCENT_CSS_VAR), keyed "app-<id>", so the bar, the
// expanded panel, the detail popup, the map, casting and the waveform treat its streams
// exactly like a media server's, in the app's own color.
//
// Loaded after nowplaying.js and np-accent.js, before service-status.js and waveform.js.
// ════════════════════════════════════════════════════════════════════
const ACTIVITY_SOURCES = (() => {
  const list = Array.isArray(MQ_CONFIG?.activity) ? MQ_CONFIG.activity : null;
  return list || [{ key: "plex" }, { key: "jellyfin" }, { key: "abs" }];
})();
const BUILTIN_ACTIVITY_KEYS = ["plex", "jellyfin", "abs"];
const APP_ACTIVITY_DEFAULT_RGB = [41, 171, 226];

function hexToRgbArray(hex) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || "");
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}

for (const src of ACTIVITY_SOURCES) {
  if (BUILTIN_ACTIVITY_KEYS.includes(src.key) || !/^app-[A-Za-z0-9_-]{1,64}$/.test(src.key)) continue;
  const rgb = hexToRgbArray(src.color) || APP_ACTIVITY_DEFAULT_RGB;
  allStreams[src.key] = [];
  SVC_RGB[src.key] = rgb;
  ACCENT_CSS_VAR[src.key] = `--${src.key}-rgb`;
  // name is inserted into HTML by the bar and the detail popup.
  svcMeta[src.key] = { name: escapeHtml(src.label || "App"), color: `rgb(${rgb.join(",")})`, rgb: rgb.join(",") };
  document.documentElement.style.setProperty(`--${src.key}-rgb`, rgb.join(","));
}

// ── Colors: the site's setting (/admin → Apps) ──────────────────────────
// "theme": the media servers keep the theme's tuned colors, and every other app takes a
//   slot in the theme's palette, in the theme's own style (its average saturation and
//   lightness): an app with its own color keeps that hue (Dark and Light: the color
//   itself), one without gets a hue away from the ones in use. Noir gets grays,
//   synthwave neons. Cards read them as --slot-N-rgb.
// "app": every app its own color, and Plex/Jellyfin/ABS their brand colors, in any theme.
const COLOR_MODE = MQ_CONFIG?.colorMode === "app" ? "app" : "theme";
const SLOT_COUNT = Math.max(0, Math.min(64, MQ_CONFIG?.slots | 0));
const BRAND_RGB = { plex: [229, 160, 13], jellyfin: [41, 171, 226], abs: [203, 134, 255] };

function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s, l };
}
function hslToRgb(h, s, l) {
  const k = n => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)].map(v => Math.round(v * 255));
}
const hueDist = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

// Each slot's own color (the app's set or logo color), when it has one: that slot keeps
// the color's hue in every theme, the way Plex/Jellyfin/ABS keep theirs.
const SLOT_OWN_RGB = [];
for (const l of [...(MQ_CONFIG?.customLinks || []), ...ACTIVITY_SOURCES]) {
  if (Number.isInteger(l.slot) && !SLOT_OWN_RGB[l.slot]) SLOT_OWN_RGB[l.slot] = hexToRgbArray(l.color);
}
// Themes whose media-server colors are the brands themselves: an app's own color is used as is.
const BRAND_THEMES = new Set(["dark", "light"]);

function themeSlotColors(themeName, n) {
  const table = typeof PLATFORM_PALETTES !== "undefined" ? PLATFORM_PALETTES : {};
  const p = table[themeName] || table.dark;
  if (!p || !n) return [];
  const base = [p.plex, p.jellyfin, p.abs, p.music, p.audiobook].map(rgbToHsl);
  const avgS = base.reduce((t, c) => t + c.s, 0) / base.length;
  const avgL = Math.min(0.72, Math.max(0.42, base.reduce((t, c) => t + c.l, 0) / base.length));
  const own = Array.from({ length: n }, (_, i) => SLOT_OWN_RGB[i] || null);
  if (avgS < 0.2) { // a gray theme: more grays, stepping lighter and darker
    return Array.from({ length: n }, (_, i) => hslToRgb(0, 0, Math.min(0.9, Math.max(0.3, avgL + (i % 2 ? 1 : -1) * (0.07 + 0.05 * Math.floor(i / 2))))));
  }
  // An own color in the theme's style: its hue at the theme's saturation and lightness
  // (a gray stays gray). Dark and Light take it unchanged.
  const fit = (rgb) => {
    if (BRAND_THEMES.has(themeName) && table[themeName]) return rgb;
    const c = rgbToHsl(rgb);
    return c.s < 0.15 ? hslToRgb(0, 0, avgL) : hslToRgb(c.h, Math.min(0.95, avgS), avgL);
  };
  // Apps with no color of their own take generated hues away from every hue in use.
  const used = base.filter(c => c.s > 0.15).map(c => c.h)
    .concat(own.filter(Boolean).map(rgbToHsl).filter(c => c.s >= 0.15).map(c => c.h));
  const gen = [];
  const need = own.filter(c => !c).length;
  for (let k = 1; gen.length < need && k < 720; k++) {
    const h = (base[1].h + k * 137.508) % 360;
    if (k > 90 || used.every(u => hueDist(u, h) >= 26)) { gen.push(hslToRgb(h, Math.min(0.95, avgS), avgL)); used.push(h); }
  }
  return own.map(c => (c ? fit(c) : gen.shift() || hslToRgb(0, 0, avgL)));
}

if (COLOR_MODE === "app" && typeof PLATFORM_PALETTES !== "undefined") {
  for (const p of Object.values(PLATFORM_PALETTES)) Object.assign(p, BRAND_RGB);
}

// Every theme switch: recolor the slots (cards), then the app strands, then the rest.
const applyThemePaletteOnly = applyPlatformPaletteForTheme;
applyPlatformPaletteForTheme = function (themeName) {
  const root = document.documentElement.style;
  const slots = COLOR_MODE === "theme" ? themeSlotColors(themeName, SLOT_COUNT) : [];
  slots.forEach((rgb, i) => root.setProperty(`--slot-${i}-rgb`, rgb.join(",")));
  for (const src of ACTIVITY_SOURCES) {
    if (!(src.key in svcMeta) || BUILTIN_ACTIVITY_KEYS.includes(src.key)) continue;
    const rgb = (Number.isInteger(src.slot) && slots[src.slot]) || hexToRgbArray(src.color) || APP_ACTIVITY_DEFAULT_RGB;
    SVC_RGB[src.key] = rgb;
    svcMeta[src.key].rgb = rgb.join(",");
    svcMeta[src.key].color = `rgb(${rgb.join(",")})`;
    root.setProperty(`--${src.key}-rgb`, rgb.join(","));
  }
  applyThemePaletteOnly(themeName); // media servers, content types, then the waveform
};
applyPlatformPaletteForTheme(document.documentElement.getAttribute("data-theme") || "dark");

// Keys in waveform/registry order (built-ins first only if configured).
function activityKeys() {
  return ACTIVITY_SOURCES.map(s => s.key).filter(k => k in allStreams);
}

// An app's sessions (already redacted by the server for this viewer) as now-playing
// entries — the same shape parsePlexSessions/parseJellyfinSessions/parseAbsSessions give.
const APP_MEDIA_TYPES = { music: "music", audiobook: "audiobook", episode: "show", movie: "movie", video: "movie" };
function parseAppSessions(sessions) {
  return (Array.isArray(sessions) ? sessions : []).map(s => {
    const mediaType = APP_MEDIA_TYPES[s.type] || "movie";
    const stitched = s.subtitle && (mediaType === "music" || mediaType === "show");
    return {
      user: s.user || "Someone",
      title: stitched ? `${s.subtitle} — ${s.title}` : (s.title || "Unknown"),
      author: mediaType === "audiobook" ? s.subtitle || null : null,
      artist: mediaType === "music" ? s.subtitle || null : null,
      mediaType,
      thumb: typeof s.art === "string" && s.art.startsWith("/api/app-art/") ? s.art : null,
      ip: s.ip || null,
      client: s.client || null,
      device: s.device || null,
      state: s.state === "paused" ? "paused" : "playing",
      sessionId: s.id || null,
      viewOffset: s.position || 0,
      duration: s.duration || null,
      _locked: s._locked === true,
    };
  });
}
