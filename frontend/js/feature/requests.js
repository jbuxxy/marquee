// ════════════════════════════════════════════════════════════════════
// REQUESTS — fetch, filter tabs, card rendering (Plex/Jellyfin match resolution)
// ════════════════════════════════════════════════════════════════════

function reqDisplayStatus(req) {
  const ms = req.media?.status;
  if (ms === 5) return { label: "Available", cls: "available" };
  if (ms === 4) return { label: "Partial",   cls: "partial"   };
  if (req.status === 3) return { label: "Declined",  cls: "declined"  };
  if (req.status === 2) return { label: "Queued",    cls: "queued"    };
  return                       { label: "Requested", cls: "requested" };
}

function filterReqTab(btn, filter) {
  document.querySelectorAll("#req-tabs .carousel-tab").forEach(t => t.classList.remove("active"));
  btn.classList.add("active");
  let shown = 0;
  document.querySelectorAll("#requests-container .req-card").forEach(card => {
    const s = card.dataset.status;
    const matches = filter === "all"
      || s === filter
      || (filter === "available" && (s === "available" || s === "partial"));
    if (matches && shown < 10) { card.style.display = ""; shown++; }
    else                        { card.style.display = "none"; }
  });
  const reqTrackWrap = document.getElementById("req-track-wrap");
  reqTrackWrap.scrollTo({ left: 0, behavior: "smooth" });
  updateNavArrows(reqTrackWrap, document.getElementById("req-nav"));
}

function updateReqTabs() {
  const cards = document.querySelectorAll("#requests-container .req-card");
  const counts = { requested: 0, queued: 0, available: 0 };
  cards.forEach(c => {
    const s = c.dataset.status;
    if (s === "requested") counts.requested++;
    else if (s === "queued") counts.queued++;
    else if (s === "available" || s === "partial") counts.available++;
  });
  document.querySelectorAll("#req-tabs .carousel-tab").forEach(btn => {
    const f = btn.dataset.filter;
    if (f === "all") { btn.disabled = false; return; }
    btn.disabled = counts[f] === 0;
  });
}

// Bumped at the start of every fetchRequests() call — lets an in-flight call detect it's
// been superseded by a newer one before it writes anything, so a slow older call can never
// clobber a faster newer call's results. This function chains a request-list fetch ->
// per-item detail lookups -> per-item Plex-match lookups, and nothing else stops two of
// those chains from overlapping if one runs long — without this guard, whichever finished
// LAST would win, regardless of which fetched fresher data.
let _reqFetchGen = 0;

// A movie's best release date for Coming Soon: the official digital or physical date,
// else theatrical + 90 days as an estimate (the industry-standard theatrical->digital
// gap; Coming Soon only shows estimates within its own window, see upcoming-strip.js).
function movieReleaseDates(detail) {
  if (detail.digitalRelease)  return { airDate: detail.digitalRelease,  dateType: "digital",  theatricalDate: null };
  if (detail.physicalRelease) return { airDate: detail.physicalRelease, dateType: "physical", theatricalDate: null };
  const theatrical = detail.releaseDate || detail.release_date;
  if (!theatrical) return { airDate: null, dateType: null, theatricalDate: null };
  const est = new Date(new Date(theatrical).getTime() + 90 * 86400000);
  return { airDate: est.toISOString().slice(0, 10), dateType: "digital-est", theatricalDate: theatrical };
}

