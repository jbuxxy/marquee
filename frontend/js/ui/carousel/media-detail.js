// ════════════════════════════════════════════════════════════════════
// SHARED MEDIA-DETAIL POPUP (all carousels)
// ════════════════════════════════════════════════════════════════════
// One detail popup reused by every carousel: Recently Added (movies/TV/music/audiobooks),
// Recent Requests, Coming Soon, New Recommendations. Card templates only need to build a
// small info-icon button via mediaInfoButtonHTML() — using data-* attributes rather than
// embedding raw title/URL text inline in an onclick string, since titles can contain
// apostrophes/quotes that would otherwise break the inline JS string literal — wired to
// handleMediaInfoClick(this).
//
// Three resolution paths:
//  - openMediaDetail(bucket, tmdbId, ...) — tmdbId already known (Requests/Coming
//    Soon/Recommendations all already carry one from Seerr).
//  - openMediaDetailBySearch(bucket, title, ...) — Recently Added movies/TV come straight
//    from Plex/Jellyfin, which have no tmdbId at all; this fuzzy-searches Seerr by title
//    first, same technique/matching precedence js/feature/nowplaying.js's own stream-detail
//    popup already uses for the same reason (_renderStreamDetailContent).
//  - openMediaDetailLocal(bucket, meta, ...) — music/audiobooks have no TMDB/Seerr
//    counterpart at all (bucket "music"/"book"); filled straight from the carousel item's
//    own fields instead, see _fillLocalMediaDetail below.
//
// actionSvcClass, when set, marks the action link as a local Plex/Jellyfin link (adds
// .np-local-link plus a .np-link-plex/.np-link-jellyfin class — same convention
// nowplaying.js's own popup already uses for styling AND for deeplink.js's svcIdForLink()
// routing) instead of a plain external link.
// One detail popup reused by every carousel: Recently Added (movies/TV/music/audiobooks),
// Recent Requests, Coming Soon, New Recommendations. Card templates only need to build a
// small info-icon button via mediaInfoButtonHTML() — using data-* attributes rather than
// embedding raw title/URL text inline in an onclick string, since titles can contain
// apostrophes/quotes that would otherwise break the inline JS string literal — wired to
// handleMediaInfoClick(this).
//
// Three resolution paths:
//  - openMediaDetail(bucket, tmdbId, ...) — tmdbId already known (Requests/Coming
//    Soon/Recommendations all already carry one from Seerr).
//  - openMediaDetailBySearch(bucket, title, ...) — Recently Added movies/TV come straight
//    from Plex/Jellyfin, which have no tmdbId at all; this fuzzy-searches Seerr by title
//    first, same technique/matching precedence js/feature/nowplaying.js's own stream-detail
//    popup already uses for the same reason (_renderStreamDetailContent).
//  - openMediaDetailLocal(bucket, meta, ...) — music/audiobooks have no TMDB/Seerr
//    counterpart at all (bucket "music"/"book"); filled straight from the carousel item's
//    own fields instead, see _fillLocalMediaDetail below.
//
// actionSvcClass, when set, marks the action link as a local Plex/Jellyfin link (adds
// .np-local-link plus a .np-link-plex/.np-link-jellyfin class — same convention
// nowplaying.js's own popup already uses for styling AND for deeplink.js's svcIdForLink()
// routing) instead of a plain external link.
function mediaInfoButtonHTML({ bucket, tmdbId, searchTitle, subtitle, artist, mbid, coverUrl, absItemId, description, genres, actionHref, actionLabel, actionAppUrl, actionSvcClass }) {
  const attrs = [
    `data-bucket="${bucket}"`,
    tmdbId != null ? `data-tmdb-id="${tmdbId}"` : "",
    searchTitle ? `data-search-title="${escapeHtml(searchTitle)}"` : "",
    subtitle ? `data-subtitle="${escapeHtml(subtitle)}"` : "",
    // Music only — searchTitle/subtitle hold whatever each carousel wants shown as the
    // popup's title/subtitle (Recently Added shows album-as-title/artist-as-subtitle;
    // New Recommendations shows the reverse), so the artist-info lookup needs its own
    // unambiguous field rather than assuming either one is the artist name.
    artist ? `data-artist="${escapeHtml(artist)}"` : "",
    // New Recommendations only — already has the artist's MusicBrainz id from
    // computeMusicRecommendations' own ListenBrainz lookup, letting /api/music/artist-info
    // skip its own MBID search (a throttled, ~1.1s-minimum MusicBrainz round trip) entirely.
    mbid ? `data-mbid="${escapeHtml(mbid)}"` : "",
    coverUrl ? `data-cover-url="${escapeHtml(coverUrl)}"` : "",
    absItemId != null ? `data-abs-item-id="${escapeHtml(String(absItemId))}"` : "",
    // Books (Llibro recommendations) only — already known from the carousel's own fetch, no
    // ABS/OpenLibrary round trip needed when present. genres is joined with "|": Audible's category names have commas ("Mystery, Thriller & Suspense").
    description ? `data-description="${escapeHtml(description)}"` : "",
    genres?.length ? `data-genres="${escapeHtml(genres.join("|"))}"` : "",
    `data-action-href="${escapeHtml(actionHref)}"`,
    `data-action-label="${escapeHtml(actionLabel)}"`,
    actionAppUrl ? `data-action-app-url="${escapeHtml(actionAppUrl)}"` : "",
    actionSvcClass ? `data-action-svc-class="${actionSvcClass}"` : "",
  ].filter(Boolean).join(" ");
  return `<button class="media-info-btn" type="button" aria-label="More info" ${attrs}
    data-action="handleMediaInfoClick" data-pass-el data-stop><i class="ti ti-info-circle"></i></button>`;
}

