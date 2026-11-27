// ════════════════════════════════════════════════════════════════════
// NOW PLAYING — compact bar: entry list, rotation, drag, anonymous mode
// ════════════════════════════════════════════════════════════════════

// Scroll duration scaled to overflow distance: base durations (6s/9s) were tuned for a
// "typical" overflow; scale relative to that reference so long titles get more time and
// short overflows don't drag, clamped to a sane readable range.
function npScrollDuration(overflowPx, isLoop) {
  const base = isLoop ? 9 : 6, basePx = isLoop ? 160 : 120;
  const min  = isLoop ? 6 : 4, max    = isLoop ? 16 : 11;
  return Math.max(min, Math.min(max, base * (overflowPx / basePx))).toFixed(2) + "s";
}

// Compact-bar playback progress sliver — reuses viewOffset/duration fields already
// present on stream objects (populated in app.js), no new fetch required.
function updateNpProgressSliver(entry) {
  const fill = document.getElementById("np-progress-fill");
  if (!fill) return;
  const hasProgress = entry && entry.duration > 0 && entry.viewOffset != null;
  fill.style.width = hasProgress ? Math.min(100, (entry.viewOffset / entry.duration) * 100).toFixed(2) + "%" : "0%";
  // Paused: same neutral gray as the expanded rows' ring/icon (var(--paused-rgb) — a
  // fixed triplet, not per-theme like --plex-rgb etc., since it's just a muted "ignore
  // me" signal, not an identity color; see PAUSED_RGB's comment above for why).
  if (entry) fill.style.setProperty("--np-progress-rgb", entry.state === "paused" ? "var(--paused-rgb)" : streamAccentCSSVar(entry.svcId, entry.mediaType));
}

// Advances the expanded panel's progress rings once a second — companion to the tick
// below. npExpandRowSig/npExpandRowHTML deliberately exclude viewOffset/duration from
// the signature that gates a row rebuild (so a bare progress tick doesn't force a full
// re-render of every row, restarting thumbnail loads etc.) — but without this, the ring
// would never advance between actual content changes: it'd render once at whatever
// dashoffset the entry had when its content signature last changed, then sit frozen for
// the rest of that title's playback. This patches just the ring's stroke-dashoffset in
// place each tick, leaving the rest of the row (and the signature-gated rebuild path)
// untouched.
function updateNpExpandRingsTick() {
  document.querySelectorAll("#np-body .np-expand-row[data-key]").forEach(row => {
    const e = npEntries.find(x => streamKey(x) === row.dataset.key);
    if (!e || e.state !== "playing" || !e.duration) return;
    const ring = row.querySelector(".np-expand-progress-ring circle[stroke-linecap]");
    if (ring) ring.setAttribute("stroke-dashoffset", ringDashOffset(e.viewOffset / e.duration));
  });
}

// Local 1s tick to smooth the progress sliver (and the expanded panel's rings, see
// updateNpExpandRingsTick above) between the ~10s server poll, mirroring the
// stream-detail popup's existing startDetailTick() pattern. Advances every currently
// playing entry (not just whichever the compact bar happens to be showing) so a
// background stream's expanded-row ring keeps moving too, not just npCurrentIdx's.
function startNpBarProgressTick() {
  if (npBarProgressTick) return;
  npBarProgressTick = setInterval(() => {
    for (const e of npEntries) {
      if (e.state !== "playing" || !e.duration) continue;
      e.viewOffset = Math.min(e.duration, (e.viewOffset || 0) + 1000);
    }
    const current = npEntries[npCurrentIdx];
    if (current) updateNpProgressSliver(current);
    updateNpExpandRingsTick();
  }, 1000);
}

