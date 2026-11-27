// ════════════════════════════════════════════════════════════════════
// RECENTLY ADDED CAROUSEL
// ════════════════════════════════════════════════════════════════════
const carouselData = { movies: null, tv: null, music: null, books: null };
let activeCategory = "movies";
const TWO_WEEKS_AGO_SEC = Math.floor(Date.now()/1000) - 14*24*60*60;
const TWO_WEEKS_AGO_MS  = Date.now() - 14*24*60*60*1000;

let plexSections = null;
async function getPlexSections() {
  if (plexSections) return plexSections;
  try {
    const r = await fetchT(`${PLEX_URL}/sections`, {
      headers: { "Accept": "application/json" }
    }, 7000);
    if (!r.ok) throw new Error();
    plexSections = (await r.json()).MediaContainer?.Directory ?? [];
    return plexSections;
  } catch { return null; } // null distinguishes "fetch failed" from "no sections" (see fetchPlexRecent)
}

async function fetchPlexRecent(type, excludeAudiobooks = false) {
  try {
    const sections = await getPlexSections();
    if (sections === null) return null; // total failure — propagate, don't mask as "no sections"
    // "Family Videos"/"Family Pictures" are personal home-media libraries, not part of the
    // curated collection this page is about — excluded from every carousel/section
    // unconditionally, not just movies, same title-based approach as the audiobook exclusion.
    let matching = sections.filter(s => s.type === type && !/family/i.test(s.title));
    if (excludeAudiobooks) matching = matching.filter(s => !/audiobook/i.test(s.title));
    if (!matching.length) return [];
    await getPlexMachineId(); // warms the cache used later when rendering deep-link hrefs
    // Sequential, one section at a time — this Plex server degrades badly under
    // concurrent requests (measured directly), and firing all of a library's sections at
    // once (this one has 4 "movie" sections) was a real, self-inflicted trigger for that,
    // not just a testing artifact. A single slow section only delays sections behind it in
    // this list, not the rest of the page.
    let anySucceeded = false;
    let items = [];
    for (const sec of matching) {
      const data = await fetchT(
        `${PLEX_URL}/recentlyAdded?sectionKey=${sec.key}&start=0&size=50`,
        { headers: { "Accept": "application/json" } }, 7000
      ).then(r => r.ok ? r.json() : null).catch(() => null);
      if (data === null) continue;
      anySucceeded = true;
      const raw = data.MediaContainer?.Metadata ?? [];
      items = items.concat(raw.filter(i => (i.addedAt??0) >= TWO_WEEKS_AGO_SEC));
    }

    // null (not []) signals "the fetch itself failed" as distinct from "fetched fine, just
    // nothing new" — callers use that to keep showing the last good data on a transient
    // Plex hiccup instead of replacing it with a false "No new entries" empty state.
    if (matching.length && !anySucceeded) return null;
    if (type === "show") {
      const seen = new Set(); const series = [];
      for (const ep of items) {
        const key = ep.grandparentRatingKey ?? ep.ratingKey;
        if (seen.has(key)) continue;
        seen.add(key);
        const seriesKey = ep.grandparentKey ?? ep.key;
        series.push({
          ratingKey: key,
          title:     ep.grandparentTitle ?? ep.title,
          thumb:     ep.grandparentThumb ?? ep.parentThumb ?? ep.thumb,
          addedAt:   ep.addedAt,
          key:       seriesKey,
          slug:      ep.grandparentSlug ?? null,
          guid:      ep.grandparentGuid ?? null,
          _mid:      plexMachineId,
          // Guest-sanitized episodes carry _locked from the proxy — must survive this
          // rebuild or a locked TV item silently falls through to the real-link render
          // branch in carouselItemHTML() instead of the placeholder card.
          _locked:   ep._locked || undefined,
        });
      }
      series.sort((a,b) => (b.addedAt??0)-(a.addedAt??0));
      return series;
    }
    const seen = new Set();
    items = items.filter(i => { if (seen.has(i.ratingKey)) return false; seen.add(i.ratingKey); return true; });
    items.sort((a,b) => (b.addedAt??0)-(a.addedAt??0));
    return items;
  } catch { return null; }
}

