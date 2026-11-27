// ════════════════════════════════════════════════════════════════════
// NOIR THEME — rainy-street video, passerby, cigarette hover
// Loaded eagerly alongside every other js/themes/*.js file (see index.html) — core
// theme state/dispatch lives in js/ui/theme.js, which calls into this file's init/stop
// functions from applyVisualTheme().
// ════════════════════════════════════════════════════════════════════

// Film Noir's rainy-street video (assets/img/themes/noir/filmnoir-loop.*: sparkle watermark removed via
// a removelogo ellipse mask, darkened in the encode EXCEPT the blinking "Eat at Joes" neon
// — alphamerge-masked back in at original brightness — and crossfade-looped at an
// empirically matched frame pair chosen so the sign is lit on BOTH sides of the seam).
// `street` maps the footage's own coordinates for the Passerby: `ground` is the street
// line his feet walk (native px), `personH` a street-scale person height there. Ground 566
// (the sidewalk band in front of the diner), NOT the nearer foreground street — anything
// below ~574 native maps BENEATH the window overlay's sill on screen (both layers are
// height-bound under cover-fit at realistic aspect ratios: sill ≈ 0.80vh, feet = ground/720
// of vh — so his feet must stay above that or the window art's opaque desk/wall band hides
// him entirely, which is exactly what the first render did).
// `window` is the OFFICE WINDOW overlay art's native geometry (assets/img/themes/noir/noir-window*.png
// — different dimensions than the video, so it gets its own cover math) plus the desk
// anchor point where the ashtray sits (x = center, y = the desk surface it rests on).
let passerbyLightningTimer = null;

const NOIR_SCENES = {
  landscape: {
    w: 1280, h: 720,
    src: "assets/img/themes/noir/filmnoir-loop.mp4",
    webm: "assets/img/themes/noir/filmnoir-loop.webm",
    poster: "assets/img/themes/noir/filmnoir-poster.jpg",
    audio: "assets/audio/noir-ambient.wav?v=1",
    street: { ground: 566, personH: 150 },
    window: { w: 1600, h: 656, ash: { x: 250, y: 590, w: 64 } },
  },
  portrait: {
    // Separately composed 720x1280 cut (loop seam constrained so the neon is lit on both
    // sides of the crossfade, same as landscape). Street line: the sidewalk in front of
    // the diner; comfortably above the vertical window art's sill (~0.885vh), so the
    // Passerby stays visible through the pane. Ashtray is deliberately larger relative to
    // the vertical desk (w:92 native vs proportional ~58) and raised off the desk-edge —
    // at phone scale the proportional version rendered ~32px wide with its ember grazing
    // the bottom toolbar, i.e. effectively invisible (the "mobile is missing the lit
    // cigarette" report).
    w: 720, h: 1280,
    src: "assets/img/themes/noir/filmnoir-loop-vertical.mp4",
    webm: "assets/img/themes/noir/filmnoir-loop-vertical.webm",
    poster: "assets/img/themes/noir/filmnoir-poster-vertical.jpg",
    audio: "assets/audio/noir-ambient.wav?v=1",
    // Ground 1080: the open wet street BELOW the diner's base (~980) — the sidewalk line
    // at 960 is level with the storefront in this cut's perspective, so crossing right he'd
    // visibly walk "into" the building. 1080 keeps him in clear street the whole way across
    // while staying above the vertical window art's sill cutoff (feet 1080/1280 ≈ 0.84vh vs
    // sill ≈ 0.885vh). personH 175 (vs. the landscape cut's 150) to match the nearer depth.
    street: { ground: 1080, personH: 195 },
    window: { w: 704, h: 1520, ash: { x: 215, y: 1388, w: 92 } },
  },
};
function noirScene() {
  return window.innerHeight > window.innerWidth ? NOIR_SCENES.portrait : NOIR_SCENES.landscape;
}
let noirPasserbySvgPromise = null;

function mountNoirVideo() {
  const scene = noirScene();
  mountSceneVideo(".noir-bg", "noir-video", scene, scene === NOIR_SCENES.portrait ? "p" : "l");
}
function unmountNoirVideo() {
  unmountSceneVideo(".noir-bg .noir-video");
}

