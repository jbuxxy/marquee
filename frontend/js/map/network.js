// ════════════════════════════════════════════════════════════════════
// LIVE MAP — NETWORK MODE (orbit/radar/matrix cinematic visualizations)
// Cross-file state lives on window.MarqueeMap._shared, set up by js/feature/map.js (the
// orchestrator, loaded first) — mirrors the window.MarqueeWaveform._shared pattern
// js/ui/waveform.js already uses for its own lazy-loaded per-style modules. Orbit, radar,
// and matrix are kept together in this one file (rather than split further, one per
// style) because they're implemented as nested functions inside a single renderNetwork()
// call sharing a lot of per-call local state (canvas/ctx/cx/cy/streams/etc.) — splitting
// them apart would mean turning that closure capture into explicit parameter-passing,
// which is a real control-flow change, not a pure move, and risks the exact flicker/
// continuity bugs the comments throughout this file describe having already fixed once.
// ════════════════════════════════════════════════════════════════════
(function() {
  const M = window.MarqueeMap;
  if (!M) return;
  const S = M._shared;

  const container       = M.container;
  const collectStreams  = M.collectStreams;
  const setStatus       = M.setStatus;
  const streamColorRGB  = M.streamColorRGB;
  const matrixStreamKey = M.matrixStreamKey;

  // Shared Map/Set state that also crosses into map.js's hideCanvas() (mode-switch
  // teardown) — created once in _shared, aliased here by reference so .clear()/.set()/
  // .get()/etc. on either side touch the exact same underlying object.
  const expandedNetGroups = S.expandedNetGroups; // Track expanded group indices on network canvas
  const matrixNodeMap     = S.matrixNodeMap;     // streamKey -> node state
  const matrixCardEls     = S.matrixCardEls;     // streamKey -> DOM data-card element
  const orbitLabelEls     = S.orbitLabelEls;     // streamIdx -> chip element
  const orbitParts        = S.orbitParts;        // "origIdx:slot" -> { t, speed } pulse phase (orbit mode)

  let networkRAF = null;
  // Resolved once per renderNetwork() call (mode switch / periodic refresh / geo data
  // arriving) instead of every animation frame — calling resolveGeoNodes() (which rebuilds
  // the whole stream list + haversine/bearing math) from drawOrbit/drawRadar on every
  // single rAF tick would cost ~60x/sec for as long as either mode stayed open.
  let cachedGeoNodes = null;
  // Full-fidelity node cap for the canvas-drawn network modes (orbit/radar/matrix) — each
  // node adds per-frame gradient/glow/save-restore cost across all three, so this keeps a
  // very busy homelab from scaling that cost unboundedly. Geo mode (Leaflet/DOM) is unaffected.
  const MAX_NETWORK_NODES = 24;
  let orbitAngle = 0;             // Persistent manual view rotation angle for orbit mode (updated on drag)
  let orbitAutoAngle = 0;         // Persistent automated orbital progress angle for nodes (updated on tick)
  let radarAngle = -Math.PI / 2;  // Persistent rotation angle for radar mode
  let lastRadarFrameTs = null;    // performance.now() of the previous drawRadar() frame, used
                                    // to normalize sweep speed to wall-clock time instead of
                                    // "radians per requestAnimationFrame callback" — the latter
                                    // runs faster on higher-refresh-rate displays (common on
                                    // phones), which was making the sweep visibly faster on
                                    // mobile than on a standard 60Hz desktop monitor.
  let networkTick = 0;            // Persistent tick for network canvas animation cycles
  let orbitPersp = 0.52;          // Y-compression ratio representing camera tilt
  let isDraggingOrbit = false;    // Lock natural rotation when dragging orbit view
  let orbitCurrentScale = null;   // Persistent current eased scale for orbit mode
  let draggedNode = null;         // Matrix mode's currently-dragged node — hoisted (not local
                                    // to the one-time pointer-handler setup) so drawMatrix()
                                    // can also read it, to draw the dragged node on top.

  let hubLottieEl   = null;        // persistent server-hub animation, shared across orbit/radar/matrix
  // Radar sweep/phosphor state — same reasoning: hoisted so a periodic refresh
  // mid-sweep doesn't wipe every node's fade progress back to freshly-lit.
  let radarNodeLit  = new Map();   // idx -> 0..1 brightness (Map, not Array — stream count can change)
  let phosphorBlips = [];          // { x, y, age, maxAge }
  let radarArcs     = [];          // { x, y, age, maxAge } — fade-out line from hub → node
  // Matrix mode — floating data-shard nodes. Positions/velocity/drag state live in a
  // Map keyed by a stable per-stream identity (not array index, which shifts as streams
  // start/end) so a periodic refresh repositions the same node instead of respawning it —
  // that's also what makes a stream ending/appearing mid-view update live.
  let edgePackets      = [];        // { from, to, t, speed, color } data-flow particles
  let matrixSparks     = [];        // { x, y, age, maxAge, angle } spark bursts where traces cross
  let matrixSparkCool  = new Map(); // edge-pair key -> frames until it may spark again
  let matrixDebris     = [];        // { x, y, vx, vy, grav, alpha, decay, color, r } falling ember particles from sparks
  // Orbit mode — per-location (lat/lon key, not array index) eased radius + fade opacity,
  // so a stream being added/removed glides/fades instead of jerking every other node into
  // its new slot instantly. Survives periodic refreshes for the same reason as the above.
  let orbitRadiusAnim  = new Map(); // locKey -> { rNorm, opacity, bear, color }
  // Group anchor idx -> { t } eased 0..1 fan-out progress, animates a group node's
  // expand/collapse instead of snapping instantly. Updated every single frame (see
  // updateGroupFanAnim below) — deliberately NOT tied to cachedGeoNodes, which is only
  // rebuilt once per renderNetwork() call (mode switch / periodic refresh, see that decl's
  // own comment). Without a tick-by-tick reader, a tap toggling expandedNetGroups would sit
  // invisible until one of those coarser events happened to fire and rebuild cachedGeoNodes
  // — group nodes would look unresponsive to a tap until something unrelated (e.g.
  // switching Geo/Network mode) forced a fresh render.
  let netGroupFanAnim  = new Map();

  // ══════════════════════════════════════════════════════════════════
  // NETWORK MODE — cinematic techy visualizations
  // ══════════════════════════════════════════════════════════════════
  const NET_STYLES = ["orbit", "radar", "matrix"];
  let netStyleIdx = 0;
  const glitch    = new Map();     // edge key → frames remaining

  const _BTN = "background:rgba(0,0,0,0.55);border:1px solid rgba(41,171,226,0.3);border-radius:6px;color:rgba(41,171,226,0.85);font-size:10px;font-family:var(--mono,monospace);padding:3px 8px;cursor:pointer;letter-spacing:0.08em;";

  function closeNetworkPopup() {
    const existing = document.getElementById("np-network-popup");
    if (existing) existing.remove();
  }

  function ensureNetControls() {
    let bar = document.getElementById("np-net-ctrl-bar");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "np-net-ctrl-bar";
      // Bottom-right corner of the (bottom-anchored, edge-to-edge on mobile) map panel —
      // same rounded-corner dead zone as the canvas HUD text in drawRadar(), so it needs
      // the same safe-area push-in.
      const safeB = window.MarqueeMap.safeInset("bottom");
      const safeR = window.MarqueeMap.safeInset("right");
      bar.style.cssText = `position:absolute;bottom:${8 + safeB}px;right:${8 + safeR}px;z-index:10;`;
      const styleBtn = document.createElement("button");
      styleBtn.id = "np-net-style-btn";
      styleBtn.title = "Cycle network style";
      styleBtn.style.cssText = _BTN;
      styleBtn.addEventListener("click", () => {
        closeNetworkPopup();
        netStyleIdx = (netStyleIdx + 1) % NET_STYLES.length;
        stopNetwork();
        renderNetwork();
      });
      bar.appendChild(styleBtn);
      container.appendChild(bar);
    }
    const styleBtn = document.getElementById("np-net-style-btn");
    if (styleBtn) styleBtn.textContent = NET_STYLES[netStyleIdx].toUpperCase();
  }

  // Syncs the canvas backing-buffer size to its container's current box. Called once when
  // the map opens and again by the ResizeObserver below whenever the container's size
  // changes — window resize, the map panel's own drag-resize handle, or any other layout
  // shift. Without the observer half, the canvas (and everything drawn on it: hub, rings,
  // spokes) stayed pinned at whatever size the container was when the map was last opened,
  // which is why dragging the window larger left the hub icon stuck in the old center
  // instead of the map growing to fill the new space.
  function syncCanvasSize(canvas, dpr) {
    const w = container.clientWidth  || 820;
    const h = container.clientHeight || 280;
    const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (canvas.width === pw && canvas.height === ph) return;
    canvas.width  = pw; canvas.height = ph;
    canvas.style.width = w + "px"; canvas.style.height = h + "px";
  }

  let canvasResizeObserver = null;
  function observeCanvasResize(canvas) {
    if (canvasResizeObserver) return; // one observer for the module's lifetime
    canvasResizeObserver = new ResizeObserver(() => {
      if (!S.mapOpen || S.activeMode !== "network") return;
      syncCanvasSize(canvas, window.devicePixelRatio || 1);
    });
    canvasResizeObserver.observe(container);
  }

  function renderNetwork() {
    let canvas = document.getElementById("np-network-canvas");
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.id = "np-network-canvas";
      canvas.style.cssText = "position:absolute;inset:0;";
      container.appendChild(canvas);
    }
    canvas.style.display = "";
    ensureNetControls();

    // DOM overlay for stream labels (animated icon + name chip) — needs to be real DOM
    // (not canvas) so it can reuse the marquee's CSS-animated icons. Chip elements
    // (orbitLabelEls, module-scoped) are kept alive across renderNetwork() calls —
    // including periodic now-playing refreshes and orbit↔radar switches — so a real
    // mousedown→mouseup click always lands on the same element and the CSS icon
    // animation doesn't restart. Stale entries are swept per-frame in drawOrbit/drawRadar.
    if (!S.labelsLayer) {
      S.labelsLayer = document.createElement("div");
      S.labelsLayer.id = "np-orbit-labels";
      S.labelsLayer.style.cssText = "position:absolute;inset:0;pointer-events:none;z-index:6;";
      container.appendChild(S.labelsLayer);
    }
    S.labelsLayer.style.display = "";

    // Server hub icon — a real DOM element (not canvas) so the SVG animation can play. Always
    // sits at the hub's fixed canvas-center position. Each style (orbit/radar/matrix) gets its
    // own themed icon (assets/img/maps/<style>.svg, fills pre-baked to the server color so it
    // matches every other server-colored element on the map, e.g. .np-geo-server-dot's glow) —
    // one persistent DOM element is reused across styles, just its contents/size updated on
    // switch. .np-net-hub-lottie (see style.css) darkens it for the light-family themes, same
    // idea as .np-geo-server-lottie.
    if (!hubLottieEl) {
      hubLottieEl = document.createElement("div");
      hubLottieEl.className = "np-net-hub-lottie";
      // z-index:1 — deliberately the bottom-most element in S.labelsLayer so stream cards/chips
      // (matrix's especially, which are large enough to genuinely overlap the hub) always
      // render in front of it instead of the hub floating on top of everything.
      hubLottieEl.style.cssText = "position:absolute;left:50%;top:50%;width:32px;height:32px;transform:translate(-50%,-50%);pointer-events:none;z-index:1;background:transparent;filter:drop-shadow(0 0 4px rgba(160,200,230,0.8)) drop-shadow(0 0 10px rgba(160,200,230,0.5));";
      S.labelsLayer.appendChild(hubLottieEl);
    }
    const hubIconSrc = `assets/img/maps/${NET_STYLES[netStyleIdx]}.svg`;
    if (hubLottieEl.dataset.src !== hubIconSrc) {
      hubLottieEl.dataset.src = hubIconSrc;
      hubLottieEl.innerHTML = "";
      mountSvg(hubLottieEl, hubIconSrc, 32, 32);
    }
    hubLottieEl.style.display = "";

    // Trigger async geo IP lookup for any unresolved remote IPs
    const streamsAll = collectStreams();
    const streams = streamsAll.slice(0, MAX_NETWORK_NODES);
    const networkOverflowCount = streamsAll.length - streams.length;
    // Resolved once here rather than per-frame inside drawOrbit/drawRadar — see cachedGeoNodes decl.
    cachedGeoNodes = resolveGeoNodes();
    const publicIps = [...new Set(streams.map(s => s.ip).filter(ip => !isPrivateIP(ip) && !S.cachedGeoData[ip]))];
    if (publicIps.length > 0) {
      geoLookup(publicIps).then(locs => {
        S.cachedGeoData = { ...S.cachedGeoData, ...locs };
        if (S.mapOpen && S.activeMode !== "geo") {
          M.renderMode();
        }
      });
    }

    // Attach click and drag event handlers once on the network canvas
    if (!canvas.dataset.hasClickEvent) {
      canvas.dataset.hasClickEvent = "true";

      let dragStartOffset = { x: 0, y: 0 };
      let hasMoved = false;

      function getMousePos(e) {
        const rect = canvas.getBoundingClientRect();
        // touchend's own `touches` list is always empty (the touch that just ended is no
        // longer "active") — only `changedTouches` carries it. Reading `e.touches[0].clientX`
        // there was `undefined`, so pos.x/y came out NaN and every distance check below
        // silently failed to match anything — taps never actually registered through these
        // touch handlers at all, only through the browser's own delayed (~300ms) synthetic
        // mouse-click fallback, which is what made group nodes feel unreliable/hard to press
        // on mobile rather than simply unresponsive.
        const touch = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]);
        const clientX = e.clientX ?? touch?.clientX;
        const clientY = e.clientY ?? touch?.clientY;
        return {
          x: clientX - rect.left,
          y: clientY - rect.top
        };
      }

      let pointerStartX = 0;
      let pointerStartY = 0;
      let startOrbitAngle = 0;
      let startPersp = 0.52;

      function onPointerDown(e) {
        const pos = getMousePos(e);
        pointerStartX = pos.x;
        pointerStartY = pos.y;
        hasMoved = false;

        const style = NET_STYLES[netStyleIdx];
        if (style === "matrix") {
          // Hit-test against the persistent matrixNodeMap (not a per-render array) so
          // dragging/clicking keeps working across periodic refreshes — see the note
          // on matrixNodeMap's declaration for why that matters.
          const w = canvas.width / dpr, h = canvas.height / dpr;
          const hubX = w / 2, hubY = h / 2;
          let clicked = null;
          if (Math.hypot(pos.x - hubX, pos.y - hubY) < 14) {
            clicked = { isHub: true, x: hubX, y: hubY };
          } else {
            for (const n of matrixNodeMap.values()) {
              const px = n._bx ?? n.x, py = n._by ?? n.y;
              if (pos.x >= px - 68 && pos.x <= px + 68 && pos.y >= py - 29 && pos.y <= py + 29) {
                clicked = n;
                break;
              }
            }
          }
          if (clicked) {
            draggedNode = clicked;
            if (!clicked.isHub) {
              clicked.dragging = true; // pause drift physics while held
              clicked.vx = 0;
              clicked.vy = 0;
            }
            dragStartOffset = { x: pos.x - (clicked._bx ?? clicked.x), y: pos.y - (clicked._by ?? clicked.y) };
            if (e.cancelable) e.preventDefault();
          }
        } else if (style === "orbit") {
          isDraggingOrbit = true;
          startOrbitAngle = orbitAngle;
          startPersp = orbitPersp;
        }
      }

      function onPointerMove(e) {
        const pos = getMousePos(e);
        if (draggedNode) {
          hasMoved = true;
          draggedNode.x = pos.x - dragStartOffset.x;
          draggedNode.y = pos.y - dragStartOffset.y;
          if (e.cancelable) e.preventDefault();
        } else if (isDraggingOrbit) {
          const deltaX = pos.x - pointerStartX;
          const deltaY = pos.y - pointerStartY;
          
          if (Math.abs(deltaX) > 3 || Math.abs(deltaY) > 3) {
            hasMoved = true;
          }

          // Spin left/right
          orbitAngle = startOrbitAngle + deltaX * 0.008;
          // Tilt up/down
          orbitPersp = Math.max(0.15, Math.min(0.9, startPersp - deltaY * 0.0035));

          if (e.cancelable) e.preventDefault();
        }
      }

      function onPointerUp(e) {
        if (isDraggingOrbit) {
          isDraggingOrbit = false;
        }

        if (draggedNode) {
          if (!hasMoved && !draggedNode.isHub && draggedNode.stream) {
            openStreamDetail(draggedNode.stream);
          }
          if (!draggedNode.isHub) draggedNode.dragging = false; // resume gentle drift
          draggedNode = null;
        } else {
          if (hasMoved) {
            return;
          }
          // Click detection for Orbit/Radar modes
          const pos = getMousePos(e);
          const style = NET_STYLES[netStyleIdx];
          if (style === "orbit" || style === "radar") {
            const nodes = window.MarqueeMap.renderedNodes || [];
            // A real fingertip covers a much bigger area around the intended target than a
            // mouse cursor does — this was a flat 16px for both, tuned for mouse precision,
            // which left almost no margin for a touch tap against these small group blips.
            const isTouch = e.changedTouches != null || e.pointerType === "touch";
            const hitRadius = isTouch ? 26 : 16;
            let clicked = null;
            let bestDist = hitRadius;
            for (const n of nodes) {
              const dist = Math.hypot(n.x - pos.x, n.y - pos.y);
              if (dist < bestDist) {
                bestDist = dist;
                clicked = n;
              }
            }
            if (clicked) {
              // Stops the browser's delayed synthetic mouse click (fired ~300ms after
              // touchend for mouse-compat) from re-running this same hit test a second time
              // and immediately toggling the group right back to whatever it just changed
              // from.
              if (e.cancelable) e.preventDefault();
              const count = clicked.streams.length;
              if (count === 1) {
                openStreamDetail(clicked.streams[0]);
              } else {
                if (expandedNetGroups.has(clicked.idx)) {
                  expandedNetGroups.delete(clicked.idx);
                } else {
                  expandedNetGroups.add(clicked.idx);
                }
              }
            }
          }
        }
      }

      canvas.addEventListener("mousedown", onPointerDown);
      canvas.addEventListener("mousemove", onPointerMove);
      document.addEventListener("mouseup", onPointerUp);

      canvas.addEventListener("touchstart", onPointerDown, { passive: true });
      canvas.addEventListener("touchmove", onPointerMove, { passive: false });
      document.addEventListener("touchend", onPointerUp);
    }

    const nodeCount = Math.max(1, streams.length);
    const style = NET_STYLES[netStyleIdx];
    // Style name is already shown on the style-toggle button — no need to repeat it here.
    setStatus(`${nodeCount} stream${nodeCount !== 1 ? "s" : ""}${networkOverflowCount > 0 ? ` (+${networkOverflowCount} more not shown)` : ""}`);

    // Orbit/radar chips and Matrix cards each only get swept by their OWN render loop
    // (drawOrbit/drawRadar vs drawMatrix) — switching styles stops that loop before it
    // gets another chance to sweep, so whatever was on screen at the switch moment was
    // being left behind, frozen, on top of whichever mode you switched into. Clear the
    // other family's leftovers whenever we (re-)enter a style.
    if (style === "matrix") {
      orbitLabelEls.forEach(el => el.remove());
      orbitLabelEls.clear();
    } else {
      matrixCardEls.forEach(el => el.remove());
      matrixCardEls.clear();
      matrixNodeMap.clear();
    }

    const dpr = window.devicePixelRatio || 1;
    function resize() { syncCanvasSize(canvas, dpr); }
    resize();
    observeCanvasResize(canvas);

    const ctx = canvas.getContext("2d");
    const streamLabels = streams.map((s, i) => s ? maskedUser(s.user) : `NODE_${i + 1}`);


    function getC() {
      const light = isLightFamilyTheme();
      return {
        ac:  light ? [26,143,200]  : [41,171,226],
        pu:  light ? [120,50,200]  : [203,134,255],
        go:  [229,160,13],
        // Neutral silver-blue reserved for the server/hub node only — every platform
        // and media-type color is now spoken for (orange/blue/gold/amber/green/purple),
        // so the hub needs its own identity to stay visually distinct from any stream.
        srv: [160,200,230],
        dim: light ? "rgba(30,40,60,0.35)" : "rgba(160,200,255,0.22)",
        bgLine: light ? "rgba(26,143,200,0.22)" : "rgba(41,171,226,0.18)",
      };
    }

    // Gradient memoization — createLinearGradient() was being called fresh every draw call,
    // multiple times per edge, every animation frame (60/sec). Nodes/arcs drift only a few px
    // per frame and their alpha fades smoothly, so the visible difference between "recreate
    // every frame" and "reuse until something actually moved/faded enough to matter" is
    // imperceptible — pass a stable per-edge key (a string for orbit/matrix, whose identity is
    // the node's index/key; the arc object itself for radar, which is mutated in place) to reuse
    // one CanvasGradient object across frames instead of allocating a new one each time.
    const _gradCacheStr = new Map();
    const _gradCacheObj = new WeakMap();
    const G = (x1,y1,x2,y2,c1,a1,c2,a2,memoKey) => {
      if (memoKey != null) {
        const cache = typeof memoKey === "string" ? _gradCacheStr : _gradCacheObj;
        const prev = cache.get(memoKey);
        if (prev &&
            Math.abs(prev.x1-x1)<2 && Math.abs(prev.y1-y1)<2 &&
            Math.abs(prev.x2-x2)<2 && Math.abs(prev.y2-y2)<2 &&
            Math.abs(prev.a1-a1)<0.03 && Math.abs(prev.a2-a2)<0.03 &&
            prev.c1===c1 && prev.c2===c2) {
          return prev.grad;
        }
        const g = ctx.createLinearGradient(x1,y1,x2,y2);
        g.addColorStop(0, `rgba(${c1},${a1})`); g.addColorStop(1, `rgba(${c2},${a2})`);
        cache.set(memoKey, { grad:g, x1,y1,x2,y2,c1,a1,c2,a2 });
        return g;
      }
      const g = ctx.createLinearGradient(x1,y1,x2,y2);
      g.addColorStop(0, `rgba(${c1},${a1})`); g.addColorStop(1, `rgba(${c2},${a2})`);
      return g;
    };
    const glow   = (c,b) => { ctx.shadowColor=`rgba(${c},0.85)`; ctx.shadowBlur=b; };
    const noGlow = ()    => { ctx.shadowBlur=0; ctx.shadowColor="transparent"; };

    // Hexagon path helper
    // Mono label
    function label(text, x, y, color, size = 8, bold = false, align = "center") {
      ctx.save(); noGlow();
      const light = isLightFamilyTheme();
      ctx.font = `${bold ? "bold " : ""}${size}px var(--mono,monospace)`;
      
      const w = canvas.width / dpr;
      const h = canvas.height / dpr;
      const textWidth = measureCached(text);
      
      // Clamp coordinates to stay within frame
      if (align === "center") {
        const halfW = textWidth / 2;
        x = Math.max(halfW + 6, Math.min(w - halfW - 6, x));
      } else if (align === "left") {
        x = Math.max(6, Math.min(w - textWidth - 6, x));
      } else if (align === "right") {
        x = Math.max(textWidth + 6, Math.min(w - 6, x));
      }
      y = Math.max(10, Math.min(h - 10, y));

      ctx.textAlign = align;
      ctx.textBaseline = "middle";
      
      // Draw background stroke for readability
      ctx.strokeStyle = light ? "rgba(255,255,255,0.85)" : "rgba(18,18,24,0.85)";
      ctx.lineWidth = 3.5;
      ctx.lineJoin = "round";
      ctx.strokeText(text, x, y);
      
      // Draw filled text
      ctx.fillStyle = color;
      ctx.fillText(text, x, y);
      ctx.restore();
    }

    // Scanline + polar grid background
    function drawBgPolar(cx, cy, maxR, ac, acStr, persp = 1, angleOffset = 0) {
      ctx.save();
      for (let r = maxR * 0.25; r <= maxR; r += maxR * 0.25) {
        ctx.beginPath();
        if (persp < 1) ctx.ellipse(cx, cy, r, r * persp, 0, 0, Math.PI * 2);
        else ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.strokeStyle = acStr; ctx.lineWidth = 0.6;
        ctx.setLineDash([3, 8]);
        ctx.lineDashOffset = -angleOffset * r * 1.5;
        ctx.stroke(); ctx.setLineDash([]); ctx.lineDashOffset = 0;
      }
      for (let i = 0; i < 8; i++) {
        const a = (Math.PI / 4) * i + angleOffset;
        ctx.beginPath(); ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.cos(a) * maxR, cy + Math.sin(a) * maxR * persp);
        ctx.strokeStyle = acStr; ctx.lineWidth = 0.5; ctx.stroke();
      }
      ctx.restore();
    }

    // Dot grid background
    function drawBgDotGrid(w, h, ac, acStr) {
      ctx.save();
      const step = 22;
      for (let x = step; x < w; x += step) {
        for (let y = step; y < h; y += step) {
          ctx.beginPath(); ctx.arc(x, y, 0.8, 0, Math.PI * 2);
          ctx.fillStyle = acStr; ctx.fill();
        }
      }
      ctx.restore();
    }

    // ── Server hub pulse ring — the hub's body itself is the DOM hubLottieEl overlay
    // (created in renderNetwork()), sitting right on top of this ring at the same cx/cy. ──
    function drawHub(cx, cy, r, ac, pulse) {
      ctx.save();
      glow(ac.join(","), 20 + pulse * 14);
      ctx.beginPath(); ctx.arc(cx, cy, r + 5 + pulse * 4, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${ac.join(",")},${0.12 + pulse * 0.14})`; ctx.lineWidth = 1.2; ctx.stroke();
      noGlow();
      ctx.restore();
    }

    // ── Radar blip (bright, round-capped blob along the sweep's circular path,
    // with a soft fading afterglow tail trailing behind — CRT phosphor persistence,
    // not a diamond). isGroupLayer skips the tail (used for the layered group glow). ──
    function drawRadarBlipShape(cx, cy, x, y, r, col, lit, isGroupLayer) {
      if (lit <= 0.02) return;
      const dist = Math.max(20, Math.hypot(x - cx, y - cy));
      const angle = Math.atan2(y - cy, x - cx);
      const halfW = Math.atan2(r * 1.7, dist);
      const thickness = Math.max(3, r * 1.3);

      // Subtle phosphor flicker — a real radar return isn't perfectly smooth/static; each
      // node flickers slightly out of phase with the others (seeded from its own position).
      const flicker = 1 + Math.sin(x * 12.9898 + y * 78.233 + performance.now() * 0.02) * 0.06;
      const litF = lit * flicker;

      // Flash white right at the moment of contact (lit near 1), then settle back to the
      // node's own color as it decays — "hits, blazes white, drops to normal, slowly fades"
      // instead of just a brightness ramp in the same color throughout.
      const flashT = Math.max(0, (lit - 0.72) / 0.28);
      const [cr, cg, cb] = col.split(",").map(Number);
      const flashCol = flashT > 0
        ? `${Math.round(cr + (255 - cr) * flashT)},${Math.round(cg + (255 - cg) * flashT)},${Math.round(cb + (255 - cb) * flashT)}`
        : col;

      ctx.save();
      ctx.lineCap = "round";
      // Soft radial bloom — a few concentric passes at decreasing alpha/increasing width
      // instead of one flat-thickness stroke, so brightness falls off gradually from a bright
      // core outward like real phosphor persistence, rather than one hard-edged band. The
      // core pass uses flashCol so it's the part that actually blazes white on a fresh hit.
      const bloomPasses = [
        { w: thickness * 2.6,  a: 0.22, c: flashCol },
        { w: thickness * 1.6,  a: 0.42, c: flashCol },
        { w: thickness * 0.7,  a: 0.97, c: flashCol }, // bright core — flashes white on hit
      ];
      for (const pass of bloomPasses) {
        ctx.beginPath();
        ctx.arc(cx, cy, dist, angle - halfW, angle + halfW);
        ctx.strokeStyle = `rgba(${pass.c},${(pass.a * litF).toFixed(3)})`;
        ctx.lineWidth = pass.w;
        ctx.stroke();
      }
      ctx.restore();

      if (!isGroupLayer) {
        const tailSteps = 10;
        for (let i = 1; i <= tailSteps; i++) {
          const a = angle - i * halfW * 0.7;
          const t = i / (tailSteps + 1);
          const alpha = lit * Math.pow(1 - t, 1.6) * 0.3; // smoother, more continuous falloff
          if (alpha < 0.01) continue;
          ctx.save();
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.arc(cx, cy, dist, a - halfW * 0.5, a + halfW * 0.5);
          ctx.strokeStyle = `rgba(${col},${alpha.toFixed(3)})`;
          ctx.lineWidth = thickness * (1 - t * 0.45);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    // ── Stream node (diamond on orbit; radar uses a blip — see radarCenter) ──
    function drawStreamNode(x, y, r, pu, streamIdx, lit = 1, groupSize = 1, isFanned = false, fanAngle = null, isGroupExpanded = false, dist = null, domLabel = false, seenChipIdx = null, radarCenter = null, groupOpenT = 0) {
      ctx.save();
      const col = pu.join(",");
      // Radar gets a much more dramatic glow ramp right at a fresh sweep hit (lit near 1) —
      // a very noticeable flash instead of a subtle brightening — falling off fast as lit
      // decays so the trailing phosphor stays a soft glow, not a still-blazing halo.
      glow(col, radarCenter ? 10 + 95 * lit * lit : 10 * lit);
      if (groupSize > 1) {
        // Radar: the group anchor keeps its normal blip+badge look even while expanded —
        // matching how it looks collapsed — so the group blip is always visible alongside
        // the fanned-out individual blips, instead of switching to a distance "pill" that
        // replaced it. Orbit still uses the pill for its expanded-group node (no radarCenter).
        // openT (eased 0..1 — see netGroupFanAnim/groupFanT) crossfades badge->pill instead
        // of snapping instantly, so the anchor visibly "opens"/"closes" in step with its
        // children fanning out/in. Forced to 0 for radar, which never shows the pill at all.
        const openT = radarCenter ? 0 : Math.max(0, Math.min(1, groupOpenT));

        if (openT > 0.001) {
          noGlow();
          let pillText = "";
          if (dist === 0) {
            pillText = "Local";
          } else if (dist != null) {
            pillText = `${Math.round(dist).toLocaleString()}mi`;
          } else {
            pillText = "LOCK";
          }

          ctx.font = "bold 9px var(--mono,monospace)";
          const textWidth = measureCached(pillText);
          const pillW = textWidth + 14;
          const pillH = 16;

          const light = isLightFamilyTheme();

          // Draw pill body
          ctx.beginPath();
          ctx.roundRect(x - pillW / 2, y - pillH / 2, pillW, pillH, pillH / 2);
          ctx.fillStyle = light ? `rgba(255, 255, 255, ${(0.95 * openT).toFixed(3)})` : `rgba(18, 18, 24, ${(0.95 * openT).toFixed(3)})`;
          ctx.strokeStyle = `rgba(${col}, ${(0.95 * openT).toFixed(3)})`;
          ctx.lineWidth = 1.2;
          ctx.fill(); ctx.stroke();

          // Draw pill text
          ctx.fillStyle = `rgba(${col}, ${(0.95 * openT).toFixed(3)})`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(pillText, x, y);
        }

        if (openT < 0.999) {
          const badgeA = 1 - openT; // 1 for radar (openT forced 0) — no visual change there
          // The glow rings below already flash with the sweep via `lit` (drawRadarBlipShape
          // early-returns under lit<=0.02, same as a normal single-stream blip) — but the
          // solid badge circle+count on top of them was hardcoded to stay fully opaque
          // regardless, so a group anchor never visibly flashed/dimmed with the sweep the
          // way every other element on the radar does. Orbit has no sweep concept, so its
          // badge stays as it was (badgeGlow 1, i.e. no extra fade).
          const badgeGlow = radarCenter ? lit : 1;
          if (radarCenter) {
            for (let offset = 4; offset >= 2; offset -= 2) {
              drawRadarBlipShape(radarCenter.cx, radarCenter.cy, x, y, r + offset, col, lit * 0.55 * (1 - offset / 8), true);
            }
            // Innermost layer gets the afterglow tail too, same as a single-stream blip.
            drawRadarBlipShape(radarCenter.cx, radarCenter.cy, x, y, r, col, lit * 0.55, false);
          } else {
            for (let offset = 4; offset >= 0; offset -= 2) {
              const nr = r + offset;
              ctx.beginPath(); ctx.moveTo(x, y - nr); ctx.lineTo(x + nr * 0.7, y);
              ctx.lineTo(x, y + nr); ctx.lineTo(x - nr * 0.7, y); ctx.closePath();
              ctx.fillStyle = `rgba(${col},${((0.04 * lit) * (1 - offset / 8) * badgeA).toFixed(3)})`;
              ctx.strokeStyle = `rgba(${col},${((0.5 + lit * 0.35) * (1 - offset / 8) * badgeA).toFixed(3)})`;
              ctx.lineWidth = 1.0;
              ctx.fill(); ctx.stroke();
            }
          }
          noGlow();
          const light = isLightFamilyTheme();
          const badgeCircleA = 0.95 * badgeA * badgeGlow;
          const badgeTextA = badgeA * badgeGlow;
          ctx.fillStyle = light ? `rgba(255, 255, 255, ${badgeCircleA.toFixed(3)})` : `rgba(18, 18, 24, ${badgeCircleA.toFixed(3)})`;
          ctx.strokeStyle = `rgba(${col}, ${badgeCircleA.toFixed(3)})`;
          ctx.lineWidth = 1.0;
          ctx.beginPath(); ctx.arc(x, y, 6.5, 0, Math.PI * 2);
          ctx.fill(); ctx.stroke();

          ctx.fillStyle = light ? `rgba(18, 18, 24, ${badgeTextA.toFixed(3)})` : `rgba(255, 255, 255, ${badgeTextA.toFixed(3)})`;
          ctx.font = "bold 10px var(--mono,monospace)";
          ctx.textAlign = "center"; ctx.textBaseline = "middle";
          ctx.fillText(groupSize, x, y + 0.5);
        }
      } else {
        if (radarCenter) {
          // Fanned-out children of an expanded group show only their name chip (below) —
          // the group's own blip (drawn separately, still visible per groupSize>1 above) is
          // the only blip that should render for the whole group.
          if (!isFanned) {
            drawRadarBlipShape(radarCenter.cx, radarCenter.cy, x, y, r, col, lit, false);
          }
        } else {
          ctx.beginPath(); ctx.moveTo(x, y - r); ctx.lineTo(x + r * 0.7, y);
          ctx.lineTo(x, y + r); ctx.lineTo(x - r * 0.7, y); ctx.closePath();
          ctx.fillStyle = `rgba(${col},${0.12 * lit})`;
          ctx.strokeStyle = `rgba(${col},${0.85 * lit})`; ctx.lineWidth = 1.2;
          ctx.fill(); ctx.stroke();
        }
      }
      noGlow();
      ctx.restore();
      if (groupSize === 1) {
        if (domLabel) {
          // Radar: a normal (non-fanned) blip's chip brightens to full on a fresh sweep hit,
          // then dims to a 30%-floor resting glow as the phosphor fades. That floor is wrong
          // for a FANNED child though — its `lit` is premultiplied by its group's groupT (see
          // the radar draw-loop call site), and the +0.3 floor meant it could never actually
          // reach 0 opacity, so a collapsed group's children sat there as faint permanent
          // ghosts instead of disappearing. Fanned children (orbit or radar) use plain `lit`
          // with no floor so they can fade all the way out; a non-fanned orbit node keeps its
          // normal fixed full-opacity chip (null lets the CSS default win, unchanged).
          const chipLit = isFanned ? lit : (radarCenter ? (0.3 + 0.7 * lit) : null);
          createOrbitLabelChip(streams[streamIdx], streamIdx, x, y, r, isFanned, fanAngle, seenChipIdx, chipLit);
          return;
        }
        const labelText = `>${streamLabels[streamIdx] || "NODE"}`;
        const opacity = 0.65 + 0.35 * lit;
        if (isFanned && fanAngle != null) {
          const cos = Math.cos(fanAngle);
          const sin = Math.sin(fanAngle);

          let align = "center";
          let lx = x + cos * (r + 10);
          let ly = y + sin * (r + 10);

          if (Math.abs(cos) > 0.3) {
            align = cos > 0 ? "left" : "right";
            lx = x + cos * (r + 6);
            ly = y + sin * (r + 2);
          } else {
            ly = y + sin * (r + 12);
          }
          label(labelText, lx, ly, `rgba(${col},${opacity})`, 8.5, false, align);
        } else {
          label(labelText, x, y + r + 10, `rgba(${col},${opacity})`, 8.5);
        }
      }
    }

    // ── Orbit-mode stream label chip (animated media icon + masked name) ──
    // Real DOM (not canvas) so it can reuse the marquee's CSS-animated icons.
    // Positioned in canvas-space coordinates over the DOM overlay layer.
    // The chip element is created once per streamIdx and reused across animation
    // frames (only repositioned/relabeled) — recreating it every frame would let a
    // real mousedown→mouseup click miss (the element under the cursor could be
    // swapped mid-click) and would restart the CSS icon animation on every tick.
    function createOrbitLabelChip(stream, streamIdx, x, y, r, isFanned, fanAngle, seenChipIdx, chipLit = null) {
      if (!stream) return;
      if (seenChipIdx) seenChipIdx.add(streamIdx);

      // vAlign is which edge of the chip sits at (lx,ly): "top" grows downward from ly,
      // "bottom" grows upward (so the chip doesn't overlap a node it sits above of),
      // "middle" is vertically centered on ly (used for the left/right diagonal case).
      let lx = x, ly = y + r + 3, align = "center", vAlign = "top";
      if (isFanned && fanAngle != null) {
        const cos = Math.cos(fanAngle);
        const sin = Math.sin(fanAngle);
        if (Math.abs(cos) > 0.3) {
          align = cos > 0 ? "left" : "right";
          vAlign = "middle";
          lx = x + cos * (r + 4);
          ly = y + sin * (r + 1);
        } else if (sin < 0) {
          vAlign = "bottom";
          ly = y - (r + 3);
        } else {
          vAlign = "top";
          ly = y + (r + 3);
        }
      }

      // Shared color rule (streamAccentRGB): audiobook→purple, music→green except
      // Plex stays its own gold, else platform color — matches the geo map's dots.
      const color = `rgb(${streamColorRGB(stream, [41, 171, 226]).join(",")})`;
      const name  = escapeHtml(typeof maskedUser === "function" ? maskedUser(stream.user) : (stream.user || "Someone"));
      const isPaused = stream.state === "paused";

      let chip = orbitLabelEls.get(streamIdx);
      if (!chip) {
        chip = document.createElement("div");
        chip.className = "np-orbit-label-chip";
        // Stop mouse/touch events from bubbling to the canvas's document-level
        // drag-release listener, which would otherwise also hit-test this click
        // and open the detail popup a second time.
        const stop = e => e.stopPropagation();
        chip.addEventListener("mousedown", stop);
        chip.addEventListener("mouseup", stop);
        chip.addEventListener("touchstart", stop);
        chip.addEventListener("touchend", stop);
        S.labelsLayer.appendChild(chip);
        orbitLabelEls.set(streamIdx, chip);
      }

      // Positioned purely by transform (left/top stay 0): writing left/top every frame
      // forced a layout pass per chip per frame; a transform is compositor-only.
      chip.style.color = color;
      chip.style.opacity = chipLit != null ? chipLit.toFixed(2) : "";
      const vShift = vAlign === "bottom" ? "-100%" : vAlign === "middle" ? "-50%" : "0";
      const hShift = align === "left" ? "0" : align === "right" ? "-100%" : "-50%";
      chip.style.transform = `translate3d(${lx}px,${ly}px,0) translate(${hShift},${vShift})`;

      // Only touch innerHTML when the visible content actually changed, so the
      // icon's CSS keyframe animation keeps running instead of restarting every frame.
      const sig = `${stream.mediaType}|${color}|${name}|${isPaused}`;
      if (chip.dataset.sig !== sig) {
        chip.dataset.sig = sig;
        chip.innerHTML = `<span class="np-orbit-icon-mini np-animated-thumb-icon${isPaused ? " is-paused" : ""}">${mediaIconHTML(stream.mediaType, color)}</span><span class="np-orbit-label-name">${name}</span>`;
      }

      chip.onclick = e => {
        e.stopPropagation();
        if (!stream.isServer) openStreamDetail(stream);
      };
    }

    // haversineMi/compassBearing/niceRound (shared by orbit + radar) now live in
    // js/map/geo-math.js, loaded before this file.

    // Eases every group anchor's fan-out progress toward whatever expandedNetGroups
    // currently says, once per frame — see netGroupFanAnim's own declaration for why this
    // has to run independently of cachedGeoNodes. Called from drawOrbit/buildRadarNodes
    // (both run every frame regardless of whether cachedGeoNodes was just rebuilt).
    function updateGroupFanAnim(geoNodes) {
      const seen = new Set();
      for (const gn of geoNodes) {
        if (gn.groupSize <= 1 || gn.isFanned) continue;
        seen.add(gn.idx);
        let anim = netGroupFanAnim.get(gn.idx);
        if (!anim) { anim = { t: 0 }; netGroupFanAnim.set(gn.idx, anim); }
        const target = expandedNetGroups.has(gn.idx) ? 1 : 0;
        anim.t += (target - anim.t) * 0.18;
        if (Math.abs(target - anim.t) < 0.002) anim.t = target;
      }
      // Group vanished (stream ended) — drop its animation state rather than let the Map
      // grow forever across a long-running session.
      for (const key of netGroupFanAnim.keys()) {
        if (!seen.has(key)) netGroupFanAnim.delete(key);
      }
    }
    function groupFanT(parentIdx) {
      return netGroupFanAnim.get(parentIdx)?.t ?? 0;
    }

    // Resolve per-stream geo data (dist in miles, bearing in radians, city string)
    function resolveGeoNodes() {
      // Capped to MAX_NETWORK_NODES — matches the cap applied to renderNetwork()'s own
      // collectStreams() call, so orbit/radar show the same node set as matrix mode.
      const allStreams = collectStreams().slice(0, MAX_NETWORK_NODES);
      const rawNodes = allStreams.map((s, i) => {
        const isLocal = !s || !s.ip || isPrivateIP(s.ip);
        if (isLocal && S.cachedHome) {
          return {
            idx: i,
            dist: 0,
            bear: 0,
            city: "Local",
            hasGeo: true,
            lat: S.cachedHome.lat,
            lon: S.cachedHome.lon
          };
        }
        if (S.cachedHome && s && s.ip && S.cachedGeoData[s.ip]) {
          const loc = S.cachedGeoData[s.ip];
          if (loc.lat && loc.lon) {
            return {
              idx: i,
              dist: haversineMi(S.cachedHome.lat, S.cachedHome.lon, loc.lat, loc.lon),
              bear: compassBearing(S.cachedHome.lat, S.cachedHome.lon, loc.lat, loc.lon),
              city: loc.city || loc.country || "",
              hasGeo: true,
              lat: loc.lat,
              lon: loc.lon
            };
          }
        }
        return { idx: i, dist: null, bear: null, city: "", hasGeo: false };
      });

      const coordGroups = new Map();
      rawNodes.forEach(node => {
        if (!node.hasGeo) return;
        const key = `${node.lat.toFixed(4)},${node.lon.toFixed(4)}`;
        if (!coordGroups.has(key)) {
          coordGroups.set(key, []);
        }
        coordGroups.get(key).push(node);
      });

      const outNodes = [];
      rawNodes.forEach(node => {
        if (!node.hasGeo) {
          outNodes.push({
            ...node,
            isCollapsed: false,
            groupSize: 1,
            isFanned: false,
            parentIdx: null,
            locKey: null,
            streams: [allStreams[node.idx]]
          });
          return;
        }

        const key = `${node.lat.toFixed(4)},${node.lon.toFixed(4)}`;
        const group = coordGroups.get(key);
        const groupSize = group.length;
        const groupStreams = group.map(n => allStreams[n.idx]);
        const idxInGroup = group.indexOf(node);

        if (groupSize === 1) {
          outNodes.push({
            ...node,
            spiderOffset: null,
            isCollapsed: false,
            groupSize,
            isFanned: false,
            parentIdx: null,
            locKey: key,
            streams: groupStreams
          });
          return;
        }

        if (idxInGroup === 0) {
          const isExpanded = expandedNetGroups.has(node.idx);
          // Representative center node
          outNodes.push({
            ...node,
            spiderOffset: null,
            isCollapsed: false,
            groupSize,
            isFanned: false,
            parentIdx: null,
            locKey: key,
            streams: groupStreams,
            isGroupExpanded: isExpanded
          });

          // Fanned-out children are always emitted, regardless of isExpanded — the actual
          // open/closed motion is an eased per-frame animation (see updateGroupFanAnim /
          // groupFanT), not this instant boolean. Draw time scales their offset+opacity by
          // that eased progress, so a collapsed group's children just sit invisibly on top
          // of the parent (harmless) instead of not existing at all, which is what lets a
          // tap glide open/closed instead of popping.
          {
            group.forEach((childNode, childIdx) => {
              const angle = (2 * Math.PI / groupSize) * childIdx - Math.PI / 2;
              const radius = 48;
              outNodes.push({
                ...childNode,
                isCollapsed: false,
                groupSize: 1,
                isFanned: true,
                parentIdx: node.idx,
                fanAngle: angle,
                spiderOffset: {
                  dx: Math.cos(angle) * radius,
                  dy: Math.sin(angle) * radius
                },
                locKey: key,
                streams: [allStreams[childNode.idx]]
              });
            });
          }
        } else {
          // Collapsed secondary node
          outNodes.push({
            ...node,
            spiderOffset: null,
            isCollapsed: true,
            groupSize: 1,
            isFanned: false,
            parentIdx: null,
            locKey: key,
            streams: [allStreams[node.idx]]
          });
        }
      });
      return outNodes;
    }

    // ── #5 Signal static — randomly glitches a connection edge ──
    function tickGlitch(key) {
      if (!glitch.has(key) && Math.random() < 0.0045) glitch.set(key, 10 + Math.floor(Math.random() * 16));
      if (glitch.has(key)) {
        const left = glitch.get(key) - 1;
        if (left <= 0) { glitch.delete(key); return false; }
        glitch.set(key, left);
        return true;
      }
      return false;
    }

    // TV-static interference — a dense scatter of short jittery specks along the
    // line's path (same noise language as drawStaticParticle's pulse burst) plus an
    // occasional bright white flash, so a "signal lost" edge reads as intentional
    // interference rather than a rendering glitch.
    function drawStaticLine(x1, y1, x2, y2, col) {
      ctx.save();
      glow(col, 6);
      const lineLen = Math.hypot(x2 - x1, y2 - y1);
      const speckCount = Math.max(10, Math.floor(lineLen / 5));
      for (let i = 0; i < speckCount; i++) {
        if (Math.random() < 0.5) continue;
        const t = Math.random();
        const px = x1 + (x2 - x1) * t + (Math.random() - 0.5) * 6;
        const py = y1 + (y2 - y1) * t + (Math.random() - 0.5) * 6;
        const len = 1 + Math.random() * 3;
        const ang = Math.random() * Math.PI * 2;
        ctx.strokeStyle = `rgba(${col},${(0.25 + Math.random() * 0.55).toFixed(2)})`;
        ctx.lineWidth = 0.8 + Math.random() * 0.6;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + Math.cos(ang) * len, py + Math.sin(ang) * len);
        ctx.stroke();
      }
      if (Math.random() < 0.2) {
        ctx.strokeStyle = "rgba(255,255,255,0.3)";
        ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      }
      noGlow(); ctx.restore();
    }

    // ── Static-burst transmission pulse (orbit mode) — a bright trackable
    // core speck surrounded by flickering TV-static jitter segments, reusing
    // the same jitter language as drawStaticLine's glitch effect.
    function drawStaticParticle(x1, y1, x2, y2, t, ac) {
      const alpha = t < 0.12 ? t/0.12 : t > 0.85 ? (1-t)/0.15 : 1;
      const px = x1 + (x2-x1)*t, py = y1 + (y2-y1)*t;
      const col = ac.join(",");
      ctx.save();
      glow(col, 8);
      const specks = 4 + Math.floor(Math.random() * 3);
      ctx.lineWidth = 1;
      for (let i = 0; i < specks; i++) {
        if (Math.random() < 0.25) continue;
        const jx = (Math.random() - 0.5) * 7;
        const jy = (Math.random() - 0.5) * 7;
        const len = 1.5 + Math.random() * 2.5;
        const ang = Math.random() * Math.PI * 2;
        ctx.strokeStyle = `rgba(${col},${(alpha * (0.35 + Math.random() * 0.55)).toFixed(2)})`;
        ctx.beginPath();
        ctx.moveTo(px + jx, py + jy);
        ctx.lineTo(px + jx + Math.cos(ang) * len, py + jy + Math.sin(ang) * len);
        ctx.stroke();
      }
      noGlow();
      ctx.fillStyle = `rgba(${col},${(alpha * 0.9).toFixed(2)})`;
      ctx.beginPath(); ctx.arc(px, py, 1.6, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }

    // ══════════════════════════════════════════════════════════════
    // ORBIT — concentric distance-based orbits, all rotating
    // ══════════════════════════════════════════════════════════════
    // orbitParts (module-scoped) is keyed by "origIdx:slot" (slot = position within
    // a group's stream count) so a grouped node gets one persistent, independently
    // -phased pulse per stream it represents, surviving periodic re-renders.

    // Text widths, cached per font+string: labels were re-measured every frame.
    const _textWidths = new Map();
    function measureCached(text) {
      const key = ctx.font + "|" + text;
      let w = _textWidths.get(key);
      if (w === undefined) {
        if (_textWidths.size > 500) _textWidths.clear();
        w = ctx.measureText(text).width;
        _textWidths.set(key, w);
      }
      return w;
    }

    // Shared frame scheduler for orbit/radar/matrix. Capped at ~60fps: orbit and matrix
    // advance per frame, so 120Hz displays ran them at double speed (and double cost).
    // Under prefers-reduced-motion it schedules nothing — each data update still draws
    // one fresh still frame through renderNetwork().
    const _netReduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
    let _lastNetFrameTs = 0;
    function scheduleNetworkFrame(fn) {
      if (_netReduceMotion.matches) { networkRAF = null; return; }
      networkRAF = requestAnimationFrame(ts => {
        if (ts - _lastNetFrameTs < 15.5) { scheduleNetworkFrame(fn); return; }
        _lastNetFrameTs = ts;
        fn();
      });
    }

    function drawOrbit() {
      const tick = networkTick;
      const w = canvas.width/dpr, h = canvas.height/dpr;
      const { ac, bgLine, srv } = getC();
      const cx = w/2, cy = h/2;
      let outerR = Math.min(w, h) * 0.465;

      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.save(); ctx.scale(dpr, dpr);
      const seenChipIdx = new Set();

      // Geo data for distance-scaled orbits — cached once per renderNetwork() call (see
      // cachedGeoNodes decl), not recomputed every frame.
      const geoNodes = cachedGeoNodes || resolveGeoNodes();
      updateGroupFanAnim(geoNodes);
      const dists = geoNodes.filter(n => n.hasGeo).map(n => n.dist);
      const maxDist = dists.length ? Math.max(...dists) : 0;
      const useGeo  = dists.length > 0 && S.cachedHome;

      // Compute normalized per-node TARGET orbital radius (scale S = 1). When every stream
      // is local (no remote distance to scale against), sit on the 2nd ring (0.6, matching
      // ringSet below) instead of bunching at the innermost ring — and once a remote stream
      // appears, the normal dist/maxDist formula takes back over and this eases out of the
      // way (see orbitRadiusAnim below), rather than jumping straight there.
      const nodeRadiiNorm = geoNodes.map((gn, i) => {
        if (useGeo && gn.hasGeo) {
          return maxDist > 0 ? (0.22 + 0.75 * (gn.dist / maxDist)) : 0.6;
        }
        const shells = Math.max(1, Math.ceil(nodeCount / 3));
        return 0.4 + 0.6 * ((i % shells) / shells);
      });

      // Calculate autofit constraint on scale (S) based on maximum orbital bounds (independent of rotation angle)
      // Proportional (not fixed-px) margins — a flat 75px eats a much bigger share of a
      // narrow mobile canvas than a desktop one, forcing the whole orbit to render tiny.
      // label() already clamps text to stay on-canvas independently, so this can run lean.
      const padX = Math.max(28, w * 0.09);
      const padY = Math.max(16, h * 0.07);
      const maxW = w / 2 - padX;
      const maxH = h / 2 - padY;
      const sConstraints = [];

      geoNodes.forEach((gn, origIdx) => {
        if (gn.isCollapsed) return;
        const baseIndex = gn.isFanned ? gn.parentIdx : origIdx;
        const r_norm = nodeRadiiNorm[baseIndex];
        
        let spiderDx = 0, spiderDy = 0;
        if (gn.spiderOffset) {
          spiderDx = Math.abs(gn.spiderOffset.dx);
          spiderDy = Math.abs(gn.spiderOffset.dy) * orbitPersp;
        }

        if (r_norm > 0.01) {
          const sX = (maxW - spiderDx) / r_norm;
          if (sX > 0) sConstraints.push(sX);
          
          const sY = (maxH - spiderDy) / (r_norm * orbitPersp);
          if (sY > 0) sConstraints.push(sY);
        }
      });

      let targetOuterR = Math.min(w, h) * 0.465; // fallback target scale
      if (sConstraints.length > 0) {
        const maxScaleLimit = Math.min(w * 0.48, h * 0.85);
        const minScaleLimit = Math.min(w, h) * 0.28;
        targetOuterR = Math.max(minScaleLimit, Math.min(maxScaleLimit, ...sConstraints));
      }

      // Smoothly ease scale towards targetOuterR to handle added/dropped streams smoothly
      if (orbitCurrentScale === null) {
        orbitCurrentScale = targetOuterR;
      } else {
        orbitCurrentScale += (targetOuterR - orbitCurrentScale) * 0.08;
      }
      outerR = orbitCurrentScale;

      // Ease each location's radius + fade-in opacity smoothly toward its target, keyed by
      // a stable lat/lon identity (not array index, which shifts as streams start/end) —
      // this is what turns "stream added/removed" into a glide/fade instead of an instant
      // jump. Only representative/singleton entries carry a location's own radius target;
      // fanned children resolve through nodeRadii[baseIndex] just like before.
      const seenLocKeys = new Set();
      geoNodes.forEach((gn, i) => {
        if (gn.isCollapsed || gn.isFanned || !gn.locKey) return;
        seenLocKeys.add(gn.locKey);
        let anim = orbitRadiusAnim.get(gn.locKey);
        if (!anim) anim = { rNorm: nodeRadiiNorm[i], opacity: 0 }; // new location: fade in from its own target ring
        anim.rNorm += (nodeRadiiNorm[i] - anim.rNorm) * 0.1;
        anim.opacity += (1 - anim.opacity) * 0.12;
        anim.bear = gn.bear;
        anim.color = (gn.groupSize > 1 ? srv : streamColorRGB(gn.streams && gn.streams[0], srv)).join(",");
        orbitRadiusAnim.set(gn.locKey, anim);
      });
      for (const [key, anim] of orbitRadiusAnim) {
        if (seenLocKeys.has(key)) continue;
        anim.opacity *= 0.88; // location departed — fade its ghost out, then drop it
        if (anim.opacity < 0.02) orbitRadiusAnim.delete(key);
      }

      // Compute actual per-node orbital radius, using the eased value for locations that have one
      const nodeRadii = geoNodes.map((gn, i) => {
        const anim = gn.locKey ? orbitRadiusAnim.get(gn.locKey) : null;
        return (anim ? anim.rNorm : nodeRadiiNorm[i]) * outerR;
      });

      // Unique orbit shell radii for ring drawing
      const ringSet = useGeo
        ? [outerR * 0.35, outerR * 0.6, outerR * 0.85, outerR]
        : [...new Set(nodeRadii.map(r => Math.round(r / 10) * 10))].slice(0, 4);

      drawBgPolar(cx, cy, outerR, ac, bgLine, orbitPersp, orbitAngle);

      // Orbit rails as perspective ellipses
      for (const r of ringSet) {
        ctx.save();
        ctx.beginPath(); ctx.ellipse(cx, cy, r, r * orbitPersp, 0, 0, Math.PI*2);
        ctx.strokeStyle = `rgba(${ac.join(",")},0.38)`; ctx.lineWidth = 1.2;
        ctx.setLineDash([5, 5]);
        ctx.lineDashOffset = -orbitAngle * r * 1.5;
        ctx.stroke(); ctx.setLineDash([]); ctx.lineDashOffset = 0;
        if (useGeo && maxDist) {
          const ringMi = niceRound(maxDist * (r / outerR));
          const lx = cx + Math.cos(orbitAngle) * r;
          const ly = cy + Math.sin(orbitAngle) * r * orbitPersp;
          label(`${ringMi.toLocaleString()}mi`, lx, ly - 5, `rgba(${ac.join(",")},0.85)`, 9);
        }
        ctx.restore();
      }

      // Node positions on tilted ellipse — depth determines draw order & size
      const leaves = geoNodes.map((gn, origIdx) => {
        if (gn.isCollapsed) return null;

        const baseIndex = gn.isFanned ? gn.parentIdx : origIdx;
        const baseAngle = useGeo && gn.hasGeo
          ? gn.bear - Math.PI / 2
          : (baseIndex / nodeCount) * Math.PI * 2 - Math.PI / 2;
        const a = baseAngle + orbitAutoAngle + orbitAngle;
        // Hard-capped at outerR: nodeRadii should already stay under it (see the 0.97 max
        // in nodeRadiiNorm above), but this guarantees the spoke's own endpoint can never
        // ride past the outermost ring even if scale-easing or a future formula tweak
        // briefly disagrees with that assumption.
        const r = Math.min(nodeRadii[baseIndex], outerR);
        const depth01 = (Math.sin(a) + 1) / 2; // 0 = far/top, 1 = near/bottom

        const bx = cx + Math.cos(a) * r;
        const by = cy + Math.sin(a) * r * orbitPersp;

        // groupT is this node's own eased fan progress: for a fanned child it's its
        // parent's, for a group anchor it's its own (drives the badge<->pill crossfade in
        // drawStreamNode) — everything else has nothing to animate here, so 0.
        const groupT = gn.isFanned ? groupFanT(gn.parentIdx)
          : gn.groupSize > 1 ? groupFanT(gn.idx) : 0;

        let x = bx;
        let y = by;
        if (gn.spiderOffset) {
          x += gn.spiderOffset.dx * groupT;
          y += gn.spiderOffset.dy * orbitPersp * groupT;
          // The fan-out offset is a fixed pixel radius unaware of the orbit's current
          // scale/ellipse — on a tightly-scaled orbit it can push a fanned child past the
          // outermost ring. Pull it back onto the ring boundary if so.
          const ex = (x - cx) / outerR, ey = (y - cy) / (outerR * orbitPersp);
          const ellipseD = Math.hypot(ex, ey);
          if (ellipseD > 1) {
            x = cx + (x - cx) / ellipseD;
            y = cy + (y - cy) / ellipseD;
          }
        }

        const locAnim = gn.locKey ? orbitRadiusAnim.get(gn.locKey) : null;

        return {
          x, y, bx, by,
          depth01,
          nodeR: 8 + depth01 * 5,
          lineAlpha: 0.22 + depth01 * 0.42,
          origIdx, idx: gn.idx, dist: gn.dist,
          groupSize: gn.groupSize,
          streams: gn.streams,
          spiderOffset: gn.spiderOffset,
          isFanned: gn.isFanned,
          fanAngle: gn.fanAngle,
          isGroupExpanded: gn.isGroupExpanded,
          groupT,
          locOpacity: locAnim ? locAnim.opacity : 1 // fades a newly-appeared location in
        };
      }).filter(Boolean);

      // Painter's algorithm: back-to-front
      const drawOrder = [...leaves].sort((a, b) => a.depth01 - b.depth01);

      // Connection lines (back-to-front, depth-based alpha/weight)
      for (const leaf of drawOrder) {
        if (leaf.isFanned) continue; // Skip spokes for fanned-out children!
        // Transmission line gradients from the neutral server color (hub end) to this
        // specific node's own platform/media color (node end) — matches how the node
        // itself is colored below, instead of a fixed two-tone (was blue-to-purple).
        const leafLineColor = leaf.groupSize > 1 ? srv : streamColorRGB(leaf.streams && leaf.streams[0], srv);
        const isGlitching = tickGlitch(`orbit-${leaf.origIdx}`);
        ctx.save();
        if (isGlitching) {
          drawStaticLine(cx, cy, leaf.bx, leaf.by, ac.join(","));
        } else {
          const la = leaf.lineAlpha;
          glow(leafLineColor.join(","), 2 + leaf.depth01 * 8);
          ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(leaf.bx, leaf.by);
          ctx.strokeStyle = G(cx, cy, leaf.bx, leaf.by, srv.join(","), la, leafLineColor.join(","), la * 0.65, `orbit-${leaf.origIdx}-a`);
          ctx.lineWidth = 0.8 + leaf.depth01 * 0.8; ctx.stroke();
          ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(leaf.bx, leaf.by);
          ctx.strokeStyle = G(cx, cy, leaf.bx, leaf.by, srv.join(","), la * 0.45, leafLineColor.join(","), la * 0.3, `orbit-${leaf.origIdx}-b`);
          ctx.lineWidth = 2.8; ctx.stroke();
        }
        noGlow(); ctx.restore();
      }

      // Data stream particles — server-to-node only, one per stream in a group,
      // and never from a group's center out to its exploded/fanned children.
      const seenPulseKeys = new Set();
      for (const leaf of drawOrder) {
        if (leaf.isFanned) continue;
        if (glitch.has(`orbit-${leaf.origIdx}`)) continue;
        const count = leaf.groupSize || 1;
        for (let slot = 0; slot < count; slot++) {
          const key = `${leaf.origIdx}:${slot}`;
          seenPulseKeys.add(key);
          let p = orbitParts.get(key);
          if (!p) {
            p = { t: Math.random(), speed: 0.0018 + Math.random() * 0.0016 };
            orbitParts.set(key, p);
          }
          const stream = leaf.streams && leaf.streams[slot];
          // Paused: freeze in place (still drawn, in the same paused-gray streamColorRGB
          // resolves to below) rather than keep traveling — motion reads as "playing".
          if (!(stream && stream.state === "paused")) p.t = (p.t + p.speed) % 1;
          drawStaticParticle(cx, cy, leaf.x, leaf.y, p.t, streamColorRGB(stream, ac));
        }
      }
      for (const key of orbitParts.keys()) {
        if (!seenPulseKeys.has(key)) orbitParts.delete(key);
      }

      // Nodes (back-to-front, depth-based size/brightness)
      for (const leaf of drawOrder) {
        if (leaf.isFanned) {
          ctx.save();
          ctx.beginPath(); ctx.moveTo(leaf.bx, leaf.by); ctx.lineTo(leaf.x, leaf.y);
          ctx.strokeStyle = `rgba(${srv.join(",")}, 0.45)`; ctx.lineWidth = 0.8;
          ctx.setLineDash([2, 2]); ctx.stroke(); ctx.setLineDash([]);
          ctx.restore();
        }

        // Individual nodes take their platform/media-type color; only group (cluster) nodes stay neutral/server-colored.
        const leafColor = leaf.groupSize > 1 ? srv : streamColorRGB(leaf.streams && leaf.streams[0], srv);
        // A fanned child's own opacity rides on its parent's groupT too (fades in/out with
        // the fan motion) — the group anchor itself always stays fully lit; groupT there
        // only drives drawStreamNode's internal badge<->pill crossfade, not its opacity.
        const nodeLit = (0.3 + leaf.depth01 * 0.7) * leaf.locOpacity * (leaf.isFanned ? leaf.groupT : 1);
        drawStreamNode(leaf.x, leaf.y, leaf.nodeR, leafColor, leaf.idx, nodeLit, leaf.groupSize, leaf.isFanned, leaf.fanAngle, leaf.isGroupExpanded, leaf.dist, true, seenChipIdx, null, leaf.groupT);
        if (leaf.dist != null && !leaf.isFanned && !leaf.isGroupExpanded) {
          if (leaf.groupSize > 1) {
            // Collapsed group: draw next to it (to the right)
            label(`${Math.round(leaf.dist).toLocaleString()}mi`, leaf.x + 12, leaf.y,
              `rgba(${srv.join(",")},${(0.45 + leaf.depth01 * 0.45).toFixed(2)})`, 8.5, false, "left");
          } else {
            // Standard node: draw above it
            label(`${Math.round(leaf.dist).toLocaleString()}mi`, leaf.x, leaf.y - leaf.nodeR - 5,
              `rgba(${srv.join(",")},${(0.45 + leaf.depth01 * 0.45).toFixed(2)})`, 8.5);
          }
        }
      }

      // Departed locations still fading out — a bare diamond ghost at its last known
      // position (no label chip; there's no live stream data left to show one).
      for (const [key, anim] of orbitRadiusAnim) {
        if (seenLocKeys.has(key)) continue;
        const a = (anim.bear - Math.PI / 2) + orbitAutoAngle + orbitAngle;
        const r = anim.rNorm * outerR;
        const gx = cx + Math.cos(a) * r;
        const gy = cy + Math.sin(a) * r * orbitPersp;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(gx, gy - 8); ctx.lineTo(gx + 5.6, gy); ctx.lineTo(gx, gy + 8); ctx.lineTo(gx - 5.6, gy);
        ctx.closePath();
        ctx.fillStyle = `rgba(${anim.color},${(0.12 * anim.opacity).toFixed(3)})`;
        ctx.strokeStyle = `rgba(${anim.color},${(0.85 * anim.opacity).toFixed(3)})`;
        ctx.lineWidth = 1.2;
        ctx.fill(); ctx.stroke();
        ctx.restore();
      }

      // Remove label chips for nodes that vanished this frame (collapsed/regrouped)
      for (const [idx, el] of orbitLabelEls) {
        if (!seenChipIdx.has(idx)) { el.remove(); orbitLabelEls.delete(idx); }
      }

      // Store current active coordinates for click handlers
      window.MarqueeMap.renderedNodes = drawOrder.map(leaf => {
        const gn = geoNodes[leaf.origIdx];
        return {
          x: leaf.x,
          y: leaf.y,
          idx: leaf.idx,
          city: gn.city || "",
          streams: gn.streams || []
        };
      });



      // Hub
      const pulse = Math.sin(tick * 0.06) * 0.5 + 0.5;
      drawHub(cx, cy, 10, srv, pulse);

      ctx.restore();
      if (!isDraggingOrbit) {
        orbitAutoAngle += 0.0028;
      }
      networkTick++;
      scheduleNetworkFrame(drawOrbit);
    }

    // ══════════════════════════════════════════════════════════════
    // RADAR — rotating sweep, phosphor blips, arc lines on lock
    // (radarNodeLit/phosphorBlips/radarArcs live at outer scope — see top of file)
    // ══════════════════════════════════════════════════════════════

    // Build radar node positions from geo data (or artistic fallback)
    function buildRadarNodes(cx, cy, maxR) {
      // Cached once per renderNetwork() call (see cachedGeoNodes decl), not recomputed every frame.
      const geoNodes = cachedGeoNodes || resolveGeoNodes();
      updateGroupFanAnim(geoNodes);
      const realDists = geoNodes.filter(n => n.hasGeo).map(n => n.dist);
      const maxDist = realDists.length ? Math.max(...realDists) : 0;
      const useGeo  = realDists.length > 0 && S.cachedHome;

      const nodes = geoNodes.map(gn => {
        if (gn.isCollapsed) return null;

        // See the matching comment in drawOrbit's leaf-building — same meaning here.
        const groupT = gn.isFanned ? groupFanT(gn.parentIdx)
          : gn.groupSize > 1 ? groupFanT(gn.idx) : 0;

        if (gn.hasGeo && useGeo) {
          const canvasAngle = gn.bear - Math.PI / 2;
          // No remote stream to measure against (every stream is local) — there's no
          // meaningful "closer/farther" signal, so push local blips out near the edge
          // ring instead of bunching them at the center under the hub.
          const r = maxDist > 0
            ? maxR * 0.15 + maxR * 0.78 * (gn.dist / maxDist)
            : maxR * 0.88;

          const bx = cx + Math.cos(canvasAngle) * r;
          const by = cy + Math.sin(canvasAngle) * r;

          let x = bx;
          let y = by;
          if (gn.spiderOffset) {
            // The fixed 48px fan-out radius can push a fanned child (plus its name chip)
            // past the canvas edge when the group's own position already sits near the
            // panel border — shrink the radius to whatever room is actually available in
            // every direction from the group's base position so expanded entries always
            // stay on-screen, rather than spilling off the visible map. This scale is the
            // SAME for every child in the group (never a per-child/per-axis clamp), so they
            // stay perfectly equidistant from the group — just a smaller circle when space
            // is tight, never a lopsided one where whichever child is nearest an edge sits
            // closer than its siblings. Also carries groupT, so the fan-out (not just the
            // edge clamp) eases in/out with the rest of the animation.
            const margin = 62;
            const avail = Math.min(bx - margin, (cx * 2) - bx - margin, by - margin, (cy * 2) - by - margin);
            const fanScale = Math.max(0.06, Math.min(1, avail / 48)) * groupT;
            x += gn.spiderOffset.dx * fanScale;
            y += gn.spiderOffset.dy * fanScale;
          }

          return { x, y, bx, by, idx: gn.idx, dist: gn.dist, city: gn.city, streams: gn.streams, spiderOffset: gn.spiderOffset, groupSize: gn.groupSize, isFanned: gn.isFanned, parentIdx: gn.parentIdx, origIdx: gn.idx, fanAngle: gn.fanAngle, isGroupExpanded: gn.isGroupExpanded, groupT };
        }
        const a = (gn.idx / nodeCount) * Math.PI * 2 - Math.PI / 2;
        const r = maxR * (0.62 + (gn.idx % 3) * 0.12);
        return { x: cx + Math.cos(a)*r, y: cy + Math.sin(a)*r,
                 bx: cx + Math.cos(a)*r, by: cy + Math.sin(a)*r,
                 idx: gn.idx, dist: null, city: "", streams: gn.streams, spiderOffset: null, groupSize: 1, isFanned: false, origIdx: gn.idx, groupT };
      }).filter(Boolean);
      return { nodes, maxDist: useGeo ? maxDist : null };
    }

    function drawRadar() {
      const tick = networkTick;
      const w = canvas.width/dpr, h = canvas.height/dpr;
      const { ac, bgLine, srv } = getC();
      const cx = w/2, cy = h/2;
      const maxR = Math.min(w, h) * 0.465;

      // Normalize animation to wall-clock time instead of "per requestAnimationFrame
      // callback" — rAF fires at the display's refresh rate, which runs noticeably faster
      // on many phones (90/120Hz) than a standard 60Hz desktop monitor, making the sweep
      // (and everything paced off it) visibly faster on mobile than desktop otherwise.
      const nowTs = performance.now();
      const dtSec = lastRadarFrameTs != null ? Math.min((nowTs - lastRadarFrameTs) / 1000, 0.1) : 1 / 60;
      lastRadarFrameTs = nowTs;

      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.save(); ctx.scale(dpr, dpr);

      drawBgDotGrid(w, h, ac, bgLine);

      const { nodes: nodePositions, maxDist } = buildRadarNodes(cx, cy, maxR);

      // Concentric range rings with real mile labels
      for (let i = 1; i <= 3; i++) {
        const rr = maxR * i / 3;
        ctx.save();
        ctx.beginPath(); ctx.arc(cx, cy, rr, 0, Math.PI*2);
        ctx.strokeStyle = `rgba(${ac.join(",")},0.25)`; ctx.lineWidth = 1.2;
        ctx.setLineDash([5, 5]); ctx.stroke(); ctx.setLineDash([]);
        ctx.restore();
        const ringMi = maxDist ? niceRound(maxDist * (i / 3)) : null;
        label(ringMi != null ? `${ringMi.toLocaleString()}mi` : `R${i}`,
              cx + rr - 2, cy - 4, `rgba(${ac.join(",")},0.75)`, 8);
      }

      // Cardinal direction labels
      for (const [lbl, dx, dy] of [["N",0,-1],["E",1,0],["S",0,1],["W",-1,0]]) {
        const pad = maxR * 1.12;
        label(lbl, cx + dx*pad, cy + dy*pad + 3, `rgba(${ac.join(",")},0.55)`, 8.5);
      }

      // Faint crosshair
      ctx.save();
      ctx.strokeStyle = `rgba(${ac.join(",")},0.12)`; ctx.lineWidth = 0.8;
      ctx.beginPath(); ctx.moveTo(cx, cy - maxR*1.05); ctx.lineTo(cx, cy + maxR*1.05); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx - maxR*1.05, cy); ctx.lineTo(cx + maxR*1.05, cy); ctx.stroke();
      ctx.restore();

      // ── Phosphor blip trail (drawn before sweep so sweep paints over) ── age/maxAge are in
      // seconds (not frames) so the trail's lifetime tracks wall-clock time consistently.
      for (let i = phosphorBlips.length - 1; i >= 0; i--) {
        const b = phosphorBlips[i];
        b.age += dtSec;
        if (b.age >= b.maxAge) { phosphorBlips.splice(i, 1); continue; }
        const alpha = (1 - b.age / b.maxAge) * 0.55;
        const radius = 2.5 + (b.age / b.maxAge) * 3;
        ctx.save();
        ctx.beginPath(); ctx.arc(b.x, b.y, radius, 0, Math.PI*2);
        ctx.fillStyle = `rgba(${ac.join(",")},${alpha.toFixed(3)})`; ctx.fill();
        // Secondary glow ring
        ctx.beginPath(); ctx.arc(b.x, b.y, radius * 2, 0, Math.PI*2);
        ctx.strokeStyle = `rgba(${ac.join(",")},${(alpha * 0.3).toFixed(3)})`;
        ctx.lineWidth = 0.8; ctx.stroke();
        ctx.restore();
      }

      // ── Fading arc lines from hub to recently locked nodes ── age/maxAge in seconds, same as phosphorBlips above.
      for (let i = radarArcs.length - 1; i >= 0; i--) {
        const arc = radarArcs[i];
        arc.age += dtSec;
        if (arc.age >= arc.maxAge) { radarArcs.splice(i, 1); continue; }
        const alpha = (1 - arc.age / arc.maxAge) * 0.55;
        const arcCol = arc.color || ac.join(",");
        ctx.save();
        glow(arcCol, 6);
        const bx = arc.bx ?? arc.x;
        const by = arc.by ?? arc.y;
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(bx, by);
        // Gradient from the neutral server color (hub end) to this node's own color (node end).
        ctx.strokeStyle = G(cx, cy, bx, by, srv.join(","), alpha, arcCol, alpha * 0.4, arc);
        ctx.lineWidth = 1.6; ctx.stroke();

        if (arc.bx && arc.x !== arc.bx) {
          ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(arc.x, arc.y);
          ctx.strokeStyle = `rgba(${arcCol}, ${alpha * 0.7})`;
          ctx.lineWidth = 0.8;
          ctx.setLineDash([2, 2]); ctx.stroke(); ctx.setLineDash([]);
        }
        noGlow(); ctx.restore();
      }

      // Check sweep contact. sweepSpeed is "radians per nominal 60fps frame" (its historical
      // meaning, kept so the existing nodeCount-scaling tuning still reads the same way) —
      // actual angle/decay advancement below is scaled by dtSec so it plays at this same
      // pace in wall-clock time regardless of the display's actual refresh rate.
      const sweepSpeed = (0.022 + nodeCount * 0.004) * 0.75;   // faster with more streams; 75% of original pace
      // Decay is paced to the sweep's own rotation period (now in seconds), so a blip has
      // just finished fading out by the moment the sweep comes back around to relight it —
      // instead of fading out early and sitting dark for the rest of the lap.
      const rotationSeconds = (Math.PI * 2) / (sweepSpeed * 60);
      const litDecayPerSec = 1 / rotationSeconds;
      for (const n of nodePositions) {
        // Fanned-out children of an expanded group ride on the group's own blip instead of
        // each independently lighting up at their own (fanned, offset) angle from center —
        // otherwise every child in a group flashes at a different, seemingly random moment
        // as the sweep passes each one's individual position.
        if (n.isFanned) continue;
        const nodeA = Math.atan2(n.y - cy, n.x - cx);
        const sw = ((radarAngle % (Math.PI*2)) + Math.PI*2) % (Math.PI*2);
        const na = (nodeA + Math.PI*2) % (Math.PI*2);
        const diff = Math.abs(sw - na);
        const hit = diff < 0.13 || diff > Math.PI*2 - 0.13;
        const curLit = radarNodeLit.get(n.idx) || 0;
        if (hit && curLit < 0.5) {  // debounce: only trigger when faded
          radarNodeLit.set(n.idx, 1);
          phosphorBlips.push({ x: n.x, y: n.y, age: 0, maxAge: rotationSeconds });
          const arcColor = (n.groupSize > 1 ? srv : streamColorRGB(n.streams && n.streams[0], srv)).join(",");
          radarArcs.push({ x: n.x, y: n.y, bx: n.bx, by: n.by, age: 0, maxAge: rotationSeconds * 0.7, color: arcColor });
        } else {
          radarNodeLit.set(n.idx, Math.max(0, curLit - litDecayPerSec * dtSec));
        }
      }

      // Sweep sector (trailing gradient wedge)
      const sweepLen = Math.PI * 0.28;
      ctx.save();
      for (let i = 0; i < 28; i++) {
        const a1 = radarAngle - sweepLen * (1 - i/28);
        const a2 = radarAngle - sweepLen * (1 - (i+1)/28);
        const alpha = (i / 28) * 0.24;
        ctx.beginPath(); ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, maxR * 1.05, a1, a2);
        ctx.closePath();
        ctx.fillStyle = `rgba(${ac.join(",")},${alpha.toFixed(3)})`; ctx.fill();
      }
      ctx.restore();

      // Sweep leading edge
      ctx.save();
      glow(ac.join(","), 16);
      ctx.beginPath(); ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(radarAngle)*maxR*1.05, cy + Math.sin(radarAngle)*maxR*1.05);
      ctx.strokeStyle = `rgba(${ac.join(",")},0.85)`; ctx.lineWidth = 1.5; ctx.stroke();
      noGlow(); ctx.restore();

      // Draw nodes
      const seenChipIdx = new Set();
      for (const n of nodePositions) {
        // A fully collapsed group's fanned children are not rendered at all — not even at
        // a faded opacity — matching how they never existed pre-animation when collapsed.
        // (orbit keeps its opacity-only fade here; radar's blip-less, chip+dashed-line-only
        // representation reads as leftover "ghost" entries at any nonzero-but-tiny opacity,
        // so radar gets a hard cutoff instead of trusting the fade to reach exactly 0.)
        if (n.isFanned && n.groupT < 0.01) continue;

        // Fanned children inherit their parent group's lit state (the sweep loop above never
        // sets their own idx) so the whole group flashes together as one blip event — but
        // it's also premultiplied by groupT here, so a fanned child's blip+chip fades in/out
        // with the group's own open/close animation on top of that shared flash.
        const lit = n.isFanned ? (radarNodeLit.get(n.parentIdx) || 0) * n.groupT : (radarNodeLit.get(n.idx) || 0);

        // Individual blips take their platform/media-type color; only group (cluster) nodes stay neutral/server-colored.
        const nodeColor = n.groupSize > 1 ? srv : streamColorRGB(n.streams && n.streams[0], srv);

        if (n.isFanned) {
          ctx.save();
          ctx.beginPath(); ctx.moveTo(n.bx, n.by); ctx.lineTo(n.x, n.y);
          ctx.strokeStyle = `rgba(${nodeColor.join(",")}, ${(0.45 * n.groupT).toFixed(3)})`; ctx.lineWidth = 0.8;
          ctx.setLineDash([2, 2]); ctx.stroke(); ctx.setLineDash([]);
          ctx.restore();
        }

        drawStreamNode(n.x, n.y, 6, nodeColor, n.idx, lit, n.groupSize, n.isFanned, n.fanAngle, n.isGroupExpanded, n.dist, true, seenChipIdx, { cx, cy }, n.groupT);

        // Fades on the exact same lit value (and timescale) as the blip and name chip
        // instead of its own separate frame-counted window, so all three stay in sync.
        if (lit > 0.04 && !n.isFanned && !n.isGroupExpanded) {
          const [ncr, ncg, ncb] = nodeColor;
          const labelFlashT = Math.max(0, (lit - 0.72) / 0.28);
          const nc = labelFlashT > 0
            ? `${Math.round(ncr + (255 - ncr) * labelFlashT)},${Math.round(ncg + (255 - ncg) * labelFlashT)},${Math.round(ncb + (255 - ncb) * labelFlashT)}`
            : nodeColor.join(",");
          ctx.save();
          // Same dramatic glow ramp (and white-hot flash on a fresh hit) as the blip itself,
          // so the distance label visibly flashes together with it, not a flat, fixed glow.
          glow(nc, 10 + 85 * lit * lit);
          ctx.fillStyle = `rgba(${nc},${(lit * 0.9).toFixed(2)})`;
          ctx.font = "9px var(--mono,monospace)"; ctx.textAlign = "center";
          ctx.fillText(n.dist != null ? `◉ ${Math.round(n.dist).toLocaleString()}mi` : "◉ LOCK", n.x, n.y - 14);
          ctx.restore();
        }
      }
      for (const [idx, el] of orbitLabelEls) {
        if (!seenChipIdx.has(idx)) { el.remove(); orbitLabelEls.delete(idx); }
      }

      // Server hub
      const pulse = Math.sin(tick * 0.07) * 0.5 + 0.5;
      drawHub(cx, cy, 10, srv, pulse);

      // Status bar — left/right corners, fixed-width degrees prevent bouncing. Bottom
      // corners specifically (this panel is bottom-anchored) sit right where a notched
      // phone's rounded screen corners cut into the display, so the fixed 10/34 margins
      // need the real safe-area inset added on top of their own baseline spacing — shifts
      // the labels inward only, doesn't touch the radar circle/compass above, which is
      // centered independently of these edge-anchored labels.
      const deg = ((radarAngle * 180 / Math.PI + 90) % 360 + 360) % 360;
      const safeL = window.MarqueeMap.safeInset("left");
      const safeR = window.MarqueeMap.safeInset("right");
      const safeB = window.MarqueeMap.safeInset("bottom");
      ctx.save();
      ctx.font = "9px var(--mono,monospace)";
      ctx.fillStyle = `rgba(${ac.join(",")},0.38)`;
      ctx.textAlign = "left";
      ctx.fillText(`SCANNING  ${String(Math.floor(deg)).padStart(3,'0')}°`, 10 + safeL, h - 34 - safeB);
      if (maxDist) {
        ctx.textAlign = "right";
        ctx.fillText(`MAX RANGE  ${Math.round(maxDist).toLocaleString()}mi`, w - 10 - safeR, h - 34 - safeB);
      }
      ctx.restore();

      // Store current active coordinates for click handlers
      window.MarqueeMap.renderedNodes = nodePositions.map(n => ({
        x: n.x,
        y: n.y,
        idx: n.idx,
        city: n.city || "",
        streams: n.streams || []
      }));



      ctx.restore();
      radarAngle += sweepSpeed * 60 * dtSec;
      networkTick++;
      scheduleNetworkFrame(drawRadar);
    }

    // ══════════════════════════════════════════════════════════════
    // MATRIX — floating data-shard nodes, spidery circuit-trace edges.
    // One node per stream, always — there is no grouping in this view.
    // matrixNodeMap/edgePackets/matrixSparks/matrixSparkCool live at outer scope (see
    // top of file) so a periodic refresh reconciles nodes in place instead of respawning
    // the whole cluster — that's also what makes a stream ending/starting update live.
    // ══════════════════════════════════════════════════════════════

    // Reconcile the live stream list into matrixNodeMap: keep existing nodes (position,
    // velocity, drag state) for streams still present, spawn new ones for new streams,
    // drop ones that ended.
    function reconcileMatrix(streamsList, cx, cy, w, h) {
      const seen = new Set();
      for (let i = 0; i < streamsList.length; i++) {
        const s = streamsList[i];
        const key = matrixStreamKey(s);
        seen.add(key);
        let n = matrixNodeMap.get(key);
        if (!n) {
          const a = Math.random() * Math.PI * 2;
          const dist = Math.min(w, h) * (0.2 + Math.random() * 0.16);
          n = {
            x: cx + Math.cos(a) * dist, y: cy + Math.sin(a) * dist,
            vx: (Math.random() - 0.5) * 0.1, vy: (Math.random() - 0.5) * 0.1,
            bobPhase: Math.random() * Math.PI * 2,
            bendSeed: Math.random(),
            dragging: false,
          };
          matrixNodeMap.set(key, n);
        }
        n.stream = s;
        n.idx = i;
        n.key = key;
      }
      for (const key of [...matrixNodeMap.keys()]) {
        if (!seen.has(key)) { matrixNodeMap.delete(key); matrixCardEls.get(key)?.remove(); matrixCardEls.delete(key); }
      }
    }

    // A hub→node "circuit trace": one horizontal-vertical-horizontal double bend, like
    // a PCB route rather than a wire. Bend position has a per-edge personality (bendSeed)
    // plus a slow living wobble so the board doesn't look frozen.
    // A proper multi-bend right-angle PCB trace (H,V,H,V,H) instead of a single two-bend
    // zigzag — reads as a genuine "spidery circuit board" route rather than a plain elbow.
    // Each segment alternates horizontal/vertical so it always lands exactly on (x2,y2)
    // regardless of the seed; the seed picks a stable-but-distinct route per node, with a
    // small time-based wobble so the board doesn't look perfectly static.
    function circuitPath(x1, y1, x2, y2, seed, tick) {
      const wobble = Math.sin(tick * 0.01 + seed * 37) * 0.08;
      const dx = x2 - x1, dy = y2 - y1;
      const f1 = Math.min(0.85, Math.max(0.08, 0.18 + seed * 0.32 + wobble));
      const f2 = Math.min(0.92, Math.max(0.2, 0.5 + ((seed * 1.9) % 1) * 0.35 - wobble));
      const fy = Math.min(0.85, Math.max(0.15, 0.32 + ((seed * 2.7) % 1) * 0.4));
      const mx1 = x1 + dx * f1;
      const mx2 = x1 + dx * f2;
      const my1 = y1 + dy * fy;
      return [
        { x: x1,  y: y1 },
        { x: mx1, y: y1 },
        { x: mx1, y: my1 },
        { x: mx2, y: my1 },
        { x: mx2, y: y2 },
        { x: x2,  y: y2 },
      ];
    }

    // Classic segment-segment intersection (parametric line test).
    function segIntersect(x1, y1, x2, y2, x3, y3, x4, y4) {
      const d = (x2 - x1) * (y4 - y3) - (y2 - y1) * (x4 - x3);
      if (Math.abs(d) < 1e-9) return null;
      const t = ((x3 - x1) * (y4 - y3) - (y3 - y1) * (x4 - x3)) / d;
      const u = ((x3 - x1) * (y2 - y1) - (y3 - y1) * (x2 - x1)) / d;
      if (t < 0 || t > 1 || u < 0 || u > 1) return null;
      return { x: x1 + t * (x2 - x1), y: y1 + t * (y2 - y1) };
    }

    // A packet traveling along a multi-segment circuit path (not just a straight line) —
    // rendered as a genuine glowing "ball of energy": a soft outer bloom, a brighter mid
    // layer, a hot white core, and a short fading tail so it reads as motion, not a dot that
    // teleports along the path.
    function drawPathParticle(path, t, col) {
      const lens = []; let total = 0;
      for (let i = 0; i < path.length - 1; i++) {
        const l = Math.hypot(path[i+1].x - path[i].x, path[i+1].y - path[i].y);
        lens.push(l); total += l;
      }
      function pointAt(tt) {
        let target = Math.max(0, Math.min(1, tt)) * total, i = 0;
        while (i < lens.length - 1 && target > lens[i]) { target -= lens[i]; i++; }
        const segLen = lens[i] || 1;
        const segT = Math.min(1, Math.max(0, target / segLen));
        const a = path[i], b = path[i + 1] || path[i];
        return { x: a.x + (b.x - a.x) * segT, y: a.y + (b.y - a.y) * segT };
      }
      const alpha = t < 0.1 ? t / 0.1 : t > 0.85 ? (1 - t) / 0.15 : 1;
      const { x: px, y: py } = pointAt(t);

      ctx.save();
      for (let i = 3; i >= 1; i--) {
        const { x: tx, y: ty } = pointAt(t - i * 0.012);
        const ta = alpha * (1 - i / 4) * 0.5;
        if (ta < 0.02) continue;
        ctx.fillStyle = `rgba(${col},${ta.toFixed(2)})`;
        ctx.beginPath(); ctx.arc(tx, ty, 1.6, 0, Math.PI * 2); ctx.fill();
      }

      glow(col, 14);
      ctx.beginPath(); ctx.arc(px, py, 4.2, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${col},${(alpha * 0.28).toFixed(2)})`; ctx.fill();
      ctx.beginPath(); ctx.arc(px, py, 2.6, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${col},${(alpha * 0.65).toFixed(2)})`; ctx.fill();
      noGlow();
      ctx.beginPath(); ctx.arc(px, py, 1.3, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255,255,255,${(alpha * 0.95).toFixed(2)})`; ctx.fill();
      ctx.restore();
    }

    // DOM overlay card (icon + user + title + progress bar) — reuses the S.labelsLayer
    // pattern from orbit/radar chips. Non-interactive: the canvas already owns click/drag.
    function updateMatrixCard(node, x, y, col) {
      const s = node.stream;
      if (!s) return;
      let card = matrixCardEls.get(node.key);
      if (!card) {
        card = document.createElement("div");
        card.className = "np-matrix-card";
        S.labelsLayer.appendChild(card);
        matrixCardEls.set(node.key, card);
      }
      card.style.left = `${x}px`;
      card.style.top = `${y}px`;
      card.style.color = `rgb(${col})`;
      card.style.borderColor = `rgba(${col},0.55)`;
      // Existing DOM elements don't naturally re-stack on top just because the canvas draw
      // order changed (they're already in the DOM at a fixed position) — bump this one's
      // z-index while it's the one being dragged so it visually rises above the others too.
      card.style.zIndex = node.dragging ? "20" : "";
      // Glitches in sync with this node's own transmission-line static burst (see
      // n._glitching/n._glitchVariant, set alongside the line above) — three different
      // corruption styles, picked randomly per burst.
      card.classList.toggle("glitch-a", node._glitching && node._glitchVariant === "glitch-a");
      card.classList.toggle("glitch-b", node._glitching && node._glitchVariant === "glitch-b");
      card.classList.toggle("glitch-c", node._glitching && node._glitchVariant === "glitch-c");

      const name = escapeHtml(typeof maskedUser === "function" ? maskedUser(s.user) : (s.user || "Someone"));
      const title = escapeHtml(s.title || "");
      const hasProgress = s.duration > 0 && s.viewOffset != null;
      const pct = hasProgress ? Math.min(100, (s.viewOffset / s.duration) * 100) : 0;
      const isPaused = s.state === "paused";

      const sig = `${s.mediaType}|${col}|${name}|${title}|${Math.floor(pct)}|${isPaused}`;
      if (card.dataset.sig !== sig) {
        card.dataset.sig = sig;
        // User/title reuse the same marquee scroll mechanism as the compact live bar and the
        // geo map's wagon wheel — text that's too long to fit scrolls into view instead of
        // just truncating with an ellipsis.
        card.innerHTML = `<div class="np-matrix-row1">`
          + `<span class="np-matrix-icon np-animated-thumb-icon${isPaused ? " is-paused" : ""}">${mediaIconHTML(s.mediaType, `rgb(${col})`)}</span>`
          + `<div class="np-matrix-title-mask"><span class="np-ticker-inner np-matrix-user">${name}</span></div>`
          + `</div>`
          + `<div class="np-matrix-title-mask"><span class="np-ticker-inner np-matrix-title">${title}</span></div>`
          + (hasProgress ? `<div class="np-matrix-bar"><div class="np-matrix-bar-fill" style="width:${pct.toFixed(1)}%;background:rgb(${col})"></div></div>` : "");
        applyMatrixCardScroll(card);
      }
    }

    // Measures each masked user/title line after layout and applies the marquee-scroll
    // classes (same ones the compact live ticker/wagon wheel use) to whichever overflow.
    function applyMatrixCardScroll(card) {
      requestAnimationFrame(() => {
        card.querySelectorAll(".np-matrix-title-mask").forEach(mask => {
          const inner = mask.querySelector(".np-ticker-inner");
          if (!inner) return;
          inner.classList.remove("np-scroll-loop");
          inner.style.removeProperty("--np-scroll-dist");
          const overflow = inner.scrollWidth - mask.clientWidth;
          if (overflow > 4) {
            inner.style.setProperty("--np-scroll-dist", `-${overflow + 8}px`);
            inner.classList.add("np-scroll-loop");
          }
        });
      });
    }

    function drawMatrix() {
      const tick = networkTick;
      const w = canvas.width/dpr, h = canvas.height/dpr;
      const { srv } = getC();
      const cx = w/2, cy = h/2;

      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.save(); ctx.scale(dpr, dpr);

      reconcileMatrix(streams, cx, cy, w, h);
      let streamNodes = [...matrixNodeMap.values()];

      // Drift + gentle "floating in zero-gravity" motion — slow random-walk velocity,
      // a soft pull back inside bounds, plus a per-node bob that doesn't feed back into
      // the physics (so it reads as floating, not as steering).
      const maxD = Math.min(w, h) * 0.42;
      for (const n of streamNodes) {
        if (!n.dragging) {
          n.x += n.vx; n.y += n.vy;
          const dx = n.x - cx, dy = n.y - cy, dist = Math.hypot(dx, dy);
          if (dist > maxD) { n.vx -= dx * 0.0004; n.vy -= dy * 0.0004; }
          n.vx += (Math.random() - 0.5) * 0.006; n.vy += (Math.random() - 0.5) * 0.006;
          n.vx *= 0.994; n.vy *= 0.994;
        }
      }

      // Float overlapping nodes apart — without this, dragging one on top of another (or
      // two just drifting together) would let their cards fully overlap; instead they
      // gently repel once closer than a card-width apart. The actively-dragged node isn't
      // pushed (stays exactly under the pointer); everything else yields around it.
      const minSep = 100;
      for (let i = 0; i < streamNodes.length; i++) {
        for (let j = i + 1; j < streamNodes.length; j++) {
          const a = streamNodes[i], b = streamNodes[j];
          const dx = b.x - a.x, dy = b.y - a.y;
          const dist = Math.hypot(dx, dy) || 0.001;
          if (dist < minSep) {
            const push = (minSep - dist) / dist * 0.5;
            const px = dx * push, py = dy * push;
            if (!a.dragging) { a.x -= px; a.y -= py; }
            if (!b.dragging) { b.x += px; b.y += py; }
          }
        }
      }

      for (const n of streamNodes) {
        n.bobPhase += 0.018;
        n._bx = n.x;
        n._by = n.y + Math.sin(n.bobPhase) * 3;
      }

      // Draw the node currently being dragged last so it visually sits on top of whatever
      // it's been moved over, instead of z-order being frozen at whenever each node was
      // first added.
      if (draggedNode && !draggedNode.isHub) {
        const di = streamNodes.indexOf(draggedNode);
        if (di !== -1) { streamNodes = streamNodes.slice(); streamNodes.push(streamNodes.splice(di, 1)[0]); }
      }

      // Circuit-trace edges, hub → each node
      const dashOffset = (tick * 0.6) % 16;
      const segs = []; // flattened segments this frame, for the spark/intersection pass
      for (let i = 0; i < streamNodes.length; i++) {
        const n = streamNodes[i];
        const bx = n._bx, by = n._by;
        const col = streamColorRGB(n.stream, srv).join(",");
        const dist = Math.hypot(bx - cx, by - cy);
        const maxE = Math.min(w, h) * 0.64;
        if (dist > maxE) continue;

        const pts = circuitPath(cx, cy, bx, by, n.bendSeed, tick);
        const glitchKey = `mx-${n.key}`;
        const isGlitching = tickGlitch(glitchKey);
        // Stash on the node so the card-drawing pass below can react without calling
        // tickGlitch() a second time this frame (it's stateful — a second call would
        // incorrectly advance/consume the glitch timer twice per frame).
        n._glitching = isGlitching;
        if (isGlitching && n._glitchVariant == null) {
          const gr = Math.random();
          n._glitchVariant = gr < 1/3 ? "glitch-a" : gr < 2/3 ? "glitch-b" : "glitch-c";
        }
        else if (!isGlitching) n._glitchVariant = null;
        ctx.save();
        if (isGlitching) {
          for (let s = 0; s < pts.length - 1; s++) drawStaticLine(pts[s].x, pts[s].y, pts[s+1].x, pts[s+1].y, col);
        } else {
          const alpha = (1 - dist / maxE) * 0.9;
          // Gradient from the neutral server color (hub end) to this node's own color (node
          // end) — varies in BOTH hue and brightness along the line (brighter/more neutral
          // near the hub, dimmer/fully the node's color near the node) so it reads clearly as
          // a two-tone trace instead of a flat-alpha hue shift that was easy to miss. The
          // gradient is defined along the straight hub→node axis; canvas gradients key off
          // spatial position, so it still reads correctly across the trace's bends.
          const gradWide = G(cx, cy, bx, by, srv.join(","), alpha * 0.3,  col, alpha * 0.14, `${n.key}-wide`);
          const gradMid  = G(cx, cy, bx, by, srv.join(","), alpha * 0.9,  col, alpha * 0.5,  `${n.key}-mid`);
          const gradCore = G(cx, cy, bx, by, srv.join(","), alpha,        col, alpha * 0.75, `${n.key}-core`);
          glow(col, 6);
          ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y);
          for (let s = 1; s < pts.length; s++) ctx.lineTo(pts[s].x, pts[s].y);
          ctx.strokeStyle = gradWide;
          ctx.lineWidth = 4.5; ctx.stroke();
          ctx.strokeStyle = gradMid;
          ctx.lineWidth = 1.6; ctx.stroke();
          ctx.setLineDash([4, 9]); ctx.lineDashOffset = -dashOffset;
          ctx.strokeStyle = gradCore;
          ctx.lineWidth = 1; ctx.stroke();
          ctx.setLineDash([]); ctx.lineDashOffset = 0;
          noGlow();
        }
        ctx.restore();

        for (let s = 0; s < pts.length - 1; s++) {
          segs.push({ x1: pts[s].x, y1: pts[s].y, x2: pts[s+1].x, y2: pts[s+1].y, edgeIdx: i, col });
        }

        if (tick % 70 === (i * 13) % 70) {
          // Store which node this packet belongs to (not a snapshot of its path) — the trace
          // itself is recomputed fresh every frame from the node's current position, so a
          // frozen path would visibly lag behind/diverge from the real line the moment the
          // node drifts or gets dragged.
          edgePackets.push({ nodeKey: n.key, t: 0, speed: 0.01 + Math.random() * 0.008, col });
        }
      }

      // Sparks — where two DIFFERENT traces physically cross, lightsaber-clash style.
      // Cooldown per edge-pair so a long-lived crossing pulses instead of glowing solid.
      // The pairwise check below is O(n²) in segment count — a spark crossing doesn't need
      // 60Hz precision, so it only runs every 3rd frame; sparks/debris already animate off
      // their own age each frame regardless, so skipping detection frames doesn't skip motion.
      const MATRIX_DEBRIS_CAP = 300;
      if (tick % 3 === 0) {
        for (let a = 0; a < segs.length; a++) {
          for (let b = a + 1; b < segs.length; b++) {
            const A = segs[a], B = segs[b];
            if (A.edgeIdx === B.edgeIdx) continue;
            const hit = segIntersect(A.x1, A.y1, A.x2, A.y2, B.x1, B.y1, B.x2, B.y2);
            if (!hit) continue;
            const pairKey = A.edgeIdx < B.edgeIdx ? `${A.edgeIdx}:${B.edgeIdx}` : `${B.edgeIdx}:${A.edgeIdx}`;
            if (!matrixSparkCool.get(pairKey)) {
              matrixSparks.push({ x: hit.x, y: hit.y, age: 0, maxAge: 24, col1: A.col, col2: B.col });
              matrixSparkCool.set(pairKey, 16 + Math.floor(Math.random() * 14));
              // Falling embers — shoot out from the clash point and immediately arc down hard
              // under gravity while fading, like real metal-grinder/cutting-torch sparks (not
              // floating upward — no upward kick, and gravity dominates the initial burst fast).
              // Capped total so a burst of simultaneous crossings can't spawn unbounded particles.
              const debrisCount = Math.min(8 + Math.floor(Math.random() * 7), MATRIX_DEBRIS_CAP - matrixDebris.length);
              for (let d = 0; d < debrisCount; d++) {
                const ang = Math.random() * Math.PI * 2;
                const spd = 1 + Math.random() * 2.6;
                matrixDebris.push({
                  x: hit.x, y: hit.y,
                  vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd * 0.4,
                  grav: 0.32 + Math.random() * 0.22,
                  alpha: 1, decay: 0.014 + Math.random() * 0.018,
                  color: Math.random() > 0.5 ? A.col : B.col,
                  r: 0.7 + Math.random() * 1.3,
                });
              }
            }
          }
        }
        for (const [k, v] of matrixSparkCool) { if (v <= 1) matrixSparkCool.delete(k); else matrixSparkCool.set(k, v - 1); }
      }

      for (let i = matrixSparks.length - 1; i >= 0; i--) {
        const sp = matrixSparks[i];
        sp.age++;
        if (sp.age >= sp.maxAge) { matrixSparks.splice(i, 1); continue; }
        const t = sp.age / sp.maxAge;
        const alpha = 1 - t;
        ctx.save();
        glow("255,255,255", 20 * alpha);
        ctx.beginPath(); ctx.arc(sp.x, sp.y, 2 + t * 4, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255,255,255,${(alpha * 0.9).toFixed(2)})`;
        ctx.fill();
        noGlow();
        const rays = 8;
        for (let r = 0; r < rays; r++) {
          const ang = (r / rays) * Math.PI * 2 + sp.age * 0.15;
          const len = 5 + t * 16;
          const rc = r % 2 === 0 ? sp.col1 : sp.col2;
          ctx.strokeStyle = `rgba(${rc},${(alpha * 0.85).toFixed(2)})`;
          ctx.lineWidth = 1.3;
          ctx.beginPath(); ctx.moveTo(sp.x, sp.y);
          ctx.lineTo(sp.x + Math.cos(ang) * len, sp.y + Math.sin(ang) * len);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Falling ember debris
      for (let i = matrixDebris.length - 1; i >= 0; i--) {
        const p = matrixDebris[i];
        p.vy += p.grav; p.x += p.vx; p.y += p.vy; p.alpha -= p.decay;
        if (p.alpha <= 0) { matrixDebris.splice(i, 1); continue; }
        ctx.save();
        glow(p.color, 5);
        ctx.fillStyle = `rgba(${p.color},${p.alpha.toFixed(2)})`;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
        noGlow();
        ctx.restore();
      }

      // Data-flow packets riding the circuit traces — path is recomputed fresh from the
      // node's live position every frame (see the push site above for why).
      for (let i = edgePackets.length - 1; i >= 0; i--) {
        const p = edgePackets[i];
        p.t += p.speed;
        const node = matrixNodeMap.get(p.nodeKey);
        if (p.t >= 1 || !node) { edgePackets.splice(i, 1); continue; }
        const livePath = circuitPath(cx, cy, node._bx, node._by, node.bendSeed, tick);
        drawPathParticle(livePath, p.t, p.col);
      }

      // Nodes — the hex "data shard" frame is a DOM clip-path now (see .np-matrix-card in
      // style.css), not drawn here on canvas, so each entry's frame and text share one
      // z-index and always stack together as a single unit.
      for (const n of streamNodes) {
        const col = streamColorRGB(n.stream, srv).join(",");
        updateMatrixCard(n, n._bx, n._by, col);
      }

      // Hub
      const pulse = Math.sin(tick*0.06)*0.5+0.5;
      drawHub(cx, cy, 10, srv, pulse);

      ctx.restore();
      networkTick++;
      scheduleNetworkFrame(drawMatrix);
    }

    // Route
    if (style === "orbit")  drawOrbit();
    else if (style === "radar") drawRadar();
    else                    drawMatrix();
  }

  function stopNetwork() {
    if (networkRAF) { cancelAnimationFrame(networkRAF); networkRAF = null; }
    orbitCurrentScale = null;
    const bar = document.getElementById("np-net-ctrl-bar");
    if (bar) bar.style.display = S.activeMode !== "network" ? "none" : "";
  }


  window.MarqueeMap.renderNetwork = renderNetwork;
  window.MarqueeMap.stopNetwork = stopNetwork;
  window.MarqueeMap.closeNetworkPopup = closeNetworkPopup;
})();
