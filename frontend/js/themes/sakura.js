// ════════════════════════════════════════════════════════════════════
// SAKURA THEME — night-festival video, ninja, lantern glows
// Loaded eagerly alongside every other js/themes/*.js file (see index.html) — core
// theme state/dispatch lives in js/ui/theme.js, which calls into this file's init/stop
// functions from applyVisualTheme().
// ════════════════════════════════════════════════════════════════════

// Sakura's night-festival video, same two-cut structure and semantics as PIRATE_SCENES
// above (landscape + separately composed portrait cut, webm preferred over mp4, `lanterns`
// in each clip's own native pixels measured by amber-cluster detection over extracted
// frames — landscape: the five big string lanterns plus the two medium ones on the right;
// portrait: the three string lanterns plus the stone garden lantern).
let ninjaLegPauseTimer = null;

const SAKURA_SCENES = {
  landscape: {
    w: 1280, h: 720,
    src: "assets/img/themes/sakura/sakura-loop.mp4",
    webm: "assets/img/themes/sakura/sakura-loop.webm",
    poster: "assets/img/themes/sakura/sakura-poster.jpg",
    audio: "assets/audio/sakura-ambient.wav?v=1",
    lanterns: [
      { x: 154,  y: 301, r: 34 },
      { x: 303,  y: 260, r: 42 },
      { x: 421,  y: 328, r: 36 },
      { x: 761,  y: 302, r: 43 },
      { x: 1060, y: 255, r: 38 },
      { x: 918,  y: 428, r: 21 },
      { x: 1023, y: 470, r: 19 },
    ],
    // The left stone garden lantern's full silhouette (cap to pedestal foot) in native
    // pixels — the ninja's size and ground line are anchored to it (rotateNinjaAppearance).
    groundLantern: { top: 537, base: 644 },
  },
  portrait: {
    w: 720, h: 1280,
    src: "assets/img/themes/sakura/sakura-loop-vertical.mp4",
    webm: "assets/img/themes/sakura/sakura-loop-vertical.webm",
    poster: "assets/img/themes/sakura/sakura-poster-vertical.jpg",
    audio: "assets/audio/sakura-ambient.wav?v=1",
    lanterns: [
      { x: 345, y: 600, r: 56 },
      { x: 565, y: 570, r: 56 },
      { x: 8,   y: 585, r: 30 },
      { x: 71,  y: 989, r: 18 },
    ],
    groundLantern: { top: 927, base: 1065 },
  },
};
function sakuraScene() {
  return window.innerHeight > window.innerWidth ? SAKURA_SCENES.portrait : SAKURA_SCENES.landscape;
}

// 75-120s between sightings (Sakura theme only) — deliberately the rarest of the site's
// three wandering creatures (frost's yeti: 65-105s, pixel's Walker: 30-60s), a fleeting
// glimpse rather than a regular visitor, per the explicit "restraint" goal for this theme.
function randomNinjaDelay() {
  return 75000 + Math.floor(Math.random() * 45000);
}

