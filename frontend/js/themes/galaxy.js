// ════════════════════════════════════════════════════════════════════
// GALAXY THEME — hero-star sparkle + comets
// Loaded eagerly alongside every other js/themes/*.js file (see index.html) — core
// theme state/dispatch lives in js/ui/theme.js, which calls into this file's init/stop
// functions from applyVisualTheme().
// ════════════════════════════════════════════════════════════════════

let galaxyHeroSparkleRunning = false;
const galaxyHeroSparkleTimers = new Map(); // el -> timeoutId

let galaxyCometsRunning = false;
let galaxyCometPairTimer = null; // single shared timer — both comets now fly together as one synchronized pair, not independently

// Galaxy hero-star sparkle — genuinely random JS-scheduled one-shot flashes (not a
// looping CSS keyframe, which would repeat on one exact fixed period per star and reveal
// the pattern on a close look) — same "setTimeout chain re-scheduled with a random delay
// each time" technique as Solarized's typewriter (js/themes/solarized.js) / Matrix's
// glitch (js/themes/matrix.js). .sparkle-flash (css/theme-fx-ocean-cosmic.css) is a short, non-looping
// burst animation (scale + rotate + a brief cross-glint on ::after) that JS toggles on,
// waits for animationend, then reschedules after a fresh random gap. Since both the
// star's own animation and its ::after glint's animation share the same duration and
// fire their own independent animationend events at nearly the same moment,
// { once: true } lets whichever fires first do the cleanup/reschedule and silently
// ignores the second — simpler than filtering by event.pseudoElement, and avoids
// double-scheduling (which would have quietly doubled each star's flash rate over time).

function galaxyHeroSparkleTargets() {
  return Array.from(document.querySelectorAll(".galaxy-hero-star"));
}

function galaxyHeroSparkleFlash(el) {
  if (!galaxyHeroSparkleRunning) return;
  el.classList.add("sparkle-flash");
  el.addEventListener("animationend", () => {
    el.classList.remove("sparkle-flash");
    scheduleGalaxyHeroSparkle(el);
  }, { once: true });
}

function scheduleGalaxyHeroSparkle(el) {
  if (!galaxyHeroSparkleRunning) return;
  const delay = 1800 + Math.random() * 9000; // 1.8s-10.8s, independently per star
  galaxyHeroSparkleTimers.set(el, setTimeout(() => galaxyHeroSparkleFlash(el), delay));
}

function initGalaxyHeroSparkle() {
  if (galaxyHeroSparkleRunning) return;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  galaxyHeroSparkleRunning = true;
  galaxyHeroSparkleTargets().forEach(el => {
    // Staggered initial delay (not all three lit up at once on first theme switch),
    // shorter than the steady-state range so the first flash doesn't feel like a wait.
    galaxyHeroSparkleTimers.set(el, setTimeout(() => galaxyHeroSparkleFlash(el), 400 + Math.random() * 2500));
  });
}

function stopGalaxyHeroSparkle() {
  galaxyHeroSparkleRunning = false;
  galaxyHeroSparkleTimers.forEach(id => clearTimeout(id));
  galaxyHeroSparkleTimers.clear();
  galaxyHeroSparkleTargets().forEach(el => el.classList.remove("sparkle-flash"));
}

function initGalaxyHeroSparkleIfActive() {
  if (document.documentElement.getAttribute("data-theme") === "galaxy") initGalaxyHeroSparkle();
}
onReady(initGalaxyHeroSparkleIfActive);

