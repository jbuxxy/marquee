// ════════════════════════════════════════════════════════════════════
// NEW RECOMMENDATIONS CAROUSEL — Seerr/TMDB "similar to your watch history"
// suggestions (server/services/recommendationsMovies.js), filtered server-side to titles not already in
// the library. Every card here is something to request, so it always opens
// Seerr — there's no "available" case to branch on any more.
// ════════════════════════════════════════════════════════════════════
let recommendationsData = null; // { movies:[...], tv:[...], basedOnMovie, basedOnTv } | null
// Audiobooks are fetched lazily (only once their pill is actually clicked, see
// switchRecPill()) rather than eagerly like movies/tv — bundling it into the
// eagerly-fetched bootstrap fetch below would badly delay/skeleton-lock a page
// load that never even looks at that pill. Music is lazy for the same reason,
// even though DJ Llama's own recommendations endpoint is fast and server-cached
// (server/services/recommendationsMusic.js) -- no need to fetch it before its pill is seen.
let recMusicData = null;      // { artists:[...], basedOnArtists:[...] } | null -- DJ Llama's own recommendation queue
let recAudiobooksData = null; // { items:[...], basedOnBooks:[...] } | null
let recActiveBucket = "movies";

// Whether this session can auto-approve its own Seerr requests (server-resolved —
// server/services/seerr.js's resolveSeerrCapabilities, ADMIN/AUTO_APPROVE/AUTO_APPROVE_MOVIE|TV) — decides
// whether a request card's button opens the profile/root-folder picker
// (js/feature/seerr-request-picker.js) or the plain confirmation modal. Keyed the same
// way the button's own data-media-type is ("movie"/"tv", not the bucket's "movies"/"tv").
// 4K is a fully separate Seerr permission track (AUTO_APPROVE_4K/_4K_MOVIE/_4K_TV) — a
// session can have regular auto-approve without it, so it's tracked separately here and
// only gates the picker's own "also request 4K" checkbox, not which UI opens at all.
let seerrAutoApprove = { movie: false, tv: false, movie4k: false, tv4k: false };
async function refreshSeerrAutoApprove() {
  if (isGuestMode()) { seerrAutoApprove = { movie: false, tv: false, movie4k: false, tv4k: false }; return; }
  try {
    const r = await fetchT(`${SEERR_URL}/my-permissions`, {}, 8000);
    if (!r.ok) return; // leave whatever was last known rather than assume false
    const data = await r.json();
    seerrAutoApprove = {
      movie: !!data.autoApproveMovie, tv: !!data.autoApproveTv,
      movie4k: !!data.autoApprove4kMovie, tv4k: !!data.autoApprove4kTv,
    };
  } catch { /* transient — keep the last known value */ }
}
function canAutoApprove(mediaType) {
  return mediaType === "tv" ? seerrAutoApprove.tv : seerrAutoApprove.movie;
}
function canAutoApprove4k(mediaType) {
  return mediaType === "tv" ? seerrAutoApprove.tv4k : seerrAutoApprove.movie4k;
}

function recBucketItems(bucket) {
  if (bucket === "music") return recMusicData?.artists ?? [];
  if (bucket === "audiobooks") return recAudiobooksData?.items ?? [];
  return recommendationsData?.[bucket] ?? [];
}

