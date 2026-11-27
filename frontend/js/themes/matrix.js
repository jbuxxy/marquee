// ════════════════════════════════════════════════════════════════════
// MATRIX THEME — binary glitch
// Loaded eagerly alongside every other js/themes/*.js file (see index.html) — core
// theme state/dispatch lives in js/ui/theme.js, which calls into this file's init/stop
// functions from applyVisualTheme().
// ════════════════════════════════════════════════════════════════════

const matrixGlitchState = new Map(); // el -> { fullText, timerId }
let matrixGlitchRunning = false;

// Matrix binary-glitch — greeting + every divider header (same .dl-text targets as
// Solarized's typewriter, js/themes/solarized.js, so "Coming Soon" is excluded the same
// way) randomly dissolve into 0/1 noise and decode back to the real text, each element
// on its own independent random 15s±7s (8s-22s) timer — see matrixScheduleNextGlitch —
// same per-element-independence model as Solarized's typewriter, but a faster cadence
// (that theme's 25s-65s felt too infrequent here).
//
// Three phases per glitch, all driven by one render(lockedCount) helper: (1) "glitch
// out" — every character (except literal spaces, which stay put so word shapes are
// still faintly readable mid-glitch) re-randomizes to "0"/"1" on every frame, nothing
// locked; (2) "hold" — same full-noise randomization continues a bit longer, so it
// reads as a held burst of static, not a single flash; (3) "resolve" — a shuffled
// index order (computed once per glitch, not left-to-right) decides which character
// locks back to its real value each frame, one at a time, while everything still
// unlocked keeps re-randomizing — the classic "hacking terminal decode" read. Output
// length always equals the source text's length at every frame, so there's no layout
// jump the way Nord's rune reveal had to solve for. Same teardown requirement as
// Solarized's typewriter: this drives live setTimeout chains, so leaving Matrix has to
// cancel every pending timer and restore full text, not just stop mattering via CSS.
function matrixGlitchTargets() {
  const targets = [];
  const greeting = document.getElementById("greeting");
  if (greeting) targets.push(greeting);
  document.querySelectorAll(".dl-text").forEach(el => targets.push(el));
  return targets;
}

function matrixScheduleNextGlitch(el) {
  if (!matrixGlitchRunning) return;
  const state = matrixGlitchState.get(el);
  if (!state) return;
  // Faster cadence than Solarized's typewriter (15s±7s, i.e. 8s-22s, vs. 25s-65s) —
  // asked to fire more often, not to run the burst itself any faster.
  const delay = 15000 + (Math.random() * 14000 - 7000); // 8s-22s
  state.timerId = setTimeout(() => matrixRunGlitch(el), delay);
}

function matrixRunGlitch(el) {
  if (!matrixGlitchRunning) return;
  const state = matrixGlitchState.get(el);
  if (!state) return;
  const fullText = state.fullText;
  const len = fullText.length;

  // Random lock-in order (Fisher-Yates) — resolving in shuffled order instead of
  // left-to-right is what makes it read as decoding rather than a typewriter.
  const order = Array.from({ length: len }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }

  const render = (lockedCount) => {
    const locked = new Set(order.slice(0, lockedCount));
    let out = "";
    for (let i = 0; i < len; i++) {
      out += fullText[i] === " " || locked.has(i) ? fullText[i] : (Math.random() < 0.5 ? "0" : "1");
    }
    el.textContent = out;
  };

  el.classList.add("matrix-glitching");

  const outHoldSteps = 10 + Math.floor(Math.random() * 5); // glitch-out + held-static frames
  let step = 0;
  const runOutHold = () => {
    if (!matrixGlitchRunning || matrixGlitchState.get(el) !== state) return;
    render(0);
    step++;
    if (step < outHoldSteps) {
      state.timerId = setTimeout(runOutHold, 40 + Math.random() * 30);
    } else {
      runResolve();
    }
  };

  const runResolve = () => {
    let lockedCount = 0;
    const resolveStep = () => {
      if (!matrixGlitchRunning || matrixGlitchState.get(el) !== state) return;
      lockedCount++;
      render(lockedCount);
      if (lockedCount < len) {
        state.timerId = setTimeout(resolveStep, 35 + Math.random() * 35);
      } else {
        el.textContent = fullText;
        el.classList.remove("matrix-glitching");
        matrixScheduleNextGlitch(el);
      }
    };
    resolveStep();
  };

  runOutHold();
}

function initMatrixGlitch() {
  if (matrixGlitchRunning) return;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  matrixGlitchRunning = true;
  matrixGlitchTargets().forEach(el => {
    const fullText = el.textContent.trim();
    if (!fullText) return;
    matrixGlitchState.set(el, { fullText, timerId: null });
    matrixScheduleNextGlitch(el);
  });
}

function stopMatrixGlitch() {
  matrixGlitchRunning = false;
  matrixGlitchState.forEach((state, el) => {
    clearTimeout(state.timerId);
    el.textContent = state.fullText;
    el.classList.remove("matrix-glitching");
  });
  matrixGlitchState.clear();
}

function initMatrixGlitchIfActive() {
  if (document.documentElement.getAttribute("data-theme") === "matrix") initMatrixGlitch();
}

// Same "generate instead of hardcode" approach as fillAmbientEls (js/ui/theme.js), just with
// each column carrying its own two inner glyph/line spans instead of being empty.
function fillMatrixRain(container, n) {
  if (!container || container.children.length) return;
  for (let i = 0; i < n; i++) {
    const col = document.createElement("div");
    col.className = "matrix-col";
    col.innerHTML = '<i class="mc-glyph"></i><i class="mc-line"></i>';
    container.appendChild(col);
  }
}

onReady(() => {
  fillMatrixRain(document.querySelector(".matrix-rain"), 18);
  initMatrixGlitchIfActive();
});