// Wire up hover-pause and drag once the DOM is ready
document.addEventListener("DOMContentLoaded", () => {
  const b = document.getElementById("now-playing-bar");
  if (b) {
    b.addEventListener("mouseenter", () => {
      if (npExpanded) return;
      npHovered = true;
      b.querySelectorAll(".np-ticker-inner.np-scroll, .np-ticker-inner.np-scroll-loop")
       .forEach(el => { el.style.animationPlayState = "paused"; });
    });
    b.addEventListener("mouseleave", () => {
      if (npExpanded) return;
      npHovered = false;
      b.querySelectorAll(".np-ticker-inner")
       .forEach(el => { el.style.animationPlayState = ""; });
    });
  }
  initNpDrag();
  // Restore dismissed state
  try {
    if (localStorage.getItem("np-dismissed") === "1") {
      nowPlayingDismissed = true;
      const revive = document.getElementById("np-revive-btn");
      if (revive) revive.classList.add("visible");
    }
  } catch {}
  // Restore carousel collapsed states. Absent any saved preference, each section keeps
  // whatever collapsed/expanded state its own HTML markup already defaults to (see
  // index.html) — a saved value always overrides that default in either direction.
  ["carousel-section", "upcoming-wrap", "req-section", "recommendations-section"].forEach(id => {
    try {
      const saved = localStorage.getItem(`section-${id}`);
      if (saved === null) return;
      const collapsed = saved === "1";
      document.getElementById(id)?.classList.toggle("collapsed", collapsed);
      document.querySelector(`.divider-label-toggle[data-section="${id}"]`)
        ?.classList.toggle("rotated", collapsed);
    } catch {}
  });
});

function toggleCarouselSection(id) {
  const section = document.getElementById(id);
  if (!section) return;
  const collapsed = section.classList.toggle("collapsed");
  document.querySelector(`.divider-label-toggle[data-section="${id}"]`)
    ?.classList.toggle("rotated", collapsed);
  try { localStorage.setItem(`section-${id}`, collapsed ? "1" : "0"); } catch {}
}

function initNpDrag() {
  const bar    = document.getElementById("now-playing-bar");
  const handle = bar && bar.querySelector(".np-drag-handle");
  if (!bar || !handle) return;
  let dragging = false, ox = 0, oy = 0;

  function startDrag(cx, cy) {
    dragging = true;
    const r = bar.getBoundingClientRect();
    ox = cx - r.left;
    oy = cy - r.top;
    bar.style.transition = "opacity 0.4s";
  }
  function moveDrag(cx, cy) {
    if (!dragging) return;
    // Small top buffer just to keep the header's drag-handle reachable near the
    // viewport edge — nothing protrudes above the card anymore, so this no longer
    // needs to reserve space for a floating tab.
    const topBuffer = 8;
    const x = Math.max(0, Math.min(window.innerWidth  - bar.offsetWidth,  cx - ox));
    const y = Math.max(topBuffer, Math.min(window.innerHeight - bar.offsetHeight, cy - oy));
    bar.style.left   = x + "px";
    bar.style.top    = y + "px";
    bar.style.bottom = "auto";
    bar.classList.add("np-dragged");
  }
  function endDrag() {
    if (!dragging) return;
    dragging = false;
    bar.style.transition = "opacity 0.4s, transform 0.4s";
    try { localStorage.setItem("np-pos", JSON.stringify({ x: bar.style.left, y: bar.style.top })); } catch {}
    npHovered = false;
    bar.querySelectorAll(".np-ticker-inner").forEach(el => { el.style.animationPlayState = ""; });
  }

  handle.addEventListener("mousedown", e => { e.preventDefault(); startDrag(e.clientX, e.clientY); });
  document.addEventListener("mousemove", e => moveDrag(e.clientX, e.clientY));
  document.addEventListener("mouseup",   () => endDrag());
  handle.addEventListener("touchstart",  e => startDrag(e.touches[0].clientX, e.touches[0].clientY), { passive: true });
  document.addEventListener("touchmove", e => { if (dragging) { e.preventDefault(); moveDrag(e.touches[0].clientX, e.touches[0].clientY); } }, { passive: false });
  document.addEventListener("touchend",  () => endDrag());

  // Restore saved position
  try {
    const s = JSON.parse(localStorage.getItem("np-pos") || "null");
    if (s && s.x && s.y) {
      bar.style.left   = s.x;
      bar.style.top    = s.y;
      bar.style.bottom = "auto";
      bar.classList.add("np-dragged");
    }
  } catch {}
}

// Server positions are only refreshed every few seconds (Plex: webhook or 30s poll), but
// the bar is rebuilt from allStreams whenever ANY service updates (e.g. the 10s ABS poll).
// Rebuilding from the raw server value snapped progress backwards each time; stamping
// arrival time lets the rebuild extrapolate to "now" instead.
function liveViewOffset(s) {
  if (s.state !== "playing" || !s._rx || s.viewOffset == null) return s.viewOffset;
  const v = s.viewOffset + (Date.now() - s._rx);
  return s.duration ? Math.min(s.duration, v) : v;
}

