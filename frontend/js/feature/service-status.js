// ════════════════════════════════════════════════════════════════════
// JELLYFIN — parsing only; data now arrives via the push stream below, not polling.
// ════════════════════════════════════════════════════════════════════
function parseJellyfinSessions(sessions) {
  const active = sessions.filter(s => s.NowPlayingItem);
  const streams = active.map(s => {
    const item = s.NowPlayingItem ?? {};
    let title = item.Name || "Unknown";
    if (item.SeriesName) {
      // Guest-masked sessions carry "Hidden Title" in every title field (see
      // sanitizeJellyfinSessionsForGuest in server/lib/guestRedact.js) — formatEpisodeTitle would otherwise
      // stitch them into "Hidden Title — SxxExx — Hidden Title".
      title = item.SeriesName === "Hidden Title"
        ? "Hidden Title"
        : formatEpisodeTitle(item.SeriesName, item.ParentIndexNumber, item.IndexNumber, item.Name);
    }
    const thumbItemId = item.SeriesId || item.Id;
    // Pixel theme deliberately fetches a tiny thumbnail — see isPixelTheme() in
    // js/ui/theme-logo.js and the image-rendering:pixelated rule in CSS.
    const thumb = thumbItemId
      ? `/api/jellyfin/image?itemId=${thumbItemId}&imageType=Primary&maxHeight=${isPixelTheme() ? 16 : 80}`
      : null;
    return {
      user: s.UserName || "Unknown",
      title,
      mediaType: item.Type === "Audio" ? "music" : item.Type === "Episode" ? "show" : "movie",
      thumb,
      ip: (() => {
        const raw = s.RemoteEndPoint || "";
        if (!raw) return null;
        if (raw.startsWith("[")) {
          const idx = raw.indexOf("]");
          if (idx !== -1) return raw.substring(1, idx);
        }
        const lastColon = raw.lastIndexOf(":");
        if (lastColon !== -1) {
          const portPart = raw.substring(lastColon + 1);
          if (/^\d+$/.test(portPart)) return raw.substring(0, lastColon);
        }
        return raw || null;
      })(),
      client: s.Client || s.DeviceName || null,
      // Only meaningful when Client (the app) and DeviceName (the physical device it's
      // running on) actually differ — entryHTML() drops it otherwise.
      device: s.DeviceName || null,
      state: s.PlayState?.IsPaused ? "paused" : "playing",
      viewOffset: s.PlayState?.PositionTicks ? Math.floor(s.PlayState.PositionTicks / 10000) : 0,
      duration: item.RunTimeTicks ? Math.floor(item.RunTimeTicks / 10000) : null,
      jellyfinKey: item.Id || null,
      // Top-level session/device-connection GUID — distinct from item.Id above (which is
      // per-track/episode) and stable across a queue advancing to the next track, unlike
      // jellyfinKey. Used as the marquee's stable per-session identity (see streamKey() in
      // nowplaying.js) so a track change doesn't look like a different stream.
      jellyfinSessionId: s.Id || null,
      serverId: s.ServerId || null,
      episodeOverview: item.Overview || null,
      // Kept as their own fields (not stitched into title, unlike Plex's grandparentTitle
      // handling below) — the music detail popup's artist-info lookup needs a clean artist
      // name to query, not a combined "Artist — Track" string to re-split.
      artist: item.Artists?.[0] || item.AlbumArtist || null,
      album: item.Album || null
    };
  });
  return { count: active.length, streams };
}

// ════════════════════════════════════════════════════════════════════
// PLEX — parsing only; data now arrives via the push stream below, not polling.
// ════════════════════════════════════════════════════════════════════
let plexMachineId = null;

async function getPlexMachineId() {
  if (plexMachineId) return plexMachineId;
  // Deep-link data is for authenticated sessions only — the proxy 401s this route for
  // guests anyway, but skip the network round-trip entirely rather than let a guest
  // browser make a doomed request for something it can never use.
  if (typeof isGuestMode === "function" && isGuestMode()) return null;
  try {
    const r = await fetchT(`${PLEX_URL}/identity`, {
      headers: { "Accept": "application/json" }
    }, 5000);
    if (!r.ok) throw new Error();
    const d = await r.json();
    plexMachineId = d.MediaContainer?.machineIdentifier ?? null;
  } catch { plexMachineId = null; }
  return plexMachineId;
}

