// ════════════════════════════════════════════════════════════════════
// PIRATE THEME — ship video, creature layout, parrot flight
// Loaded eagerly alongside every other js/themes/*.js file (see index.html) — core
// theme state/dispatch lives in js/ui/theme.js, which calls into this file's init/stop
// functions from applyVisualTheme().
// ════════════════════════════════════════════════════════════════════

// Two cuts of the same storm scene: the original 1280x720 landscape clip, and a separately
// composed 720x1280 portrait clip supplied for phones — a portrait viewport cover-cropping
// the landscape clip would throw away ~70% of its width (mast slice only, no lanterns).
// Which one is active is purely viewport orientation (see pirateScene()); mount and layout
// both key off it, and a resize that flips orientation remounts the video.
// `lanterns` are each clip's lantern positions in ITS OWN native pixels — measured by
// amber-cluster detection over extracted frames, not eyeballed. `webm` is preferred over
// `src` (mp4) whenever the browser can play VP9 — roughly half the payload at the same
// visual quality, which is what makes the background start quickly (see
// mountPirateShipVideo).
// Ambient background loop volume for the video themes (Pirate/Sakura/Noir) is BAKED into
// each assets/audio/*-ambient.wav at encode time (ffmpeg `volume=0.25`), not set via the
// element's .volume property — iOS Safari (and Chrome-on-iOS, same WebKit engine underneath)
// silently ignores HTMLMediaElement.volume entirely, reserving loudness for the hardware
// buttons only, so a JS-side volume control has no effect there. WAV (uncompressed PCM)
// rather than mp3/m4a for the same iOS reason on the OTHER end of this feature: the native
// `loop` attribute reseeks the element at the boundary, and compressed formats' encoder
// priming/padding samples make that reseek audible as a stutter on mobile; raw PCM has no
// such framing to trip over.

const PIRATE_SCENES = {
  landscape: {
    w: 1280, h: 720,
    src: "assets/img/themes/pirate/pirate-ship-loop.mp4",
    webm: "assets/img/themes/pirate/pirate-ship-loop.webm",
    poster: "assets/img/themes/pirate/pirate-ship-poster.jpg",
    audio: "assets/audio/pirate-ship-ambient.wav?v=1",
    lanterns: [
      { x: 1084, y: 197, r: 46 },
      { x: 169,  y: 405, r: 44 },
      { x: 662,  y: 346, r: 20 },
      { x: 991,  y: 335, r: 18 },
      { x: 1166, y: 336, r: 18 },
    ],
  },
  portrait: {
    w: 720, h: 1280,
    src: "assets/img/themes/pirate/pirate-ship-loop-vertical.mp4",
    webm: "assets/img/themes/pirate/pirate-ship-loop-vertical.webm",
    poster: "assets/img/themes/pirate/pirate-ship-poster-vertical.jpg",
    audio: "assets/audio/pirate-ship-ambient.wav?v=1",
    lanterns: [
      { x: 517, y: 612, r: 30 },
      { x: 404, y: 611, r: 18 },
    ],
  },
};
function pirateScene() {
  return window.innerHeight > window.innerWidth ? PIRATE_SCENES.portrait : PIRATE_SCENES.landscape;
}
let pirateParrotSvgPromise = null;
let parrotTimer = null;
let parrotRafId = null;
let parrotBaseY = null;

function mountPirateShipVideo() {
  const scene = pirateScene();
  mountSceneVideo(".pirate-ship-bg", "pirate-ship-video", scene, scene === PIRATE_SCENES.portrait ? "p" : "l");
}
function unmountPirateShipVideo() {
  unmountSceneVideo(".pirate-ship-bg .pirate-ship-video");
}