function plexThumb(item) {
  const path = item.thumb || item.parentThumb || item.grandparentThumb;
  if (!path) return null;
  // Pixel theme deliberately fetches a tiny thumbnail — see isPixelTheme() in
  // js/ui/theme-logo.js and the image-rendering:pixelated rule in CSS that blows it back
  // up blocky. TMDB's "w45" tier (used for recommendations/requests/now-playing) means
  // WIDTH=45, with height following the poster's own ~2:3 aspect (~68) — matched here via
  // width=45&height=68 rather than width=30&height=45 (long edge only 45), which would be
  // a smaller image on both axes and read as noticeably more pixelated than everywhere
  // else on the page.
  const size = isPixelTheme() ? "width=45&height=68" : "width=180&height=270";
  return `/api/plex/thumb?path=${encodeURIComponent(path)}&${size}`;
}

// ── Jellyfin-sourced Movies/TV/Music — only used for a session authenticated via
// Jellyfin (see authProvider() in js/feature/auth.js); a Jellyfin account has no relationship to
// the Plex library, so its carousels source from and link to Jellyfin instead. Mirrors
// fetchPlexRecent's structure/caching/null-on-failure conventions above. ─────────────────
let jellyfinLibraries = null;
async function getJellyfinLibraries() {
  if (jellyfinLibraries) return jellyfinLibraries;
  try {
    const r = await fetchT(`${JELLYFIN_URL}/libraries`, { headers: { "Accept": "application/json" } }, 7000);
    if (!r.ok) throw new Error();
    jellyfinLibraries = (await r.json()).Items ?? [];
    return jellyfinLibraries;
  } catch { return null; }
}

// Internal category vocabulary ("movie"/"show"/"artist", same as fetchPlexRecent's `type`)
// mapped to Jellyfin's own library CollectionType strings.
const JELLYFIN_COLLECTION_TYPE = { movie: "movies", show: "tvshows", artist: "music" };

async function fetchJellyfinRecent(type) {
  try {
    const libraries = await getJellyfinLibraries();
    if (libraries === null) return null;
    const wantType = JELLYFIN_COLLECTION_TYPE[type];
    const matching = libraries.filter(l => l.CollectionType === wantType);
    if (!matching.length) return [];
    let anySucceeded = false;
    let items = [];
    for (const lib of matching) {
      const raw = await fetchT(
        `${JELLYFIN_URL}/recentlyAdded?parentId=${encodeURIComponent(lib.Id)}`,
        { headers: { "Accept": "application/json" } }, 7000
      ).then(r => r.ok ? r.json() : null).catch(() => null);
      if (raw === null) continue;
      anySucceeded = true;
      const list = Array.isArray(raw) ? raw : (raw.Items ?? []);
      items = items.concat(list.filter(i => {
        const t = Date.parse(i.DateCreated || 0);
        return !isNaN(t) && t >= TWO_WEEKS_AGO_MS;
      }));
    }
    if (matching.length && !anySucceeded) return null;
    // Episodes roll up to their series — same idea as fetchPlexRecent's TV dedup above —
    // in case Jellyfin's Latest-items endpoint returns episode-level entries for a TV library.
    const seen = new Set();
    const out = [];
    for (const it of items) {
      const id    = (type === "show" && it.Type === "Episode") ? (it.SeriesId ?? it.Id) : it.Id;
      const title = (type === "show" && it.Type === "Episode") ? (it.SeriesName ?? it.Name) : it.Name;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ id, title: title ?? "", addedAt: Math.floor((Date.parse(it.DateCreated) || 0) / 1000), _src: "jellyfin", _locked: it._locked || undefined });
    }
    out.sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0));
    return out;
  } catch { return null; }
}

function jellyfinCover(item) {
  // Pixel theme requests by maxWidth=45 (matching TMDB's width-based "w45" tier used
  // elsewhere), not maxHeight — constraining HEIGHT to 45 on a ~2:3 portrait poster
  // caps the width around 30, a smaller image on both axes than the other pixelated
  // sources on the page.
  return isPixelTheme()
    ? `/api/jellyfin/image?itemId=${item.id}&maxWidth=45`
    : `/api/jellyfin/image?itemId=${item.id}&maxHeight=270`;
}