function setStreams(id, count, streams) {
  const badge = document.getElementById("badge-" + id);
  const now = Date.now();
  for (const s of streams ?? []) if (!s._rx) s._rx = now;
  allStreams[id] = streams ?? [];
  // Count is shown by the badge alone now (redundant with a text line otherwise) —
  // the watch-wave canvases (js/ui/waveform.js) read allStreams for their own state.
  if (badge) {
    if (count) { badge.textContent = count; badge.classList.add("visible"); }
    else { badge.textContent = ""; badge.classList.remove("visible"); }
  }
  updateNowPlayingBar();
}

// Security-critical: title/thumb are never client-side maskable (npAnonMode only masks
// the username at render time) — they're only ever safe because the server is supposed
// to have already redacted them before a guest connection sees them at all. On logout,
// whatever real (unsanitized) data was already sitting in allStreams from the just-ended
// authenticated session must not keep showing while we wait for the reconnected SSE
// stream (connectPushStream() in service-status.js, also triggered by this same event)
// to deliver its first guest-sanitized payload — that round trip isn't instant. Wipe
// immediately and let the fresh push repopulate with properly redacted entries.
document.addEventListener("mq-auth-changed", () => {
  if (!isGuestNow()) return;
  for (const id of Object.keys(allStreams)) allStreams[id] = [];
  updateNowPlayingBar();
});

// ── Anonymous username mode ──────────────────────────────────────────
const ANON_NAMES = [
  "Someone", "A Friend", "Your Neighbor", "A Mystery Guest", "An Anonymous Pal",
  "Captain Hook", "Darth Vader", "Shrek", "Gandalf the Grey",
  "The Undertaker", "SpongeBob", "Mickey Mouse", "Santa Claus", "The Rock",
  "Nicolas Cage", "Walter White", "Tony Stark", "Lord Voldemort", "The Joker",
  "A Furious Gamer", "A Night Owl", "Definitely Not a Robot", "Big Brother",
  "A Time Traveler", "The Mandalorian", "The Illuminati",
  "A Suspicious Person", "Your Secret Admirer", "An Area 51 Escapee",
  "A Retired Pirate", "The Ghost of Netflix Past", "A Concerned Parent",
  "Bigfoot", "The Loch Ness Monster", "A Sentient Toaster", "A Flat Earther",
  "The Sleep Police", "A Professional Procrastinator", "Future You",
  "A Raccoon in a Trench Coat", "An Undercover Otter", "Count Dracula",
  "A Caffeinated Wizard", "Your Accountant", "Schrödinger's Cat",
  "A Disgruntled Elf", "The Algorithm", "Wednesday Addams",
  "John Wick", "Baby Yoda", "Doc Brown", "Sherlock Holmes",
  "Spider-Man", "The Grinch", "Gollum", "Harry Potter", "Batman",
  "Neo", "A Possum on the Roof", "A Highly Trained Pigeon",
  "The Mothman", "A Capybara with a Plan", "An Agitated Squirrel",
  "The IT Support Guy", "The Landlord", "A Judgmental Cat",
  "The Delivery Driver", "Your Wi-Fi Router", "The Ghost of Blockbuster",
  "A Disgruntled Data Center Employee", "A Low-Battery Warning",
  "An Unpaid Intern", "The Sock Monster", "The Cryptkeeper",
  "A Microwave at 3 AM", "The Guy Behind You", "A Highly Suspicious Alpaca",
];

