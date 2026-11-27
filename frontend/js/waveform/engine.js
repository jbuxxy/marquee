// ════════════════════════════════════════════════════════════════════
// WAVEFORM ENGINE — the drawing half of the header EKG + watch-card waves.
//
// DOM-free on purpose: it runs inside js/workers/wave-worker.js on OffscreenCanvases
// (so the always-on animation costs the page's main thread nothing), or on the main
// thread as a fallback where OffscreenCanvas isn't available. js/ui/waveform.js is the
// DOM-side controller that feeds it counts, colors, sizes and the visibility state.
//
// Defines self.MarqueeWaveform (self === window on the main thread). The lazily loaded
// modes in js/waveform/*.js attach to window.MarqueeWaveform and read ._shared; the
// worker aliases self.window = self, so they run unchanged in either place.
// ════════════════════════════════════════════════════════════════════
(function(root) {
  const W = root.MarqueeWaveform = root.MarqueeWaveform || {};

  // Seven inharmonic oscillators — ratios are irrational so the combined
  // waveform never repeats on any humanly perceptible timescale
  const osc = [
    { phase: 0.00, rate: 0.0137 },
    { phase: 1.27, rate: 0.0211 },
    { phase: 2.61, rate: 0.0089 },
    { phase: 0.84, rate: 0.0263 },
    { phase: 3.14, rate: 0.0071 },
    { phase: 1.93, rate: 0.0174 },
    { phase: 0.53, rate: 0.0052 },
  ];

  // Threads: server spine first (drawn behind), then one strand per activity source
  // (Plex, Jellyfin, AudioBookShelf and any app with an activity feed) on top. The list
  // of sources comes from the page (setStrands); colors from applyColors (theme-aware,
  // computed on the main thread). Both mutate THREADS/COLORS in place, never reassign,
  // so lazy modes holding a reference stay in sync.
  const SPINE = { key: null, col: "160,200,230", freq: 0.618, oi: [6,4,2,5], spine: true };
  const BUILTIN_STRANDS = {
    plex:     { col: "229,160,13",  freq: 1.000, oi: [0,1,4,3] },
    jellyfin: { col: "41,171,226",  freq: 1.414, oi: [2,3,5,1] },
    abs:      { col: "203,134,255", freq: 1.732, oi: [1,4,0,6] },
  };
  // Extra strands keep the inharmonic spacing: √5, √6, √7… with rotated oscillators.
  function extraStrand(i) {
    const oi = [0, 1, 2, 3].map(j => (i * 2 + j * 3 + 1) % 7);
    return { col: "41,171,226", freq: Math.sqrt(5 + i), oi };
  }
  const THREADS = [SPINE];
  const threadByKey = key => THREADS.find(t => t.key === key);
  const COLORS = { spine: SPINE.col };
  // Bright accent for pen tips / crest rims: white on dark themes, dark ink on light ones.
  const HIGHLIGHT = { col: "255,255,255" };
  // Sin-mode lanes, back to front (null = spine). Built-ins keep their original order.
  const SIN_ORDER = [];
  const SIN_RANK = { plex: 0, abs: 1, jellyfin: 3 };

  function setStrands(keys) {
    const prior = new Map(THREADS.map(t => [t.key, t]));
    THREADS.length = 1;
    let extra = 0;
    for (const key of keys) {
      if (!key || threadByKey(key)) continue;
      const base = BUILTIN_STRANDS[key] || extraStrand(extra++);
      const t = prior.get(key) || { key, spine: false, ...base, oi: [...base.oi] };
      THREADS.push(t);
      if (!COLORS[key]) COLORS[key] = t.col;
    }
    for (const k of Object.keys(COLORS)) if (k !== "spine" && !threadByKey(k)) delete COLORS[k];
    const strands = THREADS.slice(1).map(t => t.key);
    const ranked = strands.filter(k => k in SIN_RANK).sort((a, b) => SIN_RANK[a] - SIN_RANK[b]);
    const rest = strands.filter(k => !(k in SIN_RANK));
    SIN_ORDER.length = 0;
    SIN_ORDER.push(...ranked.slice(0, 2), null, ...ranked.slice(2), ...rest);
  }
  setStrands(Object.keys(BUILTIN_STRANDS));
  const strandKeys = () => THREADS.slice(1).map(t => t.key);

  function applyColors(c) {
    SPINE.col = COLORS.spine = c.spine;
    for (const t of THREADS) if (t.key && c[t.key]) t.col = COLORS[t.key] = c[t.key];
    HIGHLIGHT.col = c.highlight;
  }

  // Slow organic envelope per oscillator — avoids mechanical amplitude repetition
  function env(oi) {
    return 0.80 + 0.13 * Math.sin(osc[oi].phase * 0.17 + oi * 0.9)
                + 0.07 * Math.sin(osc[oi].phase * 0.06 + oi * 1.7);
  }

  // y value (normalized -1..1) for one thread at position t ∈ [0,1]
  function threadSample(t, thread, own, total) {
    const tau = t * Math.PI * 2;
    const f   = thread.freq;
    const oi  = thread.oi;

    if (thread.spine) {
      // Server spine: steady medium amplitude, breathes with total activity
      const a = env(oi[0]) * (0.14 + total * 0.032);
      return a * (
        0.55 * Math.sin(tau * f        + osc[oi[0]].phase) +
        0.27 * Math.sin(tau * f * 1.62 + osc[oi[1]].phase) +
        0.12 * Math.sin(tau * f * 2.73 + osc[oi[2]].phase) +
        0.06 * Math.sin(tau * f * 4.24 + osc[oi[3]].phase)
      );
    }

    // Platform strand: always visible; grows with own streams; nudged by others
    const others   = total - own;
    const ownAmp   = 0.30 + own   * 0.12;   // 0.30 idle (visible) → 0.78 at own=4
    const crossAmp = others * 0.014;         // other providers nudge gently
    const a        = (ownAmp + crossAmp) * env(oi[0]);
    const h3 = 0.04 + own * 0.025 + others * 0.004;
    const h4 = 0.01 + own * 0.014;
    // Normalize weights so |return| ≤ a — guarantees no clipping regardless of phase alignment
    const hw = 0.52 + 0.28 + h3 + h4;
    return a * (
      (0.52/hw) * Math.sin(tau * f        + osc[oi[0]].phase) +
      (0.28/hw) * Math.sin(tau * f * 2.14 + osc[oi[1]].phase) +
      (h3/hw)   * Math.sin(tau * f * 3.89 + osc[oi[2]].phase) +
      (h4/hw)   * Math.sin(tau * f * 6.18 + osc[oi[3]].phase)
    );
  }

  W._shared = { osc, env, threadSample, THREADS, COLORS, HIGHLIGHT, strandKeys };

  // ── Sin-wave mode (built in; the other modes load lazily) ───────────
  const sinParticles = [];
  // Small per-lane frequency offset so wires visually separate at 0 streams
  const FREQ_OFF = [0, 0.09, 0.18, 0.27];
  // Per-lane pen-tip sweep speed offset and comet trail length (spine lane unused)
  const PEN_SPEED_OFF = [0, 0.0022, 0, -0.0014];
  const PEN_TRAIL_LEN = [7, 5, 0, 10];
  const laneFreqOff  = li => li < 4 ? FREQ_OFF[li] : 0.27 + (li - 3) * 0.07;
  const laneSpeedOff = li => li < 4 ? PEN_SPEED_OFF[li] : ((li % 2) ? 0.0011 : -0.0009) * (1 + (li - 4) * 0.3);
  const laneTrailLen = li => li < 4 ? PEN_TRAIL_LEN[li] : 6 + (li % 3) * 2;

  function resetSin() {
    sinParticles.length = 0;
    THREADS.forEach(t => { if (t.sinTrail) t.sinTrail.length = 0; });
  }

  // Glow without shadowBlur: shadowBlur on a ~1000-segment path is a full Gaussian
  // blur pass per stroke per frame. A wide, faint under-stroke reads the same at this
  // size for a fraction of the cost.
  function glowStroke(ctx, col, alpha, lineW, blur) {
    ctx.strokeStyle = `rgba(${col},${Math.min(alpha * 0.22, 0.2)})`;
    ctx.lineWidth = lineW + blur * 1.1;
    ctx.stroke();
    ctx.strokeStyle = `rgba(${col},${alpha})`;
    ctx.lineWidth = lineW;
    ctx.stroke();
  }

  function drawSinMode(ctx, w, h, counts) {
    const tau     = Math.PI * 2;
    const midY    = h / 2;
    const baseAmp = h * 0.10;
    const maxAmp  = h * 0.42;
    const step    = w > 700 ? 2 : 1; // 1 sample per 2px is visually identical on wide canvases

    for (let i = sinParticles.length - 1; i >= 0; i--) {
      if (sinParticles[i].life <= 0) sinParticles.splice(i, 1);
    }
    if (sinParticles.length > 300) sinParticles.length = 300;

    ctx.lineJoin = "round";
    SIN_ORDER.forEach((key, li) => {
      const thread = threadByKey(key);
      if (!thread) return;
      const own    = key ? counts[key] || 0 : 0;
      const others = counts.total - own;

      if (thread.sinPhase === undefined) thread.sinPhase = li * (Math.PI / 2);
      if (!thread.spine) {
        if (thread.headT === undefined) thread.headT = li / SIN_ORDER.length;
        if (!thread.sinTrail) thread.sinTrail = [];
      }

      // Platform strands hit full strength at own === 4
      const ownCap = Math.min(own, 4);
      const amp   = baseAmp + (maxAmp - baseAmp) * Math.min(ownCap / 4 + others * 0.03, 1.0);
      const freq  = 0.65 + laneFreqOff(li) + ownCap * 0.42 + others * 0.04;
      const phase = thread.sinPhase;
      const alpha = Math.min(0.22 + ownCap * 0.195 + others * 0.014, 1.0);
      const lineW = 0.65 + ownCap * 0.45 + others * 0.04;
      const blur  = 1.2 + ownCap * 2.8 + others * 0.22;

      ctx.beginPath();
      for (let x = 0; x <= w; x += step) {
        const y = midY - amp * Math.sin(tau * freq * (x / w) + phase);
        x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      }
      ctx.lineTo(w, midY - amp * Math.sin(tau * freq + phase));
      glowStroke(ctx, thread.col, alpha, lineW, blur);

      // Traveling pen tip + fading comet trail (platform strands only)
      if (!thread.spine) {
        const speed = 0.0028 + counts.total * 0.0009 + laneSpeedOff(li);
        thread.headT = (thread.headT + speed) % 1;
        const hx = thread.headT * w;
        const hy = midY - amp * Math.sin(tau * freq * thread.headT + phase);
        thread.sinTrail.push({ x: hx, y: hy });
        if (thread.sinTrail.length > laneTrailLen(li)) thread.sinTrail.shift();

        ctx.fillStyle = `rgb(${thread.col})`;
        for (let i = 0; i < thread.sinTrail.length; i++) {
          const pt = thread.sinTrail[i];
          ctx.globalAlpha = (i / thread.sinTrail.length) * 0.32;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 0.75, 0, tau);
          ctx.fill();
        }
        // Halo + core instead of a shadowBlur'd dot
        ctx.globalAlpha = 0.28;
        ctx.beginPath();
        ctx.arc(hx, hy, 1.8 + (blur + 4) * 0.35, 0, tau);
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.fillStyle = `rgba(${HIGHLIGHT.col},0.95)`;
        ctx.beginPath();
        ctx.arc(hx, hy, 1.8, 0, tau);
        ctx.fill();
      }

      // Particles at own >= 2 — drift along the wave surface
      if (own >= 2 && Math.random() < 0.07 * own) {
        const t = Math.random();
        sinParticles.push({
          x: t * w,
          y: midY - amp * Math.sin(tau * freq * t + phase),
          vx: (0.35 + Math.random() * 0.55) * (Math.random() < 0.5 ? 1 : -1),
          vy: (Math.random() - 0.5) * 0.22,
          life: 1.0,
          r: 0.7 + Math.random() * 1.0,
          col: thread.col,
        });
      }

      thread.sinPhase = (thread.sinPhase + 0.021 * (1 + counts.total * 0.18)) % tau;
    });

    // Particles on top, no per-particle save/restore or shadow
    for (const p of sinParticles) {
      ctx.globalAlpha = p.life * 0.72;
      ctx.fillStyle = `rgb(${p.col})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, tau);
      ctx.fill();
      p.x += p.vx; p.y += p.vy; p.life -= 0.019;
    }
    ctx.globalAlpha = 1;
  }

  // ── Watch-card wash (binary idle/active; intensity lives in the header EKG) ──
  function drawCard(ctx, w, h, thread, total) {
    ctx.clearRect(0, 0, w, h);
    const baseY = h * 0.6, amp = h * 0.34;
    // Clamp how far the edge can sink so the wash never reads as a gap
    const floorY = h * 0.72;
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let x = 0; x < w; x += 3) {
      ctx.lineTo(x, Math.min(baseY - threadSample(x / w, thread, 1, total) * amp, floorY));
    }
    // Finish past the true right edge (the card clips the overdraw)
    ctx.lineTo(w + 2, Math.min(baseY - threadSample(1, thread, 1, total) * amp, floorY));
    ctx.lineTo(w + 2, h);
    ctx.closePath();
    ctx.fillStyle = `rgba(${thread.col},0.55)`;
    ctx.fill();
  }

  // ── Renderer: one loop for the EKG and all card canvases ─────────────
  // surfaces: { ekg: canvas, <strand key>: canvas, … } — the header EKG plus one wave per
  // live watch card, HTML or Offscreen canvases. loadMode(name, cb) makes W[name] available (importScripts in the
  // worker, a <script> tag on the main thread).
  W.createRenderer = function(surfaces, loadMode) {
    const size = {}; // id -> { w, h, dpr }
    const ctxs = {};
    for (const id in surfaces) ctxs[id] = surfaces[id].getContext("2d");
    let counts = { total: 0 };
    let mode = "sin", pendingMode = null;
    let running = false, staticOnly = false, rafId = null, lastTs = 0;

    const schedule = typeof root.requestAnimationFrame === "function"
      ? fn => root.requestAnimationFrame(fn)
      : fn => setTimeout(() => fn(performance.now()), 16);
    const cancel = typeof root.cancelAnimationFrame === "function"
      ? id => root.cancelAnimationFrame(id) : id => clearTimeout(id);

    function setSize(id, w, h, dpr) {
      const c = surfaces[id];
      if (!c || !w || !h) return;
      size[id] = { w, h, dpr };
      const bw = Math.round(w * dpr), bh = Math.round(h * dpr);
      if (c.width !== bw) c.width = bw;
      if (c.height !== bh) c.height = bh;
    }

    function renderFrame() {
      const e = size.ekg, ctx = ctxs.ekg;
      if (e && ctx) {
        ctx.setTransform(e.dpr, 0, 0, e.dpr, 0, 0);
        ctx.clearRect(0, 0, e.w, e.h);
        ctx.save();
        if (mode === "sin") drawSinMode(ctx, e.w, e.h, counts);
        else W[mode]?.draw?.(ctx, e.w, e.h, counts, COLORS);
        ctx.restore();
      }
      for (const key in ctxs) {
        if (key === "ekg") continue;
        const s = size[key], cctx = ctxs[key], thread = threadByKey(key);
        if (!s || !cctx || !thread || !counts[key]) continue; // inactive cards are hidden by CSS
        cctx.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
        drawCard(cctx, s.w, s.h, thread, counts.total);
      }
      // Phases advance continuously so lazy modes never need to "catch up"
      const speedMult = 1.0 + counts.total * 0.30;
      for (const o of osc) o.phase += o.rate * speedMult;
    }

    // Capped at ~60fps: every mode advances per frame, so uncapped 120Hz displays ran
    // the animation at double speed (and double the cost).
    function tick(ts) {
      rafId = null;
      if (!running) return;
      if (ts - lastTs >= 15.5) { lastTs = ts; renderFrame(); }
      rafId = schedule(tick);
    }

    function update() {
      const shouldRun = running && !staticOnly;
      if (shouldRun && rafId == null) rafId = schedule(tick);
      if (!shouldRun && rafId != null) { cancel(rafId); rafId = null; }
      if (running && staticOnly) renderFrame(); // reduced motion: one still frame per change
    }

    return {
      setSize(id, w, h, dpr) { setSize(id, w, h, dpr); if (staticOnly && running) renderFrame(); },
      setCounts(c) { counts = c; if (staticOnly && running) renderFrame(); },
      setColors(c) { applyColors(c); if (staticOnly && running) renderFrame(); },
      setStrands(keys) {
        setStrands(keys);
        if (mode === "sin") resetSin(); else W[mode]?.reset?.();
        if (staticOnly && running) renderFrame();
      },
      setMode(next) {
        const commit = () => {
          if (mode === "sin") resetSin(); else W[mode]?.reset?.();
          mode = next;
          if (staticOnly && running) renderFrame();
        };
        // A slow lazy load must not override a newer click that arrived meanwhile
        pendingMode = next;
        const commitIfCurrent = () => { if (pendingMode === next) { pendingMode = null; commit(); } };
        if (next === "sin" || W[next]) commitIfCurrent(); else loadMode(next, commitIfCurrent);
      },
      // running: on screen and tab visible. staticOnly: prefers-reduced-motion.
      setState(isRunning, isStaticOnly) { running = isRunning; staticOnly = isStaticOnly; update(); },
    };
  };
})(typeof window !== "undefined" ? window : self);
