// ════════════════════════════════════════════════════════════════════
// APP DEEP-LINKING — Plex/Jellyfin/ABS links, mobile only. openLink() and
// svcIdForLink() are plain top-level functions (not IIFE-scoped) so both
// the delegated click listener below AND other call sites in this file
// (search's Enter-key handler, the command palette) can reuse the exact
// same logic instead of duplicating/forking it.
//
// Covers: the 3 watch-cards, the "Recently Added" carousel, search results
// (mouse click and Enter-key), the stream detail popup's "Open in
// Plex/Jellyfin/ABS" link (js/feature/nowplaying.js's np-local-link), and Recent
// Requests cards that resolved to an actual Plex match (js/core/app.js's
// fetchRequests(), only "available" cards that add a "movies"/"tv" class) —
// delegated on document, not bound per-element, since carousel items,
// search results, and request cards are all re-created via innerHTML on
// every refresh, which a one-time querySelectorAll+addEventListener would miss.
// ════════════════════════════════════════════════════════════════════

// Official-app custom URL schemes. If the corresponding app is installed, the OS hands the
// navigation off to it instead of the browser; if not, most mobile browsers just stay on the
// page (no error the page can see), which each stage's timeout below detects as "not
// installed" and moves on to the next one.
// No abs entry: AudioBookShelf links open its web player (its apps have no documented
// item-level URL scheme).
//
// No jellyfin entry: the official Jellyfin iOS/Android apps don't support ANY custom URL
// scheme deep-linking yet (an open, unresolved feature request upstream — see
// github.com/jellyfin/jellyfin-ios/issues/466) — attempting one only added a guaranteed-to-
// fail ~1.2s delay before the same web-link fallback that opening the link directly gives
// immediately. If that ever ships, add `jellyfin: "..."` here once the real scheme is known.
const APP_SCHEMES = { plex: "plex://" };