// Sizes/positions Film Noir's scene-anchored foreground pieces, re-run on resize and wake
// (same live re-tracking the sakura ninja/lantern glows get, for the same mobile URL-bar
// re-zoom reason):
// 1. The PASSERBY walks the street IN the footage — his ground line and person-height map
//    through the video's cover-fit math.
// 2. The ASHTRAY sits on the window art's desk — the window overlay renders with ITS OWN
//    cover math (different native dimensions than the video), so the anchor maps through
//    that instead.
function updateNoirStreetLayout() {
  const scene = noirScene();
  const vw = window.innerWidth, vh = window.innerHeight;
  if (!vw || !vh) return;
  const passerby = document.querySelector(".noir-passerby");
  if (passerby) {
    const cover = Math.max(vw / scene.w, vh / scene.h);
    const offY = (vh - scene.h * cover) / 2;
    const h = Math.round(scene.street.personH * cover);
    // 0.42 aspect: the injected square SVG fills the box via preserveAspectRatio slice
    // (crops sides), and the figure occupies ~30% of the square's width — 0.42 leaves him
    // whole with a little swing-room for the walk cycle's arms.
    const w = Math.round(h * 0.42);
    const ground = Math.round(offY + scene.street.ground * cover);
    passerby.style.height = h + "px";
    passerby.style.width = w + "px";
    passerby.style.top = (ground - h) + "px";
    passerby.style.setProperty("--np-off", (w + 60) + "px");
  }
  const ash = document.querySelector(".noir-ashtray");
  if (ash) {
    const wm = scene.window;
    const ws = Math.max(vw / wm.w, vh / wm.h);
    const wx = (vw - wm.w * ws) / 2, wy = (vh - wm.h * ws) / 2;
    const aw = wm.ash.w * ws;
    const ah = aw * 0.56;
    ash.style.width = aw + "px";
    ash.style.height = ah + "px";
    // Clamped to stay on screen: the ash anchor sits LEFT of the chair (explicit request),
    // but the landscape window art is 2.44:1 — a 16:9 viewport's cover-crop cuts that left
    // region off entirely (taller/wider aspect monitors do show it). The clamp slides it
    // right just enough to stay visible, tucked against the screen edge beside the chair.
    ash.style.left = Math.max(10, wx + wm.ash.x * ws - aw / 2) + "px";
    ash.style.top = (wy + wm.ash.y * ws - ah) + "px";
  }
}

window.addEventListener("resize", () => {
  if (document.documentElement.getAttribute("data-theme") !== "noir") return;
  // Hidden-page resizes report bogus dimensions on mobile — same guard as sakura/pirate.
  if (document.hidden) return;
  const video = document.querySelector(".noir-bg .noir-video");
  const want = noirScene() === NOIR_SCENES.portrait ? "p" : "l";
  if (video && video.dataset.orient !== want) {
    unmountNoirVideo();
    mountNoirVideo();
  }
  updateNoirStreetLayout();
});
// Cold-load hook, same reason as the pirate/sakura ones: applyVisualTheme() early-returns
// when the <head> script already applied the stored theme.
function initNoirVideoIfActive() {
  if (document.documentElement.getAttribute("data-theme") === "noir") {
    mountNoirVideo();
    updateNoirStreetLayout();
  }
}
onReady(() => {
  fillAmbientEls(document.querySelector(".noir-rain"), "div", "noir-rain-streak", 24);
  initNoirVideoIfActive();
});

// 80-130s between sightings (Film Noir theme only) — lands alongside Sakura's ninja
// (75-120s) as one of the rarest sightings in this file. The first HUMAN rare sighting
// (every other one — yeti, ninja, anglerfish, squid, Walker — is an animal): a large,
// deliberately close figure (assets/img/creatures/detective.svg, filling roughly the bottom half
// of the screen — see the sizing comment on .noir-passerby in style.css) crossing behind
// the venetian blinds. Unlike Frost's wanderer (the closest analog otherwise — a random-
// interval crossing), there's no per-sighting scale/blur/opacity depth cue here: the whole
// point is a single, fixed, huge presence every time, not an occasional distant figure, so
// this only randomizes direction and derives crossing duration from viewport width.
function randomPasserbyDelay() {
  return 80000 + Math.floor(Math.random() * 50000);
}

// Fetched once and cached as a promise — every crossing after the first reuses the same
// parsed template rather than re-fetching. preserveAspectRatio is set here (not in the source
// file) to get object-fit:cover-equivalent cropping on an inline <svg>, which has no
// object-fit/object-position of its own (see the sizing comment on .noir-passerby in
// style.css). Deliberately does NOT touch any `dur=` attribute on the SVG's own SMIL
// <animate>/<animateTransform> elements — an earlier version of this rescaled them to match
// the crossing duration, which read as a bouncy, unnatural gait; leaving the walk-cycle at its
// own native pace regardless of how fast he's crossing the screen looks correct.
function loadNoirPasserbySvgTemplate() {
  if (!noirPasserbySvgPromise) {
    noirPasserbySvgPromise = fetch("assets/img/creatures/detective.svg")
      .then(res => res.text())
      .then(text => {
        const svg = new DOMParser().parseFromString(text, "image/svg+xml").documentElement;
        svg.setAttribute("preserveAspectRatio", "xMidYMin slice");
        return svg;
      })
      .catch(() => null);
  }
  return noirPasserbySvgPromise;
}

