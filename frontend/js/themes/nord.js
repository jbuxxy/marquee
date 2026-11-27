// ════════════════════════════════════════════════════════════════════
// NORD THEME — rune-reveal
// Loaded eagerly alongside every other js/themes/*.js file (see index.html) — core
// theme state/dispatch lives in js/ui/theme.js, which calls into this file's init/stop
// functions from applyVisualTheme().
// ════════════════════════════════════════════════════════════════════

// Nord's rune-reveal effect (css/layout-divider-headers.css, [data-theme="nord"] rune
// rules) needs a
// `data-rune` attribute on every fonted element. Divider labels/greeting already have
// theirs (hardcoded in index.html / set at render time in app.js); the remaining static
// labels (carousel tabs, watch-card labels, resource-pill labels, top request-card
// labels) never change their text, so populating them once here (idempotent — safe to
// call again on a later re-entry into Nord) covers them without needing per-render hooks.
// (The "materialize on theme entry" flash itself needs no JS — see the comment above
// [data-theme="nord"] .dl-text in css/layout-divider-headers.css.)
//
// Called from two places, same split as the creature cycles' init()/schedule()
// (createCreatureCycle in js/util/helpers.js): (1) applyVisualTheme() when the user actively SWITCHES to Nord
// via the picker, and (2) the DOMContentLoaded check a few lines down, for a RETURNING
// visitor whose last-saved theme was already "nord" — the early inline <head> script
// (index.html:11-18) sets data-theme straight from localStorage before first paint to
// avoid a flash, which bypasses applyVisualTheme() (and its `if (prev === theme) return`
// early-out) entirely, so without this second call site the carousel-tab/watch-label/
// resource-pill-label/card-label runes would silently never populate on a plain reload —
// only on an in-session theme switch.
function initNordRuneReveal() {
  document.querySelectorAll(".carousel-tab, .watch-label, .resource-pill-label, .card-label").forEach(el => {
    const text = el.textContent.trim();
    if (text) el.dataset.rune = latinToRunic(text);
  });
}
function initNordRuneRevealIfActive() {
  if (document.documentElement.getAttribute("data-theme") === "nord") initNordRuneReveal();
}
onReady(initNordRuneRevealIfActive);
