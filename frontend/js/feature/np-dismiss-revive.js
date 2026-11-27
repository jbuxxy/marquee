// ════════════════════════════════════════════════════════════════════
// NOW PLAYING — bar dismiss/revive fly animations
// ════════════════════════════════════════════════════════════════════

// Reads `el`'s on-screen rect even while it's display:none (briefly force-showing
// it invisibly to measure, then reverting) — used to find the revive button's
// position for the dismiss animation, since it isn't shown until dismiss finishes.
function npMeasureHiddenRect(el) {
  const wasNone = getComputedStyle(el).display === "none";
  if (wasNone) { el.style.visibility = "hidden"; el.style.display = "flex"; }
  const rect = el.getBoundingClientRect();
  if (wasNone) { el.style.visibility = ""; el.style.display = ""; }
  return rect;
}

// Freezes `bar`'s current on-screen box as explicit left/top pixels (replacing
// whatever positioning scheme put it there — centered via left:50%, or a dragged
// bar's own stored left/top) and clears its transform, so a fresh transform applied
// next animates purely on top of that frozen anchor instead of fighting whatever
// CSS/inline positioning was already in effect. Returns the pre-freeze inline styles
// so the caller can restore them exactly once the animation is done.
function npFreezeBarPosition(bar) {
  const orig = {
    left: bar.style.left, top: bar.style.top,
    transform: bar.style.transform, transition: bar.style.transition,
    opacity: bar.style.opacity,
  };
  bar.style.transition = "none";
  const rect = bar.getBoundingClientRect();
  bar.style.left = rect.left + "px";
  bar.style.top = rect.top + "px";
  bar.style.transform = "none";
  void bar.offsetHeight; // commit the freeze before anything else touches transition
  return { rect, orig };
}

// Restoring left/top/transform/opacity straight to their original values (usually
// all "") hands control back to the CSS classes — but if that happens while a
// transition is active, the browser treats it as a fresh style change and animates
// it, producing a second unwanted animation right after this one finishes. `andThen`
// (e.g. toggling the "visible"/other classes) runs inside the same no-transition
// window so class changes at this exact moment don't trigger one either.
function npRestoreBarPosition(bar, orig, andThen) {
  bar.style.transition = "none";
  bar.style.left = orig.left;
  bar.style.top = orig.top;
  bar.style.transform = orig.transform;
  bar.style.opacity = orig.opacity;
  if (andThen) andThen();
  void bar.offsetHeight;
  bar.style.transition = orig.transition;
}

// Shrinks `bar` from its current position/size down into `revive`'s spot in the
// bottom toolbar, then calls `onDone` (which is what actually hides it and shows
// the revive button — see dismissNowPlaying).
function npAnimateBarToRevive(bar, revive, onDone) {
  // Finish/cancel whatever was still in flight (see npBarAnimCleanup) synchronously,
  // first — so this animation measures from an actually-settled state instead of
  // mid-flight, and so that old animation's own listener/timer can't fire later and
  // stomp on this one.
  npBarAnimCleanup?.();
  const { rect: startRect, orig } = npFreezeBarPosition(bar);
  const targetRect = npMeasureHiddenRect(revive);
  const dx = (targetRect.left + targetRect.width / 2) - (startRect.left + startRect.width / 2);
  const dy = (targetRect.top + targetRect.height / 2) - (startRect.top + startRect.height / 2);
  const scale = Math.max(0.08, targetRect.width / startRect.width);

  // Setting `transition` and the property it applies to (`transform`) in the same
  // frame is unreliable — the browser needs the new transition committed on its own
  // frame first, or it can fail to pick it up and the value just jumps/sticks
  // instead of animating (unlike npShrinkToZero et al., where transition is a
  // permanent CSS rule and only the animated property itself is ever set via JS).
  requestAnimationFrame(() => {
    bar.style.transition = "transform 0.42s cubic-bezier(0.55,0,0.85,0.35), opacity 0.34s ease";
    void bar.offsetHeight;
    requestAnimationFrame(() => {
      bar.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
      bar.style.opacity = "0";
    });
  });

  // transitionend fires once per animated property (transform AND opacity), not
  // once overall — cleanup must wait for transform specifically (the longer of the
  // two), or it fires early on opacity's shorter duration and clears the transform
  // mid-flight, letting the CSS's own default 0.4s transition pick up from wherever
  // it was and animate a second, unwanted jump to the resting position.
  const cleanup = e => {
    if (e && e.propertyName !== "transform") return;
    bar.removeEventListener("transitionend", cleanup);
    clearTimeout(fallback);
    if (npBarAnimCleanup === cleanup) npBarAnimCleanup = null;
    npRestoreBarPosition(bar, orig, onDone);
  };
  const fallback = setTimeout(cleanup, 650);
  bar.addEventListener("transitionend", cleanup);
  npBarAnimCleanup = cleanup;
}

