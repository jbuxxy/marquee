// ════════════════════════════════════════════════════════════════════
// NOW PLAYING — expanded marquee panel: row rendering, grow/shrink, toggle
// ════════════════════════════════════════════════════════════════════

// ── Expanded marquee panel ───────────────────────────────────────────
// "||" pause glyph for the expanded row's progress ring, centered in the same 36x36
// viewBox the ring uses — drawn in place of the badge that used to sit under the ring.
// Sized to span about half the ring's own diameter (r=16, so a 32px-diameter circle)
// so a paused row's glyph reads as visually comparable in size to the colored arc a
// playing row shows, rather than looking like a small icon lost in the middle of a
// much bigger ring. Shared by npExpandRowHTML and updateExpandRowContent so the two
// can't drift out of sync with each other.
function npPauseGlyphSVG() {
  return `<rect x="9.5" y="10" width="5" height="16" rx="1.5" fill="var(--text-lo)" />
          <rect x="21.5" y="10" width="5" height="16" rx="1.5" fill="var(--text-lo)" />`;
}

// Builds one .np-expand-row's markup — shared by #np-expand-inner (the OTHER
// streams) and #np-expand-current (the currently-shown one), which are separate
// elements (see the .np-body comment in style.css for why).
function npExpandRowHTML(e, key) {
  const accentVar = streamAccentCSSVar(e.svcId, e.mediaType);
  const isPaused = e.state === "paused";
  // Paused rows drop the platform/media color on the icon and ring in favor of a
  // neutral gray — amber's already overloaded elsewhere in this UI, and reusing the
  // vivid platform color here would suggest "actively playing" right where the
  // pause glyph is trying to say the opposite.
  const iconColor = isPaused ? "var(--text-lo)" : `rgb(${accentVar})`;
  const ringColor = isPaused ? "var(--text-lo)" : streamAccentCSSColor(e.svcId, e.mediaType);
  // No loading="lazy" — these rows are always immediately visible (never actually
  // off-screen), so lazy-loading only adds scheduling delay before the browser even
  // starts resolving the (likely already HTTP-cached) image, which reads as an
  // avoidable flicker on top of the DOM-recreation cost noted on the render
  // functions below.
  const thumb = e.thumb
    ? `<img class="np-expand-thumb" src="${e.thumb}" alt="" data-img-fallback="hide">`
    : `<div class="np-expand-thumb"></div>`;
  const icon = `<div class="np-expand-icon">${mediaIconHTML(e.mediaType, iconColor)}</div>`;
  const progressPercent = (e.viewOffset && e.duration) ? (e.viewOffset / e.duration) : 0;
  const hasProgress = e.duration && e.duration > 0;
  // A paused row still needs the ring even with no duration/viewOffset data (rare,
  // but happens) — its pause glyph is the only remaining "paused" signal now that
  // there's no separate badge, so it can't just disappear alongside the progress arc.
  const showRing = hasProgress || isPaused;
  const pauseGlyph = isPaused ? npPauseGlyphSVG() : "";
  const progress = showRing ? `
      <svg class="np-expand-progress-ring" width="14" height="14" viewBox="0 0 36 36" aria-hidden="true">
        <circle class="np-detail-ring-bg" cx="18" cy="18" r="16" fill="none" stroke-width="4" />
        <circle cx="18" cy="18" r="16" fill="none" style="stroke:${ringColor}" stroke-width="4"
                stroke-dasharray="100.5" stroke-dashoffset="${ringDashOffset(progressPercent)}" stroke-linecap="round" transform="rotate(-90 18 18)" />
        ${pauseGlyph}
      </svg>` : "";
  return `
    <div class="np-expand-row${isPaused ? " is-paused" : ""}" data-key="${key.replace(/"/g, "&quot;")}" role="button" tabindex="0"
         title="View details">
      ${icon}
      ${thumb}
      <div class="np-expand-row-ticker">
        <div class="np-ticker-inner">${entryHTML(e, true)}</div>
      </div>
      ${progress}
      <span class="np-expand-detail-arrow"><i class="ti ti-info-circle"></i></span>
    </div>`;
}

