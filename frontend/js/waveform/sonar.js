// ════════════════════════════════════════════════════════════════════
// WAVEFORM MODE — Sonar ripple: concentric rings expanding outward from
// canvas center. Each platform emits its own ring train scaled by its
// own stream count. No spine ring — the server line is exclusive to
// sin/organic.
// ════════════════════════════════════════════════════════════════════
window.MarqueeWaveform.sonar = (function() {
  const rings = {}; // strand key -> expanding rings

  function reset() {
    for (const k in rings) rings[k].length = 0;
  }

  function draw(ctx, w, h, counts, colors) {
    const cx = w / 2, cy = h / 2;
    const maxR = Math.max(w, h) * 0.75;

    const sources = window.MarqueeWaveform._shared.strandKeys()
      .map(key => ({ key, own: counts[key] || 0, col: colors[key] }));

    for (const src of sources) {
      const arr = rings[src.key] || (rings[src.key] = []);
      // Full "fill strength" at own === 4 — spawn rate, ring speed, width,
      // glow, and starting brightness all cap out there.
      const ownCap = Math.min(src.own, 4);
      const spawnRate = 0.008 + ownCap * 0.05;
      if (Math.random() < spawnRate) {
        arr.push({
          r: 2,
          startAlpha: Math.min(0.35 + ownCap * 0.1625, 1.0),
        });
      }

      const growSpeed = 0.55 + ownCap * 0.35;
      const lineW     = 0.8 + ownCap * 0.8;
      const glow      = 2 + ownCap * 0.4;

      for (let i = arr.length - 1; i >= 0; i--) {
        const ring = arr[i];
        ring.r += growSpeed;
        const alpha = ring.startAlpha * Math.max(0, 1 - ring.r / maxR);
        if (alpha <= 0.02 || ring.r > maxR) { arr.splice(i, 1); continue; }
        ctx.save();
        ctx.strokeStyle = `rgba(${src.col},${alpha})`;
        ctx.lineWidth   = lineW;
        ctx.shadowColor = `rgba(${src.col},${Math.min(alpha * 0.7, 0.6)})`;
        ctx.shadowBlur  = glow;
        ctx.beginPath();
        ctx.arc(cx, cy, ring.r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  return { draw, reset };
})();