function recItemHTML(bucket, item) {
  if (bucket === "music") return recMusicItemHTML(item);
  if (bucket === "audiobooks") return recAudiobookItemHTML(item);

  const safe = escapeHtml(item.title || "");
  // Pixel theme deliberately fetches a tiny poster — see isPixelTheme() in js/ui/theme-logo.js
  // and the image-rendering:pixelated rule in CSS that blows it back up blocky.
  const coverUrl = item.posterPath ? `https://image.tmdb.org/t/p/${isPixelTheme() ? "w45" : "w300"}${item.posterPath}` : null;
  const imgTag = coverUrl
    ? `<img class="carousel-cover" src="${coverUrl}" alt="${safe}" loading="lazy" data-img-fallback="fail-item">`
    : "";
  const iconClass = bucket === "tv" ? "ti-device-tv" : "ti-movie";

  // Deliberately no movies/tv/jellyfin class, so svcIdForLink() in deeplink.js returns
  // null and leaves this alone (opens as a plain external link to Seerr, same precedent
  // as the .sri-badge.seerr search result — Seerr has no app-scheme handling here).
  const reqHref = webLink(SEERR_WEB, `/${bucket === "tv" ? "tv" : "movie"}/${item.tmdbId}`);
  // Info icon opens the shared media-detail popup (js/ui/carousel/media-detail.js) instead of
  // navigating — preventDefault/stopPropagation (inside mediaInfoButtonHTML's onclick) are
  // required since the whole card below is itself an <a>. reqHref is passed straight
  // through as the popup's own action link so it can't drift from this card's link.
  const infoBtn = mediaInfoButtonHTML({
    bucket: bucket === "tv" ? "tv" : "movie",
    tmdbId: item.tmdbId,
    actionHref: reqHref,
    actionLabel: "Seerr",
  });
  const requestBtn = recRequestButtonHTML(bucket, item.tmdbId, safe);
  return `
    <a class="carousel-item rec-request-item${!coverUrl ? " img-failed" : ""}"
       ${reqHref ? `href="${reqHref}" target="_blank" rel="noopener"` : ""} title="${safe}" data-key="${item.tmdbId}">
      ${infoBtn}
      ${requestBtn}
      ${imgTag}
      <div class="carousel-cover-placeholder"><i class="ti ${iconClass}"></i></div>
      <div class="carousel-title">${safe}</div>
    </a>`;
}

// One-click Seerr request, straight from the card — top-left partner to the info button
// (top-right). Posts through the proxy (/api/seerr/request) rather than just opening
// Seerr's site. Icon matches Radarr/Sonarr/Overseerr's own "acquire this" convention
// rather than a bare plus (which read too much like "favorite/add").
function recRequestButtonHTML(bucket, tmdbId, safeTitle) {
  const mediaType = bucket === "tv" ? "tv" : "movie";
  return `<button class="rec-request-btn" type="button" aria-label="Request" title="Request"
    data-tmdb-id="${tmdbId}" data-media-type="${mediaType}" data-title="${safeTitle}" data-state="idle"
    data-action="handleRecRequestClick" data-pass-el data-stop><i class="ti ti-download"></i></button>`;
}

// Pure network call, no UI side effects — shared by the plain confirm modal below and
// the auto-approve picker (js/feature/seerr-request-picker.js). overrides (serverId/
// profileId/rootFolder/is4k) are only ever honored server-side for sessions that can
// actually auto-approve; anyone else's get silently dropped there regardless of what's
// sent here (see /api/seerr/request in server/services/seerr.js) — that's the real privilege boundary,
// this file just never has a reason to populate them for the plain confirm path.
async function postSeerrRequest(mediaType, tmdbId, overrides = {}) {
  try {
    const csrfToken = getCsrfCookie();
    const r = await fetchT(`${SEERR_URL}/request`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(csrfToken ? { "x-csrf-token": csrfToken } : {}),
      },
      // The proxy (handleCreateRequest, server/services/seerr.js) takes Seerr's own field
      // name, mediaId: sending tmdbId here got every request refused with a 400.
      body: JSON.stringify({ mediaType, mediaId: tmdbId, ...overrides }),
    }, 10000);
    if (!r.ok) {
      const body = await r.json().catch(() => null);
      return { ok: false, message: titleCaseMessage(body?.message || body?.error || `HTTP ${r.status}`) };
    }
    return { ok: true };
  } catch {
    return { ok: false, message: "Could Not Reach the Server" };
  }
}

// Shared success tail for both request paths — green check, then drops the card out of
// New Recommendations. Same "seerrCache just changed" hook fetchRequests() (requests.js)
// uses after a real Seerr poll; pushed here so it happens immediately rather than
// waiting on the SSE round trip from the proxy's own refreshSeerrRequestsCache() (which
// still runs server-side, so every OTHER open tab picks this up the normal way). Delayed
// briefly so the checkmark is actually visible before the card vanishes.
function markCardRequested(btn) {
  const tmdbId = Number(btn.dataset.tmdbId);
  const mediaType = btn.dataset.mediaType;
  btn.dataset.state = "done";
  btn.title = "Requested";
  btn.innerHTML = `<i class="ti ti-check"></i>`;
  if (typeof seerrCache !== "undefined") {
    seerrCache.push({ tmdbId, type: mediaType, status: "requested", meta: "Requested" });
  }
  setTimeout(() => {
    if (typeof renderRecBucket === "function" && typeof recActiveBucket !== "undefined") {
      renderRecBucket(recActiveBucket);
    }
  }, 500);
}

