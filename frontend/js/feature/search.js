// ════════════════════════════════════════════════════════════════════
// SEARCH — SPOTLIGHT MODAL
// ════════════════════════════════════════════════════════════════════
let searchDebounce = null;
let searchResultsData = [];
let focusedResultIdx  = -1;

const searchWrap    = document.getElementById("search-wrap");
const searchInput   = document.getElementById("search-input");
const searchResults = document.getElementById("search-results");

// Recent searches (localStorage, max 5)
const RECENT_KEY = "marquee-recent-searches";
function getRecents() { try { return JSON.parse(localStorage.getItem(RECENT_KEY)) || []; } catch { return []; } }
function saveRecent(q) {
  let r = getRecents().filter(x => x.toLowerCase() !== q.toLowerCase());
  r.unshift(q); r = r.slice(0, 5);
  localStorage.setItem(RECENT_KEY, JSON.stringify(r));
}

// Search is guest-blocked server-side, so this only ever holds a real signed-in user's
// query text — but it isn't cleared on logout otherwise, leaving real search terms
// readable via devtools on a shared browser. Called from mqLogout() (js/feature/auth.js).
function clearRecentSearches() {
  try { localStorage.removeItem(RECENT_KEY); } catch {}
}
function renderRecents() {
  const items = getRecents();
  if (!items.length) return;
  searchResults.innerHTML = `
    <div class="search-result-group">
      <div class="search-result-group-label">Recent</div>
      <div style="padding:4px 10px 8px;display:flex;flex-wrap:wrap;gap:5px">
        ${items.map(r => `<button class="search-recent-chip" data-q="${r.replace(/"/g,'&quot;')}">${escapeHtml(r)}</button>`).join("")}
      </div>
    </div>`;
  searchResults.classList.add("open");
  searchResults.querySelectorAll(".search-recent-chip").forEach(btn => {
    btn.addEventListener("click", () => {
      searchInput.value = btn.dataset.q;
      searchInput.dispatchEvent(new Event("input"));
    });
  });
}

// Recent searches are personal history — only ever show them to a signed-in session,
// same boundary as everything else guest-locked. Guests get a disabled input anyway
// (see applyGuestSearchState below), but the recents dropdown was still popping up on
// click regardless of auth state — surfacing another user's past searches to anyone
// who opens the search bar on a shared browser.
function canShowRecents() { return !(typeof isGuestMode === "function" && isGuestMode()); }

function expandSearch() {
  searchWrap.classList.remove("collapsed");
  requestAnimationFrame(() => { searchInput.focus(); });
  if (canShowRecents()) renderRecents();
}

function collapseSearch() {
  const area = searchWrap.querySelector(".search-input-area");
  if (area) {
    area.classList.add("closing");
    setTimeout(() => area.classList.remove("closing"), 420);
  }
  searchWrap.classList.add("collapsed");
  searchInput.value = "";
  closeSearch();
}

document.getElementById("search-collapse-btn")?.addEventListener("click", collapseSearch);
searchInput.addEventListener("focus", () => { if (!searchInput.value.trim() && canShowRecents()) renderRecents(); });

// Search is fully disabled for guests — the proxy hard-401s the underlying Plex/ABS
// search routes anyway, but disabling the input client-side avoids a dead-end typing
// experience and makes the "why" visible via the placeholder.
function applyGuestSearchState() {
  const guest = typeof isGuestMode === "function" && isGuestMode();
  searchInput.disabled = guest;
  searchInput.placeholder = guest ? "Sign in with Plex to search…" : "Search movies, shows, music, audiobooks…";
}
applyGuestSearchState();
document.addEventListener("mq-auth-changed", applyGuestSearchState);

searchInput.addEventListener("input", () => {
  const q = searchInput.value.trim();
  if (!q) { closeSearch(); if (canShowRecents()) renderRecents(); return; }
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => runSearch(q), 350);
});

// Highest-to-lowest quality order for resolution badges below — plain alphabetical sort
// doesn't work once anything besides "4K"/"1080" is in play (e.g. "720" < "4K" < "1080" as
// strings, which isn't remotely the actual quality order).
const RES_RANK = { "4K": 5, "1080": 4, "720": 3, "576": 2, "480": 1, "SD": 0 };

async function runSearch(q) {
  searchResults.classList.add("open");
  searchResults.innerHTML = `<div class="search-spinner"><i class="ti ti-loader" style="animation:spin 0.8s linear infinite;display:inline-block"></i> Searching…</div>`;
  searchResultsData = [];
  focusedResultIdx  = -1;

  // A Jellyfin-authenticated session searches Jellyfin for Movies/TV instead of Plex —
  // see authProvider() in js/feature/auth.js. Music is skipped entirely for a Jellyfin session
  // (never shared via Jellyfin, and a Jellyfin-only login has no plexToken of its own — see
  // resolvePlexToken() on the server, which would otherwise silently fall back to the
  // ADMIN Plex token). Plex search only runs at all when NOT Jellyfin-authenticated.
  // ABS/Seerr are unaffected either way (unrelated to Plex-vs-Jellyfin identity).
  const jellyfinActive = mediaSource() === "jellyfin";
  const [plexAll, jellyfinAll, absBooks] = await Promise.allSettled([
    jellyfinActive || !serviceEnabled("plex") ? Promise.resolve(null) : searchPlexAll(q),
    jellyfinActive && serviceEnabled("jellyfin") ? searchJellyfinAll(q) : Promise.resolve(null),
    searchABS(q),
  ]);

  const groups = [];
  const plexVal     = plexAll.status === "fulfilled" ? plexAll.value : null;
  const jellyfinVal = jellyfinAll.status === "fulfilled" ? jellyfinAll.value : null;
  // Whichever source actually backs Movies/TV for this session.
  const movieSrc    = jellyfinActive ? jellyfinVal : plexVal;
  const moviePrefix = jellyfinActive ? "jellyfin" : "plex";

  if (movieSrc?.movies.length) groups.push({ label: "Movies",   items: movieSrc.movies, type: `${moviePrefix}-movie` });
  if (movieSrc?.tv.length)     groups.push({ label: "TV Shows", items: movieSrc.tv,     type: `${moviePrefix}-tv`    });
  // Music: only ever from Plex, and only when Plex actually ran (i.e. not a Jellyfin session).
  if (plexVal?.artists.length) groups.push({ label: "Artists",  items: plexVal.artists, type: "plex-artist" });
  if (plexVal?.albums.length)  groups.push({ label: "Albums",   items: plexVal.albums,  type: "plex-album"  });
  if (plexVal?.tracks.length)  groups.push({ label: "Tracks",   items: plexVal.tracks,  type: "plex-track"  });

  if (absBooks.status === "fulfilled" && absBooks.value.length)
    groups.push({ label: "Audiobooks", items: absBooks.value, type: "abs" });

  let seerrHits = searchSeerr(q);
  if (seerrHits.length && movieSrc) {
    const { movies, tv } = movieSrc;
    // Key = normTitle:year — guards against same-name different-year films (e.g. Ghostbusters 1984 vs 2016).
    // Only suppress a Seerr result when both sides have a year and both match.
    const plexKeys = new Set();
    for (const item of [...movies, ...tv]) {
      if (item.meta) plexKeys.add(normStr(item.title) + ':' + item.meta);
    }
    seerrHits = seerrHits.filter(item => {
      const year = item.airDate ? item.airDate.slice(0, 4) : null;
      if (!year) return true; // no release year on Seerr item → can't safely match, keep it
      return !plexKeys.has(normStr(item.title) + ':' + year);
    });
  }
  if (seerrHits.length)
    groups.push({ label: "Requested", items: seerrHits, type: "seerr" });

  if (!groups.length) {
    searchResults.innerHTML = `<div class="search-empty">No results for "<strong>${escapeHtml(q)}</strong>"</div>`;
    return;
  }

  groups.forEach(g => g.items.forEach(item => searchResultsData.push({ ...item, groupType: g.type })));

  searchResults.innerHTML = "";
  let globalIdx = 0;
  for (const group of groups) {
    const groupEl = document.createElement("div");
    groupEl.className = "search-result-group";
    groupEl.innerHTML = `<div class="search-result-group-label">${group.label}</div>`;
    for (const item of group.items) {
      const idx       = globalIdx++;
      const thumb     = item.thumb;
      // Plexamp-specific handling (music svcId, plexamp:// scheme attempt) only applies to
      // Plex's own artist/album/track results — Jellyfin has no such app-scheme equivalent,
      // so a Jellyfin album gets the plain "jellyfin" class/svcId instead (still square-thumbed).
      const isMusicItem = group.type === "plex-artist" || group.type === "plex-album" || group.type === "plex-track";
      const isSquare  = isMusicItem || group.type === "abs" || group.type === "jellyfin-album";
      const badgeCls  = group.type.startsWith("plex") ? "plex" : group.type.startsWith("jellyfin") ? "jellyfin" : group.type === "seerr" ? "seerr" : "abs";
      const badgeLbl  = group.type.startsWith("plex") ? "Plex" : group.type.startsWith("jellyfin") ? "Jellyfin" : group.type === "seerr" ? "Seerr" : "ABS";
      const hl        = highlightMatch(item.title, q);
      const showRes   = (group.type === "plex-movie" || group.type === "plex-tv") && item.resolutions?.size;
      const resBadgeHtml = showRes
        ? [...item.resolutions].sort((a, b) => (RES_RANK[b] ?? 0) - (RES_RANK[a] ?? 0)).map(r =>
            `<span class="sri-badge sri-res${r==='4K'?' res-4k':''}">${r}</span>`
          ).join("")
        : "";
      const badgesHtml = `<div class="sri-badges">${resBadgeHtml}<span class="sri-badge ${badgeCls}">${badgeLbl}</span></div>`;
      const a         = document.createElement("a");
      // "plex"/"abs"/"music" class doubles as the service marker the deep-linking delegation
      // (below, in the APP DEEP-LINKING section) reads via svcIdForLink() — Seerr isn't a
      // media player app so it's deliberately left unmarked (opens as a plain web link).
      a.className     = "search-result-item" + (isMusicItem ? " music" : badgeCls !== "seerr" ? ` ${badgeCls}` : "");
      a.href          = item.href || "#";
      // Deep-link-eligible items (anything but Seerr) skip target="_blank": WebKit pre-opens a
      // real, blank tab for target="_blank" anchors on touch, before any click handler (and
      // its preventDefault) ever runs — our own click handler already explicitly opens a new
      // tab via window.open() on desktop, so the attribute is redundant there and actively
      // harmful on mobile.
      if (badgeCls === "seerr") a.target = "_blank";
      a.rel           = "noopener";
      a.dataset.idx   = idx;
      if (item.appUrl) a.dataset.appUrl = item.appUrl;
      a.addEventListener("click", () => saveRecent(q));
      let thumbHtml = "";
      const squareCls = isSquare ? " square" : "";
      if (thumb) {
        thumbHtml = `<img class="sri-thumb${squareCls}" src="${thumb}" alt="" loading="lazy" data-img-fallback="hide">`;
      } else {
        const iconType = group.type === "abs" ? "book"
          : (group.type === "plex-artist" || group.type === "plex-album" || group.type === "plex-track") ? "music"
          : (group.type === "seerr" && item.type === "movie") ? "movie"
          : "device-tv";
        thumbHtml = `<div class="sri-thumb${squareCls}" style="display:flex;align-items:center;justify-content:center;color:var(--text-ghost);font-size:16px"><i class="ti ti-${iconType}"></i></div>`;
      }

      a.innerHTML     = `
        ${thumbHtml}
        <div class="sri-info">
          <div class="sri-title">${hl}</div>
          ${item.meta ? `<div class="sri-meta">${escapeHtml(item.meta)}</div>` : ""}
        </div>
        ${badgesHtml}`;
      groupEl.appendChild(a);
    }
    searchResults.appendChild(groupEl);
  }
}

// Lowercase + diacritic-fold + strip a leading "the"/"a"/"an" + concatenate (no word
// boundaries kept — used for substring checks and as the dedup-key basis; see
// fuzzyNormWords() in helpers.js for the word-preserving sibling used by fuzzyTitleMatch()).
// The article-strip runs on the still-spaced string, before the final concat, so there's a
// word boundary to detect "the " against; `stripped || v` guards a query that IS the article
// (e.g. searching "the") from collapsing to an empty string, which would otherwise disable
// downstream `if (normQ && ...)` filtering entirely for that query.
function normStr(s) {
  let v = (s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const stripped = v.replace(/^(the|an?)\s+/, '');
  v = stripped || v;
  return v.replace(/[^a-z0-9]/g, '');
}

function searchSeerr(q) {
  if (!seerrCache.length) return [];
  return seerrCache
    .filter(item => item.status !== 'available' && item.status !== 'declined')
    .map(item => ({ item, ...fuzzyTitleMatch(item.title, q) }))
    .filter(r => r.match)
    .sort((a, b) => b.score - a.score)
    .map(r => r.item);
}

function queryVariants(q) {
  const original = q.trim();
  const spaced   = original.replace(/[^a-zA-Z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const concat   = normStr(original);
  // A spaced-but-article-stripped variant ("the dark knight" → "dark knight") — distinct
  // from `concat` above (which is the same strip but fully concatenated into one blob).
  // This keeps word boundaries intact so Plex's own tokenized search can actually use it,
  // independent of the client-side re-filter's own article-aware normStr() matching.
  const spacedNoArticle = spaced.replace(/^(the|an?)\s+/i, '');
  const variants = [original, spaced, spacedNoArticle, concat];
  const isSingleWord = !/[\s\-'.]/.test(original) && concat.length >= 7;
  if (isSingleWord) variants.push(concat.slice(0, 6));
  return [...new Set(variants.filter(Boolean))];
}

async function searchPlexAll(q) {
  try {
    const mid   = await getPlexMachineId();
    const normQ = normStr(q);
    const variants = queryVariants(q);

    const seenMap = new Map(); // key → entry object (tracks resolutions across dupes)
    const movies = [], tv = [], artists = [], albums = [], tracks = [];

    function _normRes(r) {
      if (!r) return null;
      const s = String(r).toLowerCase();
      if (s === '4k' || s === '2160' || s === 'uhd') return '4K';
      if (s === 'sd') return 'SD';
      if (/^\d+$/.test(s)) return s; // Plex's raw resolution strings: "1080", "720", "576", "480", ...
      return null;
    }

    await Promise.all(variants.flatMap(query => [
      fetchT(`${PLEX_URL}/search?query=${encodeURIComponent(query)}&limit=30`, { headers: { "Accept": "application/json" } }),
      fetchT(`${PLEX_URL}/search?query=${encodeURIComponent(query)}&type=10&limit=30`, { headers: { "Accept": "application/json" } })
    ]).map(async (p) => {
      try {
        const r = await p;
        if (!r.ok) return;
        const items = (await r.json()).MediaContainer?.Metadata ?? [];
        for (const item of items) {
          // Audiobooks live in Plex too (as a "AudioBooks" library, showing up as regular
          // music albums/artists), but ABS is the source of truth for those here — skip
          // anything from that library so Plex search results don't duplicate ABS's.
          if (/audiobook/i.test(item.librarySectionTitle || "")) continue;
          // "Family Videos"/"Family Pictures" are personal home-media libraries, not part
          // of the curated collection this page is about — excluded everywhere, same as
          // js/ui/carousel/recently-added.js's fetchPlexRecent().
          if (/family/i.test(item.librarySectionTitle || "")) continue;
          // For sub-items, use the show/parent title for matching and display
          const isEpisode = item.type === "episode";
          const isSeason  = item.type === "season";
          const displayTitle = isEpisode
            ? (item.grandparentTitle || item.title)
            : isSeason
            ? (item.parentTitle || item.grandparentTitle || item.title)
            : item.title;
          const resolvedType = (isEpisode || isSeason) ? "show" : item.type;
          
          // Fuzzy (not strict-substring) re-filter on top of Plex's own search results — a
          // client-side re-filter is still needed since Plex's /search also matches on
          // people/genre/etc., not just title, but a strict `.includes()` here was discarding
          // legitimate fuzzy hits Plex's own engine already found whenever the query had a
          // typo not literally present in the title.
          const fuzzy = normQ ? fuzzyTitleMatch(displayTitle, q) : { match: true, score: 0 };
          if (!fuzzy.match) continue;

          const key = `${resolvedType}:${normStr(displayTitle)}:${item.year ?? item.parentYear ?? item.grandparentTitle ?? ""}`;
          const res = _normRes(item.Media?.[0]?.videoResolution);
          if (seenMap.has(key)) {
            const existing = seenMap.get(key);
            if (res) existing.resolutions.add(res);
            // A later query variant may score the same underlying item better (e.g. it hit an
            // exact-title variant while an earlier variant only fuzzy-matched) — don't leave
            // the entry stuck under-ranked just because a weaker variant found it first.
            if (fuzzy.score > existing.score) existing.score = fuzzy.score;
            continue;
          }
          
          const thumbPath = item.type === "track"
            ? (item.parentThumb || item.grandparentThumb || item.thumb)
            : item.type === "album"
            ? (item.thumb || item.parentThumb || item.grandparentThumb)
            : (item.grandparentThumb || item.parentThumb || item.thumb);

          const thumb = thumbPath
            ? `/api/plex/thumb?path=${encodeURIComponent(thumbPath)}&width=64&height=96`
            : null;

          const ratingKey = item.type === "track"
            ? (item.parentRatingKey || item.ratingKey || item.key?.split('/').pop())
            : (item.ratingKey || item.key?.split('/').pop());
          const detailsKey = ratingKey ? `/library/metadata/${ratingKey}` : null;
          const href = plexWebDetailsUrl(mid, detailsKey);
          // Music gets a Plexamp Universal Link built from the item's OWN guid/ratingKey (not
          // the parent-album substitution used above for the web href) so it opens straight to
          // that specific track/album/artist. Movies/TV get Plex's own watch.plex.tv Universal
          // Link (see plexWatchAppUrl()) using the show's slug/guid for episode/season hits
          // (Plex only registers /movie/* and /show/* — there's no episode/season-level page).
          // If slug/guid aren't present for some reason, fall back to the plex://preplay scheme
          // (tryAppSchemes handles a null appUrl the same as before).
          let appUrl;
          if (item.type === "artist" || item.type === "album" || item.type === "track") {
            appUrl = plexampAppUrl(item.type, item.guid, item.ratingKey);
          } else {
            const watchSlug = isEpisode ? item.grandparentSlug : isSeason ? item.parentSlug : item.slug;
            const watchGuid = isEpisode ? item.grandparentGuid : isSeason ? item.parentGuid : item.guid;
            appUrl = plexWatchAppUrl(resolvedType === "show" ? "show" : "movie", watchSlug, watchGuid, ratingKey, mid)
              || plexAppUrl(ratingKey, mid, plexMetadataType(item.type));
          }

          let meta = item.year ? String(item.year) : undefined;
          if (item.type === "track") {
            const yr = item.parentYear || item.year;
            const yrStr = yr ? ` (${yr})` : "";
            meta = `${item.grandparentTitle || "Unknown Artist"} - ${item.parentTitle || "Unknown Album"}${yrStr}`;
          } else if (item.type === "album") {
            meta = [item.parentTitle, item.year ? `(${item.year})` : null].filter(Boolean).join(" ");
          }

          // An "open music with" app takes albums and tracks (by album) instead of Plexamp.
          const albumId = item.type === "album" ? item.ratingKey : item.type === "track" ? item.parentRatingKey : null;
          const viaApp = albumId ? openWithLink("music", { plexAlbumId: albumId, plexItemId: item.ratingKey }) : null;
          const entry = { title: displayTitle, meta, thumb, href: viaApp || href, appUrl: viaApp ? null : appUrl, resolutions: new Set(res ? [res] : []), score: fuzzy.score };
          seenMap.set(key, entry);
          if (resolvedType === "movie")       movies.push(entry);
          else if (resolvedType === "show")   tv.push(entry);
          else if (resolvedType === "artist") artists.push(entry);
          else if (resolvedType === "album")  albums.push(entry);
          else if (resolvedType === "track")  tracks.push(entry);
        }
      } catch {}
    }));

    // Rank by match quality before truncating — a better match found by a later query
    // variant shouldn't lose its spot to a weaker one that merely resolved first.
    const byScoreDesc = (a, b) => b.score - a.score;
    return {
      movies:  movies.sort(byScoreDesc).slice(0,5),
      tv:      tv.sort(byScoreDesc).slice(0,5),
      artists: artists.sort(byScoreDesc).slice(0,5),
      albums:  albums.sort(byScoreDesc).slice(0,5),
      tracks:  tracks.sort(byScoreDesc).slice(0,5)
    };
  } catch { return { movies: [], tv: [], artists: [], albums: [], tracks: [] }; }
}

// Jellyfin-sourced search — only used for a session authenticated via Jellyfin (see
// authProvider() in js/feature/auth.js). Movies/TV only — Music is never offered for a Jellyfin
// session at all (see the comment in runSearch()), so this doesn't request or return any
// music-type results; still returns the full shape (empty artists/albums/tracks) so
// runSearch() doesn't need a different structure to destructure.
async function searchJellyfinAll(q) {
  try {
    const r = await fetchT(`${JELLYFIN_URL}/search?q=${encodeURIComponent(q)}`, { headers: { "Accept": "application/json" } }, 7000);
    if (!r.ok) throw new Error();
    const jellyfinItems = (await r.json()).Items ?? [];
    const movies = [], tv = [];
    for (const item of jellyfinItems) {
      const entry = {
        title: item.Name ?? "",
        meta:  item.ProductionYear ? String(item.ProductionYear) : undefined,
        thumb: item.ImageTags?.Primary ? `/api/jellyfin/image?itemId=${item.Id}&maxHeight=96&tag=${item.ImageTags.Primary}` : null,
        href:  webLink(JELLYFIN_WEB, `/web/index.html#!/details?id=${item.Id}`),
        appUrl: null, // no custom-scheme deep link for Jellyfin — see js/feature/deeplink.js's note
        resolutions: new Set(),
        score: 0,
      };
      if      (item.Type === "Movie")  movies.push(entry);
      else if (item.Type === "Series") tv.push(entry);
    }
    return { movies: movies.slice(0,5), tv: tv.slice(0,5), artists: [], albums: [], tracks: [] };
  } catch { return { movies: [], tv: [], artists: [], albums: [], tracks: [] }; }
}

