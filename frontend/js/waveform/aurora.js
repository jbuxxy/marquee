// ════════════════════════════════════════════════════════════════════
// WAVEFORM MODE — Aurora flow: soft colored ribbons drifting/undulating
// per platform, driven by the same irrational-ratio oscillators as the
// sin/organic modes. Spine is an ambient full-canvas wash rather than a
// ribbon, so it stays visually distinct from the platform strands.
// ════════════════════════════════════════════════════════════════════
window.MarqueeWaveform.aurora = (function() {
  function reset() {} // no persistent state — driven entirely by shared osc phases

  // Ribbons spread evenly between 30% and 78% of the height (three sources: 30/54/78).
  const midYFrac = (i, n) => n < 2 ? 0.55 : 0.30 + i * (0.48 / (n - 1));

  function draw(ctx, w, h, counts, colors) {
    const { osc, env, THREADS, strandKeys } = window.MarqueeWaveform._shared;
    const order = strandKeys();
    const total = counts.total;

    const breathe = 0.6 + 0.4 * Math.sin(osc[0].phase * 0.6);
    const washAlpha = (0.05 + total * 0.018) * breathe;
    ctx.fillStyle = `rgba(${colors.spine},${washAlpha})`;
    ctx.fillRect(0, 0, w, h);

    order.forEach((key, ri) => {
      const thread = THREADS.find(t => t.key === key);
      const own = counts[key] || 0;
      // Full "fill strength" at own === 4 — amplitude/opacity/layer count
      // all cap out there instead of climbing indefinitely.
      const ownCap = Math.min(own, 4);
      const centerY = h * midYFrac(ri, order.length);
      const ampC = h * (0.06 + ownCap * 0.025);

      const pts = [];
      for (let x = 0; x <= w; x += 3) {
        const t = x / w;
        const y = centerY + ampC * env(thread.oi[0]) * (
          0.6 * Math.sin(t * Math.PI * 2 * thread.freq        + osc[thread.oi[0]].phase) +
          0.3 * Math.sin(t * Math.PI * 2 * thread.freq * 1.7  + osc[thread.oi[1]].phase) +
          0.1 * Math.sin(t * Math.PI * 2 * thread.freq * 2.9  + osc[thread.oi[2]].phase)
        );
        pts.push([x, y]);
      }

      const layers    = Math.round(2 + ownCap * 1.5);
      const spacing   = 1.4 + ownCap * 0.35;
      const baseAlpha = 0.18 + ownCap * 0.155;
      for (let L = 0; L < layers; L++) {
        const dy = (L - (layers - 1) / 2) * spacing;
        const falloff = 1 - Math.abs(L - (layers - 1) / 2) / ((layers - 1) / 2 + 1);
        ctx.save();
        ctx.strokeStyle = `rgba(${thread.col},${baseAlpha * falloff})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let i = 0; i < pts.length; i++) {
          const [x, y] = pts[i];
          i === 0 ? ctx.moveTo(x, y + dy) : ctx.lineTo(x, y + dy);
        }
        ctx.stroke();
        ctx.restore();
      }
    });
  }

  return { draw, reset };
})();
