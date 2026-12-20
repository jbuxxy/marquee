// ════════════════════════════════════════════════════════════════════
// UPCOMING RELEASES COUNTDOWN
// ════════════════════════════════════════════════════════════════════

// Unlike every other carousel on the page, this section starts hidden (style="display:none"
// in index.html) since buildUpcomingStrip() itself only knows whether there's anything to
// show once fetchRequests() has resolved — without this, the very first load just pops the
// whole section into existence fully populated the moment that first fetch lands, instead
// of reading as "loading" the way Recently Added/Recent Requests/Recommendations already do
// via their own skeleton cards. Reuses .req-skel-card (already styled to match .req-card,
// the same shape buildUpcomingStrip's own cards use) rather than inventing new markup.
// Called from fetchRequests() (requests.js) right before the network call, same "only on a
// genuine first load, not a silent background poll" guard as its #requests-container skeleton.
function showUpcomingSkeletons(count = 8) {
  const wrap    = document.getElementById("upcoming-wrap");
  const divider = document.getElementById("upcoming-divider");
  const track   = document.getElementById("upcoming-strip");
  if (!wrap || !track) return;
  track.innerHTML = Array(count).fill(
    `<div class="req-skel-card"><div class="req-skel-img"></div><div class="req-skel-line"></div></div>`
  ).join("");
  wrap.style.display = "";
  if (divider) divider.style.display = "";
}

