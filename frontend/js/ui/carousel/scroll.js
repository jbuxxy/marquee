// ════════════════════════════════════════════════════════════════════
// SHARED CAROUSEL SCROLL/KEYBOARD/DRAG MECHANICS (all 4 carousels)
// ════════════════════════════════════════════════════════════════════
// Generic scroll-track behavior consumed by every carousel — Recently Added
// (js/ui/carousel/recently-added.js), Recent Requests + Coming Soon
// (js/feature/requests.js), and New Recommendations (js/feature/recommendations.js).
// None of this is carousel-specific; it only knows about track element ids.

// Advance by however many cards actually fit in the track's viewport, instead of a fixed
// px jump — a flat 300px feels arbitrary on both a narrow phone (too far) and a wide
// desktop viewport (too little). Falls back to the old 300px only if the track has no
// children yet (defensive — every real call site has already rendered by the time a user
// could click an arrow).
function carouselScrollStep(track) {
  if (!track || !track.firstElementChild) return 300;
  const cardWidth = track.firstElementChild.getBoundingClientRect().width;
  if (!cardWidth) return 300;
  const gap = 10; // matches the `gap: 10px` hardcoded in .carousel-track/.req-track (cards.css)
  const visibleCount = Math.max(1, Math.floor((track.clientWidth + gap) / (cardWidth + gap)));
  return visibleCount * (cardWidth + gap);
}

function scrollCarousel(dir) {
  const track = document.getElementById("carousel-track");
  track.scrollBy({ left: dir * carouselScrollStep(track), behavior: "smooth" });
}
function scrollReqTrack(dir) {
  const track = document.getElementById("req-track-wrap");
  track.scrollBy({ left: dir * carouselScrollStep(track), behavior: "smooth" });
}
function scrollUpcomingTrack(dir) {
  const track = document.getElementById("upcoming-track-wrap");
  track.scrollBy({ left: dir * carouselScrollStep(track), behavior: "smooth" });
}

// Arrows are only useful once a track actually has more content than fits — otherwise
// they're dead buttons that do nothing on click. Toggled after every render of a track's
// contents and on resize (see the listener below), rather than left to a fixed breakpoint,
// since "does this overflow" depends on both viewport width and how many items loaded.
// Also drives the .h-scroll-fade edge-fade-mask's .at-start/.at-end modifiers on the
// track's fade wrapper (an ancestor for carousel-track/rec-track, the track itself for
// req/upcoming — .closest() covers both) — same overflow-based signal, just also needs to
// be kept live on scroll (see the bound-once listener in initCarouselScrollEnhancements),
// not just render/resize like the arrow visibility alone would need.
function updateNavArrows(trackEl, navEl) {
  if (!trackEl) return;
  if (navEl) navEl.style.display = trackEl.scrollWidth > trackEl.clientWidth + 1 ? "" : "none";
  const fadeEl = trackEl.closest(".h-scroll-fade");
  if (fadeEl) {
    fadeEl.classList.toggle("at-start", trackEl.scrollLeft <= 1);
    fadeEl.classList.toggle("at-end", trackEl.scrollLeft + trackEl.clientWidth >= trackEl.scrollWidth - 1);
  }
}
function updateAllNavArrows() {
  updateNavArrows(document.getElementById("carousel-track"), document.getElementById("carousel-nav"));
  updateNavArrows(document.getElementById("upcoming-track-wrap"), document.getElementById("upcoming-nav"));
  updateNavArrows(document.getElementById("req-track-wrap"), document.getElementById("req-nav"));
  updateNavArrows(document.getElementById("rec-track"), document.getElementById("rec-nav"));
}
let _navArrowResizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(_navArrowResizeTimer);
  _navArrowResizeTimer = setTimeout(updateAllNavArrows, 150);
});

// ── Shared scroll-track enhancements (all 4 carousels) ─────────────────────────────────
// Keyboard nav: one listener keyed off document.activeElement, since all 4 tracks carry
// tabindex="0" (index.html) — routes the key event to whichever track is actually focused,
// instead of a single carousel always scrolling regardless of focus.
// Wrapped in closures (not passed directly) so this object can be built before
// recommendations.js — which defines scrollRecTrack — has even loaded (index.html script
// order); the actual lookup of each function only happens lazily, on keydown.
const KEYBOARD_SCROLL_TARGETS = {
  "carousel-track":      dir => scrollCarousel(dir),
  "req-track-wrap":      dir => scrollReqTrack(dir),
  "upcoming-track-wrap": dir => scrollUpcomingTrack(dir),
  "rec-track":           dir => scrollRecTrack(dir),
};
document.addEventListener("keydown", e => {
  if (document.activeElement.tagName === "INPUT") return;
  const scrollFn = KEYBOARD_SCROLL_TARGETS[document.activeElement.id];
  if (!scrollFn) return;
  if (e.key === "ArrowLeft")  { e.preventDefault(); scrollFn(-1); }
  if (e.key === "ArrowRight") { e.preventDefault(); scrollFn(1); }
});

// Desktop mouse click-drag scrolling — native touch/trackpad scroll already works, this
// just adds the same for a plain mouse. Bound once to the track container itself (not
// cards), so it survives every innerHTML re-render each carousel does on refresh.
function enableDragScroll(trackEl) {
  if (!trackEl) return;
  let isDown = false, startX = 0, startScroll = 0, dragged = false;
  const DRAG_THRESHOLD = 5;
  trackEl.addEventListener("mousedown", e => {
    if (e.button !== 0) return;
    isDown = true; dragged = false;
    startX = e.pageX; startScroll = trackEl.scrollLeft;
  });
  window.addEventListener("mousemove", e => {
    if (!isDown) return;
    const dx = e.pageX - startX;
    if (Math.abs(dx) > DRAG_THRESHOLD) { dragged = true; trackEl.classList.add("dragging"); }
    if (dragged) trackEl.scrollLeft = startScroll - dx;
  });
  window.addEventListener("mouseup", () => {
    if (!isDown) return;
    isDown = false;
    trackEl.classList.remove("dragging");
    if (dragged) {
      // A mousedown+mousemove+mouseup sequence still fires a native click on mouseup —
      // swallow just that one click (capture phase, so it runs before both the card's own
      // <a> navigation and deeplink.js's delegated click listener) so a real drag doesn't
      // also trigger the card underneath the cursor.
      const suppressClick = ev => { ev.stopPropagation(); ev.preventDefault(); trackEl.removeEventListener("click", suppressClick, true); };
      trackEl.addEventListener("click", suppressClick, true);
    }
  });
}

function initCarouselScrollEnhancements() {
  const tracks = [
    document.getElementById("carousel-track"),
    document.getElementById("req-track-wrap"),
    document.getElementById("upcoming-track-wrap"),
    document.getElementById("rec-track"),
  ];
  for (const track of tracks) {
    if (!track) continue;
    enableDragScroll(track);
    // Arrow visibility only needs recomputing on render/resize (overflow-based), but the
    // edge fade-mask's .at-start/.at-end also needs to track scroll position itself —
    // passing null skips the arrow-visibility half of updateNavArrows and only updates the
    // fade classes.
    track.addEventListener("scroll", () => updateNavArrows(track, null));
  }
}
initCarouselScrollEnhancements();

