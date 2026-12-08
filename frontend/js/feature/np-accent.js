// ════════════════════════════════════════════════════════════════════
// NOW PLAYING — accent colors, per-theme palettes, media-type icon HTML
// ════════════════════════════════════════════════════════════════════

// An app beyond the built-ins (LlamaAmp, Navidrome, Emby…, keyed "app-<id>") always shows
// its own color: audiobook/music colors only tell apart what Plex/Jellyfin/ABS play, and
// would otherwise make an app's audiobooks look like ABS.
const isAppSource = (svcId) => typeof svcId === "string" && svcId.startsWith("app-") && !!SVC_RGB[svcId];

function streamAccentRGB(svcId, mediaType, fallback) {
  if (isAppSource(svcId)) return SVC_RGB[svcId];
  if (mediaType === "audiobook") return AUDIOBOOK_RGB;
  if (mediaType === "music") return MUSIC_RGB;
  return SVC_RGB[svcId] || fallback || SVC_RGB.jellyfin;
}

const ACCENT_CSS_VAR = { plex: "--plex-rgb", jellyfin: "--jellyfin-rgb", abs: "--abs-rgb" };

// Same resolution rule as streamAccentRGB(), but returns a *live* CSS custom-property
// reference instead of a resolved rgb triplet. Anything built from these two helpers
// (icon color, ring stroke, badge fill, --np-*-rgb custom props) repaints the instant
// applyPlatformPaletteForTheme() updates the referenced root var, with no re-render
// needed — unlike a baked `rgb(${streamAccentRGB(...)})` literal, which is frozen at
// whatever theme was active when that bit of HTML was built.
function streamAccentCSSVar(svcId, mediaType) {
  if (isAppSource(svcId) && ACCENT_CSS_VAR[svcId]) return `var(${ACCENT_CSS_VAR[svcId]})`;
  if (mediaType === "audiobook") return "var(--audiobook-rgb)";
  if (mediaType === "music") return "var(--music-rgb)";
  return `var(${ACCENT_CSS_VAR[svcId] || ACCENT_CSS_VAR.jellyfin})`;
}
function streamAccentCSSColor(svcId, mediaType) {
  return `rgb(${streamAccentCSSVar(svcId, mediaType)})`;
}

// Per-theme platform/content-type palette — dark and light keep today's exact values
// (SVC_RGB/MUSIC_RGB/AUDIOBOOK_RGB above); the 5 new themes get their own coordinated
// set instead, applied by mutating those same objects/arrays in place (see
// applyPlatformPaletteForTheme below) so every consumer — svcMeta, streamAccentRGB
// (and js/feature/map.js through it), and the waveform (js/ui/waveform.js's setTheme,
// which forwards the new colors to the wave worker) — updates without needing its own
// copy of this table.
const PLATFORM_PALETTES = {
  dark:      { plex: [229,160,13], jellyfin: [41,171,226],  abs: [203,134,255], music: [131,192,42],  audiobook: [203,134,255] },
  light:     { plex: [229,160,13], jellyfin: [41,171,226],  abs: [203,134,255], music: [131,192,42],  audiobook: [203,134,255] },
  cyberpunk: { plex: [255,214,10], jellyfin: [0,255,242],   abs: [255,0,170],   music: [110,90,255],  audiobook: [255,0,170]  },
  synthwave: { plex: [255,166,77], jellyfin: [77,238,234],  abs: [167,139,250], music: [255,110,199], audiobook: [167,139,250] },
  nord:      { plex: [208,135,112],jellyfin: [136,192,208], abs: [180,142,173], music: [163,190,140], audiobook: [180,142,173] },
  dracula:   { plex: [196,48,42],  jellyfin: [176,32,128],   abs: [138,58,196],  music: [140,18,54],   audiobook: [138,58,196] },
  solarized: { plex: [181,137,0], jellyfin: [38,139,210],   abs: [108,113,196], music: [133,153,0],   audiobook: [108,113,196] },
  matrix:    { plex: [180,255,60], jellyfin: [0,255,65],    abs: [0,255,153],   music: [210,255,225], audiobook: [0,255,153]  },
  abyss:     { plex: [255,176,64],jellyfin: [45,235,196],   abs: [140,120,255], music: [80,230,140],  audiobook: [140,120,255]},
  galaxy:    { plex: [255,200,90],jellyfin: [92,200,255],   abs: [178,102,255], music: [255,110,199], audiobook: [178,102,255]},
  frost:     { plex: [235,160,40],jellyfin: [74,190,240],   abs: [130,140,230], music: [60,190,160],  audiobook: [130,140,230]},
  volcanic:  { plex: [255,176,40],jellyfin: [255,224,130],  abs: [230,45,70],   music: [255,140,40],  audiobook: [230,45,70]  },
  royal:     { plex: [150,90,220],jellyfin: [224,180,70],   abs: [70,190,120],  music: [210,60,90],   audiobook: [70,190,120] },
  retrocrt:  { plex: [255,80,80], jellyfin: [0,194,168],    abs: [110,140,255], music: [170,130,255], audiobook: [110,140,255]},
  pixel:     { plex: [255,51,85], jellyfin: [62,201,255],  abs: [255,224,102], music: [80,220,120],  audiobook: [255,224,102]},
  sakura:    { plex: [255,200,140],jellyfin: [255,158,190], abs: [170,160,230], music: [255,220,230], audiobook: [170,160,230]},
  firefly:   { plex: [230,180,90],jellyfin: [210,255,120],  abs: [90,200,140],  music: [150,220,255], audiobook: [90,200,140]},
  noir:      { plex: [225,221,213], jellyfin: [172,168,160], abs: [125,121,113], music: [245,242,235], audiobook: [125,121,113]},
  pirate:    { plex: [232,176,84],  jellyfin: [106,138,166], abs: [226,196,146], music: [178,42,42],   audiobook: [226,196,146]},
};

