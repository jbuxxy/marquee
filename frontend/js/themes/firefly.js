// ════════════════════════════════════════════════════════════════════
// FIREFLY THEME — tiled grass strip + firefly convergence
// Loaded eagerly alongside every other js/themes/*.js file (see index.html) — core
// theme state/dispatch lives in js/ui/theme.js, which calls into this file's init/stop
// functions from applyVisualTheme().
// ════════════════════════════════════════════════════════════════════

let fireflyGrassResizeHandler = null;
let fireflyConvergeTimer = null;

const FIREFLY_GRASS_OVERLAP = 0.4;
const FIREFLY_CONVERGE_BASES = [
  { n: 3, top: 35, left: 28 },
  { n: 7, top: 12, left: 72 },
  { n: 9, top: 42, left: 90 },
  { n: 11, top: 28, left: 48 },
];

// Firefly Night — grass SVG strip (assets/img/themes/firefly/firefly-grass.svg) tiled
// edge-to-edge along the bottom. Each tile mounts its own independent copy of the (cached,
// fetched-once) SVG template. The old Lottie version had only one real dotlottie-wc "master"
// player, with every other tile a plain <canvas> copying the master's rendered pixels each
// frame — a workaround for ~20 simultaneous Lottie WASM decoders being too slow (last tile's
// decoder wasn't ready until ~1.8s in). An SVG has no per-instance decode cost, so that whole
// clone-by-pixel-copy architecture is unnecessary now — the browser renders N independent
// copies natively and cheaply.
// Consecutive tiles overlap by this fraction of a tile's width — both hides the seam
// between repeats and keeps the strip reading as one continuous meadow rather than
// visibly stamped-out copies, so the visible horizontal advance per tile is smaller than
// its actual rendered width.

function fireflyGrassTileCount(tileWidth) {
  const advance = tileWidth * (1 - FIREFLY_GRASS_OVERLAP);
  return Math.ceil(window.innerWidth / advance) + 1;
}

function mountFireflyGrass() {
  const wrap = document.querySelector(".firefly-grass");
  if (!wrap || wrap.dataset.mounted) return;
  wrap.dataset.mounted = "1";
  const SRC = "assets/img/themes/firefly/firefly-grass.svg";
  const tileH = wrap.clientHeight || 85;
  const tileW = Math.round(tileH * 881 / 774); // native 881x774 aspect of the source asset
  const overlapPx = Math.round(tileW * FIREFLY_GRASS_OVERLAP);

  function mkTile(marginPx) {
    const tile = document.createElement("div");
    tile.className = "firefly-grass-tile";
    tile.style.cssText = `width:${tileW}px;height:${tileH}px;opacity:0;margin-left:-${marginPx}px;`;
    mountSvg(tile, SRC, tileW, tileH);
    return tile;
  }

  // A dedicated leading tile, pulled half its own width past the strip's left edge
  // (clipped by .firefly-grass's overflow:hidden) so the meadow already has grass
  // rendered right at x:0 instead of starting exactly at the edge, where any sub-pixel
  // mismatch between the tile boundary and the asset's own art would show as a seam
  // right at the front.
  const leadTile = mkTile(Math.round(tileW * 0.5));

  const build = () => {
    const need = fireflyGrassTileCount(tileW) + 1; // +1 for leadTile
    const firstBuild = !wrap.contains(leadTile);
    const newTiles = firstBuild ? [leadTile] : [];
    if (firstBuild) wrap.appendChild(leadTile);
    while (wrap.children.length < need) {
      const tile = mkTile(overlapPx);
      wrap.appendChild(tile);
      newTiles.push(tile);
    }
    while (wrap.children.length > need) wrap.lastElementChild.remove();
    if (!newTiles.length) return;
    // Every new tile starts at opacity:0 so the strip appears all at once rather than tiles
    // popping in one by one as each mounts — reveal only once the (usually already-cached)
    // SVG fetch has resolved.
    loadSvgTemplate(SRC).then(() => {
      newTiles.forEach((el) => { if (el.isConnected) el.style.opacity = "1"; });
    });
  };
  build();
  fireflyGrassResizeHandler = build;
  window.addEventListener("resize", fireflyGrassResizeHandler);
}

function unmountFireflyGrass() {
  const wrap = document.querySelector(".firefly-grass");
  if (!wrap) return;
  wrap.innerHTML = "";
  delete wrap.dataset.mounted;
  if (fireflyGrassResizeHandler) {
    window.removeEventListener("resize", fireflyGrassResizeHandler);
    fireflyGrassResizeHandler = null;
  }
}

// Rare firefly convergence (see @keyframes fireflyConverge in style.css) — 4 of the 12
// fireflies periodically gather at a shared bright point before drifting back apart. The
// CSS keyframe reads --conv-x/--conv-y off each firefly, but a plain infinite CSS animation
// re-reads the same static values every loop, so the rendezvous point would otherwise always
// land in the same spot. Re-rolling those custom properties from JS on an interval — same
// shape as rotateSeaMonsterCreature()/scheduleNextSeaMonsterSwim() (js/themes/abyss.js) —
// lets the point move around each cycle instead.

function rerollFireflyConvergence() {
  // Keep the rendezvous point clear of the header text and bottom toolbar.
  const targetXPct = 25 + Math.random() * 50; // 25%-75% of viewport width
  const targetYPct = 22 + Math.random() * 36; // 22%-58% of viewport height
  FIREFLY_CONVERGE_BASES.forEach(({ n, top, left }) => {
    const firefly = document.querySelector(`[data-theme="firefly"] .firefly:nth-child(${n})`);
    if (!firefly) return;
    firefly.style.setProperty("--conv-x", (targetXPct - left).toFixed(1) + "vw");
    firefly.style.setProperty("--conv-y", (targetYPct - top).toFixed(1) + "vh");
  });
}

function scheduleNextFireflyConverge() {
  rerollFireflyConvergence(); // pick a point immediately so the first convergence isn't fixed
  if (fireflyConvergeTimer) {
    clearInterval(fireflyConvergeTimer);
  }
  fireflyConvergeTimer = setInterval(rerollFireflyConvergence, 55000); // matches fireflyConverge's 55s CSS cycle
}

function stopFireflyConverge() {
  if (fireflyConvergeTimer) {
    clearInterval(fireflyConvergeTimer);
    fireflyConvergeTimer = null;
  }
}

function initFireflyGrass() {
  if (document.documentElement.getAttribute("data-theme") === "firefly") {
    mountFireflyGrass();
  }
}

onReady(() => {
  fillAmbientEls(document.querySelector(".firefly-cattails"), "div", "cattail", 16);
  fillAmbientEls(document.querySelector(".firefly-field"), "div", "firefly", 12);
  initFireflyGrass();
});