function parsePlexSessions(data) {
  const sessions = data.MediaContainer?.Metadata ?? [];
  const streams  = sessions.map(s => {
    let title = s.title || "Unknown";
    if (s.grandparentTitle) {
      // Guest-masked sessions carry "Hidden Title" in every title field (see
      // sanitizePlexSessionsForGuest in server/lib/guestRedact.js) — formatEpisodeTitle would otherwise
      // stitch them into "Hidden Title — SxxExx — Hidden Title".
      title = s.grandparentTitle === "Hidden Title"
        ? "Hidden Title"
        : formatEpisodeTitle(
            s.grandparentTitle,
            s.type === "episode" ? s.parentIndex : null,
            s.type === "episode" ? s.index : null,
            s.title
          );
    }
    const thumbPath = s.type === "episode"
      ? (s.grandparentThumb || s.parentThumb || s.thumb)
      : s.type === "track"
      ? (s.parentThumb || s.grandparentThumb || s.thumb)
      : s.thumb;
    return {
      user: s.User?.title || "Unknown",
      title,
      mediaType: s.type === "track" ? "music" : s.type === "episode" ? "show" : "movie",
      thumb: thumbPath
        ? `/api/plex/thumb?path=${encodeURIComponent(thumbPath)}${isPixelTheme() ? "&width=16&height=16" : ""}`
        : null,
      ip: s.Player?.address || s.Player?.remotePublicAddress || null,
      client: s.Player?.product || s.Player?.title || null,
      // Player.title is the user-assigned friendly device name (e.g. "Roku Ultra Main")
      // — only useful as a separate field when product was available above and took the
      // client slot instead; entryHTML() drops it if it'd just repeat client.
      device: s.Player?.product ? (s.Player?.title || null) : null,
      state: s.Player?.state === "paused" ? "paused" : "playing",
      plexKey: s.ratingKey || null,
      plexAlbumKey: s.type === "track" ? (s.parentRatingKey || null) : null,
      plexType: s.type || null,
      // Stable per-session identity (see streamKey() in nowplaying.js), unlike plexKey
      // above (the currently-playing item's ratingKey, which changes every track). Prefer
      // Session.id (hash-like, more globally unique) over sessionKey (an integer per-
      // player-slot) when both are present — see parsePlexSessions's caller for the chain.
      plexSessionKey: s.sessionKey != null ? String(s.sessionKey) : null,
      plexSessionId:  s.Session?.id || null,
      // For an episode, the watch.plex.tv Universal Link needs the SHOW's slug/guid (Plex
      // only registers /show/*, not an episode-level page) — grandparent* on an episode
      // session is exactly that. Movies/tracks use their own slug/guid directly.
      plexGuid: s.type === "episode" ? (s.grandparentGuid || null) : (s.guid || null),
      plexSlug: s.type === "episode" ? (s.grandparentSlug || null) : (s.slug || null),
      viewOffset: s.viewOffset || 0,
      duration: s.duration || null,
      episodeOverview: s.summary || null,
      // Kept as their own fields, unlike title above (which stitches artist into "Artist —
      // Track" via formatEpisodeTitle) — the music detail popup's artist-info lookup needs
      // a clean artist name to query. Guarded against "Hidden Title" the same way title
      // itself is above — sanitizePlexSessionsForGuest sets both grandparentTitle and
      // parentTitle to that literal string for guests, so without this a guest's popup
      // would try to look up an artist literally named "Hidden Title".
      artist: (s.grandparentTitle && s.grandparentTitle !== "Hidden Title") ? s.grandparentTitle : null,
      album:  (s.parentTitle && s.parentTitle !== "Hidden Title") ? s.parentTitle : null
    };
  });
  return { count: sessions.length, streams };
}

// ════════════════════════════════════════════════════════════════════
// PUSH STREAM — one persistent connection carries everything live: Plex, Jellyfin and
// AudioBookShelf now playing, and every card's health. The server polls each upstream
// once and fans it out (server/lib/push.js), so no tab polls any of them itself.
// ════════════════════════════════════════════════════════════════════
let _pushStream = null;
let _pushWatchdog = null;
let _pushRetryTimer = null;
let _pushBackoff = 2000;
// The proxy sends `event: ping` every 20s; three missed pings means the connection is
// dead even if the browser hasn't noticed (e.g. a NAT/proxy silently dropped it).
const PUSH_STALE_MS = 65000;