async function fetchABSRecent() {
  if (!serviceEnabled("abs")) return [];
  try {
    const lr = await fetchT(`${ABS_URL}/libraries`, { headers: { "Accept": "application/json" } }, 7000);
    if (!lr.ok) throw new Error();
    const libs = (await lr.json()).libraries?.filter(l => l.mediaType === "book") ?? [];
    let anySucceeded = false;
    let items = [];
    for (const lib of libs) {
      const data = await fetchT(
        `${ABS_URL}/library/${lib.id}/items?sort=addedAt&desc=1&limit=100`,
        { headers: { "Accept": "application/json" } }, 7000
      ).then(r => r.ok ? r.json() : null).catch(() => null);
      if (data === null) continue;
      anySucceeded = true;
      items = items.concat(data.results?.filter(i => (i.addedAt??0) >= TWO_WEEKS_AGO_MS) ?? []);
    }
    if (libs.length && !anySucceeded) return null;
    items.sort((a,b) => (b.addedAt??0)-(a.addedAt??0));
    return items;
  } catch { return null; }
}

function absCover(item) {
  return `/api/abs/cover?itemId=${item.id}&width=${isPixelTheme() ? 45 : 180}`;
}

function showSkeletons(count = 10) {
  const track = document.getElementById("carousel-track");
  track.innerHTML = Array(count).fill(`<div class="carousel-skeleton"><div class="carousel-skel-img"></div><div class="carousel-skel-title" style="margin-top:7px;"></div></div>`).join("");
}

// Stable identity for a carousel item across renders — lets renderCarousel() tell "this is
// the same item, still here" from "this is genuinely new/removed" instead of rebuilding
// the whole track from scratch on every refresh.
function carouselItemKey(category, item) {
  if (category === "movies" || category === "tv" || category === "music") {
    if (item._src === "jellyfin") return String(item.id ?? "");
    return String(item.ratingKey || item.key?.split('/').pop() || item.key || "");
  }
  return String(item.id ?? "");
}