// Patches an existing .np-expand-row DOM node's content in place (icon/text/thumb/ring) —
// companion to npExpandRowHTML, used by the keyed reconciliation in renderNpExpandedOthers/
// renderNpExpandedCurrent below so a same-session content change (e.g. a track change)
// doesn't recreate the row (and its <img>, restarting any in-flight load) the way a full
// npExpandRowHTML rebuild would.
function updateExpandRowContent(row, e) {
  const isPaused = e.state === "paused";
  const accentVar = streamAccentCSSVar(e.svcId, e.mediaType);
  const iconColor = isPaused ? "var(--text-lo)" : `rgb(${accentVar})`;
  const ringColor = isPaused ? "var(--text-lo)" : streamAccentCSSColor(e.svcId, e.mediaType);

  row.classList.toggle("is-paused", isPaused);

  const iconEl = row.querySelector(".np-expand-icon");
  if (iconEl) iconEl.innerHTML = mediaIconHTML(e.mediaType, iconColor);

  const textEl = row.querySelector(".np-ticker-inner");
  if (textEl) {
    textEl.classList.remove("np-scroll", "np-scroll-loop");
    textEl.innerHTML = entryHTML(e, true);
  }

  // Thumb: swap src in place if it changed (browser handles this without a flash) rather
  // than replacing the <img>/placeholder node — the presence toggle (had a thumb, now
  // doesn't, or vice versa) is rare enough to just rebuild that one small piece.
  const existingThumb = row.querySelector(".np-expand-thumb");
  const isImg = existingThumb && existingThumb.tagName === "IMG";
  if (e.thumb && isImg) {
    if (existingThumb.src !== e.thumb) existingThumb.src = e.thumb;
  } else if (e.thumb !== (isImg ? existingThumb.getAttribute("src") : null)) {
    const replacement = document.createElement("template");
    replacement.innerHTML = e.thumb
      ? `<img class="np-expand-thumb" src="${e.thumb}" alt="" data-img-fallback="hide">`
      : `<div class="np-expand-thumb"></div>`;
    existingThumb?.replaceWith(replacement.content.firstElementChild);
  }

  // Progress ring: no <img>, so no flicker risk from rebuilding it wholesale — simplest
  // to just regenerate the small SVG subtree rather than patching individual attributes.
  const progressPercent = (e.viewOffset && e.duration) ? (e.viewOffset / e.duration) : 0;
  const hasProgress = e.duration && e.duration > 0;
  const showRing = hasProgress || isPaused;
  const pauseGlyph = isPaused ? npPauseGlyphSVG() : "";
  const progressHTML = showRing ? `
      <svg class="np-expand-progress-ring" width="14" height="14" viewBox="0 0 36 36" aria-hidden="true">
        <circle class="np-detail-ring-bg" cx="18" cy="18" r="16" fill="none" stroke-width="4" />
        <circle cx="18" cy="18" r="16" fill="none" style="stroke:${ringColor}" stroke-width="4"
                stroke-dasharray="100.5" stroke-dashoffset="${ringDashOffset(progressPercent)}" stroke-linecap="round" transform="rotate(-90 18 18)" />
        ${pauseGlyph}
      </svg>` : "";
  const existingRingEl = row.querySelector(".np-expand-progress-ring");
  if (existingRingEl) existingRingEl.outerHTML = progressHTML || "";
  else if (progressHTML) row.querySelector(".np-expand-detail-arrow")?.insertAdjacentHTML("beforebegin", progressHTML);
}

// Scroll animations identical to the compact bar's ticker, applied to every
// .np-expand-row inside `container` (either #np-expand-inner or #np-expand-current).
function npApplyExpandRowScroll(containerOrRows) {
  const getRows = () => Array.isArray(containerOrRows)
    ? containerOrRows
    : [...containerOrRows.querySelectorAll(".np-expand-row")];
  requestAnimationFrame(() => {
    getRows().forEach(row => {
      const ticker = row.querySelector(".np-expand-row-ticker");
      const textEl = row.querySelector(".np-ticker-inner");
      if (!ticker || !textEl) return;
      textEl.classList.remove("np-scroll", "np-scroll-loop");
      const overflow = textEl.scrollWidth - ticker.clientWidth;
      const scrolling = overflow > 4;
      ticker.classList.toggle("np-ticker-fade", scrolling);
      if (scrolling) {
        textEl.style.setProperty("--np-scroll-dist", `-${overflow + 8}px`);
        textEl.style.setProperty("--np-scroll-duration", npScrollDuration(overflow, true));
        textEl.classList.add("np-scroll-loop");
      }
    });
  });
}

