// ════════════════════════════════════════════════════════════════════
// FROST THEME — snowy wanderer
// Loaded eagerly alongside every other js/themes/*.js file (see index.html) — core
// theme state/dispatch lives in js/ui/theme.js, which calls into this file's init/stop
// functions from applyVisualTheme().
// ════════════════════════════════════════════════════════════════════


// ~65s between sightings, jittered ±20s — rarer than the anglerfish since each walk
// itself still takes a while (6-45s depending on viewport width, see --fw-duration
// above, vs. the fish's fixed 20s swim), so back-to-back sightings would otherwise
// feel too frequent.
function randomWalkDelay() {
  return 65000 + Math.floor(Math.random() * 40000);
}

// Wanderer direction / vertical position / size roll (Frost theme only). Mirrors
// rotateSeaMonsterCreature() (js/themes/abyss.js), with one difference: the figure walks
// a snowy ground line rather than swimming open water, so its vertical position is tied
// to its size/distance (farther = smaller AND higher up, near a hazy horizon) instead of
// being fully random top-to-bottom.
function rotateWandererAppearance() {
  const wanderer = document.querySelector(".frost-wanderer");
  if (!wanderer) return;

  const directions = ["walk-l2r", "walk-r2l"];
  const chosenDir = directions[Math.floor(Math.random() * directions.length)];
  directions.forEach(d => wanderer.classList.remove(d));
  wanderer.classList.add(chosenDir);

  // Size first (0.55 far – 1.05 near), then derive the ground-line position from it —
  // same top-from-viewport-top-in-px approach as the sea monster, for the same
  // mobile-toolbar-stability reason (see rotateSeaMonsterCreature's comment).
  const scale = 0.55 + Math.random() * 0.5;              // 0.55 – 1.05
  const depth = (scale - 0.55) / 0.5;                    // 0 (far) – 1 (near)
  const vh = window.innerHeight;
  const groundFarPx  = Math.round(vh * 0.58);   // far sightings sit higher, near a hazy horizon
  const groundNearPx = Math.round(vh * 0.80);   // near sightings walk close to the bottom
  const groundPx = Math.round(groundFarPx + depth * (groundNearPx - groundFarPx));
  // .frost-wanderer's own box height stays fixed regardless of --fw-scale (that scale
  // transform lives on the inner .fw-scale wrapper, anchored to this box's bottom edge),
  // so `top` has to be the ground line MINUS that box height, not the ground line
  // itself — otherwise a taller box just pushes the feet further below the intended
  // ground line and off the bottom of shorter viewports.
  const topPx = groundPx - wanderer.getBoundingClientRect().height;
  wanderer.style.top = Math.round(topPx) + "px";

  const blurPx = 3.5 - depth * 3;          // 3.5px far – 0.5px near, light enough that near sightings read crisp
  const opacity = 0.5 + depth * 0.4;       // 0.5 far – 0.9 near
  wanderer.style.setProperty("--fw-scale", scale.toFixed(3));
  wanderer.style.setProperty("--fw-blur", blurPx.toFixed(1) + "px");
  wanderer.style.setProperty("--fw-opacity", opacity.toFixed(3));

  // Keep walking speed (px/s) constant across viewport widths. The leg-cycle stride
  // rate is fixed (2s per loop in the sprite animation below) — a fixed crossing
  // duration would pack the same number of strides into a much shorter physical
  // distance on a narrow mobile viewport, each stride barely advancing him and reading
  // as sliding in place instead of walking. Deriving duration from viewport width
  // instead keeps the ground covered per stride consistent on any screen size.
  const travelPx = window.innerWidth + 130; // matches the +20px/+110px overshoot baked into the keyframes
  const speedPxPerSec = 230;                // ground covered per 2s stride loop needs to match the sprite's
                                             // own leg-swing distance, or the planted foot visibly slides
                                             // instead of gripping the ground each step. Measured directly off
                                             // yeti-walk.webp: during a foot's ~0.5s stance phase (frames
                                             // where it's planted rather than swinging), that foot slides
                                             // backward in-frame by ~95px — at the sprite's 336/240 = 1.4x
                                             // display scale that's ~133 screen-px of stance-phase slide, so
                                             // the body needs to cover ~133px in that same ~0.5s (~230px/s+
                                             // change) for the two to cancel out. 110px/s (this constant's old
                                             // value) was under half that, so the torso outran the leg-swing's
                                             // own implied ground speed and the planted foot read as s                          
                                             // backward under him every stride — a "gliding" gait, not a walk.
  const durationSec = Math.max(6, Math.min(45, travelPx / speedPxPerSec));
  wanderer.style.setProperty("--fw-duration", durationSec.toFixed(1) + "s");
}

const wandererCycle = createCreatureCycle({
  selector: ".frost-wanderer", theme: "frost",
  endAnims: ["wandererWalkL2R", "wandererWalkR2L"], classes: ["walk-l2r", "walk-r2l"],
  launch: rotateWandererAppearance,
  randomDelay: randomWalkDelay,
});
function scheduleNextWander(delayMs) { wandererCycle.schedule(delayMs); }
function stopWanderer() { wandererCycle.stop(); }
onReady(wandererCycle.init);
