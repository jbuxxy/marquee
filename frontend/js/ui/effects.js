// ════════════════════════════════════════════════════════════════════
// LIVE VIEWPORT HEIGHT — mirrors window.visualViewport.height into --vvh.
// ════════════════════════════════════════════════════════════════════
// Needed by the sakura-petal "landing" keyframe (css/theme-fx-narrative.css), which bakes
// its resting Y into an animated `transform: translate()`. Mobile WebKit doesn't
// reliably re-resolve `dvh` inside an already-running transform animation when the
// browser's address bar collapses/expands mid-scroll, so petals kept landing at
// whatever bar height was current when their fall cycle *started*, drifting out of sync
// with .bottom-bar (which tracks it correctly because `position:fixed; bottom:0` isn't
// part of an animation — plain layout properties don't have this problem, only transforms
// baked from `dvh` do). visualViewport's resize/scroll events fire every time the chrome
// actually changes, so `--vvh` stays accurate in real time and the keyframes read it
// instead of `dvh` directly.
(function() {
  const vv = window.visualViewport;
  // Only write on an actual change: visualViewport fires "scroll" continuously while
  // scrolling, and every --vvh write on <html> invalidates style for the whole document.
  let last = -1;
  function setVVH() {
    const h = Math.round(vv ? vv.height : window.innerHeight);
    if (h === last) return;
    last = h;
    document.documentElement.style.setProperty("--vvh", h + "px");
  }
  setVVH();
  if (vv) { vv.addEventListener("resize", setVVH); vv.addEventListener("scroll", setVVH); }
  else { window.addEventListener("resize", setVVH); }
})();

// ════════════════════════════════════════════════════════════════════
// PAGE LOAD PROGRESS BAR
// ════════════════════════════════════════════════════════════════════
(function() {
  const bar = document.getElementById("progress-bar");
  let p = 0;
  const iv = setInterval(() => {
    p += Math.random() * 18;
    if (p > 85) p = 85;
    bar.style.transform = `scaleX(${p / 100})`;
  }, 120);
  window.addEventListener("load", () => {
    clearInterval(iv);
    bar.style.transform = "scaleX(1)";
    setTimeout(() => { bar.style.opacity = "0"; }, 400);
  });
})();

document.querySelectorAll('.divider-line').forEach(el => {
  el.style.animationDelay = `-${(Math.random() * 5).toFixed(2)}s`;
});

// ════════════════════════════════════════════════════════════════════
// PARTICLE SYSTEM
// ════════════════════════════════════════════════════════════════════
// Per-theme particle palettes — dark/light keep the exact original 5 colors; the 5
// new themes get their own set built around their signature accent (see the matching
// --theme-accent-rgb in css/base-tokens.css). Exposed via window.MarqueeParticles.setTheme()
// so the theme toggle (js/ui/theme.js) can recolor the live particle field immediately
// instead of waiting for particles to individually respawn.
const THEME_PARTICLES = {
  dark:      ["#29abe2","#29abe2","#4db8e8","#f5a623","#ffffff"],
  light:     ["#29abe2","#29abe2","#4db8e8","#f5a623","#ffffff"],
  cyberpunk: ["#ff00aa","#00fff2","#ff6ec7","#8b5cf6","#ffffff"],
  synthwave: ["#ff6ec7","#ffa64d","#a78bfa","#4deeea","#ffffff"],
  nord:      ["#88c0d0","#81a1c1","#a3be8c","#eceff4","#5e81ac"],
  dracula:   ["#50fa7b","#ff79c6","#bd93f9","#8be9fd","#f1fa8c"],
  solarized: ["#2aa198","#268bd2","#b58900","#cb4b16","#586e75"],
  matrix:    ["#00ff41","#00ff41","#5dffa0","#0dff00","#ffffff"],
  abyss:     ["#2effd0","#2effd0","#5be0ff","#0af0c0","#e8fffb"],
  galaxy:    ["#b45cff","#5ec8ff","#ff6ec7","#ffffff","#7a5cff"],
  frost:     ["#4ab8f0","#4ab8f0","#8fd8ff","#eaf7ff","#ffffff"],
  volcanic:  ["#ff5622","#ff5622","#ffb347","#ff2d00","#ffe9dd"],
  royal:     ["#e0b446","#e0b446","#f5d98a","#c9a24a","#fff6dc"],
  retrocrt:  ["#00c2a8","#00c2a8","#ff6ec7","#ffd166","#ffffff"],
  pixel:     ["#ff3355","#ff3355","#3ec9ff","#ffe066","#f2f0e6"],
  sakura:    ["#ff9ebe","#ff9ebe","#ffebf5","#c878a0","#fff0f6"],
  firefly:   ["#d2ff78","#d2ff78","#eaffd8","#96e070","#ffffff"],
  noir:      ["#8a8578","#625e54","#e8e4da","#c8c4ba","#ffffff"],
  pirate:    ["#e8b054","#e8b054","#f5d998","#4a6478","#edf1f6"],
};