function carouselItemHTML(category, item, key) {
  // Guest sessions get this item pre-redacted by the proxy (no real title/thumb/ids in
  // the payload at all — not just hidden in the UI) — render a non-navigating placeholder
  // card instead of trying to build a real Plex/ABS link out of the redacted fields.
  if (item._locked) {
    const isSquare = category === "music" || category === "books";
    return `
    <div class="carousel-item ${category}${isSquare ? " square" : ""} locked" data-key="${key}" title="Sign in to view">
      <div class="carousel-cover-placeholder"><i class="ti ti-lock"></i></div>
      <span class="carousel-new-badge">New</span>
      <div class="carousel-title">Hidden Title</div>
    </div>`;
  }
  let href, coverUrl, title, catClass, appUrl = "";
  if (category === "movies" || category === "tv" || category === "music") {
    if (item._src === "jellyfin") {
      // Jellyfin's official apps don't support a custom deep-link URL scheme (see
      // js/feature/deeplink.js's note on this) — a plain web link is the only option, same
      // pattern already proven in js/feature/nowplaying.js's now-playing detail link.
      href     = webLink(JELLYFIN_WEB, `/web/index.html#!/details?id=${item.id}`);
      coverUrl = jellyfinCover(item);
      title    = item.title ?? "";
      catClass = category;
    } else {
      const mid = plexMachineId;
      const ratingKey = item.ratingKey || item.key?.split('/').pop();
      const detailsKey = ratingKey ? `/library/metadata/${ratingKey}` : item.key;
      href     = plexWebDetailsUrl(mid, detailsKey);
      // "music" here is really "recently added albums" (fetchPlexRecent("artist",...) pulls
      // from the Music library, whose items are albums) — gets a Plexamp Universal Link like
      // search results do. "movies"/"tv" get Plex's own watch.plex.tv Universal Link (see
      // plexWatchAppUrl()) using each item's slug/guid — "tv" is a synthetic series-level
      // object (deduped from episodes in fetchPlexRecent, see the "slug"/"guid" fields added
      // there from the episode's grandparent*). Falls back to the plex://preplay scheme if
      // slug/guid are somehow missing.
      appUrl = category === "music"
        ? (plexampAppUrl("album", item.guid, ratingKey) || "")
        : (plexWatchAppUrl(category === "tv" ? "show" : "movie", item.slug, item.guid, ratingKey, mid)
            || plexAppUrl(ratingKey, mid, category === "tv" ? 2 : 1) || "");
      if (category === "music") {
        const viaApp = openWithLink("music", { plexAlbumId: ratingKey, plexItemId: ratingKey });
        if (viaApp) { href = viaApp; appUrl = ""; }
      }
      coverUrl = plexThumb(item);
      title    = item.title ?? "";
      catClass = category;
    }
  } else {
    href     = openWithLink("audiobook", { absItemId: item.id }) || webLink(ABS_WEB, `/item/${item.id}`);
    const meta = item.media?.metadata ?? {};
    coverUrl = absCover(item);
    title    = meta.title ?? meta.authorName ?? item.id ?? "";
    catClass = "books";
  }
  const isSquare  = category === "music" || category === "books";
  const iconClass = category === "music" ? "ti-music" : category === "books" ? "ti-book" : "ti-device-tv";
  const safe      = escapeHtml(title);
  const imgTag    = coverUrl
    ? `<img class="carousel-cover" src="${coverUrl}" alt="${safe}" loading="lazy" data-img-fallback="fail-item">`
    : "";
  // The "jellyfin" class marker (alongside the generic category class) is what
  // svcIdForLink() in js/feature/deeplink.js checks to route this item's click through the
  // Jellyfin-appropriate path instead of Plex's — see the ordering note there.
  const jellyfinCls = item._src === "jellyfin" ? " jellyfin" : "";
  // Movies/TV resolve a Seerr/TMDB detail (by tmdbId, or by title search — see
  // openMediaDetailBySearch below) since that's where their overview/cast/rating live.
  // Music/audiobooks have no TMDB counterpart at all — their popup is filled straight from
  // this carousel item's own fields (title/artist-or-author/cover) via openMediaDetailLocal,
  // plus (audiobooks only) a /api/abs/item fetch for description+genres, same source
  // nowplaying.js's own stream-detail popup already uses for a now-playing audiobook.
  const isLocalSvc = category === "music" || category === "books";
  const infoBucket  = category === "tv" ? "tv" : category === "music" ? "music" : category === "books" ? "book" : "movie";
  const infoBtn = (category === "movies" || category === "tv" || isLocalSvc) ? mediaInfoButtonHTML({
    bucket: infoBucket,
    searchTitle: title,
    subtitle: category === "music" ? (item.parentTitle || "") : category === "books" ? (item.media?.metadata?.authorName || "") : undefined,
    // "music" cards show the album as the main title (see the comment above on what this
    // category really is) — parentTitle is the artist, same field subtitle reads above.
    artist: category === "music" ? (item.parentTitle || "") : undefined,
    coverUrl: isLocalSvc ? coverUrl : undefined,
    absItemId: category === "books" ? item.id : undefined,
    actionHref: href,
    actionLabel: item._src === "jellyfin" ? "Jellyfin" : category === "books" ? "ABS" : "Plex",
    actionAppUrl: item._src === "jellyfin" ? null : (appUrl || null),
    actionSvcClass: item._src === "jellyfin" ? "np-link-jellyfin" : category === "books" ? "np-link-abs" : "np-link-plex",
  }) : "";
  return `
    <a class="carousel-item ${catClass}${jellyfinCls}${isSquare?" square":""}${!coverUrl?" img-failed":""}"
       ${href ? `href="${escapeHtml(href)}" rel="noopener"` : ""} title="${safe}" data-key="${key}"${appUrl ? ` data-app-url="${appUrl}"` : ""}>
      ${infoBtn}
      ${imgTag}
      <div class="carousel-cover-placeholder"><i class="ti ${iconClass}"></i></div>
      <span class="carousel-new-badge">New</span>
      <div class="carousel-title">${safe}</div>
    </a>`;
}

