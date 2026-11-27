// ════════════════════════════════════════════════════════════════════
// THEME PICKER — ambient background elements + scene video mount/unmount
// ════════════════════════════════════════════════════════════════════

// Generates N empty sibling elements inside a background-decoration container (e.g.
// Volcanic's embers, Sakura's petals) instead of hardcoding each one in index.html — the
// per-instance sizing/timing every one of these effects uses lives entirely in CSS
// `:nth-child()` rules keyed to sibling position, so a JS-generated run of N identical,
// empty, same-order elements matches those rules exactly the same as static markup would.
// Idempotent (skips if the container already has children) so calling it again on a
// later re-entry into the theme is harmless.
function fillAmbientEls(container, tag, cls, n) {
  if (!container || container.children.length) return;
  for (let i = 0; i < n; i++) {
    const el = document.createElement(tag);
    el.className = cls;
    container.appendChild(el);
  }
}

// Positions lantern-glow overlay divs over the amber lantern positions baked into a
// theme's background video (scene.lanterns, each in the video's own native pixels),
// using the same cover-fit scale/offset math the video itself renders with. Shared by
// Sakura's festival lanterns (js/themes/sakura.js) and Pirate's ship lanterns
// (js/themes/pirate.js).
function renderLanternGlows(bg, scene, glowSelector) {
  const cw = bg.offsetWidth, ch = bg.offsetHeight;
  if (!cw || !ch) return;
  const scale = Math.max(cw / scene.w, ch / scene.h);
  const offsetX = (cw - scene.w * scale) / 2;
  const offsetY = (ch - scene.h * scale) / 2;
  const glows = bg.querySelectorAll(glowSelector);
  glows.forEach((glow, i) => {
    const l = scene.lanterns[i];
    if (!l) { glow.style.display = "none"; return; }
    glow.style.display = "";
    const d = l.r * 2.6 * scale;
    glow.style.width = d + "px";
    glow.style.height = d + "px";
    glow.style.left = (offsetX + l.x * scale - d / 2) + "px";
    glow.style.top = (offsetY + l.y * scale - d / 2) + "px";
  });
}

