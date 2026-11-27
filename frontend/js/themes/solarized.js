// ════════════════════════════════════════════════════════════════════
// SOLARIZED THEME — typewriter glitch
// Loaded eagerly alongside every other js/themes/*.js file (see index.html) — core
// theme state/dispatch lives in js/ui/theme.js, which calls into this file's init/stop
// functions from applyVisualTheme().
// ════════════════════════════════════════════════════════════════════

const solarTypewriterState = new Map(); // el -> { fullText, timerId }
let solarTypewriterRunning = false;

// Solarized typewriter glitch — greeting + every divider header (via .dl-text, which
// already excludes "Coming Soon" — that span is present in the DOM regardless of theme)
// periodically "mistype": delete either a random 2-6 trailing characters or the whole
// string, pause, then retype back to the original text. Each tracked element runs its
// own independent random 45s±20s (25s-65s) timer — see solarScheduleNextGlitch — so they
// drift out of phase instead of all glitching in unison.
//
// Unlike Nord's rune reveal (js/themes/nord.js — pure CSS + one idempotent
// data-attribute pass, no teardown needed), this drives live setTimeout chains that keep
// mutating textContent regardless of which theme is active, so switching away from
// Solarized has to explicitly cancel every pending timer and restore each element's full
// text — otherwise a switch mid-delete would leave that element's text frozen
// half-erased on whatever theme comes next.
function solarTypewriterTargets() {
  const targets = [];
  const greeting = document.getElementById("greeting");
  if (greeting) targets.push(greeting);
  document.querySelectorAll(".dl-text").forEach(el => targets.push(el));
  return targets;
}

function solarScheduleNextGlitch(el) {
  if (!solarTypewriterRunning) return;
  const state = solarTypewriterState.get(el);
  if (!state) return;
  const delay = 45000 + (Math.random() * 40000 - 20000); // 25s-65s
  state.timerId = setTimeout(() => solarRunGlitch(el), delay);
}

function solarRunGlitch(el) {
  if (!solarTypewriterRunning) return;
  const state = solarTypewriterState.get(el);
  if (!state) return;
  const fullText = state.fullText;
  const deleteAll = Math.random() < 0.5;
  const deleteCount = deleteAll ? fullText.length : Math.min(fullText.length, 2 + Math.floor(Math.random() * 5));
  const stopAt = fullText.length - deleteCount;
  let pos = fullText.length;

  // Timings tuned to read as an actual person typing, not a machine-gun reveal:
  // backspacing (deleteStep) is a bit faster/more mechanical than typing (real
  // backspace is often a held key), typing itself (typeStep) has more per-character
  // variance and a longer pause before it starts, like a beat of "thinking" between
  // erasing and re-committing to the word.
  const deleteStep = () => {
    if (!solarTypewriterRunning || solarTypewriterState.get(el) !== state) return;
    if (pos > stopAt) {
      pos--;
      el.textContent = fullText.slice(0, pos);
      state.timerId = setTimeout(deleteStep, 90 + Math.random() * 70);
    } else {
      state.timerId = setTimeout(typeStep, 400 + Math.random() * 400);
    }
  };
  const typeStep = () => {
    if (!solarTypewriterRunning || solarTypewriterState.get(el) !== state) return;
    if (pos < fullText.length) {
      pos++;
      el.textContent = fullText.slice(0, pos);
      state.timerId = setTimeout(typeStep, 110 + Math.random() * 140);
    } else {
      el.textContent = fullText;
      solarScheduleNextGlitch(el);
    }
  };
  deleteStep();
}

function initSolarTypewriter() {
  if (solarTypewriterRunning) return;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  solarTypewriterRunning = true;
  solarTypewriterTargets().forEach(el => {
    const fullText = el.textContent.trim();
    if (!fullText) return;
    solarTypewriterState.set(el, { fullText, timerId: null });
    solarScheduleNextGlitch(el);
  });
}

function stopSolarTypewriter() {
  solarTypewriterRunning = false;
  solarTypewriterState.forEach((state, el) => {
    clearTimeout(state.timerId);
    el.textContent = state.fullText;
  });
  solarTypewriterState.clear();
}

function initSolarTypewriterIfActive() {
  if (document.documentElement.getAttribute("data-theme") === "solarized") initSolarTypewriter();
}
onReady(initSolarTypewriterIfActive);