// Injects a clone of the cached SVG template into the passerby container the first time it's
// needed. Safe to call on every crossing — once injected, the SVG's own repeatCount="indefinite"
// walk-cycle just keeps looping in place (harmless while off-screen/invisible between
// sightings), so there's no reason to re-inject or restart it per crossing.
function ensureNoirPasserbySvg(passerby) {
  if (passerby.querySelector("svg")) return;
  loadNoirPasserbySvgTemplate().then(template => {
    if (!template || passerby.querySelector("svg")) return;
    passerby.appendChild(template.cloneNode(true));
  });
}

function rotatePasserbyAppearance() {
  const passerby = document.querySelector(".noir-passerby");
  if (!passerby) return;
  ensureNoirPasserbySvg(passerby);

  // Re-anchor to the street before each crossing (viewport may have changed since the
  // last sighting).
  updateNoirStreetLayout();

  const directions = ["walk-l2r", "walk-r2l"];
  const chosenDir = directions[Math.floor(Math.random() * directions.length)];
  directions.forEach(d => passerby.classList.remove(d));
  passerby.classList.add(chosenDir);

  // Crossing speed is STRIDE-MATCHED to his rendered size now, not a flat px/s: the SVG's
  // baked-in SMIL gait cycle is fixed at 2.836s/loop (deliberately never retimed — see the
  // comment on loadNoirPasserbySvgTemplate), and a relaxed walk covers ~0.8 body-heights
  // per gait cycle, so ground speed must scale with how tall he renders or his feet slide
  // ("looks like he's gliding and not walking"). A flat 55px/s happened to match his
  // desktop size but was ~1.7x too fast for the smaller portrait render. 0.28 ≈ 0.8 / 2.836.
  const heightPx = parseFloat(passerby.style.height) || 200;
  const speedPxPerSec = Math.max(20, heightPx * 0.28);
  const travelPx = window.innerWidth + 100;
  const durationSec = Math.max(10, Math.min(45, travelPx / speedPxPerSec));
  passerby.style.setProperty("--np-duration", durationSec.toFixed(1) + "s");

  // A lightning flash a bit in, once he's fully faded into view (the crossing keyframes fade
  // him in over the first 8% of --np-duration) — proportional to durationSec rather than a
  // fixed delay since crossings are now short enough that a flat delay could land after
  // he's already exited on a fast/narrow-viewport crossing.
  if (passerbyLightningTimer) clearTimeout(passerbyLightningTimer);
  passerbyLightningTimer = setTimeout(triggerNoirLightning, durationSec * 1000 * 0.25);
}

function triggerNoirLightning() {
  const flash = document.querySelector(".noir-lightning");
  if (!flash) return;
  flash.classList.remove("flash");
  void flash.offsetWidth; // force reflow so re-adding the class restarts the animation
  flash.classList.add("flash");
}

const passerbyCycle = createCreatureCycle({
  selector: ".noir-passerby", theme: "noir",
  endAnims: ["noirPasserbyWalkL2R", "noirPasserbyWalkR2L"], classes: ["walk-l2r", "walk-r2l"],
  launch: rotatePasserbyAppearance,
  randomDelay: randomPasserbyDelay,
  onStop() {
    clearTimeout(passerbyLightningTimer);
    passerbyLightningTimer = null;
  },
  onColdStart: loadNoirPasserbySvgTemplate,
});
function scheduleNextPasserby(delayMs) { passerbyCycle.schedule(delayMs); }
function stopPasserby() { passerbyCycle.stop(); }
onReady(passerbyCycle.init);