// Pirate Ship — creature/effect layout. Two different coordinate systems on purpose:
//
// 1. The LANTERN GLOWS track spots in the footage itself, so they use the video's cover-fit
//    scale/offset math (same technique updateSakuraLanternGlow uses for Sakura's photo) —
//    PIRATE_SCENES holds each cut's lantern centers in its own native video coordinates,
//    measured from the actual pixels.
//
// 2. The PARROT is VIEWPORT-relative, not video-coordinate-mapped: an earlier version
//    pinned him to the footage's own sky coordinates, which had him spawning half off the
//    side of the screen on wide viewports (cover-crop offsets go negative). He still crosses
//    edge-to-edge, entering fully off one side and exiting fully off the other, sized
//    proportionally to the viewport — but his actual position each frame is computed live by
//    flyParrot, not read from style set here (see the CSS comment above .pirate-parrot).
function updatePirateCreatureLayout() {
  const bg = document.querySelector(".pirate-ship-bg");
  const parrot = document.querySelector(".pirate-parrot");
  if (!bg || !parrot) return;

  const cw = bg.offsetWidth, ch = bg.offsetHeight;
  if (!cw || !ch) return;

  // Lantern glows — video-coordinate cover math, against whichever cut (landscape/portrait)
  // is active. renderLanternGlows() (js/ui/theme.js) does the actual math, shared with
  // Sakura's lantern glows.
  renderLanternGlows(bg, pirateScene(), ".pirate-lantern-glow");

  // Parrot — sized up (~1.6x the original clamp) since he flies in front of the logo and
  // reads as foreground.
  const pw = Math.max(90, Math.min(180, cw * 0.12));
  const ph = pw * (50 / 70);
  parrot.style.width = pw + "px";
  parrot.style.height = ph + "px";
}

// Captured once per pirate-theme activation, not re-measured every flight: the same
// fixed-position + per-frame `- scrollY` trick Halloween's bats use (see BAT_* in
// js/seasonal/halloween.js) to anchor to the logo's DOCUMENT position rather than a spot in
// the viewport, so he scrolls away together with the header instead of hovering forever.
function capturePirateParrotBaseY() {
  const logo = document.querySelector(".logo-wrap");
  const rect = logo ? logo.getBoundingClientRect() : null;
  parrotBaseY = rect ? rect.top + rect.height / 2 + window.scrollY : 80;
}
window.addEventListener("resize", () => {
  if (document.documentElement.getAttribute("data-theme") !== "pirate") return;
  // Hidden-page resizes report bogus dimensions on mobile and were swapping in the wrong
  // cut during phone sleep — see the identical guard on the sakura resize handler.
  if (document.hidden) return;
  // Orientation flip (phone rotate, window reshape) needs the OTHER video cut — remount.
  const video = document.querySelector(".pirate-ship-video");
  const want = pirateScene() === PIRATE_SCENES.portrait ? "p" : "l";
  if (video && video.dataset.orient !== want) {
    unmountPirateShipVideo();
    mountPirateShipVideo();
  }
  updatePirateCreatureLayout();
});

// ~20-40s between parrot sightings — same random-interval scheduling shape as every other
// rare sighting in this file.
function randomParrotDelay() { return 20000 + Math.floor(Math.random() * 20000); }

// Real asset (assets/img/creatures/parrot.svg) carrying its own baked-in SMIL wing-flap
// animation — fetched once and cached, same loadNoirPasserbySvgTemplate/ensureNoirPasserbySvg
// pattern used for noir's passerby. The source file declares a viewBox spanning its entire
// square canvas with the actual artwork occupying only a fraction of it, off-center —
// overriding viewBox to a tight box around just the visible content (measured empirically)
// fixes that without needing `slice` cropping.
function loadPirateParrotSvgTemplate() {
  if (!pirateParrotSvgPromise) {
    pirateParrotSvgPromise = fetch("assets/img/creatures/parrot.svg")
      .then(res => res.text())
      .then(text => {
        const svg = new DOMParser().parseFromString(text, "image/svg+xml").documentElement;
        svg.setAttribute("viewBox", "55 320 575 415");
        return svg;
      })
      .catch(() => null);
  }
  return pirateParrotSvgPromise;
}

function ensurePirateParrotSvg(parrot) {
  if (parrot.querySelector("svg")) return;
  loadPirateParrotSvgTemplate().then(template => {
    if (!template || parrot.querySelector("svg")) return;
    parrot.appendChild(template.cloneNode(true));
  });
}

function scheduleNextParrot(delayMs) {
  if (parrotTimer) clearTimeout(parrotTimer);
  parrotTimer = setTimeout(flyParrot, delayMs !== undefined ? delayMs : randomParrotDelay());
}

function stopParrot() {
  if (parrotTimer) { clearTimeout(parrotTimer); parrotTimer = null; }
  if (parrotRafId) { cancelAnimationFrame(parrotRafId); parrotRafId = null; }
  const parrot = document.querySelector(".pirate-parrot");
  if (parrot) parrot.classList.remove("flying");
}