// entryRowSig() identifies everything a rendered .np-expand-row actually depends on
// (deliberately excluding viewOffset/progress, which ticks every second and would
// otherwise force a rebuild — and thus a fresh, re-flickering <img> — far more often
// than anything visibly changes). renderNpExpandedOthers/Current below compare this
// against what's already in the DOM and skip rebuilding when nothing changed, since
// toggleNpExpand calls them on every single open (usually re-showing the exact same
// still-playing streams) — without this check, that meant tearing down and
// recreating every <img>, even ones already fully loaded a moment earlier, which is
// what caused the flicker on each toggle.
function npExpandRowSig(e) {
  // npAnonMode is included even though it isn't a field on `e` — entryHTML() masks
  // the displayed name from npAnonMode at render time rather than mutating e.user,
  // so without this the signature would stay identical across an anon-mode toggle
  // and the skip-if-unchanged check below would leave the expanded view stuck
  // showing whichever name (real or masked) was last actually rendered.
  return `${e.svcId}:${e.title}:${e.user}:${e.state}:${e.thumb}:${npAnonMode}`;
}

// Renders every stream EXCEPT whichever is showing in the compact bar (npCurrentIdx) into
// #np-expand-inner — see renderNpExpandedCurrent for the current entry itself, and the
// .np-body comment in style.css for why they're kept separate. Reconciles by streamKey()
// rather than diffing one big signature string and rebuilding everything: existing rows
// are patched in place (no <img> flicker) and stay in their current DOM position, a
// stream that stopped is removed, and a stream that just started is inserted at the TOP
// with an entrance animation — an unrelated stream starting/stopping never disturbs rows
// that didn't change.
function renderNpExpandedOthers(entries) {
  const inner = document.getElementById("np-expand-inner");
  if (!inner) return;
  const others = entries
    .map(e => ({ e, key: streamKey(e) }))
    .filter(({ key }) => key !== npCurrentKey);
  const otherKeys = new Set(others.map(o => o.key));

  inner.querySelectorAll(".np-expand-row[data-key]").forEach(row => {
    if (!otherKeys.has(row.dataset.key)) row.remove();
  });

  const newRows = [];
  const touchedRows = []; // new + patched rows — both need their scroll animation reapplied
  others.forEach(({ e, key }) => {
    const row = inner.querySelector(`.np-expand-row[data-key="${CSS.escape(key)}"]`);
    const sig = npExpandRowSig(e);
    if (row) {
      if (row.dataset.rowSig !== sig) {
        updateExpandRowContent(row, e);
        row.dataset.rowSig = sig;
        touchedRows.push(row);
      }
      return;
    }
    const tmp = document.createElement("template");
    tmp.innerHTML = npExpandRowHTML(e, key);
    const newRow = tmp.content.firstElementChild;
    newRow.dataset.rowSig = sig;
    newRow.classList.add("np-expand-row-enter");
    inner.insertBefore(newRow, inner.firstChild);
    newRows.push(newRow);
    touchedRows.push(newRow);
  });

  // .np-expand-row-enter's animation has fill-mode:both, so it holds its final state on
  // its own — the class is removed once it actually finishes (not on the next frame,
  // which would cut the 0.3s animation off almost immediately) purely for tidiness.
  newRows.forEach(row => row.addEventListener("animationend", () => row.classList.remove("np-expand-row-enter"), { once: true }));
  if (touchedRows.length) npApplyExpandRowScroll(touchedRows);
}

