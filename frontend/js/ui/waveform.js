// ════════════════════════════════════════════════════════════════════
// WAVEFORM CONTROLLER — header EKG + the live watch cards' waves.
//
// One strand per activity source (js/feature/activity-sources.js): the configured media
// servers plus any app with an activity feed, each in its own color.
//
// Drawing lives in js/waveform/engine.js and normally runs in a Web Worker on
// OffscreenCanvases (js/workers/wave-worker.js), so this always-on animation never
// competes with the page's main thread. This file only handles the DOM side: theme
// colors, stream counts, canvas sizes/DPR, visibility and reduced motion, the mode
// button and the Shift+E debug panel. Without OffscreenCanvas support the same engine
// runs here on the main thread instead.
// ════════════════════════════════════════════════════════════════════
(function() {
  const ekg = document.getElementById("ekg-canvas");
  if (!ekg) return;
  const ENGINE_V = document.querySelector('meta[name="mq-build"]')?.content || "1"; // cache-bust for the worker, engine and lazily loaded mode files (server/lib/assetStamp.js)
  const STRAND_KEYS = typeof activityKeys === "function" ? activityKeys() : ["plex", "jellyfin", "abs"];
  const cards = {};
  for (const c of document.querySelectorAll("canvas.watch-wave[data-wave-key]")) {
    if (STRAND_KEYS.includes(c.dataset.waveKey)) cards[c.dataset.waveKey] = c;
  }
  const W = window.MarqueeWaveform = window.MarqueeWaveform || {};

  // ── Backend: worker (preferred) or main-thread fallback ─────────────
  let send;
  const canOffload = typeof Worker === "function" && typeof OffscreenCanvas === "function"
    && "transferControlToOffscreen" in HTMLCanvasElement.prototype;

  if (canOffload) {
    const worker = new Worker(`js/workers/wave-worker.js?v=${ENGINE_V}`);
    const surfaces = { ekg: ekg.transferControlToOffscreen() };
    for (const key in cards) surfaces[key] = cards[key].transferControlToOffscreen();
    worker.postMessage({ type: "init", surfaces }, Object.values(surfaces));
    send = msg => worker.postMessage(msg);
  } else {
    let renderer = null;
    const queue = [];
    const apply = msg => {
      switch (msg.type) {
        case "size":   renderer.setSize(msg.id, msg.w, msg.h, msg.dpr); break;
        case "counts": renderer.setCounts(msg.counts); break;
        case "colors": renderer.setColors(msg.colors); break;
        case "strands": renderer.setStrands(msg.keys); break;
        case "mode":   renderer.setMode(msg.mode); break;
        case "state":  renderer.setState(msg.running, msg.staticOnly); break;
      }
    };
    send = msg => renderer ? apply(msg) : queue.push(msg);
    const loadMode = (name, cb) => {
      const s = document.createElement("script");
      s.src = `js/waveform/${name}.js?v=${ENGINE_V}`;
      s.onload = cb;
      s.onerror = () => console.warn(`[waveform] failed to load js/waveform/${name}.js`);
      document.head.appendChild(s);
    };
    const s = document.createElement("script");
    s.src = `js/waveform/engine.js?v=${ENGINE_V}`;
    s.onload = () => {
      renderer = W.createRenderer({ ekg, ...cards }, loadMode);
      queue.splice(0).forEach(apply);
    };
    document.head.appendChild(s);
  }

  // ── Theme colors ────────────────────────────────────────────────────
  // Server spine's base color — neutral silver-blue, not part of PLATFORM_PALETTES.
  const SPINE_RGB = "160,200,230";
  // Pastel strokes vanish over the near-white light-family backgrounds, so each channel
  // is pulled toward black there before it reaches a draw call.
  function darkenForLight(col) {
    const [r, g, b] = col.split(",").map(Number);
    return `${Math.round(r * 0.6)},${Math.round(g * 0.6)},${Math.round(b * 0.6)}`;
  }

  // Called by np-accent.js's applyPlatformPaletteForTheme() on every theme switch.
  W.setTheme = function(themeName) {
    const table = typeof PLATFORM_PALETTES !== "undefined" ? PLATFORM_PALETTES : null;
    const p = table && (table[themeName] || table.dark);
    if (!p) return;
    const light = typeof isLightFamilyTheme === "function" && isLightFamilyTheme(themeName);
    const tone = col => light ? darkenForLight(col) : col;
    const colors = { spine: tone(SPINE_RGB), highlight: light ? "25,25,40" : "255,255,255" };
    // Media servers follow the theme's palette; apps keep their own color.
    for (const key of STRAND_KEYS) {
      const rgb = p[key] || (typeof SVC_RGB !== "undefined" && SVC_RGB[key]);
      if (rgb) colors[key] = tone(rgb.join(","));
    }
    send({ type: "colors", colors });
  };

  // ── Stream counts (+ Shift+E debug overrides) ───────────────────────
  const dbg = { plex: null, jellyfin: null, abs: null };
  let lastCountsSig = "";
  function syncCounts() {
    const live = key => (typeof allStreams !== "undefined" ? allStreams[key]?.length : 0) || 0;
    const counts = { total: 0 };
    for (const key of STRAND_KEYS) {
      counts[key] = dbg[key] != null ? dbg[key] : live(key);
      counts.total += counts[key];
    }
    const sig = STRAND_KEYS.map(k => counts[k]).join(",");
    if (sig === lastCountsSig) return;
    lastCountsSig = sig;
    send({ type: "counts", counts });
    // Card waves are binary: the CSS fades the canvas in only while that platform plays.
    for (const key in cards) cards[key].classList.toggle("active", live(key) > 0);
  }
  // Cheap signature check; avoids coupling to every place allStreams changes.
  setInterval(syncCounts, 400);

  // ── Sizes + DPR ─────────────────────────────────────────────────────
  const idOf = new Map([[ekg, "ekg"], ...Object.entries(cards).map(([k, c]) => [c, k])]);
  const lastSize = new Map();
  function sendSize(el, w, h) {
    if (!w || !h) return;
    lastSize.set(el, [w, h]);
    send({ type: "size", id: idOf.get(el), w, h, dpr: window.devicePixelRatio || 1 });
  }
  const ro = new ResizeObserver(entries => {
    for (const e of entries) sendSize(e.target, e.contentRect.width, e.contentRect.height);
  });
  idOf.forEach((_, el) => ro.observe(el));
  // Zoom / moving to a different-DPI monitor changes DPR without resizing anything.
  (function watchDpr() {
    const mq = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    mq.addEventListener("change", () => {
      lastSize.forEach(([w, h], el) => sendSize(el, w, h));
      watchDpr();
    }, { once: true });
  })();

  // ── Run state: visible + tab shown; reduced motion = still frames ───
  const onScreen = new Set();
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  function syncState() {
    send({ type: "state", running: onScreen.size > 0 && !document.hidden, staticOnly: reduceMotion.matches });
  }
  const io = new IntersectionObserver(entries => {
    for (const e of entries) e.isIntersecting ? onScreen.add(e.target) : onScreen.delete(e.target);
    syncState();
  });
  idOf.forEach((_, el) => io.observe(el));
  document.addEventListener("visibilitychange", syncState);
  reduceMotion.addEventListener("change", syncState);

  // ── Mode toggle button ──────────────────────────────────────────────
  const MODE_ORDER  = ["sin", "organic", "ocean", "sonar", "aurora", "eq"];
  const MODE_ICONS  = {
    sin: "ti ti-wave-sine", organic: "ti ti-activity", ocean: "ti ti-droplets",
    sonar: "ti ti-radar-2", aurora: "ti ti-wind", eq: "ti ti-chart-bar",
  };
  const MODE_LABELS = {
    sin: "Sin", organic: "Organic", ocean: "Ocean Swell",
    sonar: "Sonar Ripple", aurora: "Aurora Flow", eq: "Spectrum EQ",
  };
  let mode = "sin";
  const modeBtn  = document.getElementById("ekg-mode-btn");
  const modeIcon = document.getElementById("ekg-mode-icon");
  modeBtn?.addEventListener("click", () => {
    mode = MODE_ORDER[(MODE_ORDER.indexOf(mode) + 1) % MODE_ORDER.length];
    send({ type: "mode", mode });
    if (modeIcon) modeIcon.className = MODE_ICONS[mode];
    modeBtn.title = `Waveform: ${MODE_LABELS[mode]} (click to cycle)`;
  });

  // ── Debug panel: Shift+E, per-provider count overrides ──────────────
  const dbgPanel = document.getElementById("ekg-dbg");
  if (dbgPanel) {
    document.addEventListener("keydown", e => {
      if (e.key === "E" && e.shiftKey && !e.ctrlKey && !e.metaKey) {
        if (typeof isGuestMode === "function" && isGuestMode()) return; // disabled for guests
        dbgPanel.style.display = dbgPanel.style.display === "flex" ? "none" : "flex";
      }
    });
    const parse = v => v === "" ? null : parseInt(v, 10);
    for (const [id, key] of [["ekg-dbg-plex", "plex"], ["ekg-dbg-jf", "jellyfin"], ["ekg-dbg-abs", "abs"]]) {
      const sel = document.getElementById(id);
      sel?.addEventListener("change", () => { dbg[key] = parse(sel.value); syncCounts(); });
    }
  }

  // Initial state: which strands exist, then colors. setTheme self-initializes from the theme the early <head> script
  // applied, since np-accent.js's first call can run before this file loads.
  send({ type: "strands", keys: STRAND_KEYS });
  W.setTheme(document.documentElement.getAttribute("data-theme") || "dark");
  syncCounts();
  syncState();
})();