// Sessions that can auto-approve their own Seerr requests (resolveSeerrCapabilities in
// server/services/seerr.js — ADMIN/AUTO_APPROVE/AUTO_APPROVE_MOVIE|TV) get the server/profile/root-folder
// picker (js/feature/seerr-request-picker.js) since opening it already IS a deliberate
// confirmation step. Everyone else gets a plain confirmation modal instead — a two-tap
// inline confirm was tried first, but a precise double-tap on a 22px icon is a bad time
// on mobile, so a modal (tap once to open, one clearly-labeled button to confirm) replaced it.
function handleRecRequestClick(btn) {
  if (btn.dataset.state === "loading" || btn.dataset.state === "done") return;
  const tmdbId = Number(btn.dataset.tmdbId);
  const mediaType = btn.dataset.mediaType;

  if (canAutoApprove(mediaType)) {
    if (typeof openSeerrRequestPicker === "function") openSeerrRequestPicker(btn, mediaType, tmdbId);
    return;
  }
  openRecConfirmModal(btn, mediaType, tmdbId, btn.dataset.title || "this title");
}

// Set only while the plain confirm modal is open — the submit handler needs to know
// which card (button) and media it was opened for. Mirrors _seerrPickerBtn/etc in
// js/feature/seerr-request-picker.js, kept separate since this modal has no server/
// profile/root-folder state of its own.
let _recConfirmBtn = null;
let _recConfirmMediaType = null;
let _recConfirmTmdbId = null;

function openRecConfirmModal(btn, mediaType, tmdbId, title) {
  _recConfirmBtn = btn;
  _recConfirmMediaType = mediaType;
  _recConfirmTmdbId = tmdbId;
  const overlay = document.getElementById("rec-confirm-overlay");
  const body = document.getElementById("rec-confirm-body");
  const errorEl = document.getElementById("rec-confirm-error");
  const confirmBtn = document.getElementById("rec-confirm-btn");
  if (!overlay) return;
  body.textContent = `Request "${title}"?`;
  errorEl.textContent = "";
  confirmBtn.disabled = false;
  confirmBtn.textContent = "Request";
  overlay.classList.remove("hidden");
}

function closeRecConfirmModal() {
  document.getElementById("rec-confirm-overlay")?.classList.add("hidden");
  _recConfirmBtn = null;
  _recConfirmMediaType = null;
  _recConfirmTmdbId = null;
}

async function submitRecConfirm() {
  if (!_recConfirmBtn || !_recConfirmMediaType || _recConfirmTmdbId == null) return;
  const btn = _recConfirmBtn, mediaType = _recConfirmMediaType, tmdbId = _recConfirmTmdbId;
  const confirmBtn = document.getElementById("rec-confirm-btn");
  const errorEl = document.getElementById("rec-confirm-error");
  errorEl.textContent = "";
  confirmBtn.disabled = true;
  confirmBtn.textContent = "Requesting…";
  btn.dataset.state = "loading";
  btn.title = "Requesting…";
  btn.innerHTML = `<i class="ti ti-loader" style="animation:spin 0.8s linear infinite;display:inline-block"></i>`;
  const result = await postSeerrRequest(mediaType, tmdbId);
  if (result.ok) {
    markCardRequested(btn);
    closeRecConfirmModal();
    return;
  }
  confirmBtn.disabled = false;
  confirmBtn.textContent = "Request";
  errorEl.textContent = result.message || "Request failed — try again.";
  btn.dataset.state = "error";
  btn.title = "Request failed — try again";
  btn.innerHTML = `<i class="ti ti-alert-triangle"></i>`;
  setTimeout(() => {
    if (btn.dataset.state !== "error") return; // user already retried / state moved on
    btn.dataset.state = "idle";
    btn.title = "Request";
    btn.innerHTML = `<i class="ti ti-download"></i>`;
  }, 2500);
}