// Galaxy comets — a synchronized PAIR flight per crossing (css/theme-fx-ocean-cosmic.css
// .galaxy-comet / @keyframes galaxyCometFly): .galaxy-comet-1 is the leader on a random
// path, .galaxy-comet-2 is a wingman offset to the side and out ahead along that SAME path
// (same direction, same duration, same grow/shrink direction) so the two read as flying
// together in loose formation rather than as two independent random sightings. All
// distances are in the same vmin space the CSS custom properties consume, measured from
// dead-center (the box's un-animated resting position, see the .galaxy-comet comment
// there).
const GALAXY_COMET_EDGE_BUFFER = 20; // vmin past the actual viewport edge each flight's endpoints sit — small (not a deep offscreen void) since --cm-scale0/1 is meant to read as "near-vanishing (1%) size right as it crosses the real screen edge". Kept comfortably above GALAXY_COMET_WING_FORWARD below, since the wingman's forward push eats into its own entry-side margin.
const GALAXY_COMET_MAX_OFFSET = 20; // vmin — how far the leader's chord can sit from dead-center; kept well under 50 (half of whichever viewport dimension is smaller, in vmin) to leave headroom for the wingman's extra side offset below and still land safely inside the screen rectangle for the edge-intersection math
const GALAXY_COMET_WING_SIDE = 16; // vmin — how far to the side (perpendicular to travel) the wingman's own path sits from the leader's — a real parallel line, run through its own edge-intersection below
const GALAXY_COMET_WING_FORWARD = 10; // vmin — how far out ahead (along the travel direction) the wingman sits from the leader. Applied as a straight post-hoc translation of the wingman's already-computed endpoints, NOT folded into the point fed to the edge-intersection — a shift parallel to the travel direction doesn't move a point onto a different line, so pre-shifting it there would just get re-absorbed by the edge search and vanish.
const GALAXY_COMET_NATIVE_HEADING_DEG = 153; // comet.gif's own head-forward angle in its local frame (sphere sits toward the lower-left of the 800x600 canvas) — subtracted from every flight's travel angle so the head leads regardless of direction

// Distance from (px,py) to where a ray in direction (dx,dy) exits the axis-aligned
// rectangle [-halfW,halfW] x [-halfH,halfH] — standard slab method, used to find exactly
// where a random flight path crosses the real viewport edge.
function galaxyCometEdgeExit(px, py, dx, dy, halfW, halfH) {
  let t = Infinity;
  if (dx > 0) t = Math.min(t, (halfW - px) / dx);
  else if (dx < 0) t = Math.min(t, (-halfW - px) / dx);
  if (dy > 0) t = Math.min(t, (halfH - py) / dy);
  else if (dy < 0) t = Math.min(t, (-halfH - py) / dy);
  return t;
}

// Entry/exit endpoints (with off-screen buffer) for a chord centered at (px,py) traveling
// in direction (dx,dy) through the current viewport — shared by the leader and the wingman,
// just fed a different (px,py) so their paths run parallel.
function galaxyCometChordEndpoints(px, py, dx, dy, halfW, halfH) {
  const tExit = galaxyCometEdgeExit(px, py, dx, dy, halfW, halfH);
  const tEntry = galaxyCometEdgeExit(px, py, -dx, -dy, halfW, halfH);
  return {
    x0: px - (tEntry + GALAXY_COMET_EDGE_BUFFER) * dx,
    y0: py - (tEntry + GALAXY_COMET_EDGE_BUFFER) * dy,
    x1: px + (tExit + GALAXY_COMET_EDGE_BUFFER) * dx,
    y1: py + (tExit + GALAXY_COMET_EDGE_BUFFER) * dy,
  };
}

function galaxyCometApply(el, endpoints, rotateDeg, duration, scale0, scale1, blur0, blur1, z0, z1) {
  el.style.setProperty("--cm-x0", endpoints.x0.toFixed(1));
  el.style.setProperty("--cm-y0", endpoints.y0.toFixed(1));
  el.style.setProperty("--cm-x1", endpoints.x1.toFixed(1));
  el.style.setProperty("--cm-y1", endpoints.y1.toFixed(1));
  el.style.setProperty("--cm-duration", duration.toFixed(1) + "s");
  el.style.setProperty("--cm-scale0", scale0);
  el.style.setProperty("--cm-scale1", scale1);
  el.style.setProperty("--cm-blur0", blur0);
  el.style.setProperty("--cm-blur1", blur1);
  el.style.setProperty("--cm-z0", z0);
  el.style.setProperty("--cm-z1", z1);
  el.style.rotate = rotateDeg.toFixed(1) + "deg";
  el.classList.add("comet-flying");
}