async function fetchRequests(silent = false) {
  const myGen = ++_reqFetchGen;
  const container = document.getElementById("requests-container");
  // Background polls (see the setInterval in app.js) pass silent=true — skip the skeleton
  // wipe so the currently-displayed cards stay put during the fetch instead of flashing
  // blank every cycle. The actual DOM clear+rebuild below is also deferred until right
  // before the new cards are ready to insert (past every await in this function), so old
  // content stays visible for the ENTIRE fetch, not just past this first skeleton step.
  if (!silent) {
    container.innerHTML = Array(10).fill(`
      <div class="req-skel-card">
        <div class="req-skel-img"></div>
        <div class="req-skel-line"></div>
      </div>`).join("");
    // Coming Soon (js/feature/upcoming-strip.js) starts display:none in index.html and only
    // ever becomes visible from inside buildUpcomingStrip() below, once this same fetch
    // resolves — without a skeleton of its own it just pops into existence fully populated
    // rather than reading as "loading" like every other section on the page.
    if (typeof showUpcomingSkeletons === "function") showUpcomingSkeletons();
  }
  try {
    const r = await fetchT(
      `${SEERR_URL}/requests?take=150&sort=added&filter=all`,
      {}, 8000
    );
    if (myGen !== _reqFetchGen) return; // superseded by a newer call while awaiting
    if (r.status === 401 || r.status === 403) {
      container.innerHTML = `<div class="req-empty">Seerr auth failed — verify the key in the proxy's env vars.</div>`;
      updateNavArrows(document.getElementById("req-track-wrap"), document.getElementById("req-nav"));
      if (typeof buildUpcomingStrip === "function") buildUpcomingStrip([]); // clears Coming Soon's skeleton too
      return;
    }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    if (myGen !== _reqFetchGen) return;
    const allResults = data.results ?? [];
    if (!allResults.length) {
      container.innerHTML = `<div class="req-empty">No recent requests.</div>`;
      updateNavArrows(document.getElementById("req-track-wrap"), document.getElementById("req-nav"));
      if (typeof buildUpcomingStrip === "function") buildUpcomingStrip([]); // clears Coming Soon's skeleton too
      return;
    }

    // Guests get this whole response pre-redacted by the proxy (real titles/tmdbIds
    // never leave the server) — every item carries the same flag, so one check up front
    // is enough to steer the rest of this function away from trying to fetch per-item
    // detail/Plex-match data with ids that are deliberately meaningless.
    const isLocked = allResults[0]?._locked === true;

    const seenDisplay = new Set();
    const requests = allResults.filter(req => {
      if (req.is4k) return false;
      const tid = req.media?.tmdbId;
      if (tid && seenDisplay.has(tid)) return false;
      if (tid) seenDisplay.add(tid);
      return true;
    });

    const seenCache  = new Set();
    const cacheItems = allResults.filter(req => {
      const tid = req.media?.tmdbId;
      if (tid && seenCache.has(tid)) return false;
      if (tid) seenCache.add(tid);
      return true;
    });

    async function fetchMediaDetail(req) {
      const tmdbId = req.media?.tmdbId;
      // Locked responses carry a redacted (non-numeric) tmdbId — calling out with it
      // would just 404 against the proxy's numeric-id route anyway, so skip the round
      // trip entirely rather than making a doomed request for every locked item.
      if (!tmdbId || isLocked) return {};
      const endpoint = req.type === "tv" ? "tv" : "movie";
      // Namespaced by type — a movie and a TV show can share the same numeric TMDB id.
      const cacheKey = `${endpoint}:${tmdbId}`;
      // "Queued" (actively downloading) skips the cache read — mediaInfo.downloadStatus'
      // size/sizeLeft is the one part of this response that's genuinely live, so the
      // 60-day cache built for everything else here (poster/overview/dates — see
      // TMDB_DETAIL_CACHE_TTL, requests-cache.js) would otherwise freeze the progress
      // bar at whatever % happened to be cached on its first fetch, forever. Still
      // written back to the cache below, so it goes back to being cache-served the
      // moment the item leaves "queued".
      const isQueued = reqDisplayStatus(req)?.cls === "queued";
      if (!isQueued && tmdbDetailCache.has(cacheKey)) return tmdbDetailCache.get(cacheKey).value;
      try {
        const dr = await fetchT(`${SEERR_URL}/${endpoint}/${tmdbId}`);
        if (!dr.ok) return isQueued ? (tmdbDetailCache.get(cacheKey)?.value ?? {}) : {};
        const data = await dr.json();
        tmdbDetailCache.set(cacheKey, { value: data, cachedAt: Date.now() });
        saveTmdbDetailCache();
        return data;
      } catch { return isQueued ? (tmdbDetailCache.get(cacheKey)?.value ?? {}) : {}; }
    }

    const allDetails = await Promise.all(cacheItems.map(req => fetchMediaDetail(req)));
    if (myGen !== _reqFetchGen) return;
    const detailByTmdb = new Map(cacheItems.map((req, i) => [req.media?.tmdbId, allDetails[i]]));

    // Snapshot pre-refresh status per title, so cards that just flipped to "Available"
    // (and only those — never a title seen for the first time) can get a one-shot pulse
    // once the new cards render below.
    const prevStatusByTmdb = new Map(seerrCache.map(e => [e.tmdbId, e.status]));

    seerrCache = [];
    for (let i = 0; i < cacheItems.length; i++) {
      const req    = cacheItems[i];
      const status = reqDisplayStatus(req);
      if (!status) continue;
      const detail = allDetails[i] ?? {};
      const title  = isLocked ? "Hidden Title" : (req.type === "tv"
        ? (detail.name ?? detail.originalName ?? `Request #${req.id}`)
        : (detail.title ?? detail.originalTitle ?? `Request #${req.id}`));
      const posterPath = isLocked ? null : (detail.posterPath ?? detail.poster_path ?? null);
      const thumb      = posterPath ? `https://image.tmdb.org/t/p/${isPixelTheme() ? "w45" : "w185"}${posterPath}` : null;
      const tmdbId     = req.media?.tmdbId;
      let airDate = null, dateType = null, theatricalDate = null;
      if (isLocked) {
        // No real release-date correlation for locked items (that would require
        // looking up dates by the real tmdbId server-side and defeats the point of
        // redacting it) — the Upcoming strip below shows these without a countdown.
      } else if (req.type === "tv") {
        airDate = detail.firstAirDate ?? detail.first_air_date ?? null;
      } else {
        ({ airDate, dateType, theatricalDate } = movieReleaseDates(detail));
      }
      if (isLocked || !title.startsWith("Request #"))
        seerrCache.push({ title, thumb, posterPath, status: status.cls, type: req.type,
          meta: status.label, airDate, dateType, theatricalDate, locked: isLocked,
          tmdbId: tmdbId ?? null,
          href: (!isLocked && tmdbId) ? webLink(SEERR_WEB, `/${req.type}/${tmdbId}`) : null,
          overview:     isLocked ? null : (detail.overview || null),
          backdropPath: isLocked ? null : (detail.backdropPath || null),
          voteAverage:  isLocked ? null : (detail.voteAverage ?? detail.vote_average ?? null),
          runtime:      isLocked ? null : (detail.runtime ?? null),
          genres:       isLocked ? [] : (detail.genres ?? []).map(g => g.name).slice(0, 3),
          downloadStatus: isLocked ? [] : (detail.mediaInfo?.downloadStatus ?? []),
        });
    }

    // Only entries that genuinely transitioned to "available" this refresh — a title
    // that's never been in the cache before (prevStatusByTmdb has no entry for it) is
    // just being shown for the first time, not "flipping," so it shouldn't pulse.
    const newlyAvailable = seerrCache.filter(e =>
      e.tmdbId != null && e.status === "available" &&
      prevStatusByTmdb.get(e.tmdbId) && prevStatusByTmdb.get(e.tmdbId) !== "available"
    );

    // For "available"/"partial" requests, resolve the actual Plex (or Jellyfin, for a
    // Jellyfin-authenticated session — see authProvider() in js/feature/auth.js) library
    // item so the card opens straight to it instead of TMDB's generic info page. There's
    // no proxy route for a direct guid/tmdbId lookup (the server only allowlists
    // specific Plex paths, no /library/all), so this reuses the existing /api/plex/search
    // endpoint + the same fuzzy-title-match technique js/feature/search.js already relies
    // on, disambiguated by year.
    // mid is only needed once fetchPlexMatch actually runs (the background upgrade pass
    // below) — not awaited here, so a slow/uncached getPlexMachineId() can't delay render.
    const jellyfinActive = mediaSource() === "jellyfin";
    let mid = null;
    async function fetchPlexMatch(req) {
      // Cache hit — skip the network round-trip entirely (see plexMatchCache above).
      // Only successful matches get cached (below); "no match"/errors fall through and
      // retry on the next refresh, in case that was Plex not having scanned the item in
      // yet rather than a genuine permanent miss.
      const cacheKey = req.media?.tmdbId != null ? String(req.media.tmdbId) : null;
      if (cacheKey && plexMatchCache.has(cacheKey)) return plexMatchCache.get(cacheKey).result;
      const detail = detailByTmdb.get(req.media?.tmdbId) ?? {};
      const title = req.type === "tv" ? (detail.name ?? detail.originalName) : (detail.title ?? detail.originalTitle);
      if (!title) return null;
      const yearStr = req.type === "tv" ? (detail.firstAirDate || detail.first_air_date) : (detail.releaseDate || detail.release_date);
      const year = yearStr ? parseInt(yearStr.slice(0, 4), 10) : null;
      try {
        const r = await fetchT(`${PLEX_URL}/search?query=${encodeURIComponent(title)}&limit=15`, { headers: { "Accept": "application/json" } });
        if (!r.ok) return null;
        const items = (await r.json()).MediaContainer?.Metadata ?? [];
        const wantType = req.type === "tv" ? "show" : "movie";
        let best = null, bestScore = -Infinity;
        for (const item of items) {
          const isEpisode = item.type === "episode";
          const isSeason  = item.type === "season";
          const resolvedType = (isEpisode || isSeason) ? "show" : item.type;
          if (resolvedType !== wantType) continue;
          const displayTitle = isEpisode ? (item.grandparentTitle || item.title)
            : isSeason ? (item.parentTitle || item.grandparentTitle || item.title)
            : item.title;
          const fuzzy = fuzzyTitleMatch(displayTitle, title);
          if (!fuzzy.match) continue;
          const itemYear = item.year ?? item.parentYear ?? item.grandparentYear ?? null;
          let score = fuzzy.score;
          if (year && itemYear && Math.abs(year - itemYear) <= 1) score += 500;
          if (score > bestScore) { bestScore = score; best = item; }
        }
        if (!best) return null;
        const isEpisodeOrSeason = best.type === "episode" || best.type === "season";
        const ratingKey = isEpisodeOrSeason
          ? (best.grandparentRatingKey || best.ratingKey)
          : (best.ratingKey || best.key?.split("/").pop());
        if (!ratingKey) return null;
        // Same app-first-then-web-fallback link shape as every other Plex link on the
        // page (watch-cards, carousel, search, np-local-link) — built the same way
        // js/ui/carousel/recently-added.js does for its own movie/tv items.
        const href = plexWebDetailsUrl(mid, `/library/metadata/${ratingKey}`);
        const slug = isEpisodeOrSeason ? (best.grandparentSlug ?? null) : (best.slug ?? null);
        const guid = isEpisodeOrSeason ? (best.grandparentGuid ?? null) : (best.guid ?? null);
        const appUrl = plexWatchAppUrl(wantType, slug, guid, ratingKey, mid)
          || plexAppUrl(ratingKey, mid, plexMetadataType(wantType)) || "";
        const result = { href, appUrl };
        if (cacheKey) { plexMatchCache.set(cacheKey, { result, cachedAt: Date.now() }); savePlexMatchCache(); }
        return result;
      } catch { return null; }
    }

    // Jellyfin equivalent of fetchPlexMatch above, for a Jellyfin-authenticated session.
    // /api/jellyfin/search already does its own searchTerm matching server-side (Jellyfin's
    // native search), so this just narrows the result set to the right Type and picks the
    // best title+year match the same way the Plex path does. No app-scheme deep link exists
    // for Jellyfin (see js/feature/deeplink.js's APP_SCHEMES comment) — appUrl is always null.
    // Shares plexMatchCache/savePlexMatchCache with the Plex path: it's keyed by tmdbId only,
    // and clearDeepLinkCaches() (called from mqLogout()) wipes it on every logout, so a
    // Plex-session href can never survive into a later Jellyfin-session lookup or vice versa.
    async function fetchJellyfinMatch(req) {
      const cacheKey = req.media?.tmdbId != null ? String(req.media.tmdbId) : null;
      if (cacheKey && plexMatchCache.has(cacheKey)) return plexMatchCache.get(cacheKey).result;
      const detail = detailByTmdb.get(req.media?.tmdbId) ?? {};
      const title = req.type === "tv" ? (detail.name ?? detail.originalName) : (detail.title ?? detail.originalTitle);
      if (!title) return null;
      const yearStr = req.type === "tv" ? (detail.firstAirDate || detail.first_air_date) : (detail.releaseDate || detail.release_date);
      const year = yearStr ? parseInt(yearStr.slice(0, 4), 10) : null;
      try {
        const r = await fetchT(`${JELLYFIN_URL}/search?q=${encodeURIComponent(title)}`, { headers: { "Accept": "application/json" } });
        if (!r.ok) return null;
        const items = (await r.json()).Items ?? [];
        const wantType = req.type === "tv" ? "Series" : "Movie";
        let best = null, bestScore = -Infinity;
        for (const item of items) {
          if (item.Type !== wantType) continue;
          const fuzzy = fuzzyTitleMatch(item.Name, title);
          if (!fuzzy.match) continue;
          let score = fuzzy.score;
          if (year && item.ProductionYear && Math.abs(year - item.ProductionYear) <= 1) score += 500;
          if (score > bestScore) { bestScore = score; best = item; }
        }
        if (!best) return null;
        const href = webLink(JELLYFIN_WEB, `/web/index.html#!/details?id=${best.Id}`);
        const result = { href, appUrl: null };
        if (cacheKey) { plexMatchCache.set(cacheKey, { result, cachedAt: Date.now() }); savePlexMatchCache(); }
        return result;
      } catch { return null; }
    }
    const fetchServiceMatch = req => jellyfinActive ? fetchJellyfinMatch(req) : fetchPlexMatch(req);
    // Locked (guest) responses skip match resolution entirely — there's no real title to
    // search for, and req.media?.tmdbId is a redacted hash anyway.
    // "partial" (some but not all seasons/episodes present) is included alongside
    // "available" — the title already exists in the library, so it should deep-link there too.
    const availableReqs = isLocked ? [] : requests.filter(req => {
      const cls = reqDisplayStatus(req)?.cls;
      return cls === "available" || cls === "partial";
    });
    // Split up front: cache hits resolve the Plex match synchronously below (no reason
    // to make the render wait on those), cache misses are what actually need a fresh
    // /api/plex/search — those upgrade their card in place once resolved (further down),
    // instead of the whole section sitting on skeleton loaders for the throttled
    // search burst's full duration a single blocking await here would otherwise cause.
    const cachedPlexMatch = req => {
      const cacheKey = req.media?.tmdbId != null ? String(req.media.tmdbId) : null;
      return cacheKey && plexMatchCache.has(cacheKey) ? plexMatchCache.get(cacheKey).result : null;
    };
    const uncachedAvailableReqs = availableReqs.filter(req => !cachedPlexMatch(req));

    // Cleared here — right before the new cards are ready — instead of back at the top of
    // the function, so whatever was already on screen (skeletons, or the previous set of
    // real cards on a silent background poll) stays visible through every await above.
    container.innerHTML = "";
    for (const req of requests) {
      const status = reqDisplayStatus(req);
      if (!status) continue;
      const detail = isLocked ? {} : (detailByTmdb.get(req.media?.tmdbId) ?? {});
      const title  = isLocked ? "Hidden Title" : (req.type === "tv"
        ? (detail.name ?? detail.originalName ?? `Request #${req.id}`)
        : (detail.title ?? detail.originalTitle ?? `Request #${req.id}`));
      const posterPath = isLocked ? null : (detail.posterPath ?? detail.poster_path ?? null);
      const thumb      = posterPath ? `https://image.tmdb.org/t/p/${isPixelTheme() ? "w45" : "w185"}${posterPath}` : null;
      const tmdbId     = req.media?.tmdbId;
      const safeTitle  = escapeHtml(title);
      const typeIcon   = req.type === "tv" ? "ti-device-tv" : "ti-movie";
      const typeCls    = req.type === "tv" ? "tv" : "movie";
      // Append browser locale so TMDB shows the user's region, not the server's. Never
      // built for locked items — tmdbId is a redacted hash there, so a real TMDB/Plex
      // link would be broken or (worse) misleading.
      const tmdbHref   = (!isLocked && tmdbId) ? `https://www.themoviedb.org/${req.type}/${tmdbId}?language=${navigator.language}` : null;
      const plexMatch  = (!isLocked && (status.cls === "available" || status.cls === "partial")) ? cachedPlexMatch(req) : null;
      const finalHref  = plexMatch?.href || tmdbHref;
      // "movies"/"tv" is the same class svcIdForLink() (js/feature/deeplink.js) already reads on
      // carousel items to resolve which app-scheme family a link belongs to — adding it
      // here (only when a real service match was found) is what makes the delegated click
      // handler treat this card as a Plex/Jellyfin link (app-first, browser fallback) instead
      // of a plain anchor navigation. The extra "jellyfin" class is what steers svcIdForLink()
      // to the Jellyfin branch instead of Plex's (see its comment on check ordering).
      const linkTypeCls = plexMatch ? ` ${req.type === "tv" ? "tv" : "movies"}${jellyfinActive ? " jellyfin" : ""}` : "";
      const appUrlAttr   = plexMatch?.appUrl ? ` data-app-url="${escapeHtml(plexMatch.appUrl)}"` : "";
      const finalHrefAttr = finalHref ? escapeHtml(finalHref) : "";
      // data-tmdb-id lets the background upgrade pass below find this exact card again
      // once its (still cache-miss, as of this render) service match resolves.
      const tmdbIdAttr = tmdbId != null ? ` data-tmdb-id="${tmdbId}"` : "";
      // Lets refreshQueuedProgress() below re-fetch just this title's own Seerr detail
      // route (movie vs tv) without needing the original Seerr request object again.
      const mediaTypeAttr = (!isLocked && tmdbId != null) ? ` data-media-type="${req.type === "tv" ? "tv" : "movie"}"` : "";
      const lockedCls  = isLocked ? " locked" : "";
      const cardOpen   = finalHref
        ? `<a class="req-card${linkTypeCls}${lockedCls}" data-status="${status.cls}"${tmdbIdAttr}${mediaTypeAttr} href="${finalHrefAttr}"${appUrlAttr} target="_blank" rel="noopener" title="${plexMatch ? (jellyfinActive ? "Open in Jellyfin" : "Open in Plex") : "View on TMDB"}">`
        : `<div class="req-card${lockedCls}" data-status="${status.cls}"${tmdbIdAttr}${mediaTypeAttr}${isLocked ? ' title="Sign in to view"' : ""}>`;
      const cardClose  = finalHref ? `</a>` : `</div>`;
      // Real download progress, when Seerr/Radarr/Sonarr expose it — only meaningful for
      // an actively-downloading ("Queued") item; degrades to no bar at all (today's
      // badge-only look) if the field is missing or has neither size nor sizeLeft. Only
      // the first in-flight entry is shown (a season with several episodes downloading
      // at once still gets one representative bar, not an aggregate).
      const dl = (!isLocked && status.cls === "queued") ? (detail.mediaInfo?.downloadStatus ?? [])[0] : null;
      const progressPct = (dl && typeof dl.size === "number" && typeof dl.sizeLeft === "number" && dl.size > 0)
        ? Math.round((1 - dl.sizeLeft / dl.size) * 100)
        : null;
      const progressHtml = progressPct != null
        ? `<div class="req-progress" title="${progressPct}%"><div class="req-progress-fill" style="width:${progressPct}%"></div></div>`
        : "";
      // Same shared media-detail popup as every other carousel (js/ui/carousel/media-detail.js) — reuses
      // whichever link this card itself resolved to (Plex if matched, else the TMDB
      // fallback) as the popup's own action button, so they never disagree. No tmdbId
      // (locked/guest cards) means no popup — there'd be nothing real to fetch.
      const infoBtn = (!isLocked && tmdbId != null) ? mediaInfoButtonHTML({
        bucket: req.type === "tv" ? "tv" : "movie",
        tmdbId,
        actionHref: plexMatch ? plexMatch.href : tmdbHref,
        actionLabel: plexMatch ? (jellyfinActive ? "Jellyfin" : "Plex") : "TMDB",
        actionAppUrl: plexMatch?.appUrl || null,
        actionSvcClass: plexMatch ? (jellyfinActive ? "np-link-jellyfin" : "np-link-plex") : null,
      }) : "";
      container.insertAdjacentHTML("beforeend", `
        ${cardOpen}
          <div class="req-poster-wrap">
            ${infoBtn}
            <span class="req-badge ${status.cls}">${status.label}</span>
            ${thumb
              ? `<img class="req-card-cover" src="${escapeHtml(thumb)}" alt="${safeTitle}" loading="lazy"
                   data-img-fallback="hide-show-next">`
              : ""}
            <div class="req-card-placeholder" style="${thumb ? "display:none" : ""}">
              <i class="ti ${isLocked ? "ti-lock" : typeIcon}"></i>
            </div>
            <span class="req-poster-icon ${typeCls}"><i class="ti ${isLocked ? "ti-lock" : typeIcon}"></i></span>
            ${progressHtml}
          </div>
          <div class="req-card-title" data-rune="${escapeHtml(latinToRunic(title))}">${safeTitle}</div>
        ${cardClose}`);
    }

    // One-shot pulse on whatever just flipped to "Available" this refresh — client-side
    // diff only (see prevStatusByTmdb/newlyAvailable above), no SSE payload change: the
    // requests-changed event is deliberately content-free (server/services/seerr.js), so this can't know
    // which card changed until after the new cache/DOM are already built.
    for (const entry of newlyAvailable) {
      const card = container.querySelector(`[data-tmdb-id="${entry.tmdbId}"]`);
      if (!card) continue;
      card.classList.add("req-flip-pulse");
      card.addEventListener("animationend", () => card.classList.remove("req-flip-pulse"), { once: true });
    }

    // seerrCache just changed — re-filter whatever recommendations bucket is currently
    // showing so a title that was just requested (from a rec card, or anywhere else)
    // drops out of "New Recommendations" without waiting for that section's own next poll.
    if (typeof renderRecBucket === "function" && typeof recActiveBucket !== "undefined") {
      renderRecBucket(recActiveBucket);
    }

    // Not awaited (the whole IIFE, including resolving mid) — resolves in the
    // background, upgrading each card in place (swapping its TMDB fallback link for
    // the real Plex/Jellyfin one) as its search comes back, rather than delaying the
    // render above on the throttled burst's full duration. mid (Plex's machine
    // identifier) is only meaningful for the Plex path — skipped for a Jellyfin session.
    (async () => {
      if (!jellyfinActive) mid = await getPlexMachineId();
      if (myGen !== _reqFetchGen) return;
      await runWithConcurrency(uncachedAvailableReqs, 6, async req => {
        const result = await fetchServiceMatch(req);
        if (myGen !== _reqFetchGen || !result) return; // superseded, or genuinely no match
        const tmdbId = req.media?.tmdbId;
        const card = tmdbId != null ? container.querySelector(`[data-tmdb-id="${tmdbId}"]`) : null;
        if (!card || card.tagName !== "A") return; // no card, or it rendered link-less (no tmdbId path)
        card.href = result.href;
        if (result.appUrl) card.dataset.appUrl = result.appUrl;
        card.classList.add(req.type === "tv" ? "tv" : "movies");
        if (jellyfinActive) card.classList.add("jellyfin");
        card.title = jellyfinActive ? "Open in Jellyfin" : "Open in Plex";
        // Keep the info popup's own action button in sync — it was built with the TMDB
        // fallback at initial render (this same resolution hadn't landed yet), so without
        // this it would keep offering "TMDB" even after the card itself upgrades.
        const infoBtn = card.querySelector(".media-info-btn");
        if (infoBtn) {
          infoBtn.dataset.actionHref = result.href;
          infoBtn.dataset.actionLabel = jellyfinActive ? "Jellyfin" : "Plex";
          infoBtn.dataset.actionSvcClass = jellyfinActive ? "np-link-jellyfin" : "np-link-plex";
          if (result.appUrl) infoBtn.dataset.actionAppUrl = result.appUrl;
        }
      });
    })();
    // Movies Radarr is waiting on with no request in the list (server/services/seerr.js,
    // loadProcessingMovies): Coming Soon only. Kept out of seerrCache so they don't show
    // up in Recent Requests or its tab counts. Guests never receive them.
    const radarrUpcoming = [];
    if (!isLocked && Array.isArray(data.processing)) {
      const shown = new Set(seerrCache.filter(e => e.type === "movie").map(e => e.tmdbId));
      for (const m of data.processing) {
        if (!m?.tmdbId || !m.title || shown.has(m.tmdbId)) continue;
        radarrUpcoming.push({
          title: m.title, posterPath: m.posterPath,
          thumb: m.posterPath ? `https://image.tmdb.org/t/p/${isPixelTheme() ? "w45" : "w185"}${m.posterPath}` : null,
          status: "processing", type: "movie", meta: "Processing", locked: false,
          ...movieReleaseDates(m),
          tmdbId: m.tmdbId,
          href: webLink(SEERR_WEB, `/movie/${m.tmdbId}`),
          overview: m.overview || null, backdropPath: m.backdropPath || null,
        });
      }
    }

    updateReqTabs();
    const activeTab = document.querySelector("#req-tabs .carousel-tab.active");
    if (activeTab) filterReqTab(activeTab, activeTab.dataset.filter);
    else updateNavArrows(document.getElementById("req-track-wrap"), document.getElementById("req-nav"));

    // Enrich digital-est entries with confirmed dates from Trakt (byId) + BingeBase
    // (byTitle) BEFORE the Coming Soon strip's one and only render — a fire-and-forget
    // fetch running only after the strip's initial render would mean every
    // fetchRequests() (initial load, the visibilitychange refetch on tab-return, the
    // 5min poll) shows an item with a rough theatrical+90d estimate at its estimated
    // position, then jumps it — often to the front — a beat later once BingeBase's real
    // date comes back. Awaiting it here means the strip only ever renders with final
    // data; it doesn't delay the request cards above, which don't depend on it.
    try {
      // Timed — this sits directly in the strip's only render path, so a hung request
      // shouldn't be able to block it forever; a timeout falls through to the catch
      // below and renders with estimates.
      if (!MQ_CONFIG.digitalReleaseDates) throw new Error("digital release dates are off");
      const dr = await fetchT("/api/digital-dates", {}, 6000);
      if (myGen !== _reqFetchGen) return; // superseded by a newer call while awaiting
      const map = dr.ok ? await dr.json() : null;
      if (map) {
        // Support old flat format (no byId key) as fallback for cached responses
        const byId    = map.byId    !== undefined ? map.byId    : map;
        const byTitle = map.byTitle !== undefined ? map.byTitle : {};

        const candidates = [];
        for (const item of [...seerrCache, ...radarrUpcoming]) {
          if (item.type !== "movie") continue;
          let confirmed = null, viaTitle = false;
          if (item.tmdbId) confirmed = byId[String(item.tmdbId)];
          if (!confirmed && item.title) {
            const key = item.title.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
            confirmed = byTitle[key];
            viaTitle  = !!confirmed;
          }
          if (!confirmed) continue;
          // A digital/physical release can never predate the theatrical one — catches
          // BingeBase title collisions with an already-released, same-titled film.
          if (item.theatricalDate && new Date(confirmed) < new Date(item.theatricalDate)) continue;
          candidates.push({ item, confirmed, viaTitle });
        }

        // BingeBase matches by bare title with no tmdbId, so a generic title (e.g. "The
        // Odyssey") can collide with an unrelated same-titled film. Cross-check
        // title-only matches against TMDB's own release_dates for our exact tmdbId — if
        // TMDB shows no digital/physical release for THIS movie, the title match almost
        // certainly belongs to the other film, so drop it. Trakt (byId) matches skip
        // this check — they're already keyed by tmdbId and can't collide.
        await Promise.all(candidates.filter(c => c.viaTitle).map(async c => {
          try {
            const r = await fetchT(`/api/tmdb/releases?tmdbId=${c.item.tmdbId}&type=movie`, { credentials: "omit" });
            if (!r.ok) return; // validation unavailable — fail open, keep the match
            const data = await r.json();
            const confirmedByTmdb = (data.results || []).some(country =>
              (country.release_dates || []).some(rd => rd.type === 4 || rd.type === 5)
            );
            if (!confirmedByTmdb) c.confirmed = null;
          } catch { /* fail open — keep the match */ }
        }));
        if (myGen !== _reqFetchGen) return; // superseded while validating title matches

        for (const { item, confirmed } of candidates) {
          if (confirmed) { item.airDate = confirmed; item.dateType = "digital"; }
        }
      }
    } catch { /* fail open — strip still renders with estimates below */ }

    // Build upcoming releases strip — the only render, now with final data.
    if (typeof buildUpcomingStrip === "function") buildUpcomingStrip([...seerrCache, ...radarrUpcoming]);
  } catch(err) {
    if (myGen !== _reqFetchGen) return; // a newer call is in flight (or already succeeded) — don't stomp it with a stale error
    const isTimeout = err?.name === "AbortError";
    const hint = isTimeout
      ? "Seerr timed out (8s) — container may be down."
      : "Could not reach Seerr — CORS or network error. Ensure <code>Access-Control-Allow-Origin: *</code> is set on your reverse proxy.";
    container.innerHTML = `<div class="req-empty">${hint}</div>`;
    updateNavArrows(document.getElementById("req-track-wrap"), document.getElementById("req-nav"));
    if (typeof buildUpcomingStrip === "function") buildUpcomingStrip([]); // clears Coming Soon's skeleton too
  }
}