document.addEventListener("DOMContentLoaded", () => {
  document.getElementById("rec-confirm-btn")?.addEventListener("click", submitRecConfirm);
  document.getElementById("rec-confirm-cancel-btn")?.addEventListener("click", closeRecConfirmModal);
  document.getElementById("rec-confirm-overlay")?.addEventListener("click", e => {
    if (e.target.id === "rec-confirm-overlay") closeRecConfirmModal();
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && !document.getElementById("rec-confirm-overlay")?.classList.contains("hidden")) {
      closeRecConfirmModal();
    }
  });
});

// The Music pill is DJ Llama's own recommendation queue (scored against the whole library
// and taste profile; /api/recommendations/music → DJ Llama's
// /api/v1/integrations/recommendations), shown when a DJ Llama app is connected (Apps →
// Requesters). Each card links straight to that album or artist on DJ Llama, where it
// can be requested -- like Llibro's audiobook cards.
function recMusicItemHTML(item) {
  const albumSafe = escapeHtml(item.album || "");
  const nameSafe = escapeHtml(item.artist || "");
  // carousel-cover-external: no resizable endpoint behind this URL, so the pixel theme's
  // blocky look comes from pixelateExternalCovers() (js/ui/theme-logo.js).
  const cover = typeof item.coverUrl === "string" && /^https?:\/\//.test(item.coverUrl) ? item.coverUrl : "";
  const imgTag = cover
    ? `<img class="carousel-cover carousel-cover-external" src="${escapeHtml(cover)}" alt="${albumSafe}" loading="lazy" data-img-fallback="fail-item">`
    : "";
  const mbid = (v) => (typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : null);
  const href = (item.kind === "album" && mbid(item.releaseGroupMbid))
    ? webLink(DJLLAMA_WEB, `/requests/album/${item.releaseGroupMbid}`)
    : mbid(item.artistMbid)
      ? webLink(DJLLAMA_WEB, `/requests/artist/${item.artistMbid}`)
      : webLink(DJLLAMA_WEB, "/discover");
  // No .music/.movies/.tv class: a plain external link, never picked up by deeplink.js.
  return `
    <a class="carousel-item rec-request-item square${!cover ? " img-failed" : ""}"
       ${href ? `href="${escapeHtml(href)}" target="_blank" rel="noopener"` : ""} title="${nameSafe}${albumSafe ? ` — ${albumSafe}` : ""}">
      ${imgTag}
      <div class="carousel-cover-placeholder"><i class="ti ti-sparkles"></i></div>
      <div class="carousel-title">${nameSafe}${albumSafe ? `<br>${albumSafe}` : ""}</div>
    </a>`;
}

// Audiobook recommendations come from Llibro (server/services/recommendationsAudiobooks.js),
// and each card opens that book in Llibro (#/discover?asin=…), ready to request.
function recAudiobookItemHTML(item) {
  const safe = escapeHtml(item.title || "");
  const authorSafe = escapeHtml(item.author || "");
  const link = item.url || webLink(LLIBRO_WEB, `/#/discover?asin=${encodeURIComponent(item.asin || "")}`);
  // carousel-cover-external — Audible's cover URL has no resizable endpoint here, so
  // pixelateExternalCovers() handles the pixel-theme look.
  const imgTag = item.coverUrl
    ? `<img class="carousel-cover carousel-cover-external" src="${item.coverUrl}" alt="${safe}" loading="lazy" data-img-fallback="fail-item">`
    : "";
  // No absItemId — these are titles not yet in the library — but description/genres come
  // straight from Llibro's feed (Audible's catalog), so the shared popup
  // (js/ui/carousel/media-detail.js's _fillLocalMediaDetail) can fill the synopsis
  // immediately, no round trip needed. Falls through to its OpenLibrary fallback only for
  // the rare item Audible has no description for.
  const infoBtn = mediaInfoButtonHTML({
    bucket: "book",
    searchTitle: item.title || "",
    subtitle: item.author || "",
    coverUrl: item.coverUrl || "",
    description: item.description || "",
    genres: item.genres || [],
    actionHref: link,
    actionLabel: "Llibro",
  });
  // Author shown as a second line, same "always two lines" shape recMusicItemHTML's
  // artist+album gets — otherwise this card's .carousel-title clamps to a single line
  // while Music's (and often Movies/TV's) run to two, so the whole row visibly changed
  // height every time the Audiobooks pill became active.
  return `
    <a class="carousel-item rec-request-item square${!item.coverUrl ? " img-failed" : ""}"
       ${link ? `href="${escapeHtml(link)}" target="_blank" rel="noopener"` : ""} title="${safe} — ${authorSafe}" data-key="${escapeHtml(item.asin || "")}">
      ${infoBtn}
      ${imgTag}
      <div class="carousel-cover-placeholder"><i class="ti ti-book"></i></div>
      <div class="carousel-title">${safe}${authorSafe ? `<br>${authorSafe}` : ""}</div>
    </a>`;
}