// Reverse of the above: `bar` is primed at `sourceRect` (the revive button's
// position/size, captured back when it was clicked — see reviveNowPlaying) and grows
// out to its normal resting position. Called from _doUpdateNowPlayingBar via
// npShowBar once npPendingReviveAnimation is set.
function npAnimateBarFromRevive(bar, sourceRect) {
  // Must run BEFORE classList.add("visible") below — if a dismiss animation is still
  // in flight, forcing its cleanup runs ITS onDone (dismissNowPlaying's finish(),
  // which removes "visible"); doing that after adding "visible" here would just
  // immediately undo it. See the matching comment in npAnimateBarToRevive for why
  // this needs to happen at all.
  npBarAnimCleanup?.();
  bar.classList.add("visible");
  if (!sourceRect) return;
  const { rect: targetRect, orig } = npFreezeBarPosition(bar);
  const dx = (sourceRect.left + sourceRect.width / 2) - (targetRect.left + targetRect.width / 2);
  const dy = (sourceRect.top + sourceRect.height / 2) - (targetRect.top + targetRect.height / 2);
  const scale = Math.max(0.08, sourceRect.width / targetRect.width);

  bar.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
  bar.style.opacity = "0";
  void bar.offsetHeight;

  // See the matching comment in npAnimateBarToRevive — transition and the property
  // it applies to can't reliably be set in the same frame.
  requestAnimationFrame(() => {
    bar.style.transition = "transform 0.42s cubic-bezier(0.16,1,0.3,1), opacity 0.3s ease";
    void bar.offsetHeight;
    requestAnimationFrame(() => {
      bar.style.transform = "translate(0px, 0px) scale(1)";
      bar.style.opacity = "1";
    });
  });

  const cleanup = e => {
    if (e && e.propertyName !== "transform") return;
    bar.removeEventListener("transitionend", cleanup);
    clearTimeout(fallback);
    if (npBarAnimCleanup === cleanup) npBarAnimCleanup = null;
    npRestoreBarPosition(bar, orig);
  };
  const fallback = setTimeout(cleanup, 650);
  bar.addEventListener("transitionend", cleanup);
  npBarAnimCleanup = cleanup;
}

// Adds "visible" to the bar — via the grow-from-toolbar animation if a revive is
// pending, otherwise the normal instant/CSS-transitioned show. Both call sites in
// _doUpdateNowPlayingBar go through this so a revive is caught regardless of which
// path (unchanged-signature shortcut vs. full rebuild) handles the update.
function npShowBar(bar) {
  if (npPendingReviveAnimation) {
    npPendingReviveAnimation = false;
    npAnimateBarFromRevive(bar, npReviveSourceRect);
  } else {
    bar.classList.add("visible");
  }
}

// Fades/shrinks the toolbar's "Live" button away (see .np-revive.leaving in
// style.css) and only removes "visible" (display:none) once that's finished —
// used when the last stream ends WHILE dismissed, so the button disappearing has
// something to actually watch instead of an instant vanish. NOT used by
// reviveNowPlaying()'s own instant classList.remove("visible") — there, the bar's
// own grow-out-of-this-spot animation happens in the exact same place at the exact
// same moment, so the button's swap to display:none is already covered/masked by
// that and doesn't additionally need its own animation.
function npFadeOutReviveButton(revive) {
  if (!revive || !revive.classList.contains("visible")) return;
  revive.classList.add("leaving");
  const finish = e => {
    if (e && e.propertyName !== "opacity") return;
    revive.removeEventListener("transitionend", finish);
    clearTimeout(fallback);
    revive.classList.remove("visible", "leaving");
  };
  // Generous margin over the 0.22s CSS transition (see other fallbacks in this
  // file, e.g. npAnimateBarToRevive's 650ms for a 420ms transition) — too tight a
  // margin here was cutting the transition off mid-flight on anything less than an
  // idle main thread, which read as barely-animated/abrupt rather than a fallback
  // that's only ever supposed to catch a genuinely-missed transitionend.
  const fallback = setTimeout(finish, 600);
  revive.addEventListener("transitionend", finish);
}

function dismissNowPlaying() {
  const bar = document.getElementById("now-playing-bar");
  const revive = document.getElementById("np-revive-btn");

  // Set these immediately, not inside finish() below — the shrink animation takes
  // ~450ms, and a concurrent status poll landing mid-animation would otherwise call
  // _doUpdateNowPlayingBar (nowPlayingDismissed still false) and fight it, rewriting
  // the bar's classes/content out from under the in-flight transform.
  nowPlayingDismissed = true;
  stopTicker();

  const finish = () => {
    if (bar) bar.classList.remove("visible");
    if (revive) revive.classList.add("visible");
    if (npExpanded) toggleNpExpand();
    try { localStorage.setItem("np-dismissed", "1"); } catch {}
  };

  if (bar && revive && bar.classList.contains("visible")) {
    if (npExpanded) toggleNpExpand(); // collapse first so it shrinks from the compact size
    npAnimateBarToRevive(bar, revive, finish);
  } else {
    finish();
  }
}

function reviveNowPlaying() {
  nowPlayingDismissed = false;
  const revive = document.getElementById("np-revive-btn");
  // Measure now, while it's still actually visible/laid out — by the time the
  // (debounced) update below runs and wants to animate from this spot, "visible"
  // will already have been removed and the button back to display:none. Uses the
  // same hidden-safe measurement as npAnimateBarToRevive's own target lookup
  // (npMeasureHiddenRect), not a raw getBoundingClientRect() — the button can
  // legitimately still be display:none right now too, if this fires while a dismiss
  // animation is still shrinking the bar toward it (revive clicked quickly after
  // dismiss, before the button has appeared) — a raw measurement would silently
  // return an all-zero rect in that case, not null, so the "no rect" fallback below
  // never catches it, and the reveal animation would shrink to/grow from the
  // viewport's top-left corner instead of the button's real position.
  npReviveSourceRect = revive ? npMeasureHiddenRect(revive) : null;
  if (revive) revive.classList.remove("visible");
  try { localStorage.removeItem("np-dismissed"); } catch {}
  npPendingReviveAnimation = true;
  updateNowPlayingBar();
}