function handleMediaInfoClick(btn) {
  const bucket = btn.dataset.bucket;
  const actionHref = btn.dataset.actionHref;
  const actionLabel = btn.dataset.actionLabel;
  const actionAppUrl = btn.dataset.actionAppUrl || null;
  const actionSvcClass = btn.dataset.actionSvcClass || null;
  if (bucket === "music" || bucket === "book") {
    openMediaDetailLocal(bucket, {
      title: btn.dataset.searchTitle || "",
      subtitle: btn.dataset.subtitle || "",
      artist: btn.dataset.artist || "",
      mbid: btn.dataset.mbid || "",
      coverUrl: btn.dataset.coverUrl || "",
      absItemId: btn.dataset.absItemId || null,
      description: btn.dataset.description || "",
      genres: btn.dataset.genres ? btn.dataset.genres.split("|") : [],
    }, actionHref, actionLabel, actionAppUrl, actionSvcClass);
  } else if (btn.dataset.tmdbId) {
    openMediaDetail(bucket, Number(btn.dataset.tmdbId), actionHref, actionLabel, actionAppUrl, actionSvcClass);
  } else {
    openMediaDetailBySearch(bucket, btn.dataset.searchTitle || "", actionHref, actionLabel, actionAppUrl, actionSvcClass);
  }
}

let mediaDetailEscHandler = null;
let mediaDetailGen = 0; // guards against a slow fetch/search filling a popup that's since been replaced