// "Based on your watching/listening of ___, ___ and ___" — credits up to the 3 most
// recently watched/listened seed titles for this bucket's media type (recommendations
// themselves blend up to 10 seeds, but naming just the single most recent one understated
// what's actually influencing the list). Music's DJ Llama queue itself isn't seed-derived
// (it's a whole-library taste match), but the artists shown are real all the same: this
// visitor's own most recently played Plex artists (server/services/recommendationsMusic.js).
// Llama's own algorithm, same as how the other buckets credit real watch/listen history.
function renderRecBasedOn(bucket) {
  const el = document.getElementById("rec-based-on");
  if (!el) return;
  if (isGuestMode()) { el.hidden = true; return; }
  let titles, verb;
  if (bucket === "music") { titles = recMusicData?.basedOnArtists ?? []; verb = "listening to"; }
  else if (bucket === "audiobooks") { titles = recAudiobooksData?.basedOnBooks ?? []; verb = "listening to"; }
  else { titles = (bucket === "tv" ? recommendationsData?.basedOnTv : recommendationsData?.basedOnMovies) ?? []; verb = "watching"; }
  el.hidden = !titles.length;
  if (titles.length) {
    const listed = new Intl.ListFormat("en", { style: "long", type: "conjunction" }).format(titles);
    el.textContent = `Based on your ${verb} of ${listed}`;
  }
}

// Once a title has been requested (any status — Requested/Queued/Available/Declined),
// it no longer belongs in "New Recommendations" — there's nothing left to suggest
// requesting. seerrCache is requests.js's global request list; guarded with typeof since
// requests.js (later script tag, index.html) hasn't run yet the very first time
// renderRecBucket() fires during recommendations.js's own top-level bootstrap.
function isAlreadyRequested(bucket, tmdbId) {
  if (typeof seerrCache === "undefined" || tmdbId == null) return false;
  const wantType = bucket === "tv" ? "tv" : "movie";
  return seerrCache.some(r => r.tmdbId === tmdbId && r.type === wantType);
}

// Recommendations are entirely personal (watch-history-derived) — there's no real backing
// data to show a guest the way locked Recently Added/Recent Requests/Coming Soon cards do
// (those redact a REAL item; there is no real "your recommendations" for a signed-out
// session at all). Guests still get the section itself and generic locked placeholder
// cards though, matching the rest of the page's "tease, don't vanish" convention instead
// of hiding the whole section (see applyRecGuestGate()).
function recLockedCardHTML(bucket) {
  const isSquare = bucket === "music" || bucket === "audiobooks";
  return `
    <div class="carousel-item rec-request-item${isSquare ? " square" : ""} locked" title="Sign in to view">
      <div class="carousel-cover-placeholder"><i class="ti ti-lock"></i></div>
      <div class="carousel-title">Hidden Title</div>
    </div>`;
}

