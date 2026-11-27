// ════════════════════════════════════════════════════════════════════
// PIXEL THEME — 8-bit hero walk/jump, header text-scramble
// Loaded eagerly alongside every other js/themes/*.js file (see index.html) — core
// theme state/dispatch lives in js/ui/theme.js, which calls into this file's init/stop
// functions from applyVisualTheme().
// ════════════════════════════════════════════════════════════════════


// ~45s between sightings, jittered ±15s (Pixel theme only) — a smaller/subtler easter
// egg than the anglerfish/yeti, so a bit more frequent than either.
function randomWalkerWalkDelay() {
  return 30000 + Math.floor(Math.random() * 30000);
}

// Direction / bar-relative vertical position / speed roll for Walker. No size/blur/depth
// variation like the sea monster or yeti get — he's walking a fixed, nearby toolbar, not
// receding into open water or a hazy horizon, so there's no "distance" to represent.
const PIXEL_HEROES = ["blaster", "adventurer", "knight"];
function rotateWalkerAppearance() {
  const walker = document.querySelector(".pixel-walker");
  if (!walker) return;

  // One of three original 8-bit heroes, picked at random for each walk.
  const sheet = PIXEL_HEROES[Math.floor(Math.random() * PIXEL_HEROES.length)];
  walker.style.setProperty("--pw-sheet", `url("assets/img/creatures/pixel-hero-${sheet}.png")`);

  const directions = ["walk-l2r", "walk-r2l"];
  const chosenDir = directions[Math.floor(Math.random() * directions.length)];
  directions.forEach(d => walker.classList.remove(d));
  walker.classList.add(chosenDir);

  // Feet land on .bottom-bar's actual rendered surface, whatever height it happens to be
  // (same live-measurement approach as the Thanksgiving turkey in js/seasonal/
  // thanksgiving.js) — a fixed guess would either float above the bar or sink below it
  // on a different font-size/safe-area/toolbar configuration than whatever it was tuned
  // against. `bottom` is a plain layout property (not baked into the animated
  // `transform`), so this stays correctly anchored to the real viewport bottom on mobile
  // even as the browser's own address bar collapses/expands — a transform built from
  // `dvh` mid-animation is the part that goes stale as the toolbar collapses/expands,
  // not a plain fixed-position `bottom` offset.
  // 0.04 (down from 0.22, then 0.08) — 2 of the 3 walk-cycle frames have his feet
  // touching the very bottom of their crop box already (no built-in padding below them),
  // so any real overlap ratio sinks him visibly into the bar instead of reading as
  // standing on top of it.
  const barH = document.querySelector(".bottom-bar")?.offsetHeight || 44;
  const overlapPx = Math.round(walker.offsetHeight * 0.04 || 3);
  walker.style.setProperty("--pm-bottom", Math.max(0, barH - overlapPx) + "px");

  // Keep walking speed (px/s) constant across viewport widths, same reasoning as the
  // yeti's --fw-duration (js/themes/frost.js) — and derive the leg-cycle stride duration
  // from that same speed (not a fixed value) so a faster crossing on a wide screen actually reads as
  // striding faster, not sliding along at a fixed leg-cycle rate while covering more
  // ground per stride than the art was drawn for.
  const travelPx = window.innerWidth + 103; // clears the 63px box + 20px margin on both ends
  const speedPxPerSec = 70;
  const durationSec = Math.max(5, Math.min(30, travelPx / speedPxPerSec));
  walker.style.setProperty("--pm-duration", durationSec.toFixed(1) + "s");
  // strideDistancePx: how far one full 3-frame walk cycle should advance him — tuned by
  // eye against the sprite's own stride length, same calibration purpose as the yeti's
  // fixed 2s-per-loop-at-110px/s.
  const strideDistancePx = 34;
  const strideSec = Math.max(0.25, Math.min(1.2, strideDistancePx / speedPxPerSec));
  walker.style.setProperty("--pm-stride", strideSec.toFixed(2) + "s");
}

const walkerCycle = createCreatureCycle({
  selector: ".pixel-walker", theme: "pixel",
  endAnims: ["walkerWalkL2R", "walkerWalkR2L"], classes: ["walk-l2r", "walk-r2l"],
  launch: rotateWalkerAppearance,
  randomDelay: randomWalkerWalkDelay,
  onInit(walker) {
    walker.addEventListener("animationend", e => {
      if (e.animationName === "walkerJumpArc") walker.classList.remove("jumping");
    });
    walker.addEventListener("click", jumpWalker);
  },
});
function scheduleNextWalkerWalk(delayMs) { walkerCycle.schedule(delayMs); }
function stopWalker() { walkerCycle.stop(); }