function isGuestNow() { return typeof isGuestMode === "function" && isGuestMode(); }
// Default OFF for signed-in users (only an explicit "1" turns it on) — guests stay forced
// on regardless, no stored guest-side choice involved (see helpers.js's isAnonMode(), the
// migration from the old shared "np-anon" key lives there too).
let npAnonMode = isAnonMode();
(function initAnonBtn() {
  const btn = document.getElementById("anon-btn");
  if (!btn) return;
  if (npAnonMode) btn.classList.add("active");
  btn.addEventListener("click", () => {
    if (isGuestNow()) return; // guests: forced on, toggle inert
    npAnonMode = !npAnonMode;
    try { localStorage.setItem("np-anon-auth", npAnonMode ? "1" : "0"); } catch {}
    // Clear cache so each toggle gives a fresh set of random names (prevents identity matching)
    if (typeof clearAnonCache === "function") clearAnonCache();
    btn.classList.toggle("active", npAnonMode);
    const inner = document.querySelector("#np-ticker .np-ticker-inner");
    if (inner && npEntries.length > 0) inner.innerHTML = entryHTML(npEntries[npCurrentIdx]);
    if (npExpanded) { renderNpExpandedOthers(npEntries); renderNpExpandedCurrent(npEntries); }
    if (typeof applyAnonToInsights === "function") applyAnonToInsights();
  });
  // On login/logout, resync: a guest always shows "active" (forced); a newly-signed-in
  // user goes back to reflecting their own np-anon-auth preference instead of the forced state.
  document.addEventListener("mq-auth-changed", () => {
    npAnonMode = isGuestNow() || localStorage.getItem("np-anon-auth") === "1";
    btn.classList.toggle("active", npAnonMode);
  });
})();

function anonName() {
  return ANON_NAMES[Math.floor(Math.random() * ANON_NAMES.length)];
}

// Keep live bar in sync when anon names rotate (60s timer in app.js)
document.addEventListener("anon-rotate", () => {
  const inner = document.querySelector("#np-ticker .np-ticker-inner");
  if (inner && npEntries.length > 0) inner.innerHTML = entryHTML(npEntries[npCurrentIdx]);
  if (npExpanded) { renderNpExpandedOthers(npEntries); renderNpExpandedCurrent(npEntries); }
});

// ── Stable per-session identity ──────────────────────────────────────
// A user can have multiple concurrent streams from the same platform (or several
// platforms at once), so the marquee's identity for one entry can't just be "user +
// platform" — it has to be the actual session/connection. Prefer whatever stable id the
// platform itself provides (survives a track/episode change within the same session);
// fall back to a composite of fields that at least survive a title change when no real
// session id is available (client+device+ip narrows to "same user, same connection" in
// practice, since two genuinely concurrent streams are almost always different apps/
// devices).
function streamKey(e) {
  if (e.svcId === "plex") {
    if (e.plexSessionId)  return `plex:sid:${e.plexSessionId}`;
    if (e.plexSessionKey) return `plex:sk:${e.plexSessionKey}`;
  } else if (e.svcId === "jellyfin" && e.jellyfinSessionId) {
    return `jellyfin:sid:${e.jellyfinSessionId}`;
  } else if (e.svcId === "abs" && e.sessionId) {
    return `abs:sid:${e.sessionId}`;
  } else if (e.svcId?.startsWith("app-") && e.sessionId) {
    return `${e.svcId}:sid:${e.sessionId}`;
  }
  return `${e.svcId}:fb:${e.user || ""}:${e.client || ""}:${e.device || ""}:${e.ip || ""}`;
}

// Content-only signature for one entry — deliberately excludes viewOffset/duration (which
// tick constantly) so a bare progress update doesn't look like a content change. Used to
// gate in-place text/thumb refreshes (updateNpEntryContent) separately from the coarser
// "did the SET of active sessions change" check in _doUpdateNowPlayingBar.
function npEntryContentSig(e) {
  return e ? `${e.title}:${e.thumb}:${e.state}:${e.mediaType}:${e.user}:${e.client}:${e.device}` : "";
}