function renderRecBucket(bucket) {
  const track = document.getElementById("rec-track");
  if (!track) return;
  if (isGuestMode()) {
    document.getElementById("rec-based-on")?.toggleAttribute("hidden", true);
    track.innerHTML = Array(10).fill(recLockedCardHTML(bucket)).join("");
    updateNavArrows(track, document.getElementById("rec-nav"));
    return;
  }
  renderRecBasedOn(bucket);

  // Guard: if the data for this bucket hasn't been fetched yet, show a loading skeleton
  // rather than the "Nothing new yet" empty state. recBucketItems() returns [] for both
  // null data (still loading) and a genuinely empty result — without this check, any call
  // while a fetch is in flight (e.g. from switchRecPill inside applyRecPillAvailability)
  // would render a false empty state that sticks permanently if the subsequent fetch fails.
  const dataLoaded = (bucket === "music")      ? recMusicData      !== null
                   : (bucket === "audiobooks") ? recAudiobooksData !== null
                   :                             recommendationsData !== null;
  if (!dataLoaded) {
    track.innerHTML = Array(10).fill(
      `<div class="carousel-skeleton"><div class="carousel-skel-img"></div><div class="carousel-skel-title" style="margin-top:7px;"></div></div>`
    ).join("");
    updateNavArrows(track, document.getElementById("rec-nav"));
    return;
  }

  let items = recBucketItems(bucket);
  if (bucket === "movies" || bucket === "tv") {
    items = items.filter(item => !isAlreadyRequested(bucket, item.tmdbId));
  }
  if (!items.length) {
    track.innerHTML = `<div class="carousel-empty">Nothing new yet — check back after watching a bit more.</div>`;
    track.scrollLeft = 0;
    updateNavArrows(track, document.getElementById("rec-nav"));
    return;
  }
  track.innerHTML = items.map(item => recItemHTML(bucket, item)).join("");
  // Movies/TV already fetch a genuinely tiny poster (see recItemHTML) — only Music/
  // Audiobooks' externally-hosted covers need the client-side downsample.
  if ((bucket === "music" || bucket === "audiobooks") && typeof pixelateExternalCovers === "function") {
    pixelateExternalCovers(track);
  }
  updateNavArrows(track, document.getElementById("rec-nav"));
}

// Media-type active classes (same gold/indigo/green/purple set the request carousel's tabs
// use, .carousel-tab.active-* in style.css) rather than the generic blue `.active` — per
// explicit feedback the recommendation pills should adhere to media-type color.
const REC_PILL_ACTIVE_CLASS = { movies: "active-movies", tv: "active-tv", music: "active-music", audiobooks: "active-books" };
function switchRecPill(bucket) {
  recActiveBucket = bucket;
  document.querySelectorAll("#rec-tabs .carousel-tab").forEach(btn => {
    btn.classList.remove("active"); // legacy generic class from the static markup
    const cls = REC_PILL_ACTIVE_CLASS[btn.dataset.rec] || "active";
    btn.classList.toggle(cls, btn.dataset.rec === bucket);
  });
  renderRecBucket(bucket); // paints whatever's cached (or the skeleton/empty state) first
  // Lazy load — music/audiobooks only ever fetch once their pill is actually clicked, same
  // "only fetch if not already loaded" guard loadCarouselCategory() uses in js/ui/carousel/recently-added.js.
  if (bucket === "music" && recMusicData === null) fetchRecMusic();
  if (bucket === "audiobooks" && recAudiobooksData === null) fetchRecAudiobooks();
}

function scrollRecTrack(dir) {
  const track = document.getElementById("rec-track");
  track?.scrollBy({ left: dir * carouselScrollStep(track), behavior: "smooth" });
}

// No more weekly server-side cache to wait out — this is a live Seerr/TMDB lookup, so
// every real page load just asks fresh (the proxy's own short cache collapses repeat
// polls within the same hour into one computation).
async function fetchRecommendations(silent = false) {
  if (isGuestMode()) return; // whole section is hidden for guests — see applyRecGuestGate()
  // Skeleton only on a genuine first load, not the 5-min background refresh (app.js) —
  // same "silent" convention as loadCarouselCategory() in js/ui/carousel/recently-added.js.
  if (!silent && !recommendationsData) {
    const track = document.getElementById("rec-track");
    if (track) track.innerHTML = Array(10).fill(
      `<div class="carousel-skeleton"><div class="carousel-skel-img"></div><div class="carousel-skel-title" style="margin-top:7px;"></div></div>`
    ).join("");
  }
  try {
    const r = await fetchT(RECOMMENDATIONS_URL, {}, 15000);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    recommendationsData = await r.json();
  } catch {
    // Transient failure — keep whatever was already loaded rather than blanking to an
    // empty state, same convention as loadCarouselCategory()'s null-on-failure handling.
    if (!recommendationsData) return;
  }
  renderRecBucket(recActiveBucket);
}