let npExpandCurrentKey = null;
// Renders whichever stream is showing in the compact bar (npCurrentIdx), in
// expanded-row style, into #np-expand-current. Same key-first philosophy as
// renderNpExpandedOthers: patches in place when it's still the same session, only
// rebuilds when the compact bar's visible entry itself actually changed.
function renderNpExpandedCurrent(entries) {
  const current = document.getElementById("np-expand-current-inner");
  if (!current) return;
  const e = entries[npCurrentIdx];
  if (!e) { current.innerHTML = ""; npExpandCurrentKey = null; return; }

  const key = streamKey(e);
  const existingRow = current.querySelector(".np-expand-row");
  if (existingRow && key === npExpandCurrentKey) {
    const sig = npExpandRowSig(e);
    if (existingRow.dataset.rowSig !== sig) {
      updateExpandRowContent(existingRow, e);
      existingRow.dataset.rowSig = sig;
    }
    return;
  }

  npExpandCurrentKey = key;
  current.innerHTML = npExpandRowHTML(e, key);
  const row = current.querySelector(".np-expand-row");
  row.dataset.rowSig = npExpandRowSig(e);
  npApplyExpandRowScroll(current);
}

// Renders `entries`' OTHER rows (everything except npCurrentIdx) into a detached,
// off-screen element to measure their natural height WITHOUT touching the real
// #np-expand-inner — so the shrink path below can know its target height up front,
// before it's safe to actually swap the live DOM content in (see
// updateNpExpandedPanel). Reuses #np-expand-inner's own class so padding/gap match.
function npMeasureOthersHeight(entries) {
  const others = entries.map(e => ({ e, key: streamKey(e) })).filter(({ key }) => key !== npCurrentKey);
  if (!others.length) return 0;
  const liveInner = document.getElementById("np-expand-inner");
  const probe = document.createElement("div");
  probe.className = liveInner ? liveInner.className : "np-expand-inner";
  probe.style.cssText = "position:absolute; visibility:hidden; left:-9999px; top:-9999px; max-height:none;";
  probe.innerHTML = others.map(({ e, key }) => npExpandRowHTML(e, key)).join("");
  document.body.appendChild(probe);
  const h = probe.scrollHeight;
  probe.remove();
  return Math.min(h, 296);
}

// Cancels whichever shrink's deferred content-swap (transitionend listener +
// fallback timer, set up at the bottom of updateNpExpandedPanel below) is still
// pending, if any — WITHOUT running its content swap. A second entries update
// landing mid-shrink must stop the first one's swap from firing later and
// clobbering whatever this new call is about to render — but it must NOT run that
// stale swap synchronously either (an earlier version of this did): that would
// rewrite the panel's content, out from under the fresh oldH/newH measurement
// updateNpExpandedPanel is about to take, before it's had a chance to. This call's
// own logic below always ends by rendering the correct, current content itself
// (immediately for a grow, or via its own fresh finish() for a shrink), so the
// canceled call's swap was always redundant anyway.
let npExpandPanelAnimCancel = null;

// Updates #np-expand-panel (the OTHER streams) to match `entries`, animating its
// height correctly in BOTH directions. A plain max-height transition only animates
// visibly while max-height is still the smaller, constraining value — so growing
// (where the new, taller content is written in immediately, then max-height eases
// up to reveal it) already worked. But naively doing the same for a shrink doesn't:
// once the DOM content is rewritten down to its new (shorter) size, the box's
// natural height immediately drops below whatever max-height was still holding, so
// the box just snaps to the new content size — max-height is no longer the
// constraint, so animating it further has nothing left to visibly shrink. Fix:
// measure the new target height off-DOM first (npMeasureOthersHeight), keep the
// OLD (taller) rows in the DOM while max-height eases down to that target — so
// max-height stays the real constraint throughout, and it's the trailing outgoing
// row(s) that visually get clipped away — then swap in the real (now-matching)
// content only once that transition has finished.
function updateNpExpandedPanel(entries) {
  renderNpExpandedCurrent(entries); // always instant, independent of the panel below
  if (!npExpanded) { renderNpExpandedOthers(entries); return; }
  const panel = document.getElementById("np-expand-panel");
  if (!panel) { renderNpExpandedOthers(entries); return; }

  // Read BEFORE canceling any pending shrink below — getBoundingClientRect() gives
  // the actual on-screen, currently-clipped height (unlike scrollHeight, which
  // ignores clipping and ALSO could momentarily be wrong for other reasons), so
  // this is accurate regardless of whatever a previous in-flight animation was
  // doing.
  const oldH = panel.getBoundingClientRect().height;
  npExpandPanelAnimCancel?.();
  const newH = npMeasureOthersHeight(entries);

  if (newH >= oldH) {
    renderNpExpandedOthers(entries);
    requestAnimationFrame(() => { panel.style.maxHeight = newH + "px"; });
    return;
  }

  panel.style.maxHeight = oldH + "px";
  void panel.offsetHeight;
  requestAnimationFrame(() => { panel.style.maxHeight = newH + "px"; });

  const finish = e => {
    if (e && e.propertyName !== "max-height") return;
    panel.removeEventListener("transitionend", finish);
    clearTimeout(fallback);
    if (npExpandPanelAnimCancel === cancel) npExpandPanelAnimCancel = null;
    renderNpExpandedOthers(npEntries);
  };
  const cancel = () => {
    panel.removeEventListener("transitionend", finish);
    clearTimeout(fallback);
    npExpandPanelAnimCancel = null;
  };
  const fallback = setTimeout(finish, 400);
  panel.addEventListener("transitionend", finish);
  npExpandPanelAnimCancel = cancel;
}

