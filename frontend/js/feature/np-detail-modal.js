// ════════════════════════════════════════════════════════════════════
// NOW PLAYING — stream detail popup: progress ring, meta, open/refresh
// ════════════════════════════════════════════════════════════════════

// ── Stream detail popup ──────────────────────────────────────────────
let npDetailEscHandler = null;
// Bumped whenever the popup closes or switches to different content. The async metadata
// fetches (Seerr/OpenLibrary/ABS/artist info/Tautulli) write into fixed element ids, so
// without this a slow response for the previous title landed in the new popup.
let npDetailGen = 0;

function closeStreamDetail() {
  npDetailGen++;
  const overlay = document.getElementById("np-detail-overlay");
  if (!overlay) return;
  overlay.classList.remove("open");
  setTimeout(() => { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); }, 300);
  if (npDetailEscHandler) {
    document.removeEventListener("keydown", npDetailEscHandler);
    npDetailEscHandler = null;
  }
  activeDetailStream = null;
  if (npDetailTickInterval) {
    clearInterval(npDetailTickInterval);
    npDetailTickInterval = null;
  }
}

function formatDuration(ms) {
  // A brand-new session (e.g. a title change within the same Plex session) genuinely
  // starts at viewOffset 0 — `!ms` treated that the same as "no value at all" and
  // printed "" instead of "0:00", so the playback-time text went blank for the first
  // second of every new title until the local tick ticked it up off zero.
  if (ms == null) return "";
  const totalSecs = Math.floor(ms / 1000);
  const hrs = Math.floor(totalSecs / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  const secs = totalSecs % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

// SVG stroke-dashoffset for a 100.5-circumference progress ring at the given 0-1 fraction
function ringDashOffset(progressPercent) {
  return 100.5 - (progressPercent * 100.5);
}

// Updates the open stream-detail panel's progress ring + playback-time text in place —
// shared by the live now-playing refresh and the 1s detail tick.
function updateProgressRing(entry) {
  const ring = document.querySelector(".np-detail-progress-ring circle[stroke-linecap]");
  const textEl = document.querySelector(".np-detail-playback-time");
  if (!ring || !textEl) return;
  const progressPercent = entry.duration ? (entry.viewOffset / entry.duration) : 0;
  ring.setAttribute("stroke-dashoffset", ringDashOffset(progressPercent));
  // Keeps the ring in sync if playback pauses/resumes while the popup is already open,
  // not just at initial build (_buildDetailShell sets this same stroke color once).
  ring.style.stroke = entry.state === "paused" ? "var(--text-lo)" : streamAccentCSSColor(entry.svcId, entry.mediaType);
  textEl.innerHTML = `${formatDuration(entry.viewOffset)} / ${formatDuration(entry.duration)} (${Math.round(progressPercent * 100)}%)`;
}

// Keeps the poster fallback icon / corner badge in sync with pause state while the detail
// popup is already open — companion to updateProgressRing above and the .np-detail-state-badge
// add/remove just before it in updateNowPlayingBar, all three driven by the same live refresh.
function updateDetailMediaIcons(entry) {
  const isPaused = entry.state === "paused";
  const color = isPaused ? "var(--text-lo)" : streamAccentCSSColor(entry.svcId, entry.mediaType);
  const badge = document.querySelector(".np-detail-media-badge");
  if (badge) badge.innerHTML = scaledMediaIconHTML(entry.mediaType, color, 16, 16, isPaused);
  // Once a real poster <img> has loaded in (replacing the fallback wrap div — see the
  // poster-load handler in _renderStreamDetailContent), it no longer has the wrap's id,
  // so it's found by class instead — kept in sync here the same way the fallback icon
  // below is, darkening/undarkening live as playback pauses/resumes.
  const posterImg = document.querySelector("#np-detail-poster-outer > img.np-detail-poster");
  if (posterImg) posterImg.classList.toggle("is-paused", isPaused);
  // Only the no-thumbnail fallback needs this — once a real <img> has loaded in, this wrapper
  // holds that image instead (see the poster-load handler that replaces it) and this is a no-op.
  const posterWrap = document.getElementById("np-detail-poster-wrap");
  if (posterWrap && !posterWrap.querySelector("img")) {
    const isSquare = entry.mediaType === "music" || entry.mediaType === "audiobook";
    posterWrap.innerHTML = scaledMediaIconHTML(entry.mediaType, color, 72, isSquare ? 72 : 108, isPaused);
  }
}

function startDetailTick() {
  if (npDetailTickInterval) clearInterval(npDetailTickInterval);
  npDetailTickInterval = setInterval(() => {
    if (!activeDetailStream || activeDetailStream.state !== "playing") return;
    if (activeDetailStream.duration && activeDetailStream.viewOffset >= activeDetailStream.duration) return;

    activeDetailStream.viewOffset = Math.min(
      activeDetailStream.duration || Infinity,
      activeDetailStream.viewOffset + 1000
    );

    updateProgressRing(activeDetailStream);
  }, 1000);
}

function _buildDetailShell(entry, meta, user, clientStr) {
  const esc = escapeHtml;
  const isAb = entry.mediaType === "audiobook";
  const displayTitle = entry.mediaType === "show"
    ? (entry.title || "Unknown").split(" — ")[0]
    : (entry.title || "Unknown");

  const isPaused = entry.state === "paused";
  const progressPercent = (entry.viewOffset && entry.duration) ? (entry.viewOffset / entry.duration) : 0;
  const hasProgress = entry.duration && entry.duration > 0;
  const progressHtml = hasProgress ? `
    <div class="np-detail-playback-row" style="display:flex;align-items:center;gap:10px;margin-top:8px;">
      <svg class="np-detail-progress-ring" width="22" height="22" viewBox="0 0 36 36" style="flex-shrink:0;">
        <circle class="np-detail-ring-bg" cx="18" cy="18" r="16" fill="none" stroke-width="3" />
        <circle cx="18" cy="18" r="16" fill="none" style="stroke:${isPaused ? "var(--text-lo)" : streamAccentCSSColor(entry.svcId, entry.mediaType)}" stroke-width="3"
                stroke-dasharray="100.5" stroke-dashoffset="${ringDashOffset(progressPercent)}" stroke-linecap="round" transform="rotate(-90 18 18)" />
      </svg>
      <span class="np-detail-playback-time" style="font-size:0.68rem;font-family:var(--mono);color:var(--text-md);">
        ${formatDuration(entry.viewOffset)} / ${formatDuration(entry.duration)} (${Math.round(progressPercent * 100)}%)
      </span>
    </div>
  ` : "";

  let localLink = null;
  let localLabel = "";
  let localIcon = "";
  let localClass = "";
  let localAppUrl = null; // item-specific app deep-link, when computable (Plex only for now)
  if (entry.svcId === "plex") {
    localLabel = "Plex";
    localIcon = "ti-player-play";
    localClass = "np-link-plex";
    const ratingKey = entry.plexKey;
    const machineId = typeof plexMachineId !== "undefined" ? plexMachineId : null;
    if (ratingKey && machineId && PLEX_WEB) {
      localLink = `${PLEX_WEB}/web/index.html#!/server/${machineId}/details?key=${encodeURIComponent('/library/metadata/' + ratingKey)}`;
      // Music gets Plexamp's Universal Link (opens straight to the track, no app-detection
      // heuristic needed). Movies/shows get Plex's own watch.plex.tv Universal Link (same
      // mechanism as the app's own Share button — see plexWatchAppUrl() in app.js), using
      // plexGuid/plexSlug which already point at the SHOW for an episode (see fetchPlex()).
      // Both fall back to the plex://preplay scheme if the needed fields aren't available.
      const musicViaApp = entry.mediaType === "music" ? openWithLink("music", { plexAlbumId: entry.plexAlbumKey, plexItemId: ratingKey }) : null;
      if (musicViaApp) {
        localLink = musicViaApp;
        localLabel = OPEN_WITH.music.label;
        localAppUrl = null;
      } else if (entry.mediaType === "music" && entry.plexGuid && typeof plexampAppUrl === "function") {
        localAppUrl = plexampAppUrl("track", entry.plexGuid, ratingKey);
      } else if (entry.plexGuid && entry.plexSlug && typeof plexWatchAppUrl === "function") {
        localAppUrl = plexWatchAppUrl(entry.mediaType === "show" ? "show" : "movie", entry.plexSlug, entry.plexGuid, ratingKey, machineId);
      } else if (typeof plexAppUrl === "function") {
        const mdType = typeof plexMetadataType === "function" ? plexMetadataType(entry.plexType) : 1;
        localAppUrl = plexAppUrl(ratingKey, machineId, mdType);
      }
    } else if (PLEX_WEB) {
      localLink = `${PLEX_WEB}/web`;
    }
  } else if (entry.svcId === "jellyfin") {
    localLabel = "Jellyfin";
    localIcon = "ti-device-tv";
    localClass = "np-link-jellyfin";
    if (JELLYFIN_WEB) {
      if (entry.jellyfinKey) {
        const srvIdStr = entry.serverId ? `&serverId=${entry.serverId}` : "";
        localLink = `${JELLYFIN_WEB}/web/index.html#!/details?id=${entry.jellyfinKey}${srvIdStr}`;
      } else {
        localLink = JELLYFIN_WEB;
      }
    }
  } else if (entry.svcId === "abs") {
    localLabel = "ABS";
    localIcon = "ti-book";
    localClass = "np-link-abs";
    const viaApp = entry.libraryItemId ? openWithLink("audiobook", { absItemId: entry.libraryItemId }) : null;
    if (viaApp) {
      localLink = viaApp;
      localLabel = OPEN_WITH.audiobook.label;
    } else if (ABS_WEB) {
      localLink = entry.libraryItemId ? `${ABS_WEB}/item/${entry.libraryItemId}` : ABS_WEB;
    }
  }

  const hasLinks = !!localLink;
  const isMusic = entry.mediaType === "music";
  const isSquare = isMusic || isAb;
  const posterClasses = `np-detail-poster np-detail-poster-empty${isSquare ? " np-detail-poster-square" : ""}`;
  const posterBoxH = isSquare ? 72 : 108;
  const mediaBadgeColor = isPaused ? "var(--text-lo)" : streamAccentCSSColor(entry.svcId, entry.mediaType);

  const hasTabs = entry.mediaType === "show" && entry.episodeOverview;
  const tabsHtml = hasTabs ? `
    <div class="np-detail-overview-tabs" id="np-detail-overview-tabs" style="padding: 10px 16px 4px; display: flex; gap: 8px; border-bottom: none;">
      <button class="np-detail-tab-btn active" id="np-detail-tab-show" data-action="switchDetailTab" data-arg="show">Show</button>
      <button class="np-detail-tab-btn" id="np-detail-tab-episode" data-action="switchDetailTab" data-arg="episode">Episode</button>
    </div>
  ` : "";

  return `
    <div class="np-detail-card" id="np-detail-card" role="dialog" aria-modal="true">
      <div class="np-detail-header" id="np-detail-header">
        <div class="np-detail-backdrop-empty" id="np-detail-backdrop-wrap"></div>
        <button class="np-detail-close" data-action="closeStreamDetail" aria-label="Close">✕</button>
        <div class="np-detail-header-content">
          <div class="np-detail-poster-outer" id="np-detail-poster-outer">
            <div class="${posterClasses}" id="np-detail-poster-wrap">${scaledMediaIconHTML(entry.mediaType, mediaBadgeColor, 72, posterBoxH, isPaused)}</div>
          </div>
          <div class="np-detail-title-block">
            <div class="np-detail-title" id="np-detail-title-el">${esc(displayTitle)}</div>
            ${(entry.author || entry.artist) ? `<div class="np-detail-author" style="font-size:0.72rem;color:var(--text-md);margin-top:2px;font-style:italic;">by ${esc(entry.author || entry.artist)}</div>` : ""}
            <div class="np-detail-attrs" id="np-detail-attrs"></div>
            <div class="np-detail-genres" id="np-detail-genres" style="display:none"></div>
          </div>
        </div>
      </div>
      ${tabsHtml}
      <div class="np-detail-overview" id="np-detail-overview" style="display:none"></div>
      ${hasTabs ? `<div class="np-detail-overview" id="np-detail-overview-episode" style="display:none; padding: 0 16px 12px; font-size: 0.75rem; color: var(--text-md); line-height: 1.55; border-bottom: 0.5px solid var(--border2);"></div>` : ""}
      <div class="np-detail-section">
        <div class="np-detail-section-label">Now Streaming</div>
        <div class="np-detail-stream-row">
          <span class="np-detail-live-dot"></span>
          <span class="np-detail-svc" style="color:${meta.color}">${esc(meta.name)}</span>
          <span class="np-detail-stream-user"><strong>${esc(user)}</strong>${clientStr ? ` &middot; <em class="np-detail-client">${esc(clientStr)}</em>` : ""}</span>
          ${isPaused ? `<span class="np-detail-state-badge">Paused</span>` : ""}
        </div>
        ${progressHtml}
      </div>
      <div class="np-detail-tautulli" id="np-detail-tautulli" style="display:none">
        <div class="np-detail-section-label">Play Stats <span class="np-detail-stats-loading">Loading…</span></div>
        <div class="np-detail-stats-row" id="np-detail-stats-row"></div>
      </div>
      <div class="np-detail-links" id="np-detail-links"${hasLinks ? "" : ` style="display:none"`}>
        ${localLink ? `<a class="np-detail-link np-local-link ${localClass}" href="${localLink}" rel="noopener"${localAppUrl ? ` data-app-url="${localAppUrl}"` : ""}><i class="ti ${localIcon}"></i> ${localLabel}</a>` : ""}
      </div>
    </div>`;
}

function _fillDetailMeta(result, entry) {
  const isAb = entry.mediaType === "audiobook";

  const backdropPath = result.backdropPath || result.backdrop_path;
  const posterPath   = result.posterPath   || result.poster_path;
  const overview     = result.overview;
  const rating       = result.voteAverage  ?? result.vote_average;
  const runtimeMin   = result.runtime;
  const genreNames   = (result.genres ?? []).map(g => g.name).slice(0, 3);
  const tmdbId       = result.id;
  const mediaType    = result.mediaType || (entry.mediaType === "show" ? "tv" : "movie");

  if (backdropPath) {
    const wrap = document.getElementById("np-detail-backdrop-wrap");
    if (wrap) {
      const img = document.createElement("img");
      img.className = "np-detail-backdrop";
      img.src = `https://image.tmdb.org/t/p/${isPixelTheme() ? "w154" : "w780"}${backdropPath}`;
      img.alt = "";
      img.loading = "lazy";
      img.onerror = () => img.remove();
      wrap.replaceWith(img);
    }
  }

  if (posterPath) {
    const wrap = document.getElementById("np-detail-poster-wrap");
    if (wrap) {
      const img = document.createElement("img");
      const isSquare = entry.mediaType === "music" || entry.mediaType === "audiobook";
      img.className = "np-detail-poster" + (isSquare ? " np-detail-poster-square" : "");
      img.src = `https://image.tmdb.org/t/p/${isPixelTheme() ? "w45" : "w185"}${posterPath}`;
      img.alt = "";
      img.loading = "lazy";
      img.onerror = () => img.remove();
      wrap.replaceWith(img);
      addDetailPosterBadge(entry);
    }
  }

  const attrsEl = document.getElementById("np-detail-attrs");
  if (attrsEl) {
    const parts = [];
    if (runtimeMin && !isAb) parts.push(`<span>${runtimeMin} min</span>`);
    if (rating) {
      const r = parseFloat(rating).toFixed(1);
      const n = Math.round(parseFloat(r) / 2);
      const stars = "★".repeat(n) + "☆".repeat(5 - n);
      parts.push(`<span class="np-detail-rating" title="${r}/10"><span class="np-detail-stars">${stars}</span> ${r}</span>`);
    }
    attrsEl.innerHTML = parts.join("");
  }

  if (genreNames.length) {
    const genresEl = document.getElementById("np-detail-genres");
    if (genresEl) { genresEl.textContent = genreNames.join(" · "); genresEl.style.display = ""; }
  }

  if (overview) {
    const overviewEl = document.getElementById("np-detail-overview");
    if (overviewEl) { overviewEl.textContent = overview; overviewEl.style.display = ""; }
  } else if (entry.episodeOverview) {
    switchDetailTab('episode');
  }

  if (tmdbId) {
    const linksEl = document.getElementById("np-detail-links");
    if (linksEl) {
      const tmdbHref = escapeHtml(`https://www.themoviedb.org/${mediaType}/${tmdbId}?language=${navigator.language}`);
      const icon = mediaType === "tv" ? "ti-device-tv" : "ti-movie";
      linksEl.insertAdjacentHTML("beforeend", `<a class="np-detail-link" href="${tmdbHref}" target="_blank" rel="noopener"><i class="ti ${icon}"></i> TMDB</a>`);
      linksEl.style.display = "";
    }
  }
}

// Renders `text` into `el` clamped to a few lines with a "Show more" toggle, instead of
// dumping the whole thing in at once — audiobook synopses in particular can run to several
// paragraphs, pushing the rest of the detail popup (genres, links) far below the fold.
// The clamp (and the toggle itself) is only applied once layout confirms the text actually
// overflows that height — a short synopsis that happens to fit doesn't get a pointless
// "Show more" button.
function renderClampedOverview(el, text) {
  if (!el) return;
  el.innerHTML = "";
  const textEl = document.createElement("div");
  textEl.className = "np-detail-overview-text";
  textEl.textContent = text;
  el.appendChild(textEl);
  requestAnimationFrame(() => {
    textEl.classList.add("np-detail-overview-clamp");
    if (textEl.scrollHeight <= textEl.clientHeight + 1) {
      textEl.classList.remove("np-detail-overview-clamp");
      return;
    }
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "np-detail-overview-toggle";
    toggle.textContent = "Show more";
    toggle.addEventListener("click", () => {
      const expanded = textEl.classList.toggle("np-detail-overview-expanded");
      textEl.classList.toggle("np-detail-overview-clamp", !expanded);
      toggle.textContent = expanded ? "Show less" : "Show more";
    });
    el.appendChild(toggle);
  });
}

function openStreamDetail(entry) {
  const existing = document.getElementById("np-detail-overlay");
  if (existing) existing.parentNode.removeChild(existing);

  npDetailGen++;
  activeDetailStream = entry;
  startDetailTick();

  const meta    = svcMeta[entry.svcId] || { name: entry.svcId, color: "#29abe2" };
  const rawUser = entry.user || "Someone";
  const user    = typeof maskedUser === "function"
    ? maskedUser(rawUser)
    : (npAnonMode ? anonName() : rawUser);
  const clientStr = entry.client || null;

  const overlay = document.createElement("div");
  overlay.id = "np-detail-overlay";
  overlay.innerHTML = _buildDetailShell(entry, meta, user, clientStr);
  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add("open"));
  overlay.addEventListener("click", e => { if (e.target === overlay) closeStreamDetail(); });
  // Opening over an already-open popup used to add a second keydown listener and leak the first
  if (npDetailEscHandler) document.removeEventListener("keydown", npDetailEscHandler);
  npDetailEscHandler = e => { if (e.key === "Escape") closeStreamDetail(); };
  document.addEventListener("keydown", npDetailEscHandler);

  _renderStreamDetailContent(entry);
}

// Rebuilds the open detail popup's content for a NEW entry (e.g. a track/episode change
// within the same session) without closing/reopening the overlay — nearly everything in
// the popup (poster, Seerr/Tautulli/ABS/OpenLibrary-fetched metadata, overview, links) is
// derived from the title, so this rewrites the overlay's inner shell in place and re-runs
// the same async enrichment openStreamDetail() does, rather than patching each field
// independently. The overlay element itself, its "open" state, and its click/Escape
// listeners (bound once, still valid) are left untouched.
function refreshStreamDetailContent(entry) {
  const overlay = document.getElementById("np-detail-overlay");
  if (!overlay) return;

  npDetailGen++;
  activeDetailStream = entry;

  const meta    = svcMeta[entry.svcId] || { name: entry.svcId, color: "#29abe2" };
  const rawUser = entry.user || "Someone";
  const user    = typeof maskedUser === "function"
    ? maskedUser(rawUser)
    : (npAnonMode ? anonName() : rawUser);
  const clientStr = entry.client || null;

  overlay.innerHTML = _buildDetailShell(entry, meta, user, clientStr);
  _renderStreamDetailContent(entry);
}

// Shared by openStreamDetail()/refreshStreamDetailContent() — fills in the poster/episode
// overview and kicks off the async Seerr/Tautulli/ABS/OpenLibrary metadata fetches. Assumes
// the overlay's shell HTML (_buildDetailShell) is already in the DOM.
function _renderStreamDetailContent(entry) {
  const gen = npDetailGen;
  const isMusic = entry.mediaType === "music";
  const isAb = entry.mediaType === "audiobook";

  // Fill in poster from stream thumb immediately
  if (entry.thumb) {
    const wrap = document.getElementById("np-detail-poster-wrap");
    if (wrap) {
      const img = document.createElement("img");
      const isSquare = entry.mediaType === "music" || entry.mediaType === "audiobook";
      img.className = "np-detail-poster" + (isSquare ? " np-detail-poster-square" : "")
        + (entry.state === "paused" ? " is-paused" : "");
      img.src = entry.thumb;
      img.alt = "";
      img.onerror = () => img.remove();
      wrap.replaceWith(img);
      addDetailPosterBadge(entry);
    }
  }

  // Populate episode overview if present
  if (entry.mediaType === "show" && entry.episodeOverview) {
    const epEl = document.getElementById("np-detail-overview-episode");
    if (epEl) {
      epEl.textContent = entry.episodeOverview.replace(/<[^>]*>/g, "");
    }
  }

  // Fetch rich metadata from Seerr search (works for movies, TV; not audiobooks/music)
  if (!isAb && !isMusic && typeof SEERR_URL !== "undefined") {
    // For TV episodes "Series — SxxExx — Episode Title", search by series name only
    const searchTitle = entry.mediaType === "show"
      ? (entry.title || "").split(" — ")[0]
      : (entry.title || "");
    const preferType = entry.mediaType === "show" ? "tv" : "movie";

    fetch(`/api/seerr/search?query=${encodeURIComponent(searchTitle)}&page=1`)
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (gen !== npDetailGen) return;
        const results = data?.results ?? [];
        // Prefer matching media type; fall back to first result
        const norm = t => (t || "").toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
        const normSearch = norm(searchTitle);
        let hit = results.find(r => r.mediaType === preferType && norm(r.title || r.name) === normSearch)
          || results.find(r => r.mediaType === preferType)
          || results[0];
        if (hit) {
          _fillDetailMeta(hit, entry);
        } else {
          switchDetailTab('episode');
        }
      })
      .catch(() => {
        switchDetailTab('episode');
      });
  } else if (isAb) {
    // Audiobook synopsis fetching
    if (entry.description) {
      const overviewEl = document.getElementById("np-detail-overview");
      if (overviewEl) {
        // display must be set before the clamp helper measures overflow next frame — while
        // still display:none, clientHeight/scrollHeight both read 0, which would always
        // look like "fits" and silently skip the Show more toggle.
        overviewEl.style.display = "";
        renderClampedOverview(overviewEl, entry.description.replace(/<[^>]*>/g, "")); // strip HTML tags
      }
    }
    if (entry.genres && entry.genres.length) {
      const genresEl = document.getElementById("np-detail-genres");
      if (genresEl) {
        genresEl.textContent = entry.genres.slice(0, 3).join(" · ");
        genresEl.style.display = "";
      }
    }
    if (!entry.description) {
      const cleanTitle = (entry.title || "").split(" — ")[0];
      const normalize = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      const wantTitle = normalize(cleanTitle);
      const wantAuthor = normalize(entry.author);

      const openLibraryFallback = () => {
        fetch(`https://openlibrary.org/search.json?q=${encodeURIComponent(cleanTitle)}&limit=5`)
          .then(r => r.ok ? r.json() : null)
          .then(data => {
            if (gen !== npDetailGen) return;
            // Search results can drift to unrelated titles (e.g. a fuzzy hit on a
            // one-word overlap) — only accept a doc whose title actually matches,
            // and prefer one whose author also matches when we have one to compare.
            const doc = (data?.docs || []).find(d => {
              const docTitle = normalize(d.title);
              if (docTitle !== wantTitle) return false;
              if (!wantAuthor) return true;
              return (d.author_name || []).some(a => normalize(a) === wantAuthor);
            });
            if (doc && doc.key) {
              return fetch(`https://openlibrary.org${doc.key}.json`)
                .then(r => r.ok ? r.json() : null);
            }
            return null;
          })
          .then(work => {
            if (gen !== npDetailGen) return;
            if (work && work.description) {
              const desc = typeof work.description === "object" ? work.description.value : work.description;
              const cleanDesc = desc.replace(/\[\*\*PDF\*\*\]\(.*\)/g, "").trim();
              const overviewEl = document.getElementById("np-detail-overview");
              if (overviewEl) {
                overviewEl.style.display = "";
                renderClampedOverview(overviewEl, cleanDesc);
              }
            }
          })
          .catch(() => {});
      };

      if (entry.libraryItemId) {
        fetch(`/api/abs/item?itemId=${entry.libraryItemId}`)
          .then(r => r.ok ? r.json() : null)
          .then(item => {
            if (gen !== npDetailGen) return;
            const desc = item?.media?.metadata?.description;
            if (desc) {
              const overviewEl = document.getElementById("np-detail-overview");
              if (overviewEl) {
                overviewEl.style.display = "";
                renderClampedOverview(overviewEl, desc.replace(/<[^>]*>/g, "")); // strip HTML tags
              }
            } else {
              openLibraryFallback();
            }
            const genres = item?.media?.metadata?.genres;
            if (genres && genres.length) {
              const genresEl = document.getElementById("np-detail-genres");
              if (genresEl) {
                genresEl.textContent = genres.slice(0, 3).join(" · ");
                genresEl.style.display = "";
              }
            }
          })
          .catch(() => {
            openLibraryFallback();
          });
      } else {
        openLibraryFallback();
      }
    }
  } else if (isMusic && entry.artist) {
    // Album is already on the stream object (both Plex/Jellyfin report it) — no fetch needed.
    if (entry.album) {
      const attrsEl = document.getElementById("np-detail-attrs");
      if (attrsEl) attrsEl.textContent = entry.album;
    }

    // Artist bio/genres — see /api/music/artist-info on the server (MusicBrainz for
    // genres, reusing the same throttled/cached resolveArtistMbid the music recommendations
    // engine already uses; Last.fm for the bio text, since MusicBrainz itself has none). No
    // link added here — the popup's only link is the Plexamp deeplink already built above.
    fetch(`/api/music/artist-info?artist=${encodeURIComponent(entry.artist)}`)
      .then(r => r.ok ? r.json() : null)
      .then(info => {
        if (gen !== npDetailGen) return;
        if (info?.bio) {
          const overviewEl = document.getElementById("np-detail-overview");
          if (overviewEl) {
            overviewEl.style.display = "";
            renderClampedOverview(overviewEl, info.bio); // same clamp/show-more UX as audiobooks
          }
        }
        if (info?.genres?.length) {
          const genresEl = document.getElementById("np-detail-genres");
          if (genresEl) {
            genresEl.textContent = info.genres.slice(0, 3).join(" · ");
            genresEl.style.display = "";
          }
        }
      })
      .catch(() => {});
  }

  // Tautulli play history (Plex only)
  if (entry.svcId === "plex" && typeof TAUTULLI_URL !== "undefined") {
    const searchTitle = (entry.title || "").split(" — ")[0];
    fetch(`${TAUTULLI_URL}?cmd=get_history&search_type=title&search=${encodeURIComponent(searchTitle)}&length=500`)
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (gen !== npDetailGen) return;
        const records  = data?.response?.data?.data ?? [];
        const total    = data?.response?.data?.recordsFiltered ?? records.length;
        const lastPlay = records[0];
        const lastDate = lastPlay?.date
          ? new Date(lastPlay.date * 1000).toLocaleDateString(navigator.language, { month: "short", day: "numeric", year: "numeric" })
          : null;
        const totalDur = records.reduce((s, r) => s + (r.duration || 0), 0);
        const hours    = Math.floor(totalDur / 3600);
        const section  = document.getElementById("np-detail-tautulli");
        const row      = document.getElementById("np-detail-stats-row");
        if (!section || !row) return;
        document.querySelector(".np-detail-stats-loading")?.remove();
        if (!total) {
          section.style.display = "";
          row.innerHTML = `<span class="np-detail-stat">No Plex history found</span>`;
          return;
        }
        row.innerHTML = [
          `<span class="np-detail-stat"><i class="ti ti-repeat"></i> ${total} play${total !== 1 ? "s" : ""}</span>`,
          hours > 0 ? `<span class="np-detail-stat"><i class="ti ti-clock"></i> ${hours}h watched</span>` : "",
          lastDate ? `<span class="np-detail-stat"><i class="ti ti-calendar"></i> Last: ${lastDate}</span>` : "",
        ].filter(Boolean).join("");
        section.style.display = "";
      })
      .catch(() => {});
  }
}

window.switchDetailTab = function(tab) {
  const showBtn = document.getElementById("np-detail-tab-show");
  const epBtn = document.getElementById("np-detail-tab-episode");
  const showEl = document.getElementById("np-detail-overview");
  const epEl = document.getElementById("np-detail-overview-episode");
  
  if (tab === 'show') {
    showBtn?.classList.add("active");
    epBtn?.classList.remove("active");
    if (showEl && showEl.textContent) showEl.style.display = "";
    if (epEl) epEl.style.display = "none";
  } else {
    showBtn?.classList.remove("active");
    epBtn?.classList.add("active");
    if (showEl) showEl.style.display = "none";
    if (epEl && epEl.textContent) epEl.style.display = "";
  }
};

// Self-initialize to whatever theme the early inline <head> script already applied,
// so svcMeta/SVC_RGB/MUSIC_RGB/AUDIOBOOK_RGB are correct from the very first render —
// don't wait for app.js's theme-switch handler to run first.
applyPlatformPaletteForTheme(document.documentElement.getAttribute("data-theme") || "dark");