// Lazy-fetched (see switchRecPill). Not personalized per account (DJ Llama is single-user)
// and cached for ~1h server-side, so this is a plain fast same-origin call.
async function fetchRecMusic(silent = false) {
  if (isGuestMode() || !MQ_CONFIG?.musicRecs) return;
  if (!silent && !recMusicData && recActiveBucket === "music") {
    const track = document.getElementById("rec-track");
    if (track) track.innerHTML = Array(10).fill(
      `<div class="carousel-skeleton"><div class="carousel-skel-img"></div><div class="carousel-skel-title" style="margin-top:7px;"></div></div>`
    ).join("");
  }
  try {
    const r = await fetchT("/api/recommendations/music", {}, 15000);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    recMusicData = { artists: data.items ?? [], basedOnArtists: data.basedOnArtists ?? [] };
  } catch {
    if (!recMusicData) return;
  }
  if (recActiveBucket === "music") renderRecBucket("music");
}

async function fetchRecAudiobooks(silent = false) {
  if (isGuestMode()) return;
  if (!silent && !recAudiobooksData && recActiveBucket === "audiobooks") {
    const track = document.getElementById("rec-track");
    if (track) track.innerHTML = Array(10).fill(
      `<div class="carousel-skeleton"><div class="carousel-skel-img"></div><div class="carousel-skel-title" style="margin-top:7px;"></div></div>`
    ).join("");
  }
  try {
    const r = await fetchT(AUDIOBOOK_RECOMMENDATIONS_URL, {}, 15000);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    recAudiobooksData = await r.json();
  } catch {
    if (!recAudiobooksData) return;
  }
  if (recActiveBucket === "audiobooks") renderRecBucket("audiobooks");
}

// Guest-visible with locked placeholder cards, like every other carousel (see
// recLockedCardHTML above) — the section itself only disappears for a real signed-in
// session with zero accessible library/audiobook pills (see applyRecPillAvailability's
// own hideSection toggle further down), never just for being logged out.
function applyRecGuestGate() {
  const guest = isGuestMode();
  document.getElementById("recommendations-divider")?.removeAttribute("hidden");
  document.getElementById("recommendations-section")?.removeAttribute("hidden");
  return guest;
}