function connectPushStream() {
  _pushStream?.close();
  clearTimeout(_pushRetryTimer);
  const es = new EventSource("/api/stream");
  _pushStream = es;
  let lastEventAt = Date.now();
  const alive = () => { lastEventAt = Date.now(); _pushBackoff = 2000; };

  clearInterval(_pushWatchdog);
  _pushWatchdog = setInterval(() => {
    if (_pushStream === es && Date.now() - lastEventAt > PUSH_STALE_MS) dropPushStream(es);
  }, 15000);

  // Dots follow the proxy's real upstream health (`event: status`), not SSE open: an open
  // stream only proves the proxy is reachable, which is how a dead Jellyfin socket used
  // to look healthy.
  es.addEventListener("status", (ev) => {
    alive();
    try {
      // Every card's health, checked once on the server and shared by all viewers:
      // plex/jellyfin/abs plus seerr, llibro and link-<id> for custom cards. null = not configured.
      const h = JSON.parse(ev.data);
      for (const [id, up] of Object.entries(h)) if (up !== null) setDot(id, up === true);
    } catch {}
  });
  es.addEventListener("ping", alive);
  es.addEventListener("jellyfin", (ev) => {
    alive();
    try {
      const { count, streams } = parseJellyfinSessions(JSON.parse(ev.data));
      setStreams("jellyfin", count, streams);
    } catch {}
  });
  es.addEventListener("abs", (ev) => {
    alive();
    try {
      const sessions = JSON.parse(ev.data)?.sessions ?? [];
      setStreams("abs", sessions.length, parseAbsSessions(sessions));
    } catch {}
  });
  // Apps with an activity feed (js/feature/activity-sources.js): { id, sessions }.
  es.addEventListener("app", (ev) => {
    alive();
    try {
      const { id, sessions } = JSON.parse(ev.data);
      const key = `app-${id}`;
      if (!(key in allStreams)) return; // added after this page loaded: shown on reload
      const streams = parseAppSessions(sessions);
      setStreams(key, streams.length, streams);
    } catch {}
  });
  es.addEventListener("plex", (ev) => {
    alive();
    try {
      const { count, streams } = parsePlexSessions(JSON.parse(ev.data));
      setStreams("plex", count, streams);
    } catch {}
  });
  // Content-free pings (see broadcastSignal in server/lib/push.js) — server already kept its own
  // cache current via webhook; this just tells the browser to re-fetch its own
  // already-scoped view now instead of waiting for the next periodic poll.
  es.addEventListener("requests-changed", () => { if (typeof fetchRequests === "function") fetchRequests(true); });
  es.addEventListener("library-changed", () => {
    if (typeof carouselStale === "object") for (const cat in carouselStale) carouselStale[cat] = true;
    if (typeof loadCarouselCategory === "function" && typeof activeCategory !== "undefined") {
      loadCarouselCategory(activeCategory, true);
    }
  });
  es.addEventListener("error", () => {
    // EventSource retries on its own mid-stream; once it gives up for good (CLOSED, e.g.
    // a 502 while the proxy restarts) it never comes back, so reconnect ourselves.
    if (es.readyState === EventSource.CLOSED) dropPushStream(es);
  });
}

// Treat the push data as gone: clear the dots and the streams (so dead sessions don't sit
// in the marquee) and reconnect with backoff.
function dropPushStream(es) {
  if (_pushStream !== es) return;
  es.close();
  clearInterval(_pushWatchdog);
  for (const id of ["jellyfin", "plex", "abs"]) setDot(id, false);
  for (const id of Object.keys(allStreams)) setStreams(id, null, null);
  _pushRetryTimer = setTimeout(connectPushStream, _pushBackoff);
  _pushBackoff = Math.min(_pushBackoff * 2, 60000);
}

// Reconnect on login/logout so the redaction level (guest vs. real data) updates right
// away instead of waiting for whatever's left of the old connection to notice.
document.addEventListener("mq-auth-changed", connectPushStream);


// ════════════════════════════════════════════════════════════════════
// AUDIOBOOKSHELF
// ════════════════════════════════════════════════════════════════════
// Sessions arrive merged and named by the server's single ABS poll (event: abs).
function parseAbsSessions(sessions) {
  const streams = sessions.map(s => ({
    user:      s.username || s.user?.username || "Someone",
    title:     s.displayTitle || s.libraryItem?.media?.metadata?.title || "Unknown",
    mediaType: "audiobook",
    author:    (() => {
      if (s.displayAuthor) return s.displayAuthor;
      const meta = s.libraryItem?.media?.metadata;
      if (!meta) return null;
      if (meta.authorName) return meta.authorName;
      if (Array.isArray(meta.authors)) {
        return meta.authors.map(a => typeof a === "object" ? (a.name || a.authorName) : a).filter(Boolean).join(", ");
      }
      if (typeof meta.authors === "string") return meta.authors;
      return null;
    })(),
    thumb:     s.libraryItemId ? `/api/abs/cover?itemId=${s.libraryItemId}&width=${isPixelTheme() ? 16 : 80}` : null,
    ip:        s.deviceInfo?.ipAddress || null,
    // Some clients send empty strings for deviceName/manufacturer; clientName is always set.
    client:    s.deviceInfo?.deviceName || s.deviceInfo?.manufacturer ||
               s.deviceInfo?.clientName || null,
    state:     "playing",
    libraryItemId: s.libraryItemId || null,
    // Already read above (lines 235/254) purely for de-dup against /online vs /sessions
    // — also attached here as the marquee's stable per-session identity.
    sessionId: s.id || null,
    viewOffset: s.currentTime ? Math.floor(s.currentTime * 1000) : 0,
    duration: s.duration ? Math.floor(s.duration * 1000) : null,
    description: s.mediaMetadata?.description || s.libraryItem?.media?.metadata?.description || null,
    genres: s.mediaMetadata?.genres || s.libraryItem?.media?.metadata?.genres || null,
  }));
  return streams;
}

// ════════════════════════════════════════════════════════════════════
// REFRESH
// ════════════════════════════════════════════════════════════════════
// Jellyfin/Plex are intentionally NOT called here anymore — connectPushStream() (called
// once below) keeps them current via the SSE connection instead of a poll every cycle.
// Live data and every status dot arrive over the push stream, so this only updates the
// "last refresh" label.
function refresh() {
  const el = document.getElementById("last-refresh");
  if (el) {
    el.textContent = new Date().toLocaleTimeString(navigator.language, { hour: "numeric", minute: "2-digit" });
  }
}
connectPushStream();
