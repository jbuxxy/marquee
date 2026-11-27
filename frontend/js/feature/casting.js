// ════════════════════════════════════════════════════════════════════
// NOW CASTING FULLSCREEN MODE — Shift+F, desktop only
// ════════════════════════════════════════════════════════════════════
(function() {
  const overlay    = document.getElementById("casting-overlay");
  const bg         = document.getElementById("casting-bg");
  const poster     = document.getElementById("casting-poster");
  const titleEl    = document.getElementById("casting-title");
  const metaEl     = document.getElementById("casting-meta");
  const dotsEl     = document.getElementById("casting-dots");
  const closeBtn   = document.getElementById("casting-close");
  if (!overlay) return;

  let castingOpen   = false;
  let castingIdx    = 0;
  let castingTimer  = null;
  let castingItems  = [];

  function open() {
    castingItems = collectItems();
    if (!castingItems.length) return;
    castingIdx = 0;
    overlay.classList.add("open");
    overlay.removeAttribute("aria-hidden");
    castingOpen = true;
    show(0);
    castingTimer = setInterval(() => {
      castingIdx = (castingIdx + 1) % castingItems.length;
      show(castingIdx);
    }, 10000);
  }

  function close() {
    castingOpen = false;
    overlay.classList.remove("open");
    overlay.setAttribute("aria-hidden", "true");
    clearInterval(castingTimer);
  }

  // Re-pull the live stream list (called from nowplaying.js's own update cycle, not just
  // the 10s auto-advance timer) so a stream starting/stopping while casting is open is
  // reflected immediately instead of the item list staying frozen at whatever was playing
  // when the overlay first opened.
  function refreshCastingItems() {
    if (!castingOpen) return;
    const fresh = collectItems();
    if (!fresh.length) { close(); return; }
    const current = castingItems[castingIdx];
    // Matched by the stable per-session key (not title), so a track/episode change keeps
    // the same stream on screen instead of jumping back to the first item.
    let newIdx = current ? fresh.findIndex(it => streamKey(it) === streamKey(current)) : -1;
    if (newIdx === -1) newIdx = 0;
    const changed = newIdx !== castingIdx || !current || fresh.length !== castingItems.length
      || npEntryContentSig(fresh[newIdx]) !== npEntryContentSig(current);
    castingItems = fresh;
    castingIdx = newIdx;
    // Every now-playing update (at least every 10s) used to call show(), restarting the
    // poster animation and rebuilding the dots even when nothing on screen changed.
    if (changed) show(castingIdx);
  }
  window._castingRefresh = refreshCastingItems;

  function show(idx) {
    const item = castingItems[idx];
    if (!item) return;

    // Poster + blurred bg
    if (item.thumb) {
      poster.src = item.thumb;
      poster.style.display = "";
      bg.style.backgroundImage = `url('${item.thumb}')`;
    } else {
      poster.style.display = "none";
      bg.style.backgroundImage = "none";
    }

    titleEl.textContent = item.title || "—";
    const displayUser = item.user ? maskedUser(item.user) : null;
    metaEl.textContent = [item.svc, displayUser ? `Watched by ${displayUser}` : ""].filter(Boolean).join(" · ");

    // Dot indicators
    dotsEl.innerHTML = castingItems.map((_, i) =>
      `<div class="casting-dot${i === idx ? " active" : ""}"></div>`
    ).join("");
    dotsEl.querySelectorAll(".casting-dot").forEach((d, i) => {
      d.addEventListener("click", () => { clearInterval(castingTimer); castingIdx = i; show(i); });
    });

    // Reset poster animation
    poster.style.animation = "none";
    void poster.offsetWidth;
    poster.style.animation = "";
  }

  function next() {
    clearInterval(castingTimer);
    castingIdx = (castingIdx + 1) % castingItems.length;
    show(castingIdx);
  }
  function prev() {
    clearInterval(castingTimer);
    castingIdx = (castingIdx - 1 + castingItems.length) % castingItems.length;
    show(castingIdx);
  }

  function collectItems() {
    if (typeof allStreams === "undefined") return [];
    const out = [];
    const svcNames = { plex: "Plex", jellyfin: "Jellyfin", abs: "ABS" };
    for (const [svcId, streams] of Object.entries(allStreams)) {
      for (const s of streams) {
        out.push({ ...s, svcId, svc: svcNames[svcId] || svcId });
      }
    }
    return out;
  }

  closeBtn.addEventListener("click", close);

  // Expose toggle for command palette (keyboard dispatch doesn't work when input has focus)
  window._castingToggle = () => castingOpen ? close() : open();

  // Re-render current item when anon is toggled while casting is open
  document.getElementById("anon-btn")?.addEventListener("click", () => {
    if (castingOpen) show(castingIdx);
  });

  document.addEventListener("keydown", e => {
    if (e.shiftKey && e.key === "F" && !e.target.matches("input,textarea")) {
      castingOpen ? close() : open();
    }
    if (e.key === "Escape" && castingOpen) close();
    if ((e.key === "ArrowRight" || e.key === "ArrowDown") && castingOpen) next();
    if ((e.key === "ArrowLeft" || e.key === "ArrowUp") && castingOpen) prev();
  });

  // Swipe left/right to advance on mobile, where there's no keyboard for the arrow-key nav above.
  let touchStartX = null, touchStartY = null;
  overlay.addEventListener("touchstart", e => {
    if (!castingOpen || e.touches.length !== 1) return;
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
  }, { passive: true });
  overlay.addEventListener("touchend", e => {
    if (!castingOpen || touchStartX === null) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - touchStartX;
    const dy = t.clientY - touchStartY;
    touchStartX = null; touchStartY = null;
    if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.5) return; // require a mostly-horizontal swipe
    if (dx < 0) next(); else prev();
  }, { passive: true });
})();