function flyGalaxyComets() {
  if (!galaxyCometsRunning) return;
  const leader = document.querySelector(".galaxy-comet-1");
  const wing = document.querySelector(".galaxy-comet-2");
  if (!leader) return;

  const minDim = Math.min(window.innerWidth, window.innerHeight);
  const halfW = (50 * window.innerWidth) / minDim; // viewport half-width in vmin
  const halfH = (50 * window.innerHeight) / minDim; // viewport half-height in vmin — one of halfW/halfH is always exactly 50

  const theta = Math.random() * Math.PI * 2;
  const dx = Math.cos(theta), dy = Math.sin(theta);
  const perpX = -dy, perpY = dx; // unit vector to the side of travel

  const offset = (Math.random() * 2 - 1) * GALAXY_COMET_MAX_OFFSET;
  const px = offset * perpX, py = offset * perpY;
  const leaderEnd = galaxyCometChordEndpoints(px, py, dx, dy, halfW, halfH);

  // Wingman's own path: a genuinely different parallel line (shifted only by the
  // perpendicular "side" offset, then run through its own edge-intersection), THEN pushed
  // forward along the travel direction by a fixed post-hoc translation of both endpoints —
  // that's what keeps it a constant distance ahead of the leader for the entire flight.
  const px2 = px + GALAXY_COMET_WING_SIDE * perpX;
  const py2 = py + GALAXY_COMET_WING_SIDE * perpY;
  const wingRaw = galaxyCometChordEndpoints(px2, py2, dx, dy, halfW, halfH);
  const fwdX = GALAXY_COMET_WING_FORWARD * dx, fwdY = GALAXY_COMET_WING_FORWARD * dy;
  const wingEnd = {
    x0: wingRaw.x0 + fwdX, y0: wingRaw.y0 + fwdY,
    x1: wingRaw.x1 + fwdX, y1: wingRaw.y1 + fwdY,
  };

  // Both comets share this rotation — same theta means parallel paths, so the gif faces
  // the same way for both instead of needing its own atan2 per comet.
  const rotateDeg = (Math.atan2(dy, dx) * 180) / Math.PI - GALAXY_COMET_NATIVE_HEADING_DEG;
  const duration = 3.5 + Math.random() * 2; // 3.5s-5.5s — roughly half the previous 7s-11s pace, per request for noticeably quicker crossings

  // Coin flip, shared by both: "coming toward you" (small at entry, grows to full size by
  // exit — reads as flying OUT of the screen at the viewer) vs "going into the page" (full
  // size at entry, shrinks to small by exit — reads as receding away). No in-between hump —
  // everything moves in one monotonic direction across the whole flight.
  const growing = Math.random() < 0.5;
  const scale0 = growing ? 0.01 : 1;
  const scale1 = growing ? 1 : 0.01;
  const blur0 = growing ? "2px" : "0px";
  const blur1 = growing ? "0px" : "2px";
  const z0 = growing ? -1 : 11;
  const z1 = growing ? 11 : -1;

  galaxyCometApply(leader, leaderEnd, rotateDeg, duration, scale0, scale1, blur0, blur1, z0, z1);
  if (wing) galaxyCometApply(wing, wingEnd, rotateDeg, duration, scale0, scale1, blur0, blur1, z0, z1);

  leader.addEventListener("animationend", () => {
    leader.classList.remove("comet-flying");
    if (wing) wing.classList.remove("comet-flying");
    scheduleGalaxyComets(4000 + Math.random() * 14000); // 4s-18s until the next pair
  }, { once: true });
}

function scheduleGalaxyComets(delay) {
  if (!galaxyCometsRunning) return;
  galaxyCometPairTimer = setTimeout(flyGalaxyComets, delay);
}

function initGalaxyComets() {
  if (galaxyCometsRunning) return;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  galaxyCometsRunning = true;
  scheduleGalaxyComets(1500 + Math.random() * 4000);
}

function stopGalaxyComets() {
  galaxyCometsRunning = false;
  clearTimeout(galaxyCometPairTimer);
  document.querySelectorAll(".galaxy-comet").forEach(el => el.classList.remove("comet-flying"));
}

function initGalaxyCometsIfActive() {
  if (document.documentElement.getAttribute("data-theme") === "galaxy") initGalaxyComets();
}
onReady(initGalaxyCometsIfActive);