// Film Noir greeting + header hover — "lit cigarette" (css/theme-fx-narrative.css, .noir-cig-tip). CSS
// has no ::last-letter selector, so the last alphanumeric character of an element (skipping
// any trailing punctuation like a period, so the flare lands on a letter, not ".") gets
// wrapped in its own <span> at theme-entry, the same "wrap once, let CSS do the rest" split
// every other hover effect here uses. Idempotent (checks for an existing .noir-cig-tip
// first) so calling it again on a later re-entry into noir is safe. Unlike Nord's rune
// reveal (a pure data-attribute, safe to leave in place forever) this actually restructures
// the element's DOM, so leaving noir has to unwrap it back to plain text — otherwise
// Solarized's typewriter glitch or Matrix's binary glitch (both of which read/replace
// .greeting's content on their own timers) would inherit a stray child span.
function wrapNoirCigTip(el) {
  if (!el || el.querySelector(".noir-cig-tip")) return;

  const text = el.textContent;
  const m = text.match(/([A-Za-z0-9])(\W*)$/);
  if (!m) return;
  const idx = text.length - m[0].length;
  const head = text.slice(0, idx);
  const tip = m[1];
  const tail = m[2];

  el.textContent = "";
  el.appendChild(document.createTextNode(head));
  const span = document.createElement("span");
  span.className = "noir-cig-tip";
  span.textContent = tip;
  el.appendChild(span);
  if (tail) el.appendChild(document.createTextNode(tail));

  // .dl-text's hover boundary is its parent .divider-label (that's what the CSS ":hover
  // .noir-cig-tip" selector keys off), while #greeting is its own hover boundary.
  const hoverEl = el.classList.contains("dl-text") ? el.closest(".divider-label") : el;
  if (hoverEl) attachCigFade(hoverEl);
}

function unwrapNoirCigTip(el) {
  if (el && el.querySelector(".noir-cig-tip")) {
    const hoverEl = el.classList.contains("dl-text") ? el.closest(".divider-label") : el;
    detachCigFade(hoverEl);
    el.textContent = el.textContent;
  }
}

// The graceful hover-out fade (css/theme-fx-narrative.css .noir-cig-tip transition) relies on a CSS
// transition picking up where a CSS animation left off, but Chromium doesn't hand that off —
// confirmed via getAnimations(): the instant :hover stops matching, the animation is removed
// and color/text-shadow/filter jump straight to their resting values with zero transitions
// ever created, no matter what `transition` is declared. Querying getComputedStyle() inside
// the mouseleave handler itself is too late for the same reason (it forces a synchronous style
// flush that already reflects the post-hover, non-animated state) — the only way to know what
// the ember actually looked like right before hover ended is to have been continuously
// recording it during the hover itself, one requestAnimationFrame tick at a time, and use
// whatever was captured on the LAST tick before leave. That frozen snapshot gets written as an
// inline style (a plain, non-animated value the cascade can transition FROM normally), then
// cleared one frame later so the CSS resting-state transition takes over for the actual fade.
function attachCigFade(hoverEl) {
  if (!hoverEl || hoverEl.__cigFadeCleanup) return;
  let raf = null;
  let last = null;
  function sample() {
    const tip = hoverEl.querySelector(".noir-cig-tip");
    if (tip) {
      const cs = getComputedStyle(tip);
      last = { color: cs.color, textShadow: cs.textShadow, filter: cs.filter };
    }
    raf = requestAnimationFrame(sample);
  }
  function onEnter() {
    if (raf) cancelAnimationFrame(raf);
    sample();
  }
  function onLeave() {
    if (raf) cancelAnimationFrame(raf);
    raf = null;
    const tip = hoverEl.querySelector(".noir-cig-tip");
    if (tip && last) {
      tip.style.color = last.color;
      tip.style.textShadow = last.textShadow;
      tip.style.filter = last.filter;
      void tip.offsetWidth;
      requestAnimationFrame(() => {
        tip.style.color = "";
        tip.style.textShadow = "";
        tip.style.filter = "";
      });
    }
    last = null;
  }
  hoverEl.addEventListener("mouseenter", onEnter);
  hoverEl.addEventListener("mouseleave", onLeave);
  hoverEl.__cigFadeCleanup = () => {
    if (raf) cancelAnimationFrame(raf);
    hoverEl.removeEventListener("mouseenter", onEnter);
    hoverEl.removeEventListener("mouseleave", onLeave);
    delete hoverEl.__cigFadeCleanup;
  };
}

function detachCigFade(hoverEl) {
  if (hoverEl && hoverEl.__cigFadeCleanup) hoverEl.__cigFadeCleanup();
}

// Every divider header (.dl-text) gets the same treatment as the greeting — "Coming Soon"
// is naturally excluded since that span is plain text with no .dl-text child at all, so
// querySelectorAll(".dl-text") never touches it.
function initNoirCigarette() {
  wrapNoirCigTip(document.getElementById("greeting"));
  document.querySelectorAll(".dl-text").forEach(wrapNoirCigTip);
}

function stopNoirCigarette() {
  unwrapNoirCigTip(document.getElementById("greeting"));
  document.querySelectorAll(".dl-text").forEach(unwrapNoirCigTip);
}

function initNoirCigaretteIfActive() {
  if (document.documentElement.getAttribute("data-theme") === "noir") initNoirCigarette();
}
onReady(initNoirCigaretteIfActive);
