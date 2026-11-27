// ════════════════════════════════════════════════════════════════════
// PARTICLE FIELD — the drifting background specks (dark/light/pirate themes).
// DOM-free: runs in js/workers/particles-worker.js on an OffscreenCanvas, or on the
// main thread as a fallback. js/ui/effects.js feeds it size, colors, pointer and state.
// ════════════════════════════════════════════════════════════════════
(function(root) {
  root.createParticleField = function(canvas) {
    const ctx = canvas.getContext("2d");
    let W = 0, H = 0, dpr = 1, colors = ["#ffffff"];
    let running = false, staticOnly = false, rafId = null, lastTs = 0;
    const mouse = { x: -999, y: -999 };
    let particles = [];
    const sprites = new Map(); // color -> pre-rendered glow sprite

    const schedule = typeof root.requestAnimationFrame === "function"
      ? fn => root.requestAnimationFrame(fn) : fn => setTimeout(() => fn(performance.now()), 16);
    const cancel = typeof root.cancelAnimationFrame === "function"
      ? id => root.cancelAnimationFrame(id) : id => clearTimeout(id);

    // A soft dot drawn once per color, then stamped with drawImage — replaces a
    // shadowBlur=6 fill per particle per frame (a blur pass each).
    function sprite(col) {
      let s = sprites.get(col);
      if (s) return s;
      const size = 32;
      s = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(size, size)
        : Object.assign(document.createElement("canvas"), { width: size, height: size });
      const g = s.getContext("2d");
      const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
      grad.addColorStop(0, col);
      grad.addColorStop(0.22, col);
      grad.addColorStop(0.3, col + "66");
      grad.addColorStop(1, col + "00");
      g.fillStyle = grad;
      g.fillRect(0, 0, size, size);
      sprites.set(col, s);
      return s;
    }

    const pick = () => colors[Math.floor(Math.random() * colors.length)];
    function seed() {
      particles = Array.from({ length: 55 }, () => ({
        x: Math.random() * W, y: Math.random() * H,
        r: Math.random() * 1.4 + 0.4,
        dx: (Math.random() - 0.5) * 0.22, dy: (Math.random() - 0.5) * 0.22,
        a: Math.random(), ta: Math.random() * 0.35 + 0.04,
        da: (Math.random() * 0.004 + 0.001) * (Math.random() < 0.5 ? 1 : -1),
        col: pick(),
      }));
    }

    function frame(advance) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      for (const p of particles) {
        if (advance) {
          p.x += p.dx; p.y += p.dy;
          if (p.x < 0) p.x = W; if (p.x > W) p.x = 0;
          if (p.y < 0) p.y = H; if (p.y > H) p.y = 0;
          const dx = p.x - mouse.x, dy = p.y - mouse.y, dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < 90 && dist > 0) { const f = (90 - dist) / 90 * 0.35; p.x += dx / dist * f; p.y += dy / dist * f; }
          p.a += p.da;
          if (p.a <= 0.02 || p.a >= p.ta) p.da *= -1;
        }
        ctx.globalAlpha = Math.max(0, Math.min(1, p.a));
        const d = (p.r + 3.2) * 2; // core radius r inside a ~6px glow, like the old shadowBlur
        ctx.drawImage(sprite(p.col), p.x - d / 2, p.y - d / 2, d, d);
      }
      ctx.globalAlpha = 1;
    }

    function tick(ts) {
      rafId = null;
      if (!running || staticOnly) return;
      if (ts - lastTs >= 15.5) { lastTs = ts; frame(true); } // ~60fps cap
      rafId = schedule(tick);
    }
    function update() {
      if (running && !staticOnly && rafId == null) rafId = schedule(tick);
      if ((!running || staticOnly) && rafId != null) { cancel(rafId); rafId = null; }
      if (running && staticOnly) frame(false);
    }

    return {
      setSize(w, h, ratio) {
        const first = !W;
        W = w; H = h; dpr = Math.min(ratio || 1, 2);
        canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
        if (first) seed();
        if (running && staticOnly) frame(false);
      },
      setColors(list) {
        colors = list;
        for (const p of particles) p.col = pick();
        if (running && staticOnly) frame(false);
      },
      setPointer(x, y) { mouse.x = x; mouse.y = y; },
      setState(isRunning, isStaticOnly) { running = isRunning; staticOnly = isStaticOnly; update(); },
    };
  };
})(typeof window !== "undefined" ? window : self);