// ── Ticker entry rendering ───────────────────────────────────────────
function entryHTML(e, includeClient = false) {
  const meta    = svcMeta[e.svcId] || { name: e.svcId, color: "var(--text-hi)", rgb: "41,171,226" };
  // The "Plex"/"Jellyfin"/"ABS" label always shows that platform's own identity color,
  // regardless of content type — only the icon/row-accent (streamAccentRGB, used
  // elsewhere in this file) shifts for music/audiobooks.
  const svcColor = meta.color;
  const isAudio = e.mediaType === "music" || e.mediaType === "audiobook";
  const verb    = isAudio ? "listening to" : "watching";
  const rawUser = e.user || "Someone";
  const user    = typeof maskedUser === "function"
    ? escapeHtml(maskedUser(rawUser))
    : (npAnonMode ? anonName() : escapeHtml(rawUser));
  const title  = escapeHtml(e.title || "Unknown");
  // Device (e.g. "Roku Ultra Main") only prints when it says something the client name
  // (e.g. "Plex for Roku") doesn't already — same physical device reported under both
  // fields is common (Jellyfin's Client/DeviceName, Plex's Player.product/.title), and
  // "via Plex for Roku on Plex for Roku" is just noise.
  const hasClient = includeClient && e.client;
  const showDevice = hasClient && e.device && e.device.toLowerCase() !== e.client.toLowerCase();
  const client = hasClient
    ? ` <span class="np-entry-via">via</span> <span class="np-entry-client">${escapeHtml(e.client)}</span>` +
      (showDevice ? ` <span class="np-entry-via">on</span> <span class="np-entry-client">${escapeHtml(e.device)}</span>` : "")
    : "";
  // Expanded rows (includeClient) read "Name is watching Title via Client" — client
  // comes after the title there. The compact ticker never passes includeClient, so its
  // "Name is watching — Title" shape is untouched.
  if (includeClient) {
    return `<span class="np-entry"><span class="np-entry-svc" style="color:${svcColor}">${meta.name}</span>&ensp;<strong>${user}</strong> is ${verb} <em>${title}</em>${client}</span>`;
  }
  return `<span class="np-entry"><span class="np-entry-svc" style="color:${svcColor}">${meta.name}</span>&ensp;<strong>${user}</strong> is ${verb} — <em>${title}</em></span>`;
}

function showNpEntry(idx) {
  const ticker = document.getElementById("np-ticker");
  const thumb  = document.getElementById("np-thumb");
  const iconEl = document.getElementById("np-icon");
  const e = npEntries[idx];
  if (!ticker || !e) return;

  const prevSlides = [...ticker.querySelectorAll(".np-ticker-slide:not(.np-exit)")];
  const transitioning = prevSlides.length > 0;

  const targetThumbSrc = e.thumb ? new URL(e.thumb, window.location.href).href : "";
  const sameThumb = e.thumb && (thumb.src === targetThumbSrc) && (thumb.style.display !== "none");

  prevSlides.forEach(prev => {
    prev.classList.add("np-exit");
    setTimeout(() => { if (prev.parentNode) prev.remove(); }, 300);
  });
  if (transitioning && iconEl) {
    iconEl.classList.remove("np-slide-in");
    iconEl.classList.add("np-slide-out");
  }
  if (transitioning && !sameThumb) {
    thumb.classList.remove("np-slide-in");
    thumb.classList.add("np-slide-out");
  }

  const slide = document.createElement("div");
  slide.className = "np-ticker-slide";
  if (transitioning) slide.style.animationDelay = "0.34s";
  const inner = document.createElement("div");
  inner.className = "np-ticker-inner";
  inner.innerHTML = entryHTML(e);
  slide.appendChild(inner);
  const shimmer = document.createElement("span");
  shimmer.className = "np-ticker-shimmer";
  slide.appendChild(shimmer);
  ticker.appendChild(slide);

  requestAnimationFrame(() => {
    const overflow = inner.scrollWidth - slide.clientWidth;
    const scrolling = overflow > 4;
    ticker.classList.toggle("np-ticker-fade", scrolling);
    if (scrolling) {
      const isLoop = npEntries.length === 1;
      inner.style.setProperty("--np-scroll-dist", `-${overflow + 8}px`);
      inner.style.setProperty("--np-scroll-duration", npScrollDuration(overflow, isLoop));
      inner.classList.add(isLoop ? "np-scroll-loop" : "np-scroll");
    }
  });

  updateNpProgressSliver(e);
  renderNpDots();

  const updateVisuals = () => {
    if (iconEl) {
      // Icon is the accent/highlight (like the row-strip in expanded rows), not the
      // brand label — content-aware color, consistent with renderNpExpanded's icon.
      // Paused mirrors the expanded row treatment: gray instead of platform color,
      // animation frozen (is-paused, below) instead of bouncing/scrolling in place.
      const isPaused = e.state === "paused";
      iconEl.innerHTML = mediaIconHTML(e.mediaType, isPaused ? "var(--text-lo)" : streamAccentCSSColor(e.svcId, e.mediaType));
      iconEl.classList.toggle("is-paused", isPaused);
      iconEl.classList.remove("np-slide-out");
      void iconEl.offsetWidth;
      iconEl.classList.add("np-slide-in");
    }

    if (e.thumb) {
      if (thumb.src !== targetThumbSrc) {
        thumb.src = e.thumb;
      }
      thumb.style.display = "";
    } else {
      thumb.style.display = "none";
    }
    if (!sameThumb) {
      thumb.classList.remove("np-slide-out");
      void thumb.offsetWidth;
      if (e.thumb) { thumb.classList.add("np-slide-in"); }
    }
    thumb.classList.toggle("is-paused", e.state === "paused");
  };

  if (transitioning) {
    setTimeout(updateVisuals, 340);
  } else {
    updateVisuals();
  }
}