function buildUpcomingStrip(requests) {
  const now = Date.now();
  const upcoming = requests.filter(r => {
    if (r.status === "available" || r.status === "partial") return false;
    // Locked (guest) entries have no real airDate — redacting the title/tmdbId server-side
    // already ruled out looking one up (that would mean correlating dates by the real,
    // pre-redaction id). Show them without the date-based windowing below; they're sorted
    // to the back in the comparator underneath instead.
    if (r.locked) return true;
    // No resolvable release date yet (freshly requested, not yet dated by TMDB) — still
    // "coming soon", just unscheduled. Show it without the date-based windowing below,
    // same as locked entries; sorted to the back in the comparator underneath.
    if (!r.airDate) return true;
    const air = new Date(r.airDate).getTime();
    if (r.dateType === "digital-est") {
      // Only show once the film is actually in theatres (theatrical date in the past).
      // No 60-day-out cap here (unlike confirmed dates below) — a film that just hit
      // theatres has a 90-day estimate that's already past 60 days out by definition,
      // and that's exactly the "just released, digital TBD" case this section exists
      // to surface. The 180-day-since-theatrical check below is this branch's own
      // windowing (drop it if it's been in theatres 6 months with still no digital date).
      const theatrical = r.theatricalDate ? new Date(r.theatricalDate).getTime() : 0;
      if (!theatrical || theatrical > now) return false;
      return (now - theatrical) / 86400000 <= 180;
    }

    // Confirmed dates (official digital/physical release, or TV first-air) — don't show
    // anything more than 60 days out, and keep for 2 days after release.
    if ((air - now) > 60 * 86400000) return false;
    if (air < now - 2 * 86400000) return false;
    return true;
  }).sort((a, b) => {
    const aNoDate = a.locked || !a.airDate;
    const bNoDate = b.locked || !b.airDate;
    if (aNoDate && bNoDate) return 0;
    if (aNoDate) return 1;  // no meaningful date — sort last
    if (bNoDate) return -1;
    // Overdue items ("Soon" badge — release date estimate has passed but it's not in
    // Plex yet) sort FIRST, ahead of confirmed countdowns — these are the ones most
    // worth a user's attention (already "should" be available).
    const aMs = new Date(a.airDate).getTime(), bMs = new Date(b.airDate).getTime();
    if (aMs <= now && bMs > now) return -1;
    if (bMs <= now && aMs > now) return 1;
    return aMs - bMs;
  }).slice(0, 20);

  const wrap    = document.getElementById("upcoming-wrap");
  const divider = document.getElementById("upcoming-divider");
  const track   = document.getElementById("upcoming-strip");
  if (!wrap || !track) return;

  // Clear before the early return below: otherwise an empty list left the previous
  // 60s countdown timer running, which rebuilt (and re-showed) the strip from stale data.
  clearInterval(wrap._cdInterval);
  if (!upcoming.length) {
    wrap.style.display = "none";
    if (divider) divider.style.display = "none";
    return;
  }

  const typeIcon = t => t === "movie" ? "ti-movie" : "ti-device-tv";
  const typeCls  = t => t === "movie" ? "movie"    : "tv";

  function badgeInfo(r) {
    // Radarr-only titles (no request, see requests.js) with no date yet: not "Requested".
    if (!r.locked && !r.airDate && r.status === "processing") return { label: "TBA", cls: "requested" };
    if (r.locked || !r.airDate) return { label: "Requested", cls: "requested" }; // no real date to count down to
    const isEst   = r.dateType === "digital-est";
    const theatrical = r.theatricalDate ? new Date(r.theatricalDate).getTime() : 0;
    const theatricalDaysAgo = theatrical ? (now - theatrical) / 86400000 : 0;
    const isSoon  = isEst && theatricalDaysAgo > 90; // estimate window passed (matches the theatrical+90d estimate above)
    const msLeft  = new Date(r.airDate).getTime() - now;
    const isReleased = !isEst && msLeft <= 0; // already aired, sitting in the 2-day grace window
    const absMs   = Math.abs(msLeft);
    const days    = Math.floor(absMs / 86400000);
    const hours   = Math.floor((absMs % 86400000) / 3600000);
    const cdLabel = days > 0 ? `${days}d ${hours}h` : `${hours}h`;
    const label   = isSoon ? "Soon" : isReleased ? "Out now" : isEst ? `~${cdLabel}` : `In ${cdLabel}`;
    // "confirmed" (a real, known release date counting down) is deliberately a separate,
    // darker blue from "queued" (an estimated/predicted date) — same badge system as
    // reqDisplayStatus()'s "Requested"/gold, but a distinct meaning (confirmed date vs.
    // no date at all yet), so it gets its own class instead of reusing "requested".
    const cls     = isSoon ? "queued" : isEst ? "queued" : isReleased ? "available" : "confirmed";
    return { label, cls };
  }

  function cardHTML(r, key, badge) {
    const safe    = escapeHtml(r.title || "");
    const thumb   = (!r.locked && r.thumb) ? escapeHtml(r.thumb) : "";
    const icon    = r.locked ? "ti-lock" : typeIcon(r.type);
    const cls     = typeCls(r.type);
    // Never built for locked items — r.tmdbId is a redacted hash there, so a real
    // TMDB link would be broken or misleading.
    const tmdbHref = (!r.locked && r.tmdbId)
      ? `https://www.themoviedb.org/${r.type}/${r.tmdbId}?language=${navigator.language}`
      : null;
    const tmdbHrefAttr = tmdbHref ? escapeHtml(tmdbHref) : "";
    const lockedCls = r.locked ? " locked" : "";
    const open  = tmdbHref
      ? `<a class="req-card upcoming-card-item${lockedCls}" data-key="${key}" href="${tmdbHrefAttr}" target="_blank" rel="noopener" title="${safe}">`
      : `<div class="req-card upcoming-card-item${lockedCls}" data-key="${key}" title="${r.locked ? "Sign in to view" : safe}">`;
    const close = tmdbHref ? `</a>` : `</div>`;
    // Same shared media-detail popup as every other carousel (js/ui/carousel/media-detail.js) — these
    // items always link out to TMDB, never Plex/Jellyfin (by explicit choice — Coming
    // Soon/Queued should stay a plain "look it up" link even once nominally available). No
    // popup for locked/guest items — r.tmdbId is a redacted hash there, same reasoning as
    // tmdbHref above.
    const infoBtn = (!r.locked && r.tmdbId) ? mediaInfoButtonHTML({
      bucket: r.type === "tv" ? "tv" : "movie",
      tmdbId: r.tmdbId,
      actionHref: tmdbHref,
      actionLabel: "TMDB",
    }) : "";
    return `${open}
      <div class="req-poster-wrap">
        ${infoBtn}
        <span class="req-badge ${badge.cls}">${badge.label}</span>
        ${thumb
          ? `<img class="req-card-cover" src="${thumb}" alt="${safe}" loading="lazy" data-img-fallback="hide-show-next">`
          : ""}
        <div class="req-card-placeholder" ${thumb ? 'style="display:none"' : ""}>
          <i class="ti ${icon}"></i>
        </div>
        <span class="req-poster-icon ${cls}"><i class="ti ${icon}"></i></span>
      </div>
      <div class="req-card-title" data-rune="${escapeHtml(latinToRunic(r.title || ""))}">${safe}</div>
    ${close}`;
  }

  // Reuse existing cards keyed by type+tmdbId (same reorder/reuse approach as
  // js/ui/carousel/recently-added.js's renderCarousel) instead of wiping and rebuilding the whole strip
  // every render — this runs on every request poll AND every 60s from the countdown
  // interval below, so a full rebuild was reloading every poster on the strip that often.
  // Unlike renderCarousel, an unchanged item set still needs its countdown text updated,
  // so reused cards get their badge patched in place rather than being skipped entirely.
  // First real render past showUpcomingSkeletons() — those .req-skel-card placeholders
  // aren't tracked by the reuse-by-key Map below (they carry no data-key), so they'd
  // otherwise sit in the track forever alongside the real cards appended underneath them.
  track.querySelectorAll(":scope > .req-skel-card").forEach(el => el.remove());

  const upcomingKey = r => `${r.type}:${r.tmdbId}`;
  const newKeys = upcoming.map(upcomingKey);
  const existingByKey = new Map(
    Array.from(track.querySelectorAll(":scope > .upcoming-card-item")).map(el => [el.dataset.key, el])
  );

  for (let i = 0; i < upcoming.length; i++) {
    const r = upcoming[i];
    const key = newKeys[i];
    const badge = badgeInfo(r);
    const existing = existingByKey.get(key);
    if (existing) {
      const badgeEl = existing.querySelector(".req-badge");
      if (badgeEl) { badgeEl.textContent = badge.label; badgeEl.className = `req-badge ${badge.cls}`; }
      track.appendChild(existing); // re-append moves (not clones) into sorted position
      existingByKey.delete(key);
    } else {
      track.insertAdjacentHTML("beforeend", cardHTML(r, key, badge));
    }
  }

  // Whatever's left fell out of the new list (released, aged past the 60-day window, etc).
  for (const el of existingByKey.values()) el.remove();

  wrap.style.display = "";
  if (divider) divider.style.display = "";
  updateNavArrows(document.getElementById("upcoming-track-wrap"), document.getElementById("upcoming-nav"));

  // refresh countdowns every minute
  wrap._cdInterval = setInterval(() => buildUpcomingStrip(requests), 60000);
}

// Sign-in/sign-out changes whether this response is redacted — refetch immediately so
// Recent Requests / Upcoming unlock (or re-lock) without needing a full page reload.
document.addEventListener("mq-auth-changed", () => fetchRequests());