function _buildMediaDetailShell(bucket, actionHref, actionLabel, actionAppUrl, actionSvcClass) {
  const isLocal = !!actionSvcClass;
  // Both values round-trip through data-* attributes (which un-escapes them), so they're
  // escaped again here before going back into HTML.
  const linkAttrs = `href="${escapeHtml(actionHref)}" rel="noopener"${isLocal ? "" : ` target="_blank"`}${actionAppUrl ? ` data-app-url="${escapeHtml(actionAppUrl)}"` : ""}`;
  const linkCls = `np-detail-link${isLocal ? ` np-local-link ${actionSvcClass}` : ""}`;
  const iconClass = bucket === "tv" ? "ti-device-tv" : bucket === "music" ? "ti-music" : bucket === "book" ? "ti-book" : "ti-movie";
  // Music/audiobook covers are square (Plex album art / ABS book cover), not the 2:3
  // portrait ratio movie/TV posters use — same np-detail-poster-square modifier
  // nowplaying.js's own stream-detail popup already applies for the same item kinds.
  const posterSquareCls = (bucket === "music" || bucket === "book") ? " np-detail-poster-square" : "";
  return `
    <div class="np-detail-card" id="media-detail-card" role="dialog" aria-modal="true">
      <div class="np-detail-header">
        <div class="np-detail-backdrop-empty" id="media-detail-backdrop-wrap"></div>
        <button class="np-detail-close" data-action="closeMediaDetail" aria-label="Close">✕</button>
        <div class="np-detail-header-content">
          <div class="np-detail-poster-outer">
            <div class="np-detail-poster np-detail-poster-empty${posterSquareCls}" id="media-detail-poster-wrap">
              <i class="ti ${iconClass}"></i>
            </div>
          </div>
          <div class="np-detail-title-block">
            <div class="np-detail-title" id="media-detail-title-el">Loading…</div>
            <div class="np-detail-attrs" id="media-detail-attrs"></div>
            <div class="np-detail-genres" id="media-detail-genres" style="display:none"></div>
          </div>
        </div>
      </div>
      <div class="np-detail-overview" id="media-detail-overview" style="display:none"></div>
      <div class="np-detail-links" id="media-detail-links">
        <a class="${linkCls}" ${linkAttrs}><i class="ti ${iconClass}"></i> ${actionLabel}</a>
      </div>
    </div>`;
}

function _openMediaDetailShell(bucket, actionHref, actionLabel, actionAppUrl, actionSvcClass) {
  const existing = document.getElementById("media-detail-overlay");
  if (existing) existing.parentNode.removeChild(existing);

  const myGen = ++mediaDetailGen;
  const overlay = document.createElement("div");
  overlay.id = "media-detail-overlay";
  overlay.innerHTML = _buildMediaDetailShell(bucket, actionHref, actionLabel, actionAppUrl, actionSvcClass);
  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add("open"));
  overlay.addEventListener("click", e => { if (e.target === overlay) closeMediaDetail(); });
  mediaDetailEscHandler = e => { if (e.key === "Escape") closeMediaDetail(); };
  document.addEventListener("keydown", mediaDetailEscHandler);
  return myGen;
}

function openMediaDetail(bucket, tmdbId, actionHref, actionLabel, actionAppUrl, actionSvcClass) {
  const myGen = _openMediaDetailShell(bucket, actionHref, actionLabel, actionAppUrl, actionSvcClass);
  _fetchAndFillMediaDetail(bucket, tmdbId, myGen);
}

function openMediaDetailBySearch(bucket, title, actionHref, actionLabel, actionAppUrl, actionSvcClass) {
  const myGen = _openMediaDetailShell(bucket, actionHref, actionLabel, actionAppUrl, actionSvcClass);
  _searchAndFillMediaDetail(bucket, title, myGen);
}

function openMediaDetailLocal(bucket, meta, actionHref, actionLabel, actionAppUrl, actionSvcClass) {
  const myGen = _openMediaDetailShell(bucket, actionHref, actionLabel, actionAppUrl, actionSvcClass);
  _fillLocalMediaDetail(bucket, meta, myGen);
}

function closeMediaDetail() {
  const overlay = document.getElementById("media-detail-overlay");
  if (!overlay) return;
  overlay.classList.remove("open");
  setTimeout(() => { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); }, 300);
  if (mediaDetailEscHandler) {
    document.removeEventListener("keydown", mediaDetailEscHandler);
    mediaDetailEscHandler = null;
  }
}