// Same movies/tv access check applyLibraryTabAvailability() (js/ui/carousel/recently-added.js) already
// does, including its guest-safe fallback to admin-scoped Plex sections/Jellyfin
// libraries when there's no user-specific token — reuses the exact same shared
// getPlexSections()/getJellyfinLibraries() caches (already invalidated on auth-change by
// recently-added.js's own listener, which runs first — script load order in index.html).
async function applyRecPillAvailability() {
  // Pills with no source on this site are hidden for everyone, guests included.
  document.querySelector('#rec-tabs .carousel-tab[data-rec="music"]')?.toggleAttribute("hidden", !MQ_CONFIG?.musicRecs);
  document.querySelector('#rec-tabs .carousel-tab[data-rec="audiobooks"]')?.toggleAttribute("hidden", !serviceEnabled("llibro"));
  if (isGuestMode()) return; // guests see locked placeholders; nothing else to compute
  const jellyfinActive = mediaSource() === "jellyfin";
  let moviesAvailable, tvAvailable, musicAvailable;
  if (jellyfinActive) {
    const libraries = await getJellyfinLibraries();
    if (libraries === null) return; // fetch failed — leave pills as they were
    const collTypes = new Set(libraries.map(l => l.CollectionType));
    moviesAvailable = collTypes.has(JELLYFIN_COLLECTION_TYPE.movie);
    tvAvailable = collTypes.has(JELLYFIN_COLLECTION_TYPE.show);
    // DJ Llama's queue doesn't depend on the media server; only the "based on" artists do
    // (Plex plays), and those are just left out for a Jellyfin visitor.
    musicAvailable = !!MQ_CONFIG?.musicRecs;
  } else {
    const sections = await getPlexSections();
    if (sections === null) return;
    moviesAvailable = sections.some(s => s.type === "movie");
    tvAvailable = sections.some(s => s.type === "show");
    // Plex types audiobook libraries as "artist" too (author/book/chapter maps onto
    // artist/album/track) — same title-based exclusion fetchPlexRecent() in recently-added.js
    // already uses.
    // DJ Llama's queue isn't tied to this account's Plex grants, but the "Music" pill
    // still shouldn't appear for an account with no music library at all.
    musicAvailable = !!MQ_CONFIG?.musicRecs && sections.some(s => s.type === "artist" && !/audiobook/i.test(s.title));
  }

  // Audiobooks aren't gated by library grants: Llibro's feed is per Plex account where it
  // can tell, else the household's, and any signed-in visitor may see it.
  const audiobooksAvailable = serviceEnabled("llibro");

  document.querySelector('#rec-tabs .carousel-tab[data-rec="movies"]')?.toggleAttribute("hidden", !moviesAvailable);
  document.querySelector('#rec-tabs .carousel-tab[data-rec="tv"]')?.toggleAttribute("hidden", !tvAvailable);
  document.querySelector('#rec-tabs .carousel-tab[data-rec="music"]')?.toggleAttribute("hidden", !musicAvailable);
  document.querySelector('#rec-tabs .carousel-tab[data-rec="audiobooks"]')?.toggleAttribute("hidden", !audiobooksAvailable);

  // Nothing accessible at all — nothing this carousel could ever show.
  const hideSection = !moviesAvailable && !tvAvailable && !musicAvailable && !audiobooksAvailable;
  document.getElementById("recommendations-divider")?.toggleAttribute("hidden", hideSection);
  document.getElementById("recommendations-section")?.toggleAttribute("hidden", hideSection);

  const activeTab = document.querySelector(`#rec-tabs .carousel-tab[data-rec="${recActiveBucket}"]`);
  if (activeTab?.hidden) {
    const firstVisible = document.querySelector('#rec-tabs .carousel-tab:not([hidden])')?.dataset.rec;
    if (firstVisible) switchRecPill(firstVisible);
  }
}

applyRecGuestGate(); // synchronous — section/pills stay visible even for guests, no async wait
// At script-eval time isGuestMode() uses the optimistic cache; the auth-changed listener
// below re-runs both steps under the confirmed session state.
(async () => {
  if (isGuestMode()) { applyRecPillAvailability(); renderRecBucket(recActiveBucket); return; } // locked placeholders, no fetch
  // Await pill availability before fetching so the correct active bucket is stable before
  // renderRecBucket is ever called — avoids a race where applyRecPillAvailability switches
  // buckets (via switchRecPill) mid-fetch and leaves the wrong carousel slot populated.
  await applyRecPillAvailability();
  fetchRecommendations(); refreshSeerrAutoApprove();
})();

document.addEventListener("mq-auth-changed", async () => {
  // Fail-closed, same convention as every other data source in this project (recently-added.js,
  // stats.js, heatmap.js) — null immediately rather than trusting the next fetch to land
  // before anything privileged (or a stale previous session's data) is shown.
  const guest = applyRecGuestGate();
  recommendationsData = null;
  seerrAutoApprove = { movie: false, tv: false, movie4k: false, tv4k: false }; // stale until refreshSeerrAutoApprove() below resolves
  // Music/audiobooks are not re-fetched here — switchRecPill()'s lazy guard picks them up
  // naturally if/when that pill becomes active again under the new session.
  recMusicData = null;
  recAudiobooksData = null;
  if (guest) { applyRecPillAvailability(); renderRecBucket(recActiveBucket); return; } // swap real cards for locked placeholders
  // Await pill availability so the active bucket is stable (and the correct pill is
  // visible/selected) before fetchRecommendations renders data into the track. Without
  // the await, applyRecPillAvailability could resolve after fetchRecommendations has
  // already rendered, call switchRecPill (which re-renders with null data), and clobber
  // the freshly-loaded cards.
  await applyRecPillAvailability();
  fetchRecommendations();
  refreshSeerrAutoApprove();
});