// Click/tap-to-jump. Guarded on BOTH ends: ignored while he's not actually walking (his
// pointer-events are `none` at rest anyway — so this mostly guards against
// a click landing in the brief 0-5%/95-100% walk-keyframe window where he's still
// technically classed as walking but faded/off-screen) and ignored if he's already
// mid-jump, so mashing the click doesn't stack jumps or restart the arc partway through.
// Adding .jumping doesn't restart walkerWalkL2R/R2L's own progress — per spec, an
// animation-name that stays continuously present across a style change (here, the
// existing single-entry `animation` list just gains a second entry, walkerJumpArc,
// alongside it) keeps playing from wherever it already was rather than restarting, so he
// keeps sliding across the toolbar mid-jump instead of teleporting back to his walk-cycle
// start. See walkerJumpArc/the .jumping compound selectors in css/theme-fx-elemental.css
// for the rest of the mechanic (the independent `translate` property, the frame-freeze on
// .pm-sprite).
function jumpWalker() {
  const walker = document.querySelector(".pixel-walker");
  if (!walker) return;
  if (!walker.classList.contains("walk-l2r") && !walker.classList.contains("walk-r2l")) return;
  if (walker.classList.contains("jumping")) return;
  walker.classList.add("jumping");
}

onReady(() => {
  fillAmbientEls(document.querySelector(".pixel-rain"), "div", "pixel-drop", 18);
  walkerCycle.init();
});

// Pixel — hover "text-decode" on divider headers + the greeting: an NES dialogue-box-style
// materialize, snapping through a few random blocky glyphs (a hard tick interval, not
// eased — same steps()-like feel as the corner-bracket card hover/8-bit rain elsewhere in
// this theme) before landing on the real text. This needs actual text mutation — CSS has
// no way to generate randomized content — so unlike every other theme's hover text effect
// in this file, this one lives here instead of purely in style.css.
// Scoped via an internal `data-theme` check inside pixelScrambleText() itself rather than
// the usual init()/stop() pair wired into applyVisualTheme(): every other JS-driven effect
// in this file needs that pair because it runs a persistent scheduled timer/animation that
// has to be torn down on theme-switch-away. This effect only ever does anything for the
// ~450ms right after a hover fires, so there's no ongoing state to manage — attaching the
// listeners once at load and self-guarding inside is simpler and correct. The interval
// tick ALSO re-checks the theme every 50ms (not just at hover-start) so switching away
// mid-scramble aborts cleanly and restores the real text immediately, rather than a
// scramble-in-progress finishing its ticks under a theme it no longer applies to.
const PIXEL_SCRAMBLE_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!?#$%&*";
function pixelScrambleText(el) {
  if (!el || el.dataset.scrambling === "1") return;
  if (document.documentElement.getAttribute("data-theme") !== "pixel") return;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  // Read fresh every call, not cached at init — .greeting's text changes throughout the
  // day (see app.js) and divider labels theoretically could too, so a stale copy captured
  // once would scramble back to the WRONG text after the real content has since changed
  // elsewhere.
  const finalText = el.textContent;
  const len = finalText.length;
  const totalTicks = 9;
  let tick = 0;
  el.dataset.scrambling = "1";

  const timer = setInterval(() => {
    if (document.documentElement.getAttribute("data-theme") !== "pixel") {
      clearInterval(timer);
      el.textContent = finalText;
      delete el.dataset.scrambling;
      return;
    }
    tick++;
    // Reveals left-to-right as ticks progress (classic scramble-effect shape) — spaces
    // always pass through untouched so word boundaries stay readable mid-scramble instead
    // of the whole header reading as one solid glyph block.
    const revealCount = Math.round((tick / totalTicks) * len);
    let out = "";
    for (let i = 0; i < len; i++) {
      const ch = finalText[i];
      out += (i < revealCount || ch === " ")
        ? ch
        : PIXEL_SCRAMBLE_CHARS[Math.floor(Math.random() * PIXEL_SCRAMBLE_CHARS.length)];
    }
    el.textContent = out;
    if (tick >= totalTicks) {
      clearInterval(timer);
      el.textContent = finalText; // guarantees exact correctness — reveal-count rounding
                                   // could otherwise leave the last character or two stuck
                                   // on a random glyph for one extra tick.
      delete el.dataset.scrambling;
    }
  }, 50);
}

function initPixelHeaderScramble() {
  document.querySelectorAll(".dl-text, .greeting").forEach(el => {
    el.addEventListener("mouseenter", () => pixelScrambleText(el));
  });
}

onReady(initPixelHeaderScramble);
