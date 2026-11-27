// ════════════════════════════════════════════════════════════════════
// VOLCANIC THEME — ember sparks + heat-mirage zone
// Loaded eagerly alongside every other js/themes/*.js file (see index.html) — core
// theme state/dispatch lives in js/ui/theme.js, which calls into this file's init/stop
// functions from applyVisualTheme().
// ════════════════════════════════════════════════════════════════════

let emberSparkRunning = false;
let emberSparkTimer = null;
let heatMirageRunning = false;
const HEAT_MIRAGE_TIER_CLASSES = ["heat-mirage-t1", "heat-mirage-t2", "heat-mirage-t3", "heat-mirage-t4", "heat-mirage-t5"];
let heatMirageUpdateQueued = false;

// Volcanic ember sparks — a single shared random-interval scheduler (same architecture
// as Galaxy's hero-star sparkle, js/themes/galaxy.js) that periodically picks ONE random
// .ember and makes it break into 2-3 small fragments (.ember-spark-particle,
// css/theme-fx-elemental.css) flying off in different random
// directions before fading, like a real spark shower off a glowing coal. Deliberately NOT a
// per-ember timer — the user was explicit that every ember sparking on its own schedule would
// look mechanical, not realistic; a single scheduler touching a random ember at a random moment
// gives genuinely scattered, unpredictable-looking sparks instead. Particles are real DOM nodes
// (not a handful of preset-direction CSS classes) so each fragment gets its own randomized
// angle/distance via inline --sx/--sy custom properties — a fixed set of classes couldn't give
// 2-3 fragments each an independent random direction.

function emberSparkTargets() {
  return Array.from(document.querySelectorAll(".ember"));
}

function emberSparkSpawnParticle(ember) {
  const angle = Math.random() * Math.PI * 2;
  const distance = 20 + Math.random() * 26; // 20-46px
  const particle = document.createElement("span");
  particle.className = "ember-spark-particle";
  particle.style.setProperty("--sx", `${Math.cos(angle) * distance}px`);
  particle.style.setProperty("--sy", `${Math.sin(angle) * distance}px`);
  particle.addEventListener("animationend", () => particle.remove(), { once: true });
  ember.appendChild(particle);
}

function emberSparkFlash() {
  if (!emberSparkRunning) return;
  const targets = emberSparkTargets();
  if (targets.length) {
    const ember = targets[Math.floor(Math.random() * targets.length)];
    const fragmentCount = 2 + Math.floor(Math.random() * 2); // 2-3 fragments
    for (let i = 0; i < fragmentCount; i++) emberSparkSpawnParticle(ember);
  }
  scheduleEmberSpark();
}

function scheduleEmberSpark() {
  if (!emberSparkRunning) return;
  emberSparkTimer = setTimeout(emberSparkFlash, 500 + Math.random() * 2200); // 0.5s-2.7s between sparks
}

function initEmberSparks() {
  if (emberSparkRunning) return;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  emberSparkRunning = true;
  scheduleEmberSpark();
}

function stopEmberSparks() {
  emberSparkRunning = false;
  clearTimeout(emberSparkTimer);
  document.querySelectorAll(".ember-spark-particle").forEach(el => el.remove());
}

function initEmberSparksIfActive() {
  if (document.documentElement.getAttribute("data-theme") === "volcanic") initEmberSparks();
}
onReady(() => {
  fillAmbientEls(document.querySelector(".volcano-embers"), "div", "ember", 17);
  initEmberSparksIfActive();
});

// Volcanic heat-mirage zone — applies one of 5 intensity-tier classes (.heat-mirage-t1..t5,
// css/theme-fx-elemental.css — each wired to an SVG feTurbulence+feDisplacementMap filter
// defined in index.html for a genuine pixel-displacement ripple, not just a wobble) directly
// on whichever
// real .page-wrapper content (header, search bar, dividers, card grids — everything except
// .bottom-bar) currently
// falls within the bottom 25% of the viewport, tracked via a rAF-throttled scroll/resize listener
// (plain CSS can't do this without knowing scroll position). Intensity scales continuously with
// how deep an element is into the zone — barely inside (near the 25%-up boundary) gets the
// faintest tier, right at the very bottom edge of the viewport gets the strongest — approximated
// with 5 discrete tiers since a true continuous value would need a CSS-custom-property-driven
// keyframe, and 5 steps reads as smooth enough in practice.

function heatMirageTargets() {
  const wrapper = document.querySelector(".page-wrapper");
  return wrapper ? Array.from(wrapper.children) : [];
}

function updateHeatMirageZone() {
  heatMirageUpdateQueued = false;
  if (!heatMirageRunning) return;
  const viewportH = window.innerHeight;
  const zoneTop = viewportH * 0.75; // bottom 25% of the viewport starts here
  // Read every rect first, then write classes: interleaving getBoundingClientRect with
  // classList changes forced a full style+layout recalculation per element, per frame.
  const targets = heatMirageTargets();
  const rects = targets.map(el => el.getBoundingClientRect());
  targets.forEach((el, idx) => {
    const rect = rects[idx];
    let tier = 0;
    if (rect.bottom > zoneTop && rect.top < viewportH) {
      // Based on the element's deepest VISIBLE point, not its overall center — a tall section
      // (a whole cards-grid can be taller than a mobile viewport) can have its bottom edge deep
      // in the zone while its geometric center sits far above it. Using the center would
      // under-count how much of it belongs in the strong-ripple zone: short elements' centers
      // land in the zone easily while tall sections' centers rarely do, so only dividers would
      // ever get the effect on mobile.
      const visibleBottom = Math.min(rect.bottom, viewportH);
      const strength = Math.min(1, Math.max(0, (visibleBottom - zoneTop) / (viewportH - zoneTop)));
      tier = Math.min(5, Math.ceil(strength * 5));
    }
    HEAT_MIRAGE_TIER_CLASSES.forEach((cls, i) => {
      el.classList.toggle(cls, tier === i + 1);
    });
  });
}

function scheduleHeatMirageUpdate() {
  if (!heatMirageRunning || heatMirageUpdateQueued) return;
  heatMirageUpdateQueued = true;
  requestAnimationFrame(updateHeatMirageZone);
}

function initHeatMirageZone() {
  if (heatMirageRunning) return;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  heatMirageRunning = true;
  window.addEventListener("scroll", scheduleHeatMirageUpdate, { passive: true });
  window.addEventListener("resize", scheduleHeatMirageUpdate);
  updateHeatMirageZone();
}

function stopHeatMirageZone() {
  heatMirageRunning = false;
  window.removeEventListener("scroll", scheduleHeatMirageUpdate);
  window.removeEventListener("resize", scheduleHeatMirageUpdate);
  heatMirageTargets().forEach(el => el.classList.remove(...HEAT_MIRAGE_TIER_CLASSES));
}

function initHeatMirageZoneIfActive() {
  if (document.documentElement.getAttribute("data-theme") === "volcanic") initHeatMirageZone();
}
onReady(initHeatMirageZoneIfActive);