// Content rating (G/PG/PG-13/R for movies, TV-14/TV-MA/etc for shows) — a separate concept
// from the voteAverage star rating below. Seerr's movie/tv detail passthrough carries
// TMDB's raw `releases`/`contentRatings` blocks for authenticated sessions, and every
// carousel that reaches this popup is either guest-hidden entirely or renders a
// non-navigating locked placeholder with no tmdbId at all — so no proxy change was needed
// to read these. Prefers the US rating; falls back to whatever's first if the region list
// doesn't have one.
function extractCertification(bucket, data) {
  if (bucket === "tv") {
    const results = data.contentRatings?.results ?? [];
    const region = results.find(r => r.iso_3166_1 === "US") ?? results[0];
    return region?.rating || null;
  }
  const results = data.releases?.results ?? [];
  const region = results.find(r => r.iso_3166_1 === "US") ?? results[0];
  const withCert = (region?.release_dates ?? []).find(rd => rd.certification);
  return withCert?.certification || null;
}

async function _fetchAndFillMediaDetail(bucket, tmdbId, myGen) {
  const endpoint = bucket === "tv" ? "tv" : "movie";
  let data;
  try {
    const r = await fetchT(`${SEERR_URL}/${endpoint}/${tmdbId}`, {}, 8000);
    if (!r.ok) return;
    data = await r.json();
  } catch { return; }
  if (myGen !== mediaDetailGen) return; // popup was replaced/closed while this was in flight

  const card = document.getElementById("media-detail-card");
  if (!card) return;

  const title = bucket === "tv" ? (data.name ?? data.originalName) : (data.title ?? data.originalTitle);
  const titleEl = document.getElementById("media-detail-title-el");
  if (titleEl && title) titleEl.textContent = title;

  const backdropPath = data.backdropPath || data.backdrop_path;
  if (backdropPath) {
    const wrap = document.getElementById("media-detail-backdrop-wrap");
    if (wrap) {
      const img = document.createElement("img");
      img.className = "np-detail-backdrop";
      img.src = `https://image.tmdb.org/t/p/${isPixelTheme() ? "w154" : "w780"}${backdropPath}`;
      img.alt = ""; img.loading = "lazy";
      img.onerror = () => img.remove();
      wrap.replaceWith(img);
    }
  }

  const posterPath = data.posterPath || data.poster_path;
  if (posterPath) {
    const wrap = document.getElementById("media-detail-poster-wrap");
    if (wrap) {
      const img = document.createElement("img");
      img.className = "np-detail-poster";
      img.src = `https://image.tmdb.org/t/p/${isPixelTheme() ? "w45" : "w185"}${posterPath}`;
      img.alt = ""; img.loading = "lazy";
      img.onerror = () => img.remove();
      wrap.replaceWith(img);
    }
  }

  const attrsEl = document.getElementById("media-detail-attrs");
  if (attrsEl) {
    const parts = [];
    const cert = extractCertification(bucket, data);
    if (cert) parts.push(`<span class="np-detail-cert-badge">${cert}</span>`);
    const releaseDate = bucket === "tv" ? (data.firstAirDate || data.first_air_date) : (data.releaseDate || data.release_date);
    if (releaseDate) parts.push(`<span>${releaseDate.slice(0, 4)}</span>`);
    if (bucket !== "tv" && data.runtime) parts.push(`<span>${data.runtime} min</span>`);
    const rating = data.voteAverage ?? data.vote_average;
    if (rating) {
      const r = parseFloat(rating).toFixed(1);
      const n = Math.round(parseFloat(r) / 2);
      const stars = "★".repeat(n) + "☆".repeat(5 - n);
      parts.push(`<span class="np-detail-rating" title="${r}/10"><span class="np-detail-stars">${stars}</span> ${r}</span>`);
    }
    attrsEl.innerHTML = parts.join("");
  }

  const genreNames = (data.genres ?? []).map(g => g.name).slice(0, 3);
  if (genreNames.length) {
    const genresEl = document.getElementById("media-detail-genres");
    if (genresEl) { genresEl.textContent = genreNames.join(" · "); genresEl.style.display = ""; }
  }

  if (data.overview) {
    const overviewEl = document.getElementById("media-detail-overview");
    if (overviewEl) { overviewEl.style.display = ""; renderClampedOverview(overviewEl, data.overview); }
  }
}

