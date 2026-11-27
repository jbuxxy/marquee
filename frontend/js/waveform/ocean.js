// ════════════════════════════════════════════════════════════════════
// WAVEFORM MODE — Ocean swell: layered translucent wave fills, platforms
// stacked toward the foreground, with whitecap foam particles spawning
// near each layer's crest and popping/settling like real sea foam.
// ════════════════════════════════════════════════════════════════════
window.MarqueeWaveform.ocean = (function() {
  const foam = [];

  // Draw order = back-to-front, one layer per activity source, baselines spread from
  // 44% to 82% of the height (three sources: 44/63/82). No spine layer — the server
  // line is exclusive to sin/organic; ocean is platform-only.
  const baselineFor = (i, n) => n < 2 ? 0.62 : 0.44 + i * (0.38 / (n - 1));

  function reset() { foam.length = 0; }

  function blend(colA, colB, t) {
    const a = colA.split(",").map(Number), b = colB.split(",").map(Number);
    return a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(",");
  }

  function draw(ctx, w, h, counts) {
    const { threadSample, THREADS, HIGHLIGHT } = window.MarqueeWaveform._shared;

    for (let i = foam.length - 1; i >= 0; i--) {
      if (foam[i].life <= 0) foam.splice(i, 1);
    }
    if (foam.length > 260) foam.length = 260;

    const keys = window.MarqueeWaveform._shared.strandKeys();
    const layers = keys.map((key, i) => ({ key, baseline: baselineFor(i, keys.length) }));
    for (const layer of layers) {
      const thread = THREADS.find(t => t.key === layer.key);
      const own    = counts[layer.key] || 0;
      const total  = counts.total;
      const baseY  = h * layer.baseline;
      // Full "fill strength" at own === 4 — swell hits its max amplitude,
      // opacity, and band thickness there instead of drifting past it.
      const ownCap = Math.min(own, 4);
      const amp    = h * (0.07 + ownCap * 0.09);
      const alpha  = 0.20 + ownCap * 0.135;
      // Band thickness below the curve — a fraction of the canvas, not a
      // fill-to-bottom wedge, so layers read as thin rolling swells on this
      // very shallow (~36px) strip instead of stacking into a solid blob.
      const band = h * (0.10 + ownCap * 0.06);

      const top = [];
      let crestX = 0, crestY = h;
      for (let x = 0; x <= w; x += 2) {
        const t = x / w;
        const y = baseY - threadSample(t, thread, own, total) * amp;
        top.push([x, y]);
        if (y < crestY) { crestY = y; crestX = x; }
      }

      ctx.beginPath();
      ctx.moveTo(top[0][0], top[0][1]);
      for (let i = 1; i < top.length; i++) ctx.lineTo(top[i][0], top[i][1]);
      for (let i = top.length - 1; i >= 0; i--) ctx.lineTo(top[i][0], top[i][1] + band);
      ctx.closePath();
      ctx.fillStyle = `rgba(${thread.col},${alpha})`;
      ctx.fill();

      // Bright crest-line rim — a translucent fill alone reads as a soft blob at this
      // size; a crisp lighter stroke along the top edge is what makes it legible as a
      // wave's surface rather than a smear.
      ctx.beginPath();
      ctx.moveTo(top[0][0], top[0][1]);
      for (let i = 1; i < top.length; i++) ctx.lineTo(top[i][0], top[i][1]);
      ctx.strokeStyle = `rgba(${blend(thread.col, HIGHLIGHT.col, 0.6)},${Math.min(alpha + 0.3, 0.85)})`;
      ctx.lineWidth = 1.25;
      ctx.stroke();

      // Foam spawns more readily and rides right along the crest rim above
      if (own > 0 && Math.random() < 0.13 * ownCap) {
        foam.push({
          x: crestX + (Math.random() - 0.5) * 14,
          y: crestY + (Math.random() - 0.5) * 3,
          vx: (Math.random() - 0.5) * 0.6,
          vy: -0.30 - Math.random() * 0.30,
          r: 1.4 + Math.random() * 1.6,
          life: 1.0,
          col: blend(thread.col, HIGHLIGHT.col, 0.88),
        });
      }
    }

    // Foam pops up off the crest, decelerates under gravity, and drifts to
    // a rest before dissolving — a straight-line drift reads as confetti,
    // not water, so this arcs like a bubble actually would.
    const gravity = 0.018;
    for (const p of foam) {
      ctx.save();
      ctx.globalAlpha = Math.min(p.life * 1.1, 1);
      ctx.fillStyle = `rgba(${p.col},1)`;
      ctx.shadowColor = `rgba(${p.col},0.9)`;
      ctx.shadowBlur = 3;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      p.x += p.vx;
      p.y += p.vy;
      p.vy += gravity;      // rise, crest, fall — not a straight drift
      p.vx *= 0.985;         // drag settles horizontal drift over time
      p.r  *= 0.992;         // shrinks as it dissolves
      p.life -= 0.014;
    }
  }

  return { draw, reset };
})();