// In-place sibling to showNpEntry() — reuses the existing .np-ticker-slide/.np-ticker-inner
// node instead of creating a new one, so a track change within the SAME session (same
// streamKey()) updates text/thumb without the vertical slide-in/out transition, without
// disturbing npCurrentIdx/the rotation timer, and without the horizontal scroll animation's
// continuity being any more disrupted than the text itself actually changing requires.
function updateNpEntryContent(idx) {
  const ticker = document.getElementById("np-ticker");
  const thumb  = document.getElementById("np-thumb");
  const iconEl = document.getElementById("np-icon");
  const e = npEntries[idx];
  if (!ticker || !e) return;

  const slide = ticker.querySelector(".np-ticker-slide:not(.np-exit)");
  const inner = slide?.querySelector(".np-ticker-inner");
  if (!slide || !inner) { showNpEntry(idx); return; } // defensive — shouldn't happen

  inner.classList.remove("np-scroll", "np-scroll-loop");
  inner.innerHTML = entryHTML(e);
  requestAnimationFrame(() => {
    const overflow = inner.scrollWidth - slide.clientWidth;
    const scrolling = overflow > 4;
    ticker.classList.toggle("np-ticker-fade", scrolling);
    if (scrolling) {
      const isLoop = npEntries.length === 1;
      inner.style.setProperty("--np-scroll-dist", `-${overflow + 8}px`);
      inner.style.setProperty("--np-scroll-duration", npScrollDuration(overflow, isLoop));
      inner.classList.add(isLoop ? "np-scroll-loop" : "np-scroll");
    }
  });

  if (iconEl) {
    const isPaused = e.state === "paused";
    iconEl.innerHTML = mediaIconHTML(e.mediaType, isPaused ? "var(--text-lo)" : streamAccentCSSColor(e.svcId, e.mediaType));
    iconEl.classList.toggle("is-paused", isPaused);
  }

  const targetThumbSrc = e.thumb ? new URL(e.thumb, window.location.href).href : "";
  const sameThumb = e.thumb && thumb.src === targetThumbSrc && thumb.style.display !== "none";
  if (!sameThumb) {
    thumb.classList.remove("np-slide-in");
    thumb.classList.add("np-slide-out");
    setTimeout(() => {
      if (e.thumb) { thumb.src = e.thumb; thumb.style.display = ""; }
      else { thumb.style.display = "none"; }
      thumb.classList.remove("np-slide-out");
      void thumb.offsetWidth;
      if (e.thumb) thumb.classList.add("np-slide-in");
    }, 300); // matches .np-ticker-slide.np-exit's existing 0.3s duration
  }
  thumb.classList.toggle("is-paused", e.state === "paused");

  updateNpProgressSliver(e);
}

function stopTicker() {
  clearInterval(npTickerTimer);
  npTickerTimer = null;
}

// Rotation timer for multi-entry cycling — extracted so a manual dot-click can
// restart it cleanly without duplicating the interval/guard logic.
function startNpRotationTimer() {
  stopTicker();
  if (npEntries.length > 1) {
    npTickerTimer = setInterval(() => {
      // Panel expanded: every stream is already listed in full below, so auto-cycling
      // which one the compact "current" row highlights on top of that is just noise —
      // pause advancing (the interval itself keeps running on schedule; toggleNpExpand
      // gives it a fresh 8s count on collapse rather than firing on whatever phase it
      // happened to be on while paused).
      if (npHovered || npExpanded) return;
      npCurrentIdx = (npCurrentIdx + 1) % npEntries.length;
      npCurrentKey = streamKey(npEntries[npCurrentIdx]);
      npCurrentContentSig = npEntryContentSig(npEntries[npCurrentIdx]);
      showNpEntry(npCurrentIdx);
    }, 8000);
  }
}