// Direction / vertical position / size roll for the ninja (Sakura theme only). Mirrors
// rotateWandererAppearance() (js/themes/frost.js), with one difference: there's no
// ground line to walk —
// sightings are placed across a wide vertical band (35%-65% of viewport height) so a
// crossing sometimes reads as a rooftop silhouette higher in frame, sometimes lower near
// the pond's far shore, rather than one fixed "ground."
function rotateNinjaAppearance() {
  const ninja = document.querySelector(".sakura-ninja");
  if (!ninja) return;

  // Leftover leg-cycle pause from a previous sighting (see the setTimeout below) needs
  // clearing and resetting to "running" before this new sighting starts, or he'd begin
  // his next run already frozen mid-stride from wherever the last one left off.
  if (ninjaLegPauseTimer) {
    clearTimeout(ninjaLegPauseTimer);
    ninjaLegPauseTimer = null;
  }
  const sprite = ninja.querySelector(".ninja-sprite");
  if (sprite) {
    // Two values map position-by-position onto the two animation-names declared on
    // .ninja-sprite (ninjaFrames, ninjaBodyVisible) — only the first (leg-stepping)
    // ever gets paused below; ninjaBodyVisible always keeps running so the vanish-cut
    // at the end of the leap still fires on schedule.
    sprite.style.animationPlayState = "running, running";
  }

  const directions = ["walk-l2r", "walk-r2l"];
  const chosenDir = directions[Math.floor(Math.random() * directions.length)];
  directions.forEach(d => ninja.classList.remove(d));
  ninja.classList.add(chosenDir);

  const vw = window.innerWidth;
  // Size AND ground line are both anchored to the stone garden lantern visible in the
  // active video cut — per-sighting randomness (the 1.1-1.25x "slightly taller than the
  // lantern" multiplier) is rolled HERE, but the actual placement math lives in
  // updateNinjaGroundPosition() so the sakura resize handler can re-run it live: on
  // mobile, the URL bar collapsing/expanding mid-scroll changes innerHeight, which
  // re-zooms the cover-fit video (the lantern shifts on screen) — a top computed once
  // per sighting left him visibly sliding up/down against the scenery.
  ninja._bfxLanternMult = 1.1 + Math.random() * 0.15;
  updateNinjaGroundPosition();

  // Fully opaque, always (per explicit feedback: no translucency) — "shadowy" comes from
  // the darkening filter on .sakura-ninja in style.css, not from alpha. Blur stays a fixed
  // whisker of motion softness rather than varying by distance.
  ninja.style.setProperty("--nj-blur", "0.5px");
  ninja.style.setProperty("--nj-opacity", "1");

  // Where the run-and-brake-and-leap sequence (ninjaWalkL2R/R2L in style.css) should
  // clear the request-card grid, measured fresh each sighting instead of hardcoded as a
  // vw percentage. The card grid sits in a max-width container, not a full-bleed one —
  // its right edge is ~85% of viewport width at 1440px wide but only ~70% at 2560px
  // wide (verified directly), so a fixed vw% either clips the cards on a narrow window
  // or sends him running way past them for no reason on a wide one. Measuring the
  // actual rendered card boxes and feeding that in as a plain pixel value sidesteps the
  // mismatch entirely, on any desktop window size. Mobile has its own hardcoded
  // (non-card-relative) keyframes in the `@media (max-width:600px)` override in
  // style.css instead — the mobile card grid spans almost the entire viewport width
  // (measured: ~6vw-94vw), so "clear of the cards" isn't achievable there at all; the
  // mobile keyframes trade that off for keeping the leap itself visible instead. Both
  // branches below still derive --nj-duration from a real run distance at a constant
  // 200px/s, just using each one's own matching run-end formula and RUN_END_FRAC (the
  // fraction of the timeline where each version's own keyframes end the run phase) —
  // getting this out of sync with the CSS keyframe's own % would make the run look
  // faster or slower than intended without changing anything else.
  const isMobile = vw <= 600;
  // 200 → 300 per "make him look more shadowy and speedy" — --nj-stride below is
  // formula-driven off this, so his leg cycle speeds up to match automatically.
  const speedPxPerSec = 300;
  const minDuration = 2.5;
  const maxDuration = 12; // widened from 9 — a very wide monitor's card grid can sit far
                           // enough right that the run phase alone needs more real time
                           // at a constant px/s pace to actually cover that distance
  let durationSec;
  if (isMobile) {
    const RUN_END_FRAC = 0.70; // matches the mobile override's own 70% keyframe stop
    // Screen positions matching the mobile override's own hardcoded 70% keyframe
    // values in style.css — L2R's translateX IS the screen position directly, but
    // R2L's `scaleX(-1) translateX(V)` maps a screen position to raw arg V = -screenX
    // (same relationship as the desktop branch below), so R2L's calc(-45vw + 97px) raw
    // value corresponds to screen position 45vw - 97px, not the raw value itself.
    const runEndX = chosenDir === "walk-l2r"
      ? 0.55 * vw - 75   // matches calc(55vw - 75px)
      : 0.45 * vw - 97;  // matches calc(-45vw + 97px) → screen position -V
    const startX = chosenDir === "walk-l2r" ? -192 : (vw + 20);
    const runDistance = Math.abs(runEndX - startX);
    durationSec = Math.max(minDuration, Math.min(maxDuration, (runDistance / speedPxPerSec) / RUN_END_FRAC));
    // Mobile's leap target is JS-driven too, same guaranteed-past-the-edge idea as the
    // desktop branch below: the vertical lift (updateNinjaGroundPosition's --nj-leap-ty)
    // is a fixed, modest height, so horizontal distance is what guarantees he's actually
    // left the screen — reading as more of a sideways leap than a straight-up launch,
    // same as desktop.
    const leapEdgeBufferMobile = 200;
    ninja.style.setProperty(
      "--nj-leap-tx",
      (chosenDir === "walk-l2r" ? vw + leapEdgeBufferMobile : leapEdgeBufferMobile).toFixed(1) + "px"
    );
  } else {
    const cardEls = document.querySelectorAll(".card, .watch-card");
    let cardsMaxRight = 0, cardsMinLeft = vw;
    cardEls.forEach(c => {
      const r = c.getBoundingClientRect();
      if (r.right > cardsMaxRight) cardsMaxRight = r.right;
      if (r.left < cardsMinLeft) cardsMinLeft = r.left;
    });
    const clearMargin = 40;      // L2R: "almost right after the cards" — a snappy trigger, not a lingering gap
    const clearMarginR2L = 130;  // R2L: given more room to keep running before braking — a
                                  // flat 40px (matching L2R) read as stopping too soon
                                  // heading right-to-left specifically
    const decelSlide = 25;  // small continued drift during the brief brake, same tuning as before
    const RUN_END_FRAC = 0.70; // must match ninjaWalkL2R/R2L's own 70% keyframe stop
    // Clamped to stay a bit inside the viewport edge (vw - 60 / 60) so an unusually
    // narrow desktop window (cards spanning nearly the full width, same problem mobile
    // has) can't push the "clear of cards" point past where there'd be any room left to
    // see him leap before he's already offscreen.
    // The leap's own horizontal target is a guaranteed-past-the-edge screen position.
    // The vertical lift (updateNinjaGroundPosition's --nj-leap-ty) is a fixed, modest
    // height, not enough on its own to guarantee he's actually left the screen — so
    // HORIZONTAL is what guarantees the exit here. This also produces the desired
    // trajectory per feedback: exiting out the SIDE more than straight up. A small fixed
    // buffer (250px) past whichever edge is relevant is enough to guarantee the exit —
    // reaching all the way to the opposite side of the viewport isn't necessary, just
    // past the box's own width past the edge.
    const leapEdgeBuffer = 250;
    if (chosenDir === "walk-l2r") {
      const runEndX = Math.min(cardsMaxRight + clearMargin, vw - 60);
      const decelEndX = runEndX + decelSlide;
      ninja.style.setProperty("--nj-clear-tx", runEndX.toFixed(1) + "px");
      ninja.style.setProperty("--nj-decel-tx", decelEndX.toFixed(1) + "px");
      ninja.style.setProperty("--nj-leap-tx", (vw + leapEdgeBuffer).toFixed(1) + "px");
      const runDistance = runEndX - (-192); // -192 matches the 0% keyframe's start position
      durationSec = Math.max(minDuration, Math.min(maxDuration, (runDistance / speedPxPerSec) / RUN_END_FRAC));
    } else {
      const runEndX = Math.max(cardsMinLeft - clearMarginR2L, 60);
      const decelEndX = runEndX - decelSlide;
      // R2L's `transform: scaleX(-1) translateX(V)` maps a screen position of X to a raw
      // translateX argument of -X (the flip inverts the sign) — same relationship
      // already established/verified for this element's off-screen entrance/exit values.
      ninja.style.setProperty("--nj-clear-tx", (-runEndX).toFixed(1) + "px");
      ninja.style.setProperty("--nj-decel-tx", (-decelEndX).toFixed(1) + "px");
      // Target screen position is -leapEdgeBuffer (just past the left edge); raw V for
      // R2L is the negation of the screen position (see the comment above), so V is
      // just +leapEdgeBuffer here.
      ninja.style.setProperty("--nj-leap-tx", leapEdgeBuffer.toFixed(1) + "px");
      const runDistance = (vw + 20) - runEndX; // vw+20 matches the 0% keyframe's start screen position
      durationSec = Math.max(minDuration, Math.min(maxDuration, (runDistance / speedPxPerSec) / RUN_END_FRAC));
    }
  }
  ninja.style.setProperty("--nj-duration", durationSec.toFixed(1) + "s");

  // Leg-cycle (frame-stepping) duration derived from crossing speed, same "match the
  // stride rate to how much ground is actually covered" reasoning as Walker's --pm-stride
  // (js/themes/pixel.js) — speed is constant now, but this stays formula-driven rather
  // than a flat constant in case speed ever varies by viewport again. The source animation's own
  // native playback (the original GIF assets/img/creatures/ninja-run.webp
  // was extracted from, since deleted) was 30 frames at 20ms/frame = 0.6s per loop at a
  // reference speed of 200px/s; scaled proportionally to the actual speed and clamped to
  // a sane range.
  const referenceSpeedPxPerSec = 200;
  const baseStrideSec = 0.6;
  const strideSec = Math.max(0.45, Math.min(1.1, baseStrideSec * (referenceSpeedPxPerSec / speedPxPerSec)));
  ninja.style.setProperty("--nj-stride", strideSec.toFixed(2) + "s");

  // Freezes the leg-cycle stepping right as the deceleration segment of the leap
  // begins (the 70% mark shared with the ninjaWalkL2R/R2L keyframes in style.css) — a
  // running leg-cycle wouldn't make sense once he's braking to a stop and launching
  // upward, so it just holds on whatever frame it's on. `animation-play-state` isn't
  // reliably drivable from inside a percentage-based @keyframes rule shared across
  // multiple animation-names, so this is plain JS timing instead, computed from the
  // same --nj-duration already set above.
  if (sprite) {
    ninjaLegPauseTimer = setTimeout(() => {
      sprite.style.animationPlayState = "paused, running";
    }, durationSec * 1000 * 0.70);
  }
}