async function searchABS(q) {
  if (!serviceEnabled("abs")) return [];
  try {
    const lr = await fetchT(`${ABS_URL}/libraries`, { headers: { "Accept": "application/json" } }, 5000);
    if (!lr.ok) return [];
    const libs = (await lr.json()).libraries?.filter(l => l.mediaType === "book") ?? [];
    const results = [];
    for (const lib of libs.slice(0, 3)) {
      const r = await fetchT(
        `${ABS_URL}/library/${lib.id}/search?q=${encodeURIComponent(q)}&limit=5`,
        { headers: { "Accept": "application/json" } }
      );
      if (!r.ok) continue;
      const data = await r.json();
      for (const match of (data.book ?? [])) {
        const item = match.libraryItem;
        if (!item) continue;
        results.push({
          title: item.media?.metadata?.title ?? item.id,
          meta:  item.media?.metadata?.authorName ?? undefined,
          thumb: `/api/abs/cover?itemId=${item.id}&width=64`,
          href:  openWithLink("audiobook", { absItemId: item.id }) || webLink(ABS_WEB, `/item/${item.id}`),
        });
      }
    }
    return results.slice(0, 5);
  } catch { return []; }
}

// Matches against the raw text and escapes each segment separately — escaping first and
// matching second could put a <mark> inside an entity (e.g. query "lt" inside "&lt;").
function highlightMatch(text, q) {
  if (!q) return escapeHtml(text);
  const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  let out = "", last = 0, m;
  while ((m = re.exec(text))) {
    out += escapeHtml(text.slice(last, m.index)) + `<mark>${escapeHtml(m[0])}</mark>`;
    last = m.index + m[0].length;
  }
  return out + escapeHtml(text.slice(last));
}