// ── Near-real-time download progress for "Queued" cards ───────────────────────────────
// fetchRequests() itself only runs every 5 minutes in the background (app.js) — far too
// slow for a progress bar someone's actually watching to feel live. This polls much more
// often, but only ever touches cards that are actually "queued" (an active Radarr/Sonarr
// download) and only patches that one card's progress bar in place — no re-render, no
// Plex-match resolution, none of fetchRequests()'s other per-cycle work. Skips the
// network entirely (no setInterval body work beyond one querySelectorAll) whenever
// nothing's currently downloading.
async function refreshQueuedProgress() {
  if (isGuestMode()) return; // locked/guest cards never carry real progress data anyway
  const cards = document.querySelectorAll('#requests-container .req-card[data-status="queued"]');
  if (!cards.length) return;
  await Promise.all([...cards].map(async card => {
    const tmdbId = card.dataset.tmdbId;
    const mediaType = card.dataset.mediaType;
    if (!tmdbId || !mediaType) return;
    try {
      const dr = await fetchT(`${SEERR_URL}/${mediaType}/${tmdbId}`, {}, 8000);
      if (!dr.ok) return;
      const detail = await dr.json();
      const dl = (detail.mediaInfo?.downloadStatus ?? [])[0];
      const pct = (dl && typeof dl.size === "number" && typeof dl.sizeLeft === "number" && dl.size > 0)
        ? Math.round((1 - dl.sizeLeft / dl.size) * 100)
        : null;
      let bar = card.querySelector(".req-progress");
      if (pct == null) { bar?.remove(); return; } // download info no longer present — same "no bar" degrade fetchRequests() itself uses
      if (!bar) {
        bar = document.createElement("div");
        bar.className = "req-progress";
        bar.innerHTML = `<div class="req-progress-fill"></div>`;
        card.querySelector(".req-poster-wrap")?.appendChild(bar);
      }
      bar.title = `${pct}%`;
      const fill = bar.querySelector(".req-progress-fill");
      if (fill) fill.style.width = `${pct}%`;
    } catch { /* transient — leave whatever's on screen, next tick retries */ }
  }));
}
// 8s — fast enough to feel live without hammering Seerr/Radarr/Sonarr; harmless when
// idle since the function itself no-ops (no fetch at all) the instant nothing's queued.
setInterval(refreshQueuedProgress, 8000);

