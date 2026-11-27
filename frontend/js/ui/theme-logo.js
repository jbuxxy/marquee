// ════════════════════════════════════════════════════════════════════
// THEME PICKER — logo/icon recolor
// ════════════════════════════════════════════════════════════════════

// data-theme="pixel" is the only theme whose poster art is deliberately shown at a much
// lower resolution (see plexThumb()/jellyfinCover()/absCover() in js/ui/carousel/recently-added.js and the
// TMDB width-tier swaps in js/feature/recommendations.js, js/feature/requests.js, js/feature/nowplaying.js) — a
// small image blown back up with `image-rendering: pixelated` in CSS is what actually
// produces a chunky 8-bit look, not a CSS filter alone.
function isPixelTheme() {
  return document.documentElement.getAttribute("data-theme") === "pixel";
}

// Llibro's (Audible's) cover art (js/feature/recommendations.js's Audiobooks
// rec pills) has no resizable endpoint behind it like TMDB/Plex/Jellyfin/ABS do — it's
// just whatever full-resolution URL those services hand back, so the "fetch tiny, blow it
// back up" trick every other isPixelTheme() call site uses doesn't apply. Instead this
// downsamples client-side onto a small canvas once the full-res <img> has loaded, then lets
// the same [data-theme="pixel"] .carousel-cover CSS rule (image-rendering:pixelated) blow
// the canvas back up chunky. drawImage() doesn't require CORS headers from the source host
// (only reading pixel data back out with getImageData/toDataURL would) so this works even
// for hosts that don't send Access-Control-Allow-Origin.
function pixelateExternalCovers(root) {
  if (!isPixelTheme()) return;
  root.querySelectorAll("img.carousel-cover-external").forEach(img => {
    const swap = () => {
      if (!img.isConnected || !img.naturalWidth) return; // failed to load — leave img-failed handling alone
      const canvas = document.createElement("canvas");
      canvas.width = 16;
      canvas.height = Math.max(1, Math.round(16 * img.naturalHeight / img.naturalWidth));
      canvas.className = img.className;
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      img.replaceWith(canvas);
    };
    if (img.complete) swap();
    else img.addEventListener("load", swap, { once: true });
  });
}

// The 3 watch-card platform logos (index.html:430/440/450) are remote CDN SVGs — vector,
// so there's no "resolution" for image-rendering:pixelated to chunk up the way it does
// for posters. Pre-baked tiny local PNGs instead (rendered via a real browser, not
// ImageMagick's SVG delegate, which silently drops these logos' gradients — see
// assets/img/logos/*.png), same "small source + pixelated" trick as the site logo above, just
// swapped per-card instead of a single element.
const SERVICE_LOGO_SRC = {
  plex: "assets/img/logos/plex.svg",
  jellyfin: "assets/img/logos/jellyfin.svg",
  abs: "assets/img/logos/audiobookshelf.svg",
};
const SERVICE_LOGO_PIXEL_SRC = {
  plex: "assets/img/logos/plex-pixel.png",
  jellyfin: "assets/img/logos/jellyfin-pixel.png",
  abs: "assets/img/logos/audiobookshelf-pixel.png",
};

// Site logo for the current theme: the uploaded (or default Marquee) light/dark variant
// from /branding. The pixel theme gets a tiny downscaled copy that CSS
// (image-rendering:pixelated) blows back up, the same trick as every poster.
const _pixelLogoCache = {};
function applySiteLogo(logo, theme) {
  const src = isLightFamilyTheme(theme) ? "/branding/logo-light" : "/branding/logo-dark";
  if (theme !== "pixel") { logo.src = src; return; }
  if (_pixelLogoCache[src]) { logo.src = _pixelLogoCache[src]; return; }
  const img = new Image();
  img.onload = () => {
    const cv = document.createElement("canvas");
    cv.width = 64;
    cv.height = Math.max(1, Math.round(64 * img.naturalHeight / img.naturalWidth));
    cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
    _pixelLogoCache[src] = cv.toDataURL("image/png");
    if (document.documentElement.getAttribute("data-theme") === "pixel") logo.src = _pixelLogoCache[src];
  };
  img.src = src;
}

function updateThemeIcon(theme) {
  const icon = document.getElementById("theme-icon");
  const btn = document.getElementById("theme-btn");
  if (icon) icon.className = "ti ti-palette";
  // themeChoice (not the resolved `theme` param) is what says whether Random is actually
  // active — while rolling, `theme` here is whichever concrete theme got rolled this load,
  // but the icon should show the rainbow (.theme-icon-random, css/effects-modals.css) for Random
  // itself rather than that roll's own color, matching the picker panel showing "Random"
  // selected rather than whatever it landed on (see syncThemePanel below).
  const isRandom = themeChoice === "random";
  if (btn) btn.classList.toggle("theme-icon-random", isRandom);
  if (icon) icon.style.color = isRandom ? "" : (THEME_ICON_COLOR[theme] || THEME_ICON_COLOR.dark);
  const logo = document.getElementById("logo-img");
  if (logo) applySiteLogo(logo, theme);

  // Swapped by class (.watch-card.plex/.jellyfin/.abs), not id — if the CDN SVG ever
  // fails to load, its onerror handler (index.html) replaces the whole <img> with an
  // <i class="ti ti-...")"> icon-font glyph, so `img` can legitimately be null here; the
  // fallback glyph just doesn't get pixelated, which is fine.
  for (const svc of ["plex", "jellyfin", "abs"]) {
    const img = document.querySelector(`.watch-card.${svc} .service-logo`);
    if (img) img.src = theme === "pixel" ? SERVICE_LOGO_PIXEL_SRC[svc] : SERVICE_LOGO_SRC[svc];
  }
  const metaColor = document.querySelector('meta[name="theme-color"]');
  if (metaColor) metaColor.setAttribute("content", THEME_META_COLOR[theme] || THEME_META_COLOR.dark);
}