function closeSearch() {
  searchResults.classList.remove("open");
  searchResults.innerHTML = "";
  searchResultsData = [];
  focusedResultIdx  = -1;
}

document.addEventListener("click", e => {
  if (!searchWrap?.contains(e.target)) {
    if (isSearchOpen()) collapseSearch(); else closeSearch();
  }
});

// ════════════════════════════════════════════════════════════════════
// KEYBOARD SHORTCUTS
// ════════════════════════════════════════════════════════════════════
const carouselTabKeys = ["1","2","3","4"];
const carouselCats    = ["movies","tv","music","books"];

function isSearchOpen() { return !searchWrap?.classList.contains("collapsed"); }

document.addEventListener("keydown", e => {
  if (e.key === "/" && !isSearchOpen() && document.activeElement.tagName !== "INPUT") {
    e.preventDefault();
    expandSearch();
    showKbdToast("/ to search");
    return;
  }
  if (e.key === "Escape") {
    if (isSearchOpen()) { collapseSearch(); return; }
    return;
  }
  if (isSearchOpen() && searchResultsData.length) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      focusedResultIdx = Math.min(focusedResultIdx + 1, searchResultsData.length - 1);
      updateFocusedResult(); return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      focusedResultIdx = Math.max(focusedResultIdx - 1, -1);
      updateFocusedResult(); return;
    }
    if (e.key === "Enter" && focusedResultIdx >= 0) {
      const item = searchResultsData[focusedResultIdx];
      if (item?.href) {
        saveRecent(searchInput.value.trim());
        const isMusicType = item.groupType === "plex-artist" || item.groupType === "plex-album" || item.groupType === "plex-track";
        const svcId = isMusicType ? "music" : item.groupType?.startsWith("plex") ? "plex" : item.groupType === "abs" ? "abs" : null;
        if (svcId) openLink(svcId, item.href, null, item.appUrl || null); else window.open(item.href, "_blank", "noopener");
      }
      return;
    }
  }
  if (isSearchOpen() || document.activeElement.tagName === "INPUT") return;
  // Arrow-key scrolling for a focused carousel track is handled in js/ui/carousel/scroll.js
  // (a single listener shared by all 4 rows, keyed off document.activeElement), not here.
  if (carouselTabKeys.includes(e.key)) {
    const cat = carouselCats[parseInt(e.key) - 1];
    switchCarousel(cat);
    showKbdToast(`Tab: ${cat}`);
  }
});

function updateFocusedResult() {
  document.querySelectorAll(".search-result-item").forEach((el, i) => {
    el.classList.toggle("focused", i === focusedResultIdx);
  });
}

function showKbdToast(msg) {
  const toast = document.getElementById("kbd-toast");
  toast.textContent = msg; toast.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => toast.classList.remove("show"), 1200);
}