// Fully rAF-driven rather than CSS keyframes — every CSS % keyframe forces a
// timing-function boundary, a discontinuity in acceleration the eye catches even when
// position/velocity stay technically continuous. Both axes here are smooth,
// derivative-continuous functions of a single t across the whole pass, so there's no
// joint anywhere left to hitch on.
function flyParrot() {
  const parrot = document.querySelector(".pirate-parrot");
  const bg = document.querySelector(".pirate-ship-bg");
  if (!parrot || !bg) return;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    scheduleNextParrot();
    return;
  }

  updatePirateCreatureLayout();
  ensurePirateParrotSvg(parrot);
  if (parrotBaseY === null) capturePirateParrotBaseY();

  const pw = parseFloat(parrot.style.width) || 120;
  const ph = parseFloat(parrot.style.height) || pw * (50 / 70);
  const vw = bg.offsetWidth;
  const travel = vw + 2 * pw;
  // Amplitude of the vertical bob — kept modest per feedback that he flew too high above
  // the logo.
  const lift = ph * 0.55;
  const l2r = Math.random() < 0.5;
  const duration = 11000;
  const startTs = performance.now();

  parrot.classList.add("flying");

  function frame(ts) {
    if (!parrot.isConnected || document.documentElement.getAttribute("data-theme") !== "pirate") {
      parrotRafId = null;
      parrot.classList.remove("flying");
      return;
    }
    if (document.hidden) { parrotRafId = requestAnimationFrame(frame); return; }

    const t = Math.min(1, (ts - startTs) / duration);
    const twoPiT = 2 * Math.PI * t;
    const fourPiT = 2 * twoPiT + 1.1;

    // Horizontal: v(t) = 1 + k*cos(2*pi*t), integrated below — fast entry/exit with a
    // near-stall "gust" at the midpoint, all one monotonic curve (k<1 keeps v>0, never
    // reversing direction).
    const k = 0.85;
    const xNorm = t + (k / (2 * Math.PI)) * Math.sin(twoPiT);
    const dxNorm = 1 + k * Math.cos(twoPiT);

    // Vertical: two-harmonic sine bob — reads as one natural, non-repeating swoop rather
    // than a plain up-down sine.
    const yBob = lift * (0.6 * Math.sin(twoPiT) + 0.28 * Math.sin(fourPiT));
    const dyBob = lift * (0.6 * 2 * Math.PI * Math.cos(twoPiT) + 0.28 * 4 * Math.PI * Math.cos(fourPiT));

    // Pitch from the path's own slope, always computed in the native leftward-facing frame
    // (dxNorm*travel > 0 keeps atan2 bounded to +-90 automatically). The wrapper's scaleX(-1)
    // for L2R mirrors this rotation for free, so one formula serves both directions.
    const pitch = Math.atan2(-dyBob, dxNorm * travel) * (180 / Math.PI);

    const x = l2r ? (-pw + xNorm * travel) : (vw + pw - xNorm * travel);
    const y = parrotBaseY - window.scrollY - ph / 2 + yBob;

    parrot.style.transform = `translate(${x}px, ${y}px) scaleX(${l2r ? -1 : 1})`;
    const svg = parrot.querySelector("svg");
    if (svg) svg.style.transform = `rotate(${pitch}deg)`;

    if (t >= 1) {
      parrot.classList.remove("flying");
      parrotRafId = null;
      scheduleNextParrot();
      return;
    }
    parrotRafId = requestAnimationFrame(frame);
  }
  parrotRafId = requestAnimationFrame(frame);
}

function initParrot() {
  const parrot = document.querySelector(".pirate-parrot");
  if (!parrot) return;
  if (document.documentElement.getAttribute("data-theme") === "pirate") {
    loadPirateParrotSvgTemplate();
    updatePirateCreatureLayout();
    capturePirateParrotBaseY();
    scheduleNextParrot(4000);
  }
}

// Cold-load hook for the VIDEO too: applyVisualTheme() early-returns when the <head> script
// already applied the stored theme (prev === theme), so a page that loads directly into
// pirate never reaches the mountPirateShipVideo() call inside it — the background silently
// fell back to the flat --bg color on every hard refresh until this ran at DOMContentLoaded
// like every other theme's own *IfActive hook.
function initPirateShipVideoIfActive() {
  if (document.documentElement.getAttribute("data-theme") === "pirate") {
    mountPirateShipVideo();
    updatePirateCreatureLayout();
  }
}

onReady(() => { initParrot(); initPirateShipVideoIfActive(); });