// Mounts/unmounts a theme's background <video> only while that theme is active — so the
// video isn't silently decoding/playing in the background while some other theme is
// showing. Shared by the Pirate Ship, Sakura, and Noir backgrounds (thin mount/unmount
// wrappers live in each theme's own js/themes/<id>.js file); `scene` is one cut of a
// *_SCENES entry, `orient` its "l"/"p" tag so each theme's resize handler can tell when
// an orientation flip needs the other cut. Respects prefers-reduced-motion by never
// autoplaying (the `poster` frame shows instead, same still image the video would
// otherwise open on).
function mountSceneVideo(wrapSel, videoClass, scene, orient) {
  const wrap = document.querySelector(wrapSel);
  if (!wrap || wrap.querySelector("video")) return;
  const reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const video = document.createElement("video");
  video.className = videoClass;
  // Real ATTRIBUTES, not just IDL properties — mobile autoplay policies (iOS Safari and
  // Chrome-on-Android both) check the muted/autoplay/playsinline content attributes when
  // deciding whether an un-gestured play is allowed. Setting only the JS properties worked
  // on desktop but a cold page load on mobile left the video mounted-but-paused, showing
  // just the poster frame. `autoplay` also lets the browser start playback itself the
  // moment it's ready, independent of the play() call below.
  video.setAttribute("muted", "");
  video.setAttribute("autoplay", "");
  video.setAttribute("loop", "");
  video.setAttribute("playsinline", "");
  video.setAttribute("webkit-playsinline", "");
  video.muted = true;
  video.loop = true;
  video.preload = "auto";
  video.poster = scene.poster;
  // src directly on the element, not a <source> child — dynamically-built videos with only
  // <source> children have flakier autoplay behavior on iOS than a plain src attribute.
  // WebM/VP9 preferred when the browser can play it (Chrome/Firefox/Edge/Android — roughly
  // half the bytes of the H.264 mp4 at the same visual quality, so playback starts much
  // sooner); the mp4 stays as the fallback for Safari/iOS, where H.264 is the reliably
  // hardware-decoded, autoplay-friendly path.
  // "probably" ONLY — an earlier `!== ""` check also accepted "maybe", which is what iOS
  // Safari answers for video/webm even on devices that cannot actually decode VP9. Those
  // phones then mounted the webm, decoding failed silently, and WebKit was left painting
  // the poster with the element's DEFAULT 300x150 intrinsic box under object-fit:cover —
  // seen on real iPhones as a hugely center-zoomed, frozen frame ("water zoomed in and not
  // moving") on both video themes. Chrome/Firefox/Edge answer "probably" when the codecs
  // param is given, so they still get the smaller webm.
  const canWebm = video.canPlayType('video/webm; codecs="vp9"') === "probably";
  video.src = canWebm ? scene.webm : scene.src;
  // Belt-and-suspenders for any engine that over-promises in canPlayType: a real decode
  // error on the webm swaps to the H.264 mp4, which is the one universally-decodable path.
  if (canWebm) {
    video.addEventListener("error", () => {
      if (!video.src.endsWith(".webm")) return;
      video.src = scene.src;
      video.load();
      video.play().catch(() => {});
    }, { once: true });
  }
  video.dataset.orient = orient;
  wrap.appendChild(video);
  // Ambient loop audio paired with the video, same lifecycle (mounted/unmounted together). A
  // plain <audio loop> element, NOT Web Audio API — the Web Audio version worked in testing
  // but produced no sound at all on real iOS Chrome/Safari, so this reverts to the simpler
  // element and instead bakes the volume into the WAV file itself (see the comment on
  // PIRATE_SCENES in js/themes/pirate.js) and relies on the source file being an
  // internally crossfaded, uncompressed loop for the seamless-boundary part instead of
  // sample-accurate JS looping.
  // Unlike the video it's NOT muted, so autoplay is blocked on most browsers until a real
  // user gesture — handled below by folding it into the same gesture-fallback listener the
  // video already needs for iOS Low Power Mode.
  let audio = null;
  if (scene.audio) {
    audio = document.createElement("audio");
    audio.className = videoClass + "-audio";
    audio.loop = true;
    audio.preload = "auto";
    audio.src = scene.audio;
    wrap.appendChild(audio);
  }
  if (reduceMotion) {
    video.removeAttribute("autoplay");
    return;
  }

  // play() immediately AND again once data is actually available — an early play() on a
  // still-loading video is allowed to silently lose the race on some mobile browsers.
  const tryPlay = () => {
    video.play().catch(() => {});
    if (audio) audio.play().catch(() => {});
  };
  tryPlay();
  video.addEventListener("loadeddata", tryPlay, { once: true });
  // Last-resort gesture fallback: iOS blocks even muted+playsinline autoplay outright in
  // Low Power Mode (the symptom is the static poster with a native play glyph in the
  // middle) — no attribute combination gets around that, only a real user gesture does. The
  // first tap/click ANYWHERE unsticks it; listeners remove themselves once playback is
  // genuinely running and are cleaned up on unmount via the stored handler reference. The
  // same gesture is what unblocks the ambient audio, which — being unmuted — needs one on
  // every browser, not just iOS Low Power Mode.
  const gesturePlay = () => {
    if (video.paused) video.play().catch(() => {});
    if (audio && audio.paused) audio.play().catch(() => {});
  };
  video._bfxGesturePlay = gesturePlay;
  document.addEventListener("touchend", gesturePlay, { passive: true });
  document.addEventListener("click", gesturePlay);
  const stopGestureListen = () => {
    if (audio && audio.paused) return;
    document.removeEventListener("touchend", gesturePlay);
    document.removeEventListener("click", gesturePlay);
    video._bfxGesturePlay = null;
  };
  video.addEventListener("playing", stopGestureListen, { once: true });
  if (audio) audio.addEventListener("playing", stopGestureListen, { once: true });
}

function unmountSceneVideo(videoSel) {
  const video = document.querySelector(videoSel);
  if (!video) return;
  if (video._bfxGesturePlay) {
    document.removeEventListener("touchend", video._bfxGesturePlay);
    document.removeEventListener("click", video._bfxGesturePlay);
    video._bfxGesturePlay = null;
  }
  video.pause();
  // Removing the element alone can leave some browsers still buffering the now-detached
  // video in the background — clearing its src and calling load() forces that network
  // activity to actually stop before it's discarded.
  video.removeAttribute("src");
  video.load();
  const audio = video.parentElement && video.parentElement.querySelector("audio");
  if (audio) {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    audio.remove();
  }
  video.remove();
}