// Recently Added items come straight from Plex/Jellyfin with no tmdbId — resolves one via
// Seerr's search endpoint first (same technique/matching precedence as nowplaying.js's
// _renderStreamDetailContent), then hands off to the same fetch-and-fill path above.
async function _searchAndFillMediaDetail(bucket, title, myGen) {
  const preferType = bucket === "tv" ? "tv" : "movie";
  let hit;
  try {
    const r = await fetchT(`/api/seerr/search?query=${encodeURIComponent(title)}&page=1`, {}, 8000);
    if (!r.ok) return;
    const data = await r.json();
    if (myGen !== mediaDetailGen) return;
    const results = data?.results ?? [];
    const norm = t => (t || "").toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
    const normTitle = norm(title);
    hit = results.find(r => r.mediaType === preferType && norm(r.title || r.name) === normTitle)
      || results.find(r => r.mediaType === preferType)
      || results[0];
  } catch { return; }
  if (!hit) return;
  if (myGen !== mediaDetailGen) return;
  await _fetchAndFillMediaDetail(bucket, hit.id, myGen);
}

// Music/audiobook popups have no TMDB/Seerr counterpart — filled straight from the
// carousel item's own fields (title/artist-or-author/cover), no round trip needed for
// the title/cover/subtitle themselves. Audiobooks additionally fetch /api/abs/item (or
// OpenLibrary, see _openLibraryDescriptionFallback) for a description + genres; music
// fetches /api/music/artist-info for a bio + genres + Last.fm link — the same non-TMDB
// sources nowplaying.js's own stream-detail popup already uses for a now-playing
// audiobook/artist (Seerr has neither an audiobook nor a music catalog to search).
async function _fillLocalMediaDetail(bucket, meta, myGen) {
  const card = document.getElementById("media-detail-card");
  if (!card) return;

  const titleEl = document.getElementById("media-detail-title-el");
  if (titleEl && meta.title) titleEl.textContent = meta.title;

  if (meta.coverUrl) {
    const wrap = document.getElementById("media-detail-poster-wrap");
    if (wrap) {
      const img = document.createElement("img");
      img.className = "np-detail-poster" + (bucket === "music" || bucket === "book" ? " np-detail-poster-square" : "");
      img.src = meta.coverUrl;
      img.alt = ""; img.loading = "lazy";
      img.onerror = () => img.remove();
      wrap.replaceWith(img);
    }
  }

  const attrsEl = document.getElementById("media-detail-attrs");
  if (attrsEl && meta.subtitle) attrsEl.innerHTML = `<span>${escapeHtml(meta.subtitle)}</span>`;

  if (bucket === "music") {
    const artistName = meta.artist || meta.title;
    if (!artistName) return;
    // mbid, when already known (New Recommendations cards), lets the proxy skip its own
    // throttled MusicBrainz MBID search — the main reason a cold lookup used to take
    // several seconds.
    const mbidQS = meta.mbid ? `&mbid=${encodeURIComponent(meta.mbid)}` : "";
    let info;
    try {
      const r = await fetchT(`/api/music/artist-info?artist=${encodeURIComponent(artistName)}${mbidQS}`, {}, 8000);
      if (!r.ok) return;
      info = await r.json();
    } catch { return; }
    if (myGen !== mediaDetailGen) return; // popup was replaced/closed while this was in flight

    if (info?.genres?.length) {
      const genresEl = document.getElementById("media-detail-genres");
      if (genresEl) { genresEl.textContent = info.genres.slice(0, 3).join(" · "); genresEl.style.display = ""; }
    }
    if (info?.bio) {
      const overviewEl = document.getElementById("media-detail-overview");
      if (overviewEl) { overviewEl.style.display = ""; renderClampedOverview(overviewEl, info.bio); }
    }
    // No Last.fm link — the card's own action link (Plex, for an owned album in Recently
    // Added) is the only link this popup ever shows.
    return;
  }

  if (bucket !== "book") return;

  // Llibro recommendation cards (js/feature/recommendations.js) already carry a description +
  // genres straight from Llibro's feed (Audible's catalog) — no round trip needed,
  // and a much better hit rate than OpenLibrary for this content (celebrity narrations,
  // Audible-exclusive collections OpenLibrary has usually never heard of).
  if (meta.description) {
    if (meta.genres?.length) {
      const genresEl = document.getElementById("media-detail-genres");
      if (genresEl) { genresEl.textContent = meta.genres.slice(0, 3).join(" · "); genresEl.style.display = ""; }
    }
    const overviewEl = document.getElementById("media-detail-overview");
    if (overviewEl) { overviewEl.style.display = ""; renderClampedOverview(overviewEl, meta.description); }
    return;
  }

  // Llibro recommendation cards with no description at all — no ABS item to fetch either
  // (not yet in the library) — go straight to the OpenLibrary fallback below.
  if (!meta.absItemId) {
    _openLibraryDescriptionFallback(meta.title, meta.subtitle, myGen);
    return;
  }

  let item;
  try {
    const r = await fetchT(`/api/abs/item?itemId=${encodeURIComponent(meta.absItemId)}`, {}, 8000);
    if (!r.ok) return;
    item = await r.json();
  } catch { return; }
  if (myGen !== mediaDetailGen) return; // popup was replaced/closed while this was in flight

  const genres = item?.media?.metadata?.genres;
  if (genres?.length) {
    const genresEl = document.getElementById("media-detail-genres");
    if (genresEl) { genresEl.textContent = genres.slice(0, 3).join(" · "); genresEl.style.display = ""; }
  }
  const desc = item?.media?.metadata?.description;
  if (desc) {
    const overviewEl = document.getElementById("media-detail-overview");
    if (overviewEl) { overviewEl.style.display = ""; renderClampedOverview(overviewEl, desc.replace(/<[^>]*>/g, "")); }
  } else {
    // ABS has the item but no description on file — same fallback as a missing item.
    _openLibraryDescriptionFallback(meta.title, meta.subtitle, myGen);
  }
}