function renderCarousel(category, items) {
  const track = document.getElementById("carousel-track");
  if (!items?.length) {
    track.innerHTML = `<div class="carousel-empty">No new additions in the last two weeks</div>`;
    track.scrollLeft = 0;
    updateNavArrows(track, document.getElementById("carousel-nav"));
    return;
  }

  // Clear out anything that isn't a real item — skeleton loaders or the "no new
  // additions" message from a previous render. The diff below only tracks
  // .carousel-item elements, so these would otherwise linger alongside freshly-inserted
  // real items instead of being replaced by them.
  for (const child of Array.from(track.children)) {
    if (!child.classList.contains("carousel-item")) child.remove();
  }

  const newKeys = items.map(item => carouselItemKey(category, item));
  const existingEls = Array.from(track.querySelectorAll(":scope > .carousel-item"));

  // Nothing actually changed (same items, same order) — touch nothing, so there's zero
  // flicker and scroll position is preserved. This is the common case on most refreshes.
  if (existingEls.length === newKeys.length && existingEls.every((el, i) => el.dataset.key === newKeys[i])) {
    return;
  }

  const existingByKey = new Map(existingEls.map(el => [el.dataset.key, el]));
  for (let i = 0; i < items.length; i++) {
    const key = newKeys[i];
    const existing = existingByKey.get(key);
    if (existing) {
      // Re-append the SAME element (not a rebuild) — appendChild on an already-attached
      // node moves it rather than cloning, which both reorders it into place and reuses
      // its already-loaded <img> with zero flicker or re-fetch.
      track.appendChild(existing);
      existingByKey.delete(key);
    } else {
      // Genuinely new — this is the only case that actually creates a new element (and
      // the only case that should visibly "flicker" in, per the New badge).
      track.insertAdjacentHTML("beforeend", carouselItemHTML(category, items[i], key));
    }
  }

  // Whatever's left fell out of the new list (aged out of the 2-week window, etc.) — remove it.
  for (const el of existingByKey.values()) el.remove();
  updateNavArrows(track, document.getElementById("carousel-nav"));
}

// Set (not cleared-cache) by the periodic background refresh in app.js so a category's
// last-good data survives even if the refetch fails — see the null-failure handling below.
const carouselStale = { movies: false, tv: false, music: false, books: false };

async function loadCarouselCategory(category, silent = false) {
  if (carouselData[category] !== null && !carouselStale[category]) {
    if (activeCategory === category) renderCarousel(category, carouselData[category]);
    return;
  }
  carouselStale[category] = false;
  // silent=true for the periodic background refresh in app.js — skips the skeleton flash
  // for the tab the user is actively looking at; a deliberate tab switch (silent left
  // false) still shows it, since that's an expected "loading" moment, not a surprise one.
  if (activeCategory === category && !silent) showSkeletons();
  let items = null;
  // Movies/TV switch to Jellyfin-sourced for a Jellyfin-authenticated session. Music is
  // never offered for Jellyfin sessions at all (no Plex relationship to scope it against —
  // see applyLibraryTabAvailability()'s comment) — the tab itself is hidden, but this guard
  // also stops the "1/2/3/4" keyboard shortcut from reaching it directly.
  const jellyfinActive = mediaSource() === "jellyfin";
  try {
    if      (category === "movies") items = jellyfinActive ? await fetchJellyfinRecent("movie") : await fetchPlexRecent("movie");
    else if (category === "tv")     items = jellyfinActive ? await fetchJellyfinRecent("show")  : await fetchPlexRecent("show");
    else if (category === "music")  items = jellyfinActive ? [] : await fetchPlexRecent("artist", true);
    else if (category === "books")  items = await fetchABSRecent();
  } catch { items = null; }
  if (items === null) {
    // The fetch itself failed (Plex/ABS timeout, network hiccup) — keep showing whatever
    // was already loaded instead of replacing it with a false "No new entries" empty
    // state. Only render empty if we genuinely never had anything for this category yet.
    if (carouselData[category] === null && activeCategory === category) renderCarousel(category, []);
    return;
  }
  carouselData[category] = items;
  if (activeCategory === category) renderCarousel(category, items);
}

function switchCarousel(category) {
  activeCategory = category;
  document.querySelectorAll(".carousel-tab").forEach(btn => {
    btn.classList.remove("active-movies","active-tv","active-music","active-books");
    if (btn.dataset.cat === category) btn.classList.add(`active-${category}`);
  });
  loadCarouselCategory(category);
}