// Drawing lives in js/ui/particles-core.js, normally inside a Web Worker on an
// OffscreenCanvas. This side only forwards size, colors, pointer and run state — and
// stops the loop entirely on the themes whose CSS hides #particles (most of them).
(function() {
  const canvas = document.getElementById("particles");
  if (!canvas) return;
  const V = document.querySelector('meta[name="mq-build"]')?.content || "1"; // server/lib/assetStamp.js
  let send;
  if (typeof Worker === "function" && "transferControlToOffscreen" in HTMLCanvasElement.prototype) {
    const worker = new Worker(`js/workers/particles-worker.js?v=${V}`);
    const off = canvas.transferControlToOffscreen();
    worker.postMessage({ type: "init", canvas: off }, [off]);
    send = m => worker.postMessage(m);
  } else {
    let field = null;
    const queue = [];
    const apply = m => {
      if (m.type === "size") field.setSize(m.w, m.h, m.dpr);
      else if (m.type === "colors") field.setColors(m.colors);
      else if (m.type === "pointer") field.setPointer(m.x, m.y);
      else if (m.type === "state") field.setState(m.running, m.staticOnly);
    };
    send = m => field ? apply(m) : queue.push(m);
    const sc = document.createElement("script");
    sc.src = `js/ui/particles-core.js?v=${V}`;
    sc.onload = () => { field = window.createParticleField(canvas); queue.splice(0).forEach(apply); };
    document.head.appendChild(sc);
  }

  const sendSize = () => send({ type: "size", w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio || 1 });
  sendSize();
  window.addEventListener("resize", sendSize);

  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  function syncState() {
    const shown = getComputedStyle(canvas).display !== "none";
    send({ type: "state", running: shown && !document.hidden, staticOnly: reduceMotion.matches });
  }
  document.addEventListener("visibilitychange", syncState);
  reduceMotion.addEventListener("change", syncState);

  // Pointer repulsion: coalesced to one message per frame, and only while running.
  let px = -999, py = -999, pending = false;
  window.addEventListener("pointermove", e => {
    px = e.clientX; py = e.clientY;
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; send({ type: "pointer", x: px, y: py }); });
  }, { passive: true });

  window.MarqueeParticles = {
    setTheme(themeName) {
      send({ type: "colors", colors: THEME_PARTICLES[themeName] || THEME_PARTICLES.dark });
      // The theme's CSS decides whether #particles is displayed — re-check after it applies.
      requestAnimationFrame(syncState);
    }
  };
  window.MarqueeParticles.setTheme(document.documentElement.getAttribute("data-theme") || "dark");
  syncState();
})();

// ════════════════════════════════════════════════════════════════════
// CARD 3D TILT EFFECT
// ════════════════════════════════════════════════════════════════════
(function() {
  if ('ontouchstart' in window) return;

  // Per-card state: the rect is measured once on pointerenter (not on every move —
  // getBoundingClientRect per mousemove forced layout), and moves are coalesced into one
  // style write per animation frame.
  function bindTilt(el) {
    let rect = null, lastEvt = null, raf = 0;
    const shine = el.querySelector('.card-shine, .watch-shine');
    function apply() {
      raf = 0;
      if (!rect || !lastEvt) return;
      const dx = (lastEvt.clientX - (rect.left + rect.width  / 2)) / (rect.width  / 2);
      const dy = (lastEvt.clientY - (rect.top  + rect.height / 2)) / (rect.height / 2);
      el.style.transform = `perspective(800px) rotateX(${-dy * 8}deg) rotateY(${dx * 8}deg) translateZ(4px)`;
      if (shine) {
        shine.style.background = `radial-gradient(ellipse 70% 50% at ${50 - dx * 35}% -5%, rgba(255,255,255,0.12) 0%, transparent 68%)`;
      }
    }
    el.addEventListener('pointerenter', () => {
      rect = el.getBoundingClientRect();
      // Layer promotion only while actually tilting (a permanent will-change kept ~27
      // large GPU layers alive for the whole page).
      el.style.willChange = 'transform';
      el.style.transition = 'box-shadow 0.18s, border-color 0.18s, background 0.18s';
      if (shine) shine.style.cssText = 'height:100%;opacity:0.85;border-radius:inherit;transition:none;';
    });
    el.addEventListener('pointermove', e => {
      lastEvt = e;
      if (!raf) raf = requestAnimationFrame(apply);
    }, { passive: true });
    el.addEventListener('pointerleave', () => {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      rect = null; lastEvt = null;
      el.style.transition = 'border-color 0.18s, background 0.18s, transform 0.45s cubic-bezier(0.16,1,0.3,1), box-shadow 0.18s';
      el.style.transform = '';
      el.style.willChange = '';
      if (shine) shine.removeAttribute('style');
    });
    // Scrolling moves the card under a stationary pointer; re-measure on the next enter.
    window.addEventListener('scroll', () => { if (rect) rect = el.getBoundingClientRect(); }, { passive: true });
  }

  document.querySelectorAll('.card:not([data-disabled]), .watch-card').forEach(bindTilt);
})();

