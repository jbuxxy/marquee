// Shared animated-SVG loader, replacing the dotlottie-wc dependency. Same fetch+cache+cloneNode
// pattern already used by loadNoirPasserbySvgTemplate/loadPirateParrotSvgTemplate in theme.js,
// generalized so every seasonal/theme/map effect can share one cache instead of each keeping its
// own promise variable.
const _svgTplCache = new Map(); // src -> { promise, resolved }

function loadSvgTemplate(src) {
  let entry = _svgTplCache.get(src);
  if (!entry) {
    entry = { resolved: null };
    entry.promise = fetch(src).then(r => r.text()).then(text => {
      const el = new DOMParser().parseFromString(text, "image/svg+xml").documentElement;
      entry.resolved = el;
      return el;
    }).catch(() => null);
    _svgTplCache.set(src, entry);
  }
  return entry.promise;
}

// Sync read for the Leaflet divIcon HTML-string cases, which need markup at icon-creation time
// rather than a live element — returns cached markup once loadSvgTemplate(src) has resolved at
// least once, else null.
function svgMarkupSync(src) {
  return _svgTplCache.get(src)?.resolved?.outerHTML ?? null;
}

// Direct replacement for the old _mkWC(src, w, h): sizes the container, mounts a clone of the
// cached SVG once the (usually already-resolved) fetch settles, and freezes the animation under
// reduced motion. Fire-and-forget — callers don't need to await anything.
function mountSvg(container, src, w, h) {
  if (w != null) container.style.width = w + "px";
  if (h != null) container.style.height = h + "px";
  loadSvgTemplate(src).then(tpl => {
    if (!tpl || !container.isConnected || container.querySelector("svg")) return;
    const svg = tpl.cloneNode(true);
    svg.style.cssText = "width:100%;height:100%;display:block;";
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      svg.pauseAnimations?.();
    }
    container.appendChild(svg);
    // Without this, a freshly-inserted SMIL animation (fetch+cloneNode, rather than parsed
    // inline in the original HTML) sits frozen on its first frame for up to one full cycle
    // before Chromium actually starts ticking it — on a long `dur` (e.g. the memorial-day
    // eagle's 6s wing flap) that reads as "it doesn't animate at all" for anything that only
    // stays on screen briefly. Forcing a synchronous layout read immediately after insertion
    // kicks the timeline into gear on the very first frame instead.
    void svg.getBoundingClientRect();
  });
}