// ── Per-library tab visibility ──────────────────────────────────────────────────────
// Plex lets an owner share only specific libraries with a given account. /api/plex/sections
// is called with that account's OWN token when signed in (see resolvePlexToken() in
// the server), so Plex itself already filters the section list down to what they can
// see — this just hides the tab for whichever of Movies/TV/Music isn't in that list.
// Audiobooks is intentionally excluded — it's backed by AudioBookShelf, a separate auth
// system with no relationship to the signed-in Plex account, so its tab's visibility stays
// governed purely by whether ABS has any libraries at all (existing behavior, untouched).
async function applyLibraryTabAvailability() {
  plexSections = null;       // invalidate both caches — the scoped result depends on who's
  jellyfinLibraries = null;  // asking, and which provider is even being asked.
  const source = mediaSource();
  const jellyfinActive = source === "jellyfin";

  let moviesAvailable, tvAvailable, musicAvailable;
  if (!source) {
    moviesAvailable = tvAvailable = musicAvailable = false;
  } else if (jellyfinActive) {
    // A Jellyfin-only login has no Plex relationship at all (no plexToken — see
    // resolvePlexToken() on the server, which would otherwise silently fall back to
    // the ADMIN Plex token for a session like this). Music is never shared via Jellyfin,
    // so it's just not offered here — only Movies/TV, sourced from Jellyfin's own libraries.
    const libraries = await getJellyfinLibraries();
    if (libraries === null) return; // fetch failed — leave tabs as they were rather than guessing
    const collTypes = new Set(libraries.map(l => l.CollectionType));
    moviesAvailable = collTypes.has(JELLYFIN_COLLECTION_TYPE.movie);
    tvAvailable      = collTypes.has(JELLYFIN_COLLECTION_TYPE.show);
    musicAvailable   = false;
  } else {
    const sections = await getPlexSections();
    if (sections === null) return; // fetch failed — leave tabs as they were rather than guessing
    moviesAvailable = sections.some(s => s.type === "movie");
    tvAvailable      = sections.some(s => s.type === "show");
    musicAvailable   = sections.some(s => s.type === "artist");
  }

  document.querySelector('.carousel-tab[data-cat="movies"]')?.toggleAttribute("hidden", !moviesAvailable);
  document.querySelector('.carousel-tab[data-cat="tv"]')?.toggleAttribute("hidden", !tvAvailable);
  document.querySelector('.carousel-tab[data-cat="music"]')?.toggleAttribute("hidden", !musicAvailable);
  document.querySelector('.carousel-tab[data-cat="books"]')?.toggleAttribute("hidden", !serviceEnabled("abs"));
  // If the active tab just got hidden (e.g. a newly-signed-in user has no Movies access),
  // fall back to the first still-visible tab instead of showing an empty active carousel.
  const activeTab = document.querySelector(`.carousel-tab[data-cat="${activeCategory}"]`);
  if (activeTab?.hidden) {
    const firstVisible = document.querySelector(".carousel-tab:not([hidden])")?.dataset.cat;
    if (firstVisible) switchCarousel(firstVisible);
  }
}
applyLibraryTabAvailability();
document.addEventListener("mq-auth-changed", () => {
  applyLibraryTabAvailability();
  // Signing in/out changes what the proxy returns for every category (real data vs.
  // guest-redacted placeholders, or Plex-sourced vs. Jellyfin-sourced) — the existing
  // carouselData cache has to be treated as stale right now, not just whenever the next
  // 5-min background sweep (see app.js) happens to fire.
  for (const cat in carouselStale) carouselStale[cat] = true;
  // Security-relevant, not just a staleness nicety: loadCarouselCategory's "keep old data
  // on fetch failure" branch (a deliberate feature for transient network hiccups) means
  // that if the forced re-fetch below is ever slow or fails, it just returns without
  // touching the DOM — leaving whatever real (possibly Jellyfin-sourced) cards were
  // already rendered sitting on screen indefinitely after a logout, instead of falling
  // back to the guest-locked preview. Null the cache AND blank the visible track
  // synchronously, right now, so nothing privileged can linger even for one failed
  // round-trip — same fail-closed approach already used for the now-playing marquee.
  for (const cat in carouselData) carouselData[cat] = null;
  showSkeletons();
  loadCarouselCategory(activeCategory, true);
});