// ════════════════════════════════════════════════════════════════════
// LOGO ANIMATIONS
// ════════════════════════════════════════════════════════════════════
(function() {
  const logoWrap = document.querySelector('.logo-wrap');
  const logoImg  = document.getElementById('logo-img');
  if (!logoWrap || !logoImg) return;

  // Glitch — fires randomly every 45-90 seconds
  function fireGlitch() {
    if (logoImg.classList.contains('glitching')) return;
    logoImg.classList.add('glitching');
    setTimeout(() => {
      logoImg.classList.remove('glitching');
      // Suppress CSS transition for one frame so the snap-back is instant, not animated
      logoImg.style.transition = 'none';
      requestAnimationFrame(() => requestAnimationFrame(() => {
        logoImg.style.transition = '';
      }));
    }, 600);
  }
  (function schedule() {
    setTimeout(() => { fireGlitch(); schedule(); }, 45000 + Math.random() * 45000);
  })();

  // Chromatic aberration — rare idle effect every 90-210s, ~120ms duration
  (function scheduleCa() {
    setTimeout(() => {
      if (!logoImg.classList.contains('glitching')) {
        logoImg.classList.add('logo-ca');
        setTimeout(() => logoImg.classList.remove('logo-ca'), 120);
      }
      scheduleCa();
    }, 90000 + Math.random() * 120000);
  })();

  // Click pulse ring (fixed-position to escape overflow:hidden)
  logoWrap.addEventListener('click', () => {
    const rect = logoWrap.getBoundingClientRect();
    const ring = document.createElement('div');
    ring.className = 'logo-pulse-ring';
    const pad = 12;
    ring.style.cssText = `left:${rect.left - pad}px;top:${rect.top - pad}px;width:${rect.width + pad*2}px;height:${rect.height + pad*2}px;`;
    document.body.appendChild(ring);
    ring.addEventListener('animationend', () => ring.remove());
  });

})();

// ════════════════════════════════════════════════════════════════════
// PIRATE SKULL — click to play "Dead men tell no tales" (css/layout.css, .pirate-skull).
// ════════════════════════════════════════════════════════════════════
// Self-contained: visibility is handled purely by the [data-theme="pirate"] CSS gate (unlike
// every rare-sighting creature in theme.js, there's no randomized schedule to start/stop on
// theme switch, so no theme.js wiring is needed at all). assets/audio/pirate-skull.mp3 was rendered
// from a user-supplied source clip (dmtnt.mp3, since removed): the source's last
// ~3.5s were low-level background noise caught after the line ends (a flat -19..-25dB plateau,
// not voice decay), so the render trims at 5.2s with a quick 0.6s fade-out baked in.
// .play()'s rejection is still swallowed so a missing/404 file doesn't throw a console error,
// it just silently does nothing.
(function() {
  const skull = document.getElementById("pirate-skull");
  const audio = document.getElementById("pirate-skull-audio");
  if (!skull || !audio) return;
  const COOLDOWN_MS = 20000;
  let lastPlay = -Infinity;
  skull.addEventListener("click", () => {
    const now = Date.now();
    if (now - lastPlay < COOLDOWN_MS) return; // presses during the cooldown are simply ignored
    lastPlay = now;
    audio.currentTime = 0;
    audio.play().catch(() => {});
    skull.classList.remove("playing");
    void skull.offsetWidth; // force reflow so a fresh play restarts the chatter animation, same trick as noir's lightning-flash re-trigger
    skull.classList.add("playing");
  });
  audio.addEventListener("ended", () => skull.classList.remove("playing"));
})();

// ════════════════════════════════════════════════════════════════════
// SCROLL-TRIGGERED REVEAL ANIMATIONS
// ════════════════════════════════════════════════════════════════════
(function() {
  const io = new IntersectionObserver((entries) => {
    entries.forEach(el => {
      if (el.isIntersecting) { el.target.classList.add("revealed"); io.unobserve(el.target); }
    });
  }, { rootMargin: "0px 0px -50px 0px", threshold: 0.08 });

  // Observe section containers (not individual cards, which have cardFadeUp)
  [".carousel-section", "#req-section", ".resource-dock", ".stats-chips"].forEach(sel => {
    document.querySelectorAll(sel).forEach(el => {
      // Only apply reveal if element doesn't already have cardFadeUp
      if (!el.classList.contains("card-animate") && !el.classList.contains("watch-animate")) {
        el.classList.add("reveal-ready");
        io.observe(el);
      }
    });
  });
})();