const ninjaCycle = createCreatureCycle({
  selector: ".sakura-ninja", theme: "sakura",
  endAnims: ["ninjaWalkL2R", "ninjaWalkR2L"], classes: ["walk-l2r", "walk-r2l"],
  launch: rotateNinjaAppearance,
  randomDelay: randomNinjaDelay,
  onStop(ninja) {
    clearTimeout(ninjaLegPauseTimer);
    ninjaLegPauseTimer = null;
    const sprite = ninja?.querySelector(".ninja-sprite");
    if (sprite) sprite.style.animationPlayState = "running, running";
  },
});
function scheduleNextNinja(delayMs) { ninjaCycle.schedule(delayMs); }
function stopNinja() { ninjaCycle.stop(); }

onReady(() => {
  fillAmbientEls(document.querySelector(".sakura-petals"), "div", "petal", 22);
  ninjaCycle.init();
});

// Positions the .sakura-lantern-glow overlays over the lanterns visible in the FESTIVAL
// VIDEO footage itself — re-run on load, theme switch, and resize. renderLanternGlows()
// (js/ui/theme.js) does the actual cover-fit scale/offset math, shared with Pirate's
// lantern glows.
function updateSakuraLanternGlow() {
  if (document.documentElement.getAttribute("data-theme") !== "sakura") return;
  const bg = document.querySelector(".sakura-bg");
  if (!bg) return;
  renderLanternGlows(bg, sakuraScene(), ".sakura-lantern-glow");
}