// Multi-entry position dots (compact bar) — mirrors casting.js's dot carousel.
function renderNpDots() {
  const dotsEl = document.getElementById("np-dots");
  if (!dotsEl) return;
  if (npEntries.length < 2) { dotsEl.innerHTML = ""; return; }
  if (dotsEl.children.length !== npEntries.length) {
    dotsEl.innerHTML = npEntries.map((e, i) =>
      `<div class="np-dot-pip" data-idx="${i}" style="--np-dot-rgb:${streamAccentCSSVar(e.svcId, e.mediaType)}"></div>`
    ).join("");
    dotsEl.querySelectorAll(".np-dot-pip").forEach(d => {
      d.addEventListener("click", ev => {
        ev.stopPropagation();
        const idx = parseInt(d.dataset.idx, 10);
        if (isNaN(idx) || idx === npCurrentIdx) return;
        npCurrentIdx = idx;
        npCurrentKey = streamKey(npEntries[idx]);
        npCurrentContentSig = npEntryContentSig(npEntries[idx]);
        showNpEntry(idx);
        startNpRotationTimer();
      });
    });
  }
  dotsEl.querySelectorAll(".np-dot-pip").forEach((d, i) => d.classList.toggle("active", i === npCurrentIdx));
}

function updateNowPlayingBar() {
  clearTimeout(npUpdateDebounce);
  npUpdateDebounce = setTimeout(_doUpdateNowPlayingBar, 150);
}

