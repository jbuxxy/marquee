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