// OpenLibrary's public, keyless search API — same title/author matching precedence as
// nowplaying.js's now-playing audiobook popup uses for the identical problem. Only accepts a
// search hit whose title actually matches (and whose author matches too, when known), since
// fuzzy hits can otherwise drift to an unrelated book on a one-word overlap.
function _openLibraryDescriptionFallback(title, author, myGen) {
  const normalize = s => (s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const wantTitle = normalize(title);
  const wantAuthor = normalize(author);
  fetch(`https://openlibrary.org/search.json?q=${encodeURIComponent(title || "")}&limit=5`)
    .then(r => r.ok ? r.json() : null)
    .then(data => {
      const doc = (data?.docs || []).find(d => {
        const docTitle = normalize(d.title);
        if (docTitle !== wantTitle) return false;
        if (!wantAuthor) return true;
        return (d.author_name || []).some(a => normalize(a) === wantAuthor);
      });
      if (doc && doc.key) return fetch(`https://openlibrary.org${doc.key}.json`).then(r => r.ok ? r.json() : null);
      return null;
    })
    .then(work => {
      if (myGen !== mediaDetailGen) return; // popup was replaced/closed while this was in flight
      if (work && work.description) {
        const desc = typeof work.description === "object" ? work.description.value : work.description;
        const cleanDesc = desc.replace(/\[\*\*PDF\*\*\]\(.*\)/g, "").trim();
        const overviewEl = document.getElementById("media-detail-overview");
        if (overviewEl) { overviewEl.style.display = ""; renderClampedOverview(overviewEl, cleanDesc); }
      }
    })
    .catch(() => {});
}

