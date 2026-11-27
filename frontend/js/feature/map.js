// ════════════════════════════════════════════════════════════════════
// LIVE MAP — orchestrator (panel open/close, drag-resize, mode switching, shared
// helpers). Geo mode lives in js/map/geo.js, the orbit/radar/matrix network
// visualizations live in js/map/network.js — both loaded right after this file and
// both reach back into this file's cross-file state via window.MarqueeMap._shared and
// its exposed helper functions, mirroring the window.MarqueeWaveform._shared pattern
// js/ui/waveform.js already uses for its own per-style modules.
// ════════════════════════════════════════════════════════════════════
(function() {
  const btn       = document.getElementById("np-map-btn");
  const panel     = document.getElementById("np-map-panel");
  const closeBtn  = document.getElementById("np-map-close");
  const statusEl  = document.getElementById("np-map-status");
  const container = document.getElementById("np-map-container");
  if (!btn || !panel) return;

  // Cross-file mutable state — read/written from js/map/geo.js and/or js/map/network.js
  // as window.MarqueeMap._shared.<field>. Grouped here for readability, not encapsulation.
  const _shared = {
    mapOpen: false,
    activeMode: "geo",
    leafletMap: null,
    tileLayer: null,
    activeInspectPopup: null,       // { popup, buildContent } — for live anon-mode updates
    expandedNetGroups: new Set(),   // Track expanded group indices on network canvas
    labelsLayer: null,              // DOM overlay div for stream label chips (network mode)
    matrixNodeMap: new Map(),       // streamKey -> node state (network/matrix mode)
    matrixCardEls: new Map(),       // streamKey -> DOM data-card element (network/matrix mode)
    orbitLabelEls: new Map(),       // streamIdx -> chip element (network/orbit mode)
    orbitParts: new Map(),          // "origIdx:slot" -> { t, speed } pulse phase (network/orbit mode)
    lastStreamCount: -1,
    cachedHome: null,               // { lat, lon, city, country } — populated by geo render
    cachedGeoData: {},              // ip -> { lat, lon, city, country } — populated by geo render
  };

  // Orchestrator-only local state (not needed outside this file)
  let geoDiv = null;        // Dedicated child div for Leaflet — keeps Leaflet from adding
                             // .leaflet-container to the container itself, which would
                             // break querySelector hiding.
  let arcCanvas  = null;
  let arcRAF     = null;
  let arcResizeObs = null;
  let arcParticles = new Map(); // stable key -> { t, speed } pulse phase (geo/Leaflet arcs)


  const GEO_PULSE_EPOCH = Date.now();
  function applyPulseContinuity(marker, selector, periodSec) {
    const el = marker.getElement();
    if (!el) return;
    const target = selector ? el.querySelector(selector) : el;
    if (!target) return;
    const elapsed = (Date.now() - GEO_PULSE_EPOCH) / 1000;
    target.style.animationDelay = `${(-(elapsed % periodSec)).toFixed(3)}s`;
  }


  // Delegates to nowplaying.js's streamAccentRGB() (audiobook→purple, music→green
  // except Plex stays gold, else platform color) — one shared rule instead of map.js
  // and the marquee each maintaining their own slightly different color logic. Paused
  // is checked here, ahead of that delegation, so every caller (network.js's nodes/
  // arcs/particles, this file's own geo-arc particles) gets the marquee's paused-gray
  // treatment for free with no per-call-site changes.
  function streamColorRGB(stream, fallback) {
    if (!stream) return fallback;
    if (stream.state === "paused") return PAUSED_RGB;
    return streamAccentRGB(stream.svcId, stream.mediaType, fallback);
  }

  // Stable per-stream identity for Matrix mode — a stream's array index shifts
  // whenever another stream starts/ends, so node position/drag state is keyed by
  // this instead, letting a periodic refresh reconcile in place rather than respawn.
  function matrixStreamKey(s) {
    return `${s.svcId || ""}|${s.plexKey || s.jellyfinKey || s.absKey || ""}|${s.user || ""}|${s.title || ""}`;
  }

  function getOrCreateGeoDiv() {
    if (!geoDiv) {
      geoDiv = document.createElement("div");
      geoDiv.id = "np-geo-div";
      geoDiv.style.cssText = "position:absolute;inset:0;z-index:1;";
      container.appendChild(geoDiv);
    }
    return geoDiv;
  }

  function showGeo()     { if (geoDiv) geoDiv.style.display = ""; }
  function hideGeo()     { if (geoDiv) geoDiv.style.display = "none"; }
  function showCanvas()  { const c = document.getElementById("np-network-canvas"); if (c) c.style.display = ""; }
  function hideCanvas()  {
    const c = document.getElementById("np-network-canvas"); if (c) c.style.display = "none";
    if (_shared.labelsLayer) _shared.labelsLayer.style.display = "none";
    // Leaving network mode entirely (switching to geo) — proper teardown of both the
    // DOM chips and their tracking map is fine here since this is a deliberate mode
    // switch, not a periodic background refresh.
    _shared.orbitLabelEls.forEach(el => el.remove());
    _shared.orbitLabelEls.clear();
    _shared.orbitParts.clear();
    _shared.matrixCardEls.forEach(el => el.remove());
    _shared.matrixCardEls.clear();
    _shared.matrixNodeMap.clear();
  }

  // ── Mode toggle buttons ──────────────────────────────────────────
  document.querySelectorAll(".np-map-mode-btn").forEach(b => {
    b.addEventListener("click", () => {
      document.querySelectorAll(".np-map-mode-btn").forEach(x => x.classList.remove("active"));
      b.classList.add("active");
      _shared.activeMode = b.dataset.mode;
      if (_shared.mapOpen) renderMode();
    });
  });

  // ── Open / Close ─────────────────────────────────────────────────
  btn.addEventListener("click", () => {
    if (typeof isGuestMode === "function" && isGuestMode()) return; // Maps on Marquee disabled for guests
    _shared.mapOpen ? close() : open();
  });
  closeBtn.addEventListener("click", close);
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && _shared.mapOpen) close();
  });

  function open() {
    _shared.mapOpen = true;
    _shared.lastStreamCount = -1;
    panel.classList.add("open");
    panel.removeAttribute("aria-hidden");
    btn.classList.add("active");
    setTimeout(() => { if (_shared.mapOpen) renderMode(); }, 430);
  }

  function close() {
    _shared.mapOpen = false;
    panel.classList.remove("open");
    panel.setAttribute("aria-hidden", "true");
    btn.classList.remove("active");
    stopArcAnimation();
    if (_shared.expandedNetGroups.size > 0) {
      _shared.expandedNetGroups.clear();
      // Redraw once with groups collapsed *before* stopping the RAF loop —
      // otherwise the canvas freezes on its last (still-expanded) frame, which
      // then flashes back into view for a moment the next time the map opens.
      if (_shared.activeMode === "network") window.MarqueeMap.renderNetwork();
    }
    window.MarqueeMap.stopNetwork();
    window.MarqueeMap.closeNetworkPopup();
    // Geo mode's own group-expansion state: a wagon-wheel/inspect popup left open when the
    // whole map panel closes never fires its own popup 'remove' handler (that only runs on
    // an actual Leaflet popup close, not the panel just being hidden) — so without this, the
    // marker stays stuck showing "expanded" (CSS class + swapped home icon) next time the
    // map reopens, even though nothing is actually open anymore.
    window.MarqueeMap.closeActiveGeoPopup?.();
  }

  // ── Drag to Resize Map Panel ──────────────────────────────────────
  (function initResize() {
    const header = document.getElementById("np-map-header");
    if (!header) return;

    // Load initial custom height from localStorage if available
    const storedHeight = localStorage.getItem("np-map-height");
    if (storedHeight) {
      const h = parseInt(storedHeight, 10);
      if (h >= 200 && h <= window.innerHeight * 0.9) {
        panel.style.setProperty("--map-height", h + "px");
      }
    }

    // Set cursor style to ns-resize
    header.style.cursor = "ns-resize";

    let startY = 0;
    let startHeight = 0;
    let isResizing = false;

    function onPointerDown(e) {
      if (e.target.closest("button")) return;

      isResizing = true;
      startY = e.clientY || (e.touches && e.touches[0].clientY);

      const computed = window.getComputedStyle(panel);
      startHeight = parseInt(computed.height, 10) || 440;

      const container = document.getElementById("np-map-container");
      if (container) container.style.pointerEvents = "none";

      panel.style.transition = "none";

      document.addEventListener("mousemove", onPointerMove);
      document.addEventListener("mouseup", onPointerUp);
      document.addEventListener("touchmove", onPointerMove, { passive: false });
      document.addEventListener("touchend", onPointerUp);
    }

    function onPointerMove(e) {
      if (!isResizing) return;
      if (e.cancelable) e.preventDefault();

      const currentY = e.clientY || (e.touches && e.touches[0].clientY);
      const deltaY = currentY - startY;
      let newHeight = startHeight - deltaY;

      const minH = 240;
      const maxH = window.innerHeight * 0.85;
      newHeight = Math.max(minH, Math.min(maxH, newHeight));

      panel.style.setProperty("--map-height", newHeight + "px");

      if (_shared.leafletMap) _shared.leafletMap.invalidateSize();
    }

    function onPointerUp() {
      if (!isResizing) return;
      isResizing = false;

      const container = document.getElementById("np-map-container");
      if (container) container.style.pointerEvents = "";

      panel.style.transition = "";

      const computed = window.getComputedStyle(panel);
      const finalHeight = parseInt(computed.height, 10);
      if (finalHeight) {
        localStorage.setItem("np-map-height", finalHeight);
      }

      document.removeEventListener("mousemove", onPointerMove);
      document.removeEventListener("mouseup", onPointerUp);
      document.removeEventListener("touchmove", onPointerMove);
      document.removeEventListener("touchend", onPointerUp);

      if (_shared.leafletMap) {
        setTimeout(() => _shared.leafletMap.invalidateSize(), 50);
      }
    }

    header.addEventListener("mousedown", onPointerDown);
    header.addEventListener("touchstart", onPointerDown, { passive: true });
  })();

  // ── Arc particle animation ───────────────────────────────────────
  // positions: [{ pos: [lat, lon], svcId, mediaType, state }, ...] — one entry per stream.
  function startArcAnimation(homeLat, homeLon, positions) {
    stopArcAnimation();
    const geo = getOrCreateGeoDiv();
    if (!arcCanvas) {
      arcCanvas = document.createElement("canvas");
      arcCanvas.style.cssText = "position:absolute;inset:0;pointer-events:none;z-index:500;";
      geo.appendChild(arcCanvas);
    }
    arcCanvas.style.display = "";

    // Reuse existing phase/speed for streams already in flight (keyed by location +
    // platform + media, with a per-duplicate slot) so pulses don't reset/flicker on
    // every periodic now-playing refresh — only genuinely new streams get a fresh phase.
    const seenKeys = new Set();
    const slotCounts = new Map();
    const particles = positions.map(({ pos, svcId, mediaType, state }) => {
      const baseKey = `${pos[0].toFixed(4)},${pos[1].toFixed(4)}:${svcId}:${mediaType}`;
      const slot = slotCounts.get(baseKey) || 0;
      slotCounts.set(baseKey, slot + 1);
      const key = `${baseKey}:${slot}`;
      seenKeys.add(key);
      let p = arcParticles.get(key);
      if (!p) {
        p = { t: Math.random(), speed: 0.0018 + Math.random() * 0.0022 };
        arcParticles.set(key, p);
      }
      p.to = pos;
      p.color = streamColorRGB({ svcId, mediaType, state }, [41, 171, 226]);
      p.paused = state === "paused";
      return p;
    });
    for (const key of arcParticles.keys()) {
      if (!seenKeys.has(key)) arcParticles.delete(key);
    }

    // Size is tracked by a ResizeObserver rather than read (clientWidth/Height) every
    // frame, and the backing store is DPR-scaled so particles aren't blurry on HiDPI.
    let w = geo.clientWidth || 820, h = geo.clientHeight || 280;
    arcResizeObs?.disconnect();
    arcResizeObs = new ResizeObserver(([e]) => { w = e.contentRect.width || w; h = e.contentRect.height || h; });
    arcResizeObs.observe(geo);
    let lastTs = 0;

    function frame(ts = 0) {
      // ~60fps cap: particle speed is per frame, so 120Hz displays ran it at double speed
      if (ts && ts - lastTs < 15.5) { arcRAF = requestAnimationFrame(frame); return; }
      lastTs = ts;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const bw = Math.round(w * dpr), bh = Math.round(h * dpr);
      if (arcCanvas.width !== bw || arcCanvas.height !== bh) {
        arcCanvas.width  = bw;
        arcCanvas.height = bh;
        arcCanvas.style.width = w + "px";
        arcCanvas.style.height = h + "px";
      }
      const ctx = arcCanvas.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const fromPt = _shared.leafletMap.latLngToContainerPoint([homeLat, homeLon]);
      for (const p of particles) {
        if (!p.paused) p.t = (p.t + p.speed) % 1;
        const toPt   = _shared.leafletMap.latLngToContainerPoint(p.to);
        const alpha  = p.t < 0.15 ? p.t / 0.15 : p.t > 0.82 ? (1 - p.t) / 0.18 : 1;
        const px     = fromPt.x + (toPt.x - fromPt.x) * p.t;
        const py     = fromPt.y + (toPt.y - fromPt.y) * p.t;
        const col    = p.color.join(",");

        // Soft halo + core instead of shadowBlur (a blur pass per particle per frame)
        ctx.fillStyle = `rgba(${col},${(alpha * 0.22).toFixed(2)})`;
        ctx.beginPath(); ctx.arc(px, py, 6.5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = `rgba(${col},${(alpha * 0.95).toFixed(2)})`;
        ctx.beginPath(); ctx.arc(px, py, 2.8, 0, Math.PI * 2); ctx.fill();

        // Trailing tail
        for (let i = 1; i <= 5; i++) {
          const t2 = Math.max(0, p.t - 0.06 * i / 5);
          const tx = fromPt.x + (toPt.x - fromPt.x) * t2;
          const ty = fromPt.y + (toPt.y - fromPt.y) * t2;
          const ta = alpha * (1 - i / 5) * 0.45;
          if (ta <= 0) continue;
          ctx.fillStyle = `rgba(${col},${ta.toFixed(2)})`;
          ctx.beginPath(); ctx.arc(tx, ty, 1.5, 0, Math.PI * 2); ctx.fill();
        }
      }
      arcRAF = requestAnimationFrame(frame);
    }
    frame();
  }

  function stopArcAnimation() {
    if (arcRAF) { cancelAnimationFrame(arcRAF); arcRAF = null; }
    arcResizeObs?.disconnect(); arcResizeObs = null;
    if (arcCanvas) arcCanvas.style.display = "none";
  }

  // ── Route to correct renderer ────────────────────────────────────
  function renderMode() {
    stopArcAnimation();
    window.MarqueeMap.stopNetwork();
    if (_shared.activeMode === "geo") {
      hideCanvas();
      showGeo();
      window.MarqueeMap.renderGeo();
    } else {
      hideGeo();
      showCanvas();
      window.MarqueeMap.renderNetwork();
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // HELPERS
  // ══════════════════════════════════════════════════════════════════

  function collectStreams() {
    if (typeof allStreams === "undefined") return [];
    const out = [];
    for (const [svcId, streams] of Object.entries(allStreams))
      for (const s of streams) out.push({ ...s, svcId });
    return out;
  }

  // maskedUser() is defined globally in app.js (loaded before map.js)
  // isPrivateIP() / geoLookup() are defined globally in geo-utils.js (loaded before map.js)

  function setStatus(msg) { if (statusEl) statusEl.textContent = msg; }

  // Reads env(safe-area-inset-*) in px. There's no direct JS API for it — env() only
  // resolves when consumed by an actual CSS property, so a hidden probe element with
  // that padding is the standard workaround (getComputedStyle then reports real px).
  // Needed because the network canvas draws its own HUD text/buttons with ctx.fillText()
  // at hardcoded pixel offsets from the canvas edges — CSS padding can't reach into canvas
  // content, so those draw calls have to shift themselves inward by these values instead
  // (see network.js's drawRadar() and ensureNetControls()), or they sit right in the
  // rounded-corner/home-indicator dead zone on notched phones.
  let _safeInsetProbe = null;
  const _safeInsetCache = {};
  function safeInset(side) {
    if (!_safeInsetProbe) {
      _safeInsetProbe = document.createElement("div");
      _safeInsetProbe.style.cssText =
        "position:fixed; inset:0; visibility:hidden; pointer-events:none; " +
        "padding-top:env(safe-area-inset-top,0px); padding-right:env(safe-area-inset-right,0px); " +
        "padding-bottom:env(safe-area-inset-bottom,0px); padding-left:env(safe-area-inset-left,0px);";
      document.body.appendChild(_safeInsetProbe);
      const refresh = () => {
        const cs = getComputedStyle(_safeInsetProbe);
        _safeInsetCache.top    = parseFloat(cs.paddingTop)    || 0;
        _safeInsetCache.right  = parseFloat(cs.paddingRight)  || 0;
        _safeInsetCache.bottom = parseFloat(cs.paddingBottom) || 0;
        _safeInsetCache.left   = parseFloat(cs.paddingLeft)   || 0;
      };
      refresh();
      window.addEventListener("resize", refresh);
      window.addEventListener("orientationchange", refresh);
    }
    return _safeInsetCache[side] || 0;
  }

  // Re-render map when anon mode toggles or names auto-rotate (update usernames)
  document.getElementById("anon-btn")?.addEventListener("click", () => {
    if (_shared.activeInspectPopup) _shared.activeInspectPopup.popup.setContent(_shared.activeInspectPopup.buildContent());
    if (_shared.mapOpen) setTimeout(() => renderMode(), 50);
  });
  document.addEventListener("anon-rotate", () => {
    if (_shared.mapOpen) renderMode();
  });

  // Re-render on theme toggle: swaps the geo tile layer (light/dark), and — node/marker
  // colors come from streamColorRGB()/SVC_RGB, which applyPlatformPaletteForTheme()
  // mutates in place but which the canvas only otherwise repaints on the next stream-data
  // poll or animation tick — forces an immediate renderMode() so themed node colors don't
  // lag a theme switch by up to ~10s. Safe to call repeatedly: renderGeo()'s home-IP fetch
  // is time-gated (60s cache), renderNetwork() only redraws from already-held state, and
  // this is the same renderMode() call the anon-rotate/anon-btn handlers already use for
  // "something changed externally, redraw" below.
  const themeObserver = new MutationObserver(() => {
    if (!_shared.mapOpen) return;
    renderMode(); // geo render swaps the basemap style via setBasemapTheme()
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  // Expose map updates globally
  window.MarqueeMap = {
    _shared,
    container,
    streamColorRGB,
    matrixStreamKey,
    collectStreams,
    setStatus,
    safeInset,
    getOrCreateGeoDiv,
    showGeo, hideGeo, showCanvas, hideCanvas,
    startArcAnimation, stopArcAnimation,
    applyPulseContinuity,
    renderMode,
    update() {
      if (_shared.mapOpen) {
        renderMode();
      }
    }
  };

})();