function applyPlatformPaletteForTheme(themeName) {
  const p = PLATFORM_PALETTES[themeName] || PLATFORM_PALETTES.dark;

  SVC_RGB.plex = p.plex; SVC_RGB.jellyfin = p.jellyfin; SVC_RGB.abs = p.abs;
  MUSIC_RGB[0] = p.music[0]; MUSIC_RGB[1] = p.music[1]; MUSIC_RGB[2] = p.music[2];
  AUDIOBOOK_RGB[0] = p.audiobook[0]; AUDIOBOOK_RGB[1] = p.audiobook[1]; AUDIOBOOK_RGB[2] = p.audiobook[2];

  // .rgb stays a resolved literal (it's substituted into the expand-row's --np-row-rgb
  // custom property, which needs actual numbers, and into streamAccentRGB()'s content-type
  // fallback). svcMeta.<id>.color is NOT touched here on purpose — the platform name label
  // ("Plex"/"Jellyfin"/"ABS") is a fixed brand color (var(--brand-plex) etc., set once at
  // svcMeta's declaration above), unrelated to the active theme, so there's nothing to
  // resync on a theme switch. Reassigning it here to rgb(var(--plex-rgb)) was an earlier
  // bug: --plex-rgb IS the theme-shifting palette (see PLATFORM_PALETTES above), so it
  // silently overwrote the fixed brand color with a theme-following one on every switch.
  svcMeta.plex.rgb     = p.plex.join(",");
  svcMeta.jellyfin.rgb = p.jellyfin.join(",");
  svcMeta.abs.rgb      = p.abs.join(",");

  // Drives the homepage watch-cards' border/glow/shine/arrow colors (css/cards-watch-theme-fx.css), and
  // is what streamAccentCSSVar()/streamAccentCSSColor() below point at — so anything built
  // from those (marquee icons, map popup badges, progress rings/dots) repaints instantly
  // on theme switch instead of staying stuck with whatever color was baked in at build time.
  const root = document.documentElement.style;
  root.setProperty("--plex-rgb", svcMeta.plex.rgb);
  root.setProperty("--jellyfin-rgb", svcMeta.jellyfin.rgb);
  root.setProperty("--abs-rgb", svcMeta.abs.rgb);
  root.setProperty("--music-rgb", MUSIC_RGB.join(","));
  root.setProperty("--audiobook-rgb", AUDIOBOOK_RGB.join(","));

  window.MarqueeWaveform?.setTheme?.(themeName);
}