// Mobile sleep/wake recovery: when the phone's screen sleeps (or the tab is backgrounded),
// the browser pauses the background video and may evict its decoder entirely to save
// power — on wake nothing re-triggers playback, leaving a frozen (sometimes mangled)
// frame behind the page until a full reload. Reported symptom: "background is water
// zoomed in and not moving" after wake on Sakura/Jolly Roger. On every return-to-visible
// signal (visibilitychange covers screen wake, pageshow covers bfcache restores, focus is
// the belt-and-suspenders extra), any mounted-but-paused theme video gets play()ed again;
// if the decoder was evicted badly enough that play() rejects, load() rebuilds the
// pipeline from the same src and playback is retried once. Respects reduced-motion the
// same way mounting does (those videos never autoplayed in the first place).
function resumeThemeVideosOnWake() {
  if (document.hidden) return;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  // First, re-validate the mounted CUT against the now-real viewport dimensions — even
  // with hidden-page resizes ignored (the resize handlers above), a phone can genuinely
  // change orientation or dimensions while asleep, and any wrong-cut mount that slipped
  // through shows as a hugely over-zoomed slice of the other composition. Remounting also
  // restarts playback via the normal autoplay path, so the play() sweep below is only for
  // the plain "paused but correct" case.
  const theme = document.documentElement.getAttribute("data-theme");
  if (theme === "pirate") {
    const v = document.querySelector(".pirate-ship-video");
    const want = pirateScene() === PIRATE_SCENES.portrait ? "p" : "l";
    if (v && v.dataset.orient !== want) {
      unmountPirateShipVideo();
      mountPirateShipVideo();
      updatePirateCreatureLayout();
    }
  } else if (theme === "sakura") {
    const v = document.querySelector(".sakura-bg .sakura-video");
    const want = sakuraScene() === SAKURA_SCENES.portrait ? "p" : "l";
    if (v && v.dataset.orient !== want) {
      unmountSakuraVideo();
      mountSakuraVideo();
      updateSakuraLanternGlow();
      updateNinjaGroundPosition();
    }
  } else if (theme === "noir") {
    const v = document.querySelector(".noir-bg .noir-video");
    const want = noirScene() === NOIR_SCENES.portrait ? "p" : "l";
    if (v && v.dataset.orient !== want) {
      unmountNoirVideo();
      mountNoirVideo();
      updateNoirStreetLayout();
    }
  }
  document.querySelectorAll(".pirate-ship-video, .sakura-video, .noir-video").forEach((video) => {
    if (!video.paused && !video.ended) return;
    const attempt = video.play();
    if (attempt && attempt.catch) {
      attempt.catch(() => {
        try {
          video.load();
          video.play().catch(() => {});
        } catch { /* leave the poster frame; next wake retries */ }
      });
    }
  });
  // Ambient audio isn't subject to the same decoder-eviction browsers apply to background
  // video, so it doesn't need the load()-and-retry fallback above — just resume playback
  // muteThemeAmbientAudioOnHide (below) paused it on the way out.
  document.querySelectorAll(".pirate-ship-video-audio, .sakura-video-audio, .noir-video-audio").forEach((audio) => {
    if (audio.paused) audio.play().catch(() => {});
  });
}
document.addEventListener("visibilitychange", resumeThemeVideosOnWake);
window.addEventListener("pageshow", resumeThemeVideosOnWake);
window.addEventListener("focus", resumeThemeVideosOnWake);

// Unlike the muted background video (which browsers already pause/evict on their own when a
// tab is backgrounded), the ambient loop keeps making SOUND from a hidden tab unless we stop
// it ourselves — reported as "ambient audio keeps playing after switching Chrome tabs/apps".
// resumeThemeVideosOnWake (above) brings it back on the way in.
function muteThemeAmbientAudioOnHide() {
  if (!document.hidden) return;
  document.querySelectorAll(".pirate-ship-video-audio, .sakura-video-audio, .noir-video-audio").forEach((audio) => {
    audio.pause();
  });
}
document.addEventListener("visibilitychange", muteThemeAmbientAudioOnHide);
