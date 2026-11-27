// ════════════════════════════════════════════════════════════════════
// ABYSS THEME — sea monster + squid jump-scare
// Loaded eagerly alongside every other js/themes/*.js file (see index.html) — core
// theme state/dispatch lives in js/ui/theme.js, which calls into this file's init/stop
// functions from applyVisualTheme().
// ════════════════════════════════════════════════════════════════════


// ~50s between swims, jittered ±10s so sightings don't feel like a metronome.
function randomSwimDelay() {
  return 40000 + Math.floor(Math.random() * 20000);
}

// Sea Monster direction / position / size roll (Deep Ocean / Abyss theme only).
// Only one creature (the anglerfish) exists now, so this just varies how it shows
// up each time: which side it enters from, how high up, and how "close" it is.
function rotateSeaMonsterCreature() {
  const monster = document.querySelector(".sea-monster");
  if (!monster) return;

  // 1. Choose a random direction (left-to-right or right-to-left with flip)
  const directions = ["swim-l2r", "swim-r2l"];
  const chosenDir = directions[Math.floor(Math.random() * directions.length)];
  directions.forEach(d => monster.classList.remove(d));
  monster.classList.add(chosenDir);

  // 2. Stable vertical position using top-from-viewport-top in px.
  //    Using TOP (not bottom) because the viewport's top edge is stable on mobile—
  //    it never moves when browser toolbars show/hide. Bottom-based px jumps
  //    because the viewport's bottom boundary shifts when the toolbar appears.
  const vh = window.innerHeight;
  const minPx = Math.round(vh * 0.08);   // 8% from top
  const maxPx = Math.round(vh * 0.65);   // 65% from top
  const topPx = minPx + Math.floor(Math.random() * (maxPx - minPx));
  monster.style.top    = topPx + "px";
  monster.style.bottom = "";  // clear any previously set bottom

  // 3. Random size between 25% (far/small) and 75% (near/large) of the base art.
  //    The farther away (smaller) it is, the blurrier and dimmer it gets too —
  //    a cheap depth cue so it reads as lurking in hazy water rather than just
  //    shrinking in place.
  const scale = 0.25 + Math.random() * 0.5;              // 0.25 – 0.75
  const depth = (scale - 0.25) / 0.5;                     // 0 (far) – 1 (near)
  const blurPx = 9 - depth * 7;                            // 9px far – 2px near
  const opMult = 0.45 + depth * 0.55;                       // 0.45 far – 1.0 near
  monster.style.setProperty("--sm-scale", scale.toFixed(3));
  monster.style.setProperty("--sm-blur", blurPx.toFixed(1) + "px");
  monster.style.setProperty("--sm-op", opMult.toFixed(3));
}

const seaMonsterCycle = createCreatureCycle({
  selector: ".sea-monster", theme: "abyss",
  endAnims: ["seaMonsterSwimL2R", "seaMonsterSwimR2L"], classes: ["swim-l2r", "swim-r2l"],
  // Picks direction, depth and size, and adds the swim class that runs the 20s animation
  launch: rotateSeaMonsterCreature,
  randomDelay: randomSwimDelay,
});
function scheduleNextSeaMonsterSwim(delayMs) { seaMonsterCycle.schedule(delayMs); }
function stopSeaMonster() { seaMonsterCycle.stop(); }

onReady(() => {
  fillAmbientEls(document.querySelector(".abyss-bubbles"), "span", "abyss-bubble", 12);
  seaMonsterCycle.init();
});

// ~90s between squid sightings, jittered ±20s — noticeably rarer than the anglerfish's
// ~50s so the jump-scare stays a rare startle instead of a regular occurrence.
function randomSquidDelay() {
  return 70000 + Math.floor(Math.random() * 40000);
}

// Deep Ocean squid jump-scare roll: random horizontal spot + random mirror per sighting.
function triggerSquidPeek() {
  const squid = document.querySelector(".deep-squid");
  if (!squid) return;

  squid.classList.remove("peek");
  void squid.offsetWidth; // force reflow so re-adding the class restarts the animation
  squid.style.left = (10 + Math.random() * 80).toFixed(1) + "%";  // 10%–90%, stays clear of the screen edges
  squid.style.setProperty("--sq-flip", Math.random() < 0.5 ? "-1" : "1");
  squid.classList.add("peek");
}

const squidCycle = createCreatureCycle({
  selector: ".deep-squid", theme: "abyss",
  endAnims: ["deepSquidPeek"], classes: ["peek"],
  launch: triggerSquidPeek,
  randomDelay: randomSquidDelay,
});
function scheduleNextSquidPeek(delayMs) { squidCycle.schedule(delayMs); }
function stopSquid() { squidCycle.stop(); }
onReady(squidCycle.init);