// Places the ninja on the video's ground line and sizes him against the stone lantern
// (slightly taller than it — ninja._bfxLanternMult holds the per-sighting 1.1-1.25x roll).
// Split out of rotateNinjaAppearance so the resize handler below can re-run it LIVE: the
// mobile URL bar collapsing/expanding mid-scroll changes innerHeight, which re-zooms the
// cover-fit video and shifts the lantern on screen — the glows already re-track on resize,
// and without this the ninja was the one element left sliding against the scenery.
// `top` is back-derived from the ground line because `.sakura-ninja`'s
// `transform-origin: bottom` (style.css) keeps his feet at topPx + 239 (the unscaled
// height) regardless of --nj-scale. Returns the computed scale (leap height derives from
// it too, so a mid-crossing resize keeps his jump proportional).
function updateNinjaGroundPosition() {
  const ninja = document.querySelector(".sakura-ninja");
  if (!ninja) return 0;
  const vh = window.innerHeight, vw = window.innerWidth;
  const scene = sakuraScene();
  const cover = Math.max(vw / scene.w, vh / scene.h);
  const coverOffY = (vh - scene.h * cover) / 2;
  const lanternHeightPx = (scene.groundLantern.base - scene.groundLantern.top) * cover;
  const scale = (lanternHeightPx * (ninja._bfxLanternMult || 1.15)) / 239;
  const groundPx = Math.round(coverOffY + scene.groundLantern.base * cover);
  ninja.style.top = (groundPx - 239) + "px";
  ninja.style.setProperty("--nj-scale", scale.toFixed(3));
  // Leap lift proportional to rendered body height (a fixed 300px launch on a ~110px
  // ninja read as a rocket, not a leap); horizontal distance is what guarantees the
  // off-screen exit (leapEdgeBuffer in rotateNinjaAppearance).
  ninja.style.setProperty("--nj-leap-ty", "-" + Math.round(239 * scale * 1.5) + "px");
  return scale;
}