function _doUpdateNowPlayingBar() {
  if (nowPlayingDismissed) {
    // The bar itself stays untouched while dismissed (collapsed into the toolbar's
    // "Live" button) — but that button still claims there's something to revive
    // TO. Without this, it was only ever cleared inside reviveNowPlaying() (i.e.
    // only once actually clicked) — so if the last stream stopped while dismissed,
    // "Live" stayed lit indefinitely until someone clicked it just to find out
    // there was nothing there.
    const entries = [];
    for (const [svcId, streams] of Object.entries(allStreams))
      for (const s of streams) entries.push({ ...s, svcId, viewOffset: liveViewOffset(s) });
    if (!entries.length && Date.now() - npLoadTime > NP_STARTUP_GRACE_MS) {
      npFadeOutReviveButton(document.getElementById("np-revive-btn"));
      try { localStorage.removeItem("np-dismissed"); } catch {}
      nowPlayingDismissed = false;
      npKeyOrder = [];
      npEntries = [];
    }
    return;
  }
  const bar    = document.getElementById("now-playing-bar");
  const ticker = document.getElementById("np-ticker");
  if (!bar) return;

  const entries = [];
  for (const [svcId, streams] of Object.entries(allStreams))
    for (const s of streams) entries.push({ ...s, svcId, viewOffset: liveViewOffset(s) });

  // Live update detailed stream overlay — matched by stable streamKey() (not
  // svcId+user+title) so a track/episode change within the same session doesn't look
  // like the stream disappeared.
  if (activeDetailStream) {
    const activeKey = streamKey(activeDetailStream);
    const updated = entries.find(s => streamKey(s) === activeKey);
    if (updated) {
      if (npEntryContentSig(updated) !== npEntryContentSig(activeDetailStream)) {
        // Title/thumb actually changed — nearly everything in the popup is title-derived
        // (poster, Seerr/Tautulli/ABS metadata, overview, links), so rebuild its content
        // in place rather than patching individual fields.
        refreshStreamDetailContent(updated);
      } else {
        activeDetailStream.state = updated.state;
        activeDetailStream.viewOffset = updated.viewOffset;
        activeDetailStream.duration = updated.duration;

        const streamRow = document.querySelector(".np-detail-stream-row");
        if (streamRow) {
          const badge = streamRow.querySelector(".np-detail-state-badge");
          if (updated.state === "paused") {
            if (!badge) {
              const newBadge = document.createElement("span");
              newBadge.className = "np-detail-state-badge";
              newBadge.textContent = "Paused";
              streamRow.appendChild(newBadge);
            }
          } else {
            if (badge) badge.remove();
          }
        }
        updateProgressRing(activeDetailStream);
        updateDetailMediaIcons(activeDetailStream);
      }
    } else {
      closeStreamDetail();
    }
  }

  // Live update maps if open
  if (window.MarqueeMap) {
    window.MarqueeMap.update();
  }

  // Live update Now Casting mode if open — without this its item list would be a one-time
  // snapshot taken when it opened, so a stream starting/stopping while casting is open
  // would never show.
  window._castingRefresh?.();

  if (!entries.length) {
    bar.classList.remove("visible");
    stopTicker();
    clearInterval(npBarProgressTick); npBarProgressTick = null;
    if (ticker) ticker.innerHTML = "";
    npKeyOrder = [];
    npEntries = [];
    npCurrentKey = null;
    npCurrentContentSig = "";
    renderNpDots();
    if (npExpanded) updateNpExpandedPanel(npEntries);
    return;
  }

  // Keyed diff: the only thing that should ever trigger a visible slide transition is the
  // entry currently SHOWN actually ending. A stream starting/stopping elsewhere in the
  // list updates state silently (dots, expanded panel, rotation pool) without touching the
  // visible slide or its scroll animation.
  const prevKeyOrder = npKeyOrder;
  const prevVisibleIdx = npCurrentKey ? prevKeyOrder.indexOf(npCurrentKey) : -1;

  const rawKeyOrder = entries.map(streamKey);
  // De-dupe any within-render collisions (two concurrent same-user/platform streams that
  // both lack a real session id AND share client/device/ip) so nothing silently merges —
  // no worse than today's baseline, which has zero stable identity for anyone.
  const seenKeys = new Map();
  const newKeyOrder = rawKeyOrder.map(k => {
    const n = seenKeys.get(k) || 0;
    seenKeys.set(k, n + 1);
    return n > 0 ? `${k}#${n}` : k;
  });
  const newKeySet = new Set(newKeyOrder);

  npKeyOrder = newKeyOrder;
  npEntries  = entries;

  const visibleEntryEnded = npCurrentKey !== null && !newKeySet.has(npCurrentKey);
  const isFirstRender = !ticker.querySelector(".np-ticker-slide:not(.np-exit)");

  // Resolve npCurrentIdx/npCurrentKey for the NEW entries array BEFORE anything renders
  // against them — including renderNpDots/updateNpExpandedPanel below, both of which read
  // npCurrentIdx to know which row/dot is "current". Doing that resolution AFTER those
  // calls (as this used to) let them read entries[] at a STALE index left over from the
  // previous array's shape: e.g. adding a second Plex stream while a Jellyfin stream was
  // showing shifts array positions (Plex entries always iterate before Jellyfin's), so the
  // stale index could momentarily resolve to the NEW stream instead of the actual current
  // one — showing the wrong entry as "current" (visible in both the new row's spot AND the
  // current slot) until some unrelated later update happened to correct it.
  const idx = (visibleEntryEnded || isFirstRender)
    // What the user is looking at genuinely disappeared (or nothing's been shown yet).
    // Land on whatever now occupies roughly the same rotation position, so the bar
    // "advances" rather than jumping back to the start.
    ? Math.min(prevVisibleIdx === -1 ? 0 : prevVisibleIdx, entries.length - 1)
    // Visible entry survived — just reindex (array order may have shifted).
    : newKeyOrder.indexOf(npCurrentKey);
  npCurrentIdx = idx;
  npCurrentKey = newKeyOrder[idx];

  renderNpDots();
  updateNpExpandedPanel(npEntries); // keyed row reconciliation — safe whether expanded or not

  if (visibleEntryEnded || isFirstRender) {
    npCurrentContentSig = npEntryContentSig(entries[idx]);
    showNpEntry(idx); // handles old-slide exit + new-slide enter itself, no DOM wipe needed
    startNpRotationTimer();
  } else {
    // Patch content in place only if it actually changed.
    const newSig = npEntryContentSig(entries[idx]);
    if (newSig !== npCurrentContentSig) {
      updateNpEntryContent(idx);
      npCurrentContentSig = newSig;
    }
    updateNpProgressSliver(entries[idx]);
    const wasMulti = npTickerTimer !== null, isMulti = entries.length > 1;
    if (wasMulti !== isMulti) startNpRotationTimer(); // only on the 1↔multi threshold
  }

  startNpBarProgressTick();
  npShowBar(bar);
}