// Delegated click/keydown for stream detail popup — bound on #np-body (rather than
// #np-expand-inner alone) since expanded rows now live in two separate elements,
// #np-expand-inner (other streams) and #np-expand-current (the current one).
document.addEventListener("DOMContentLoaded", () => {
  const body = document.getElementById("np-body");
  if (!body) return;
  function handleCardActivate(e) {
    const card = e.target.closest(".np-expand-row[data-key]");
    if (!card) return;
    const entry = npEntries.find(x => streamKey(x) === card.dataset.key);
    if (entry) openStreamDetail(entry);
  }
  body.addEventListener("click", handleCardActivate);
  body.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") handleCardActivate(e); });
});

// Close expanded view when clicking outside the now-playing bar or on
// empty space in the bottom toolbar — but not when clicking a button/link
// within the bottom toolbar (e.g. anonymous mode, theme, command palette).
document.addEventListener("click", e => {
  if (!npExpanded) return;
  const bar = document.getElementById("now-playing-bar");
  if (bar && bar.contains(e.target)) return;
  if (e.target.closest(".bottom-bar button, .bottom-bar a")) return;
  toggleNpExpand();
});

// Animates `el` open to its natural (or capped) content height. Always called from
// an explicit numeric max-height (either the CSS-default 0, or whatever npShrinkToZero
// last set it to) — never from "none"/auto, which a transition can't animate from.
// Used only for #np-expand-panel (the OTHER streams — see the .np-body comment in
// style.css) — the current entry's own container never animates, so it's never
// passed here.
function npGrowToContent(el, cap) {
  if (!el) return;
  // Deferred to match npShrinkToZero's own rAF defer (needed there to establish a
  // "from" state before it can animate at all), so the two transitions begin on the
  // same frame. (Measuring scrollHeight is safe here regardless of frame timing —
  // unlike an earlier version of this function, `el` no longer has its own padding
  // that could be mid-transition.)
  requestAnimationFrame(() => {
    const target = cap ? Math.min(el.scrollHeight, cap) : el.scrollHeight;
    el.style.maxHeight = target + "px";
  });
}

// Animates `el` closed to 0. Primes an explicit starting max-height first (its
// current natural height) before flipping to 0 next frame — needed because a
// transition can't animate from an unset/auto max-height, which is `el`'s state
// the very first time this ever runs on it.
function npShrinkToZero(el) {
  if (!el) return;
  el.style.maxHeight = el.scrollHeight + "px";
  void el.offsetHeight;
  requestAnimationFrame(() => { el.style.maxHeight = "0px"; });
}

// Sets `el`'s max-height straight to `maxHeight` with no transition at all — used
// for the single-entry case. With only one stream, the compact row and its one
// expanded row are already close enough in height that animating between them is
// just an unnecessary wobble, not a meaningful size change.
function npSetHeightInstant(el, maxHeight) {
  if (!el) return;
  const prev = el.style.transition;
  el.style.transition = "none";
  el.style.maxHeight = maxHeight;
  void el.offsetHeight;
  el.style.transition = prev;
}