function isMobileDevice() {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

// "music" is its own svcId (not folded into "plex") specifically so openLink() can give it
// the extra Plexamp-first stage — everything else about a music item (it's still hosted on
// the same Plex server) is identical to a movie/TV link otherwise.
function svcIdForLink(el) {
  // Checked first and exclusively: a Jellyfin-sourced carousel/search item still carries
  // its generic category class ("movies"/"tv"/"music") alongside "jellyfin" so existing
  // styling/layout rules keep matching — without this ordering, the "movies"/"tv"/"music"
  // check below would win and misroute it through Plex's (or Plexamp's) app-scheme attempt.
  if (el.classList.contains("jellyfin") || el.classList.contains("np-link-jellyfin")) return "jellyfin";
  if (el.classList.contains("music")) return "music";
  if (el.classList.contains("plex") || el.classList.contains("movies") || el.classList.contains("tv") || el.classList.contains("np-link-plex")) return "plex";
  if (el.classList.contains("abs") || el.classList.contains("books") || el.classList.contains("np-link-abs")) return "abs";
  return null;
}

// Silently attempts a custom scheme via a hidden iframe — never navigates/unloads this page,
// never opens any visible tab (some mobile browsers show a visible "cannot open page" error
// sheet, or otherwise touch the page's own navigation/history, if the top-level page itself is
// pointed at an unhandled custom scheme; an iframe fails silently either way, and iOS/Android
// still hand off to an installed app from an iframe navigation just the same) — and reports
// back whether the OS appears to have handed off to an installed app, via blur/visibilitychange
// within the timeout window. onDetected/onNotDetected each fire exactly once.
function detectApp(scheme, onDetected, onNotDetected) {
  let leftPage = false;
  const markLeft = () => { leftPage = true; };
  document.addEventListener("visibilitychange", markLeft, { once: true });
  window.addEventListener("blur", markLeft, { once: true });
  const frame = document.createElement("iframe");
  frame.style.display = "none";
  frame.src = scheme;
  document.body.appendChild(frame);
  setTimeout(() => {
    document.removeEventListener("visibilitychange", markLeft);
    window.removeEventListener("blur", markLeft);
    frame.remove();
    // Also check the live state directly, not just whether an event fired — covers any
    // browser that updates document.hidden without dispatching one of the events above.
    (leftPage || document.hidden ? onDetected : onNotDetected)();
  }, 1800);
}

// Attempts each scheme in order (whichever app is installed intercepts the navigation and
// this never gets to try the next one); if none of them catch it, falls back to webUrl.
function tryAppSchemes(schemes, webUrl) {
  if (!isMobileDevice() || !schemes.length) { window.open(webUrl, "_blank", "noopener"); return; }

  let i = 0;
  function attemptNext() {
    if (i >= schemes.length) {
      // Reuse the current tab instead of window.open()-ing a new one. "Did the app actually
      // take over" is inherently a heuristic — no standard API for it — so this fallback can
      // still fire even when the app IS opening (e.g. iOS silently throttles repeated
      // location-based scheme attempts within a page session after the first one or two, with
      // no event we can observe). When that happens, a same-tab navigation just quietly loads
      // the web fallback in the background tab the user already left — not a second, visibly
      // duplicate tab sitting alongside the app. That's the actual "opens the app AND a tab"
      // complaint; this doesn't stop the false-positive fallback from firing, but it does
      // stop it from ever looking like two things opened at once.
      window.location.href = webUrl;
      return;
    }
    detectApp(schemes[i++], () => {}, attemptNext);
  }
  attemptNext();
}

// appUrl, when given, is either:
//  - a real https:// Universal Link (Plexamp's listen.plex.tv — see plexampAppUrl() below),
//    confirmed via its apple-app-site-association file to be registered to the Plexamp app, or
//  - a custom scheme URL targeting a SPECIFIC item (Plex's plex://preplay/?metadataKey=...&
//    server=... — see plexAppUrl() below) instead of just the app's generic launch scheme.
// e is optional — omit it when calling directly (search's Enter-key handler, the command
// palette) rather than from an actual link click, since there's no native navigation to
// preventDefault.
function openLink(svcId, webUrl, e, appUrl) {
  if (e) e.preventDefault();

  // Tried pre-detecting app presence (a silent scheme attempt before firing the Universal Link)
  // to avoid landing on watch.plex.tv/listen.plex.tv's own generic page when no app is
  // installed — reverted. A real app launch can take longer than any timeout we pick, so the
  // "not detected" fallback fired anyway even when the app WAS about to open, causing both to
  // happen at once (worse than the plain direct approach). Direct navigation, no detection: the
  // app opens on its own terms if installed (to a generic title screen, not this server
  // specifically — accepted), and the one trade-off is that a true no-app case lands on that
  // domain's own generic page rather than this server's page.
  if (appUrl && /^https?:\/\//.test(appUrl)) {
    if (isMobileDevice()) window.location.href = appUrl;
    else window.open(appUrl, "_blank", "noopener");
    return;
  }

  const schemes =
    svcId === "music" ? ["plexamp://"] :
    svcId === "plex"  ? [appUrl || APP_SCHEMES.plex] :
    APP_SCHEMES[svcId] ? [APP_SCHEMES[svcId]] : [];
  tryAppSchemes(schemes, webUrl);
}

// Plex numeric metadataType values used by both plexAppUrl() and Plex's own search API
// (already used elsewhere in this file as e.g. "type=10" for tracks) — passing the wrong one
// for an item's actual kind is a plausible reason the app opens but doesn't land on the item.
function plexMetadataType(type) {
  return { movie: 1, show: 2, season: 3, episode: 4, artist: 8, album: 9, track: 10 }[type] || 1;
}

// Plex's Universal Link format for movies/shows — reverse-engineered from a real "Share" link
// the user generated in the app (https://l.plex.tv/xxxx redirects to
// https://watch.plex.tv/movie/{slug}?utm_content={guid}&...). {slug} isn't something we can
// derive from a title ourselves — Plex's Discover catalog assigns it, with disambiguating
// suffixes for duplicate titles — but it turns out the LOCAL Plex server already hands it back
// directly as a "slug" field on every /library/metadata response (and "grandparentSlug" for an
// episode's parent show), so no extra lookup is needed. Confirmed via curl that slug is
// server-validated, not just cosmetic (a wrong slug 404s even with the right guid in
// utm_content) — but since this uses the real slug straight from our own server's metadata, it
// always matches. watch.plex.tv has a genuine Universal Link registration for /movie/* and
// /show/* (checked its apple-app-site-association file, same app IDs as the main Plex app), so
// this opens deterministically — no scheme-guessing, no "did it open" heuristic, and it's
// literally the same mechanism the app's own Share button uses.
// ratingKey/machineId are optional extras, not part of the confirmed real share link — added
// as an experiment: the Plexamp Universal Link (plexampAppUrl(), confirmed to resolve straight
// to a specific server's copy, no "where to watch" step) includes a "key=/library/metadata/X"
// param pointing at the exact local path, which the real share link for movies/shows does NOT
// include (it only has utm_content, seemingly tracking-only). Worth testing whether adding the
// same "key" (plus "server", mirroring the old plex://preplay scheme's own hint) makes the app
// skip its generic Discover/"where to watch" screen the same way Plexamp's link does.
function plexWatchAppUrl(type, slug, guid, ratingKey, machineId) {
  if (!slug || !guid) return null;
  const hex = guid.replace(/^plex:\/\/\w+\//, "");
  let url = `https://watch.plex.tv/${type}/${slug}?utm_content=${hex}`;
  if (ratingKey) url += `&key=${encodeURIComponent(`/library/metadata/${ratingKey}`)}`;
  if (machineId) url += `&server=${machineId}`;
  return url;
}

// Plex's app deep-link scheme for a specific piece of media — opens straight to that title's
// detail screen instead of the app's home/default view (plain "plex://" only launches the
// app). Format per https://gist.github.com/Burry/7f6c2caa9cf645ca511ffefd697b3126 (a script
// written to redirect Plex web links into the iOS app): plex://preplay/?metadataKey=X&
// metadataType=Y&server=Z. Checked the gist's actual regex (not just its description) —
// metadataKey is the FULL "/library/metadata/12345" path (percent-encoded), not the bare
// numeric ratingKey: it's extracted straight out of the web URL's own "?key=" query param,
// which is already that full path. A previous version of this passed the bare ratingKey
// instead, which is why the app opened but always landed on its default screen, not the item.
function plexAppUrl(ratingKey, machineId, metadataType = 1) {
  if (!ratingKey || !machineId) return null;
  const detailsKey = `/library/metadata/${ratingKey}`;
  return `plex://preplay/?metadataKey=${encodeURIComponent(detailsKey)}&metadataType=${metadataType}&server=${machineId}`;
}

// Plexamp's Universal Link format, reverse-engineered from a real "Share" link generated in
// the app itself: https://listen.plex.tv/track/{guid}?key=%2Flibrary%2Fmetadata%2F{ratingKey}
// (plus source/parentGuid/grandparentGuid/accountID/username, all confirmed optional by
// curling the minimal form and getting a clean 200 back). {guid} is Plex's own catalog-match
// id — the "guid": "plex://track/xxxx" field already present on Plex API metadata responses,
// stripped of its "plex://<type>/" prefix — NOT the local ratingKey. Unlike the plex:// scheme
// above, listen.plex.tv has a real apple-app-site-association registration for Plexamp (a
// wildcard "/*" match), so this is handled as a direct Universal Link navigation in openLink()
// rather than a guess-and-timeout scheme attempt — and it's also just a normal, working
// webpage on its own, so it doubles as its own browser fallback when Plexamp isn't installed.
function plexampAppUrl(type, guid, ratingKey) {
  if (!guid || !ratingKey) return null;
  const hex = guid.replace(/^plex:\/\/\w+\//, "");
  return `https://listen.plex.tv/${type}/${hex}?key=${encodeURIComponent(`/library/metadata/${ratingKey}`)}`;
}

document.addEventListener("click", e => {
  const el = e.target.closest(".watch-card, .carousel-item, .search-result-item, .np-local-link, .req-card");
  if (!el || !el.href) return;
  const svcId = svcIdForLink(el);
  if (svcId) openLink(svcId, el.href, e, el.dataset.appUrl || null);
});