window.addEventListener("resize", () => {
  if (document.documentElement.getAttribute("data-theme") !== "sakura") return;
  // Resize events that fire while the page is HIDDEN (phone screen off / tab in the
  // background) report bogus or transiently-rotated viewport dimensions on mobile — acting
  // on them is what swapped in the LANDSCAPE cut during sleep (seen on wake as "zoomed in
  // on the center lantern, not moving": a 1280x720 clip cover-cropped by a portrait screen
  // shows only a narrow center slice). Skip entirely; resumeThemeVideosOnWake re-validates
  // the cut against the REAL dimensions once the page is visible again.
  if (document.hidden) return;
  // Orientation flip (phone rotate, window reshape) needs the OTHER video cut — remount.
  const video = document.querySelector(".sakura-bg .sakura-video");
  const want = sakuraScene() === SAKURA_SCENES.portrait ? "p" : "l";
  if (video && video.dataset.orient !== want) {
    unmountSakuraVideo();
    mountSakuraVideo();
  }
  updateSakuraLanternGlow();
  updateNinjaGroundPosition();
});
// Cold-load hook, same reason as initPirateShipVideoIfActive (js/themes/pirate.js):
// applyVisualTheme() early-returns when the <head> script already applied the stored
// theme, so a page that loads directly into sakura would otherwise never mount the video.
function initSakuraVideoIfActive() {
  if (document.documentElement.getAttribute("data-theme") === "sakura") {
    mountSakuraVideo();
    updateSakuraLanternGlow();
  }
}
onReady(initSakuraVideoIfActive);

function mountSakuraVideo() {
  const scene = sakuraScene();
  mountSceneVideo(".sakura-bg", "sakura-video", scene, scene === SAKURA_SCENES.portrait ? "p" : "l");
}
function unmountSakuraVideo() {
  unmountSceneVideo(".sakura-bg .sakura-video");
}