// Once dragged, the bar is top-anchored, so growing/shrinking #np-expand-panel
// (the only piece of the bar whose height ever actually changes — see toggleNpExpand)
// would otherwise extend downward instead of upward. `top` itself carries no CSS
// transition, so nudging it by the panel's predicted height change *before* the
// panel's own max-height transition starts makes the bar's bottom edge land in its
// final place immediately while the panel animates in underneath — i.e. it reads as
// growing upward, same as the CSS `bottom`-anchored default position does for free.
function npAdjustDragTopForPanel(bar, panel, toHeight) {
  if (!bar) return;
  const from = panel.getBoundingClientRect().height;
  const delta = toHeight - from;
  if (!delta) return;
  const top = parseFloat(bar.style.top) || 0;
  bar.style.top = (top - delta) + "px";
}

function toggleNpExpand() {
  if (isGuestNow()) return; // guests: compact view only, can't expand
  const panel = document.getElementById("np-expand-panel");
  const body  = document.getElementById("np-body");
  const btn   = document.getElementById("np-expand-btn");
  const bar   = document.getElementById("now-playing-bar");
  if (!panel || !body) return;
  npExpanded = !npExpanded;

  // Collapsed↔expanded is now a height change on the same in-flow body (see
  // .np-body.expanded in style.css) rather than a panel stacking above a fixed-shape
  // bar. Normally the bar is bottom-anchored and just grows upward automatically —
  // but once dragged it's top-anchored, so left unhandled the body would instead grow
  // downward, potentially off-screen.
  const isDragged = bar && bar.classList.contains("np-dragged");

  body.classList.toggle("expanded", npExpanded);
  panel.setAttribute("aria-hidden", npExpanded ? "false" : "true");
  if (btn) {
    btn.classList.toggle("active", npExpanded);
  }
  const barContent    = document.getElementById("np-bar-content");
  const expandCurrent = document.getElementById("np-expand-current");
  // The current entry (#np-bar-content <-> #np-expand-current) always swaps
  // instantly — no animation, ever, regardless of stream count (see npSetHeightInstant
  // and the .np-body comment in style.css) — the two rows are deliberately the same
  // total height (see .np-bar-content-inner's padding comment), so this swap alone
  // never changes the bar's total height. #np-expand-panel (the OTHER streams) is the
  // only thing that ever grows/shrinks, and only when there are any to show — so it's
  // also the only thing npAdjustDragTopForPanel below needs to account for.
  const hasOthers = npEntries.length > 1;
  if (npExpanded) {
    // Force-resume ticker scroll (bypass hover-pause) — rotation itself stays paused
    // while expanded (see the npExpanded check inside startNpRotationTimer's interval),
    // so this is only about the horizontal text-scroll animation not staying frozen if
    // the mouse happened to be hovering the bar at the moment it was expanded.
    npHovered = false;
    bar?.querySelectorAll(".np-ticker-inner").forEach(el => { el.style.animationPlayState = ""; });
    renderNpExpandedCurrent(npEntries); // must run before measuring below
    npSetHeightInstant(barContent, "0px");
    npSetHeightInstant(expandCurrent, expandCurrent.scrollHeight + "px");
    if (hasOthers) {
      renderNpExpandedOthers(npEntries);
      if (isDragged) npAdjustDragTopForPanel(bar, panel, Math.min(panel.scrollHeight, 296));
      npGrowToContent(panel, 296);
    } else {
      npSetHeightInstant(panel, "0px");
    }
  } else {
    if (hasOthers) {
      if (isDragged) npAdjustDragTopForPanel(bar, panel, 0);
      npShrinkToZero(panel);
    } else {
      npSetHeightInstant(panel, "0px");
    }
    npSetHeightInstant(expandCurrent, "0px");
    npSetHeightInstant(barContent, "");
    // Rotation was paused (not stopped) while expanded — give it a fresh 8s window from
    // the moment of collapse rather than letting it fire on whatever phase the
    // never-cleared interval happened to already be on.
    startNpRotationTimer();
  }
}