// Animated per-media-type icon markup (equalizer / TV / book / film strip),
// shared by the now-playing bar and the orbit map's stream labels.
function mediaIconHTML(mediaType, color) {
  if (mediaType === "music") {
    return `<span class="np-eq" style="color:${color}"><span></span><span></span><span></span><span></span></span>`;
  } else if (mediaType === "audiobook") {
    return `<span class="np-book-wrap" style="color:${color}"><svg class="np-sv-book" width="20" height="13" viewBox="1 4.5 22 17" fill="currentColor"><path d="M12 21.5C10.65 20.65 8.2 20 6.5 20C4.85 20 3.15 20.3 1.75 21.05C1.65 21.1 1.6 21.1 1.5 21.1C1.25 21.1 1 20.85 1 20.6V6C1.6 5.55 2.25 5.25 3 5C4.11 4.65 5.33 4.5 6.5 4.5C8.45 4.5 10.55 4.9 12 6C13.45 4.9 15.55 4.5 17.5 4.5C18.67 4.5 19.89 4.65 21 5C21.75 5.25 22.4 5.55 23 6V20.6C23 20.85 22.75 21.1 22.5 21.1C22.4 21.1 22.35 21.1 22.25 21.05C20.85 20.3 19.15 20 17.5 20C15.8 20 13.35 20.65 12 21.5M11 7.5C9.64 6.9 7.84 6.5 6.5 6.5C5.3 6.5 4.1 6.65 3 7V18.5C4.1 18.15 5.3 18 6.5 18C7.84 18 9.64 18.4 11 19V7.5M13 19C14.36 18.4 16.16 18 17.5 18C18.7 18 19.9 18.15 21 18.5V7C19.9 6.65 18.7 6.5 17.5 6.5C16.16 6.5 14.36 6.9 13 7.5V19M14 16.35C14.96 16 16.12 15.83 17.5 15.83C18.54 15.83 19.38 15.91 20 16.07V14.57C19.13 14.41 18.29 14.33 17.5 14.33C16.16 14.33 15 14.5 14 14.76V16.35M14 13.69C14.96 13.34 16.12 13.16 17.5 13.16C18.54 13.16 19.38 13.24 20 13.4V11.9C19.13 11.74 18.29 11.67 17.5 11.67C16.22 11.67 15.05 11.82 14 12.12V13.69M14 11C14.96 10.67 16.12 10.5 17.5 10.5C18.41 10.5 19.26 10.59 20 10.78V9.23C19.13 9.08 18.29 9 17.5 9C16.18 9 15 9.15 14 9.46V11Z"/></svg><span class="np-note"></span><span class="np-note"></span></span>`;
  } else if (mediaType === "show") {
    return `<span class="np-tv" style="color:${color}"><span></span><span></span></span>`;
  }
  return `<span class="np-play" style="color:${color}"><span></span><span></span><span></span></span>`;
}

// mediaIconHTML() renders at a fixed native 20x26 footprint; this scales that markup down
// (or up) to fit an arbitrary box, shared by the detail popup's empty-poster fallback and
// its small thumbnail badge (same technique as map.js's animatedThumbIcon(), which is also
// where the shared np-animated-thumb-icon.is-paused freeze rule (css/map.css) lives — reusing
// that same class here means this doesn't need its own copy of that rule).
function scaledMediaIconHTML(mediaType, color, boxW, boxH, isPaused) {
  const scale = (Math.min(boxW / 20, boxH / 26) * 0.85).toFixed(2);
  return `<span class="np-animated-thumb-icon${isPaused ? " is-paused" : ""}" style="display:inline-flex;align-items:center;justify-content:center;width:100%;height:100%;overflow:hidden;"><span style="display:inline-flex;transform:scale(${scale});transform-origin:center;">${mediaIconHTML(mediaType, color)}</span></span>`;
}

// Once the empty-state poster fallback (which already shows the full-size animated icon)
// gets replaced by a real <img>, stamp a small badge of the same icon in the corner so the
// media type stays visible even on top of generic/low-contrast thumbnail art.
function addDetailPosterBadge(entry) {
  const outer = document.getElementById("np-detail-poster-outer");
  if (!outer || outer.querySelector(".np-detail-media-badge")) return;
  const isPaused = entry.state === "paused";
  const badge = document.createElement("span");
  badge.className = "np-detail-media-badge";
  badge.innerHTML = scaledMediaIconHTML(entry.mediaType, isPaused ? "var(--text-lo)" : streamAccentCSSColor(entry.svcId, entry.mediaType), 16, 16, isPaused);
  outer.appendChild(badge);
}

