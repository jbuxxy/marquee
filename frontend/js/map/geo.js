// ════════════════════════════════════════════════════════════════════
// LIVE MAP — GEO MODE (Leaflet + ip-api.com via proxy)
// Cross-file state (mapOpen/leafletMap/tileLayer/activeInspectPopup/
// lastStreamCount/cachedHome/cachedGeoData) lives on window.MarqueeMap._shared, set up
// by js/feature/map.js (the orchestrator, loaded first) — mirrors the window.MarqueeWaveform._shared
// pattern js/ui/waveform.js already uses for its own lazy-loaded per-style modules.
// ════════════════════════════════════════════════════════════════════
(function() {
  const M = window.MarqueeMap;
  if (!M) return;
  const S = M._shared;

  let geoLayer   = null;   // arc-line layer only now (see geoDotLayer below) — rebuilt each render
  // Geo dot markers persist across renders (geoDotLayer/geoMarkerByKey below) instead of
  // being torn down and rebuilt on every periodic now-playing refresh — tearing down would
  // both (a) restart each dot's CSS pulse animation from 0%, snapping the glow ring back,
  // and (b) force the browser to discard+repaint every marker element even when nothing
  // about it changed, together reading as a visible flicker. Same fix as the network
  // canvas's chips/particles: only touch a marker's DOM when its visual signature actually
  // changes. GEO_PULSE_EPOCH still covers the cases where a marker's icon genuinely does
  // need to be replaced (e.g. group size changed).
  let geoDotLayer = null;            // persistent FeatureGroup holding all location dot markers
  let geoMarkerByKey = new Map();    // locKey -> { marker, group, iconSig } — group is mutated
                                       // in place on reuse so click-handler closures see live data
  let cachedHomeAt = 0;      // timestamp of the last home-location fetch, for periodic refresh
  let lastGeoLocSig = null;   // sorted lat/lon keys of active geo groups — used to detect a
                               // remote stream being added/dropped so the map can smoothly
                               // re-fit bounds, not just on the very first open
  let hasFitOnce = false;     // true once the current flyToBounds framing has finished — screen-
                               // space clustering is held off before that, so the initial (or any
                               // re-triggered) "zoom out → pan → zoom in" flight always frames every
                               // stream as its own marker first, instead of the far-zoomed-out
                               // starting view instantly grouping everything together


  // Warm the pulsing-signal SVG cache at module load, unconditionally — tiny static asset,
  // cheap regardless of whether the map is ever opened. svgMarkupSync() (used by the raw
  // divIcon HTML strings above) only returns markup once this has resolved at least once, so
  // re-render any markers that rendered a placeholder before the fetch settled.
  loadSvgTemplate('assets/img/maps/live.svg').then(() => {
    if (S.mapOpen && S.activeMode === "geo") renderGeo();
  });

  // Reentrancy guard — zoomend (added below) re-invokes renderGeo() to recluster, and a
  // rapid double zoom-button click can fire a second zoomend before the first async render
  // finishes; queue at most one follow-up rerun instead of letting overlapping calls race
  // on the shared marker cache.
  let geoRenderBusy = false, geoRenderPending = false;
  async function renderGeo() {
    if (geoRenderBusy) { geoRenderPending = true; return; }
    geoRenderBusy = true;
    try {
      await renderGeoInner();
    } finally {
      geoRenderBusy = false;
      if (geoRenderPending) { geoRenderPending = false; renderGeo(); }
    }
  }

  // Plays the wagon wheel's "spin back in" exit animation (reverse of its CSS entrance
  // animation) before actually removing the popup, instead of it just vanishing instantly.
  // Only wagon-wheel popups (2-5 streams) get this treatment; other popup types close as before.
  // Module-scope (not nested in renderGeoInner, despite being geo-render-adjacent) so
  // map.js's close() can call it via the window.MarqueeMap.closeActiveGeoPopup export below
  // even when the map hasn't re-rendered since the popup opened.
  function closeActivePopupAnimated() {
    if (!S.activeInspectPopup) return;
    const popup = S.activeInspectPopup.popup;
    const el = popup.getElement();
    const wheelEl = el && el.querySelector(".np-inspect-wagon-wheel");
    if (wheelEl) {
      if (wheelEl.classList.contains("closing")) return;
      wheelEl.classList.add("closing");
      setTimeout(() => {
        if (S.leafletMap.hasLayer(popup)) S.leafletMap.closePopup(popup);
      }, 300);
    } else {
      S.leafletMap.closePopup(popup);
    }
  }

  async function renderGeoInner() {
    // A fresh panel open always re-fits bounds below (S.lastStreamCount is reset to -1 by
    // map.js's open()) — hold off clustering for that fresh framing pass too, same as any
    // other re-fit, so the map never starts already-grouped before the user has even seen
    // where everything actually is.
    if (S.lastStreamCount === -1) hasFitOnce = false;

    M.setStatus("Loading map…");
    await ensureMapLibs();

    // Re-fetch periodically (not just once) — the resolving IP-geolocation for a mobile
    // connection can genuinely drift over time (e.g. viewing the dashboard from a phone
    // while driving), so "home" isn't necessarily a fixed point for the whole session.
    const HOME_REFRESH_MS = 60000;
    if (!S.cachedHome || (Date.now() - cachedHomeAt) > HOME_REFRESH_MS) {
      try {
        const homeRes = await fetch(HOME_URL, { signal: AbortSignal.timeout(4000) });
        if (homeRes.ok) {
          const prevHome = S.cachedHome;
          S.cachedHome = await homeRes.json();
          cachedHomeAt = Date.now();
          // If a wagon-wheel/inspect popup is currently open and anchored to the old
          // home position, move it along with the marker instead of leaving it behind.
          if (prevHome && S.activeInspectPopup && S.leafletMap) {
            const latLng = S.activeInspectPopup.popup.getLatLng();
            if (latLng && latLng.lat === prevHome.lat && latLng.lng === prevHome.lon) {
              S.activeInspectPopup.popup.setLatLng([S.cachedHome.lat, S.cachedHome.lon]);
            }
          }
        }
      } catch {}
    }

    const geo = M.getOrCreateGeoDiv();
    const isLight = isLightFamilyTheme();

    if (!S.leafletMap) {
      S.leafletMap = L.map(geo, {
        zoomControl: false, scrollWheelZoom: false,
        attributionControl: true, dragging: true,
        minZoom: 1, maxZoom: 12,
      }).setView([20, 0], 2);

      S.tileLayer = createBasemapLayer(isLight).addTo(S.leafletMap);
      L.control.zoom({ position: "bottomright" }).addTo(S.leafletMap);

      // Re-cluster on zoom — markers that visually overlap should merge into a group/
      // wagon-wheel node, and split back apart once zooming in gives them screen room,
      // independent of whether their real-world locations ever changed.
      S.leafletMap.on("zoomend", () => {
        if (S.mapOpen && S.activeMode === "geo") renderGeo();
      });
    } else {
      setBasemapTheme(S.tileLayer, isLight);
    }

    setTimeout(() => S.leafletMap.invalidateSize(), 40);
    if (geoLayer) { S.leafletMap.removeLayer(geoLayer); geoLayer = null; }
    if (!geoDotLayer) geoDotLayer = L.featureGroup().addTo(S.leafletMap);

    const streams = M.collectStreams();
    if (!streams.length) {
      M.setStatus("No active streams");
      return;
    }
    const publicIps = [...new Set(streams.map(s => s.ip).filter(ip => ip && !isPrivateIP(ip)))];
    // Only look up IPs we haven't already resolved (success or fail) — re-fetching every IP
    // on every ~10s poll was wasteful, and any single slow/failed lookup would transiently
    // drop that stream back to "local" for one cycle, causing its marker to vanish/merge and
    // reappear (a real source of the reported flicker, distinct from the marker-remount fix).
    const uncachedIps = publicIps.filter(ip => !(ip in S.cachedGeoData));
    const locs = uncachedIps.length ? await geoLookup(uncachedIps) : {};
    S.cachedGeoData = { ...S.cachedGeoData, ...locs };

    const lines = L.featureGroup(); // arc polylines only — cheap to rebuild each render, no
                                      // looping CSS animation to restart, so no flicker here
    let placed = 0;
    let localCount = 0;
    const streamPositions = []; // collect for arc lines

    const groupsByLocation = new Map();
    // Server/home always gets its own entry up front — even with zero local streams right
    // now — so it's a normal participant in the screen-space clustering pass below instead
    // of a special standalone marker that can never visually merge with a nearby remote
    // node. Any local streams found in the loop below land in this same pre-seeded entry.
    const homeKey = S.cachedHome ? `${S.cachedHome.lat.toFixed(4)},${S.cachedHome.lon.toFixed(4)}` : null;
    if (homeKey) {
      groupsByLocation.set(homeKey, {
        lat: S.cachedHome.lat,
        lon: S.cachedHome.lon,
        city: S.cachedHome.city ? `${S.cachedHome.city}${S.cachedHome.country ? ", " + S.cachedHome.country : ""}` : "Local",
        streams: [{
          user: S.cachedHome.city ? `${S.cachedHome.city}${S.cachedHome.country ? ", " + S.cachedHome.country : ""}` : "Local",
          title: `${MQ_CONFIG.siteName || "Marquee"} Server`,
          mediaType: "server",
          thumb: null,
          isServer: true,
          svcId: "server"
        }]
      });
    }
    for (const stream of streams) {
      let lat, lon, city;
      const isLocal = !stream.ip || isPrivateIP(stream.ip);
      if (isLocal) {
        if (!S.cachedHome) continue;
        lat = S.cachedHome.lat;
        lon = S.cachedHome.lon;
        city = "Local";
        localCount++;
      } else {
        const loc = S.cachedGeoData[stream.ip];
        if (!loc || loc.status === "fail" || !Number.isFinite(loc.lat) || !Number.isFinite(loc.lon)) {
          if (!S.cachedHome) continue;
          lat = S.cachedHome.lat;
          lon = S.cachedHome.lon;
          city = "Local";
          localCount++;
        } else {
          lat = loc.lat;
          lon = loc.lon;
          city = loc.city ? `${loc.city}${loc.country ? ", " + loc.country : ""}` : (loc.country || "");
          placed++;
        }
      }

      const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
      if (!groupsByLocation.has(key)) {
        groupsByLocation.set(key, {
          lat,
          lon,
          city,
          streams: []
        });
      }
      groupsByLocation.get(key).streams.push(stream);
    }

    // ── Screen-space clustering ───────────────────────────────────────────────────────
    // Two locations can be geographically far apart yet project to nearly the same pixel
    // at a zoomed-out view (or vice versa) — group/ungroup markers by their actual on-screen
    // distance at the current zoom, not by raw lat/lon, so overlapping nodes merge into one
    // wagon-wheel node as you zoom out and split back into separate nodes as you zoom in far
    // enough to give them room.
    const CLUSTER_PX = 40;
    function clusterByScreenDistance(entries) {
      const pts = entries.map(e => S.leafletMap.latLngToLayerPoint([e.lat, e.lon]));
      const n = entries.length;
      const parent = Array.from({ length: n }, (_, i) => i);
      function find(x) { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; }
      function union(a, b) { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; }
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          if (pts[i].distanceTo(pts[j]) < CLUSTER_PX) union(i, j);
        }
      }
      const byRoot = new Map();
      for (let i = 0; i < n; i++) {
        const r = find(i);
        if (!byRoot.has(r)) byRoot.set(r, []);
        byRoot.get(r).push(entries[i]);
      }
      return [...byRoot.values()];
    }

    const rawEntries = [...groupsByLocation.entries()].map(([key, g]) => ({ key, ...g }));
    const clusterKeyByRawKey = new Map(); // rawKey -> { lat, lon } of the cluster it landed in
    const mergedRawKeys = new Set();      // rawKeys folded into a multi-location cluster
    // Hold off merging entirely until the current flyToBounds framing has finished — the
    // starting/pre-fit view is often zoomed far out (whole-world on first open, or wherever
    // the camera was before a new remote location forced a re-fit), so evaluating overlap
    // against that transient view would group everything together before the user has even
    // seen the frame. Every raw location just renders as its own marker until then.
    const clusters = !hasFitOnce
      ? rawEntries.map(m => {
          clusterKeyByRawKey.set(m.key, { lat: m.lat, lon: m.lon });
          return { key: m.key, lat: m.lat, lon: m.lon, city: m.city, streams: m.streams, isHome: m.key === homeKey };
        })
      : clusterByScreenDistance(rawEntries).map(members => {
          if (members.length === 1) {
            const m = members[0];
            clusterKeyByRawKey.set(m.key, { lat: m.lat, lon: m.lon });
            return { key: m.key, lat: m.lat, lon: m.lon, city: m.city, streams: m.streams, isHome: m.key === homeKey };
          }
          const isHome = members.some(m => m.key === homeKey);
          // A cluster that includes the server always renders at the server's true, fixed
          // location rather than the members' averaged midpoint — the dashed arc lines from
          // every OTHER (unmerged) remote stream are anchored to S.cachedHome.lat/lon (see
          // the polyline loop below), so if the hub itself drifted to an averaged position
          // instead, every one of those lines would visibly miss it.
          const lat = isHome ? S.cachedHome.lat : members.reduce((sum, m) => sum + m.lat, 0) / members.length;
          const lon = isHome ? S.cachedHome.lon : members.reduce((sum, m) => sum + m.lon, 0) / members.length;
          const cities = [...new Set(members.map(m => m.city).filter(Boolean))];
          const city = cities.length === 1 ? cities[0] : (cities.length > 1 ? "Multiple locations" : "");
          const streams = members.flatMap(m => m.streams);
          const key = members.map(m => m.key).sort().join("+");
          members.forEach(m => { clusterKeyByRawKey.set(m.key, { lat, lon }); mergedRawKeys.add(m.key); });
          return { key, lat, lon, city, streams, isHome };
        });

    // Arc-line/particle endpoints follow wherever each stream's dot is actually drawn. A raw
    // location folded into a group/wagon-wheel node no longer has a marker of its own to point
    // at, so its arc is dropped entirely (not just redirected to the shared point) — the dashed
    // line + traveling dot hide the moment it's grouped and reappear once it splits back apart
    // on zoom-in.
    for (const [rawKey, rawGroup] of groupsByLocation.entries()) {
      if (rawKey === homeKey || mergedRawKeys.has(rawKey)) continue;
      const { lat, lon } = clusterKeyByRawKey.get(rawKey);
      rawGroup.streams.forEach(s => {
        streamPositions.push({ pos: [lat, lon], svcId: s.svcId, mediaType: s.mediaType, state: s.state });
      });
    }

    for (const group of clusters) {
      const locKey = group.key;
      // Platform-primary dot color for SINGLE-stream markers only (matches
      // streamAccentRGB()/streamColorRGB()): content type always wins — audiobook and
      // music dots are their own color regardless of platform; only non-audio/music
      // streams fall back to the platform's own identity color. Group markers (below)
      // always render neutral instead — same as the orbit map's group node shape.
      let dotModifier = "np-geo-dot-jellyfin";
      if (group.streams.some(s => s.mediaType === "audiobook")) {
        dotModifier = "np-geo-dot-abs";
      } else if (group.streams.some(s => s.mediaType === "music")) {
        dotModifier = "np-geo-dot-music";
      } else if (group.streams[0]?.svcId === "plex") {
        dotModifier = "np-geo-dot-plex";
      }

      const isCurrentlyExpanded = !!(S.activeInspectPopup &&
        S.activeInspectPopup.popup.isOpen() &&
        S.activeInspectPopup.popup.getLatLng().lat.toFixed(4) === group.lat.toFixed(4) &&
        S.activeInspectPopup.popup.getLatLng().lng.toFixed(4) === group.lon.toFixed(4));

      let dot;
      const count = group.streams.length;
      const isHome = group.isHome;

      if (isHome) {
        if (isCurrentlyExpanded) {
          // Expanded: swap the plain CSS dot for the same pulsing signal animation used as
          // the network map's hub, since the wagon wheel already carries the count/streams.
          dot = L.divIcon({
            className: "np-geo-server-wrap expanded-group np-geo-server-wrap-lottie",
            html: `<div class="np-geo-server-lottie">${svgMarkupSync('assets/img/maps/live.svg') || ''}</div>`,
            iconSize: [30, 22],
            iconAnchor: [15, 11],
            popupAnchor: [0, 0]
          });
        } else {
          const realCount = group.streams.filter(s => !s.isServer).length;
          if (realCount === 0) {
            // Server alone — nothing local, nothing screen-collided with it — so there's
            // nothing to count. Same plain pulsing signal icon used everywhere else, no badge.
            dot = L.divIcon({
              className: "np-geo-server-wrap-lottie",
              html: `<div class="np-geo-server-lottie">${svgMarkupSync('assets/img/maps/live.svg') || ''}</div>`,
              iconSize: [30, 22],
              iconAnchor: [15, 11],
              popupAnchor: [0, 0]
            });
          } else {
            dot = L.divIcon({
              className: "np-geo-server-wrap",
              html: `<div class="np-geo-server-dot"></div><span class="np-geo-server-badge">${realCount}</span>`,
              iconSize: [14, 14],
              iconAnchor: [7, 7],
              popupAnchor: [0, 0]
            });
          }
        }
      } else if (count > 1) {
        const dotCls = "np-geo-dot np-geo-dot-group" + (isCurrentlyExpanded ? " expanded-group" : "");
        dot = L.divIcon({
          className: dotCls,
          html: `<span class="np-geo-group-count">${count}</span>`,
          iconSize: [22, 22],
          iconAnchor: [11, 11],
          popupAnchor: [0, 0]
        });
      } else {
        const dotCls = `np-geo-dot ${dotModifier}`;
        dot = L.divIcon({
          className: dotCls,
          iconSize: [14, 14],
          iconAnchor: [7, 7],
          popupAnchor: [0, 0]
        });
      }
      const iconSig = isHome
        ? `home:${count}:${isCurrentlyExpanded}`
        : count > 1
          ? `group:${count}:${isCurrentlyExpanded}`
          : `single:${dotModifier}`;

      let entry = geoMarkerByKey.get(locKey);

      if (entry) {
        // Reuse the existing marker in place — mutate the SAME group object so the click
        // handler/popup-builder closures set up below (which read g.streams/g.city etc. live,
        // not at creation time) automatically see fresh data without the marker's DOM element
        // ever being touched, unless its visual signature actually changed.
        Object.assign(entry.group, group);
        if (entry.iconSig !== iconSig) {
          entry.marker.setIcon(dot);
          entry.iconSig = iconSig;
          if (isHome) M.applyPulseContinuity(entry.marker, ".np-geo-server-dot", 3);
          else if (count === 1) M.applyPulseContinuity(entry.marker, null, 2.2);
        }
      } else {
      const marker = L.marker([group.lat, group.lon], { icon: dot })
        .addTo(geoDotLayer);

      if (isHome) {
        M.applyPulseContinuity(marker, ".np-geo-server-dot", 3);
      } else if (count === 1) {
        M.applyPulseContinuity(marker, null, 2.2);
      }

      ;(function(g, m) {
        const platformIcons = {
          plex: "assets/img/logos/plex.svg",
          jellyfin: "assets/img/logos/jellyfin.svg",
          abs: "assets/img/logos/audiobookshelf.svg"
        };
        // Animated equalizer/TV/film/book icon (same system used by the marquee and the
        // orbit/matrix canvas modes — mediaIconHTML, shared via nowplaying.js) scaled up
        // from its native 20×26 to fill a given thumbnail-fallback box, replacing the
        // static emoji these cards used to show when there's no thumbnail image.
        function animatedThumbIcon(mediaType, svcId, boxW, boxH, isPaused) {
          // A CSS var reference (not a resolved rgb literal) so these popups' icons — built
          // once when the popup opens, not re-rendered on a timer — still repaint instantly
          // if the theme switches while the popup is open. See streamAccentCSSColor() in
          // nowplaying.js. Paused swaps in the same gray var(--text-lo) the marquee/map use
          // elsewhere, and np-animated-thumb-icon.is-paused (css/map.css) freezes its
          // eq-bar/film-strip/glow animation the same way #np-icon.is-paused does.
          const color = isPaused ? "var(--text-lo)" : streamAccentCSSColor(svcId, mediaType);
          const scale = (Math.min(boxW / 20, boxH / 26) * 0.85).toFixed(2);
          return `<span class="np-animated-thumb-icon${isPaused ? " is-paused" : ""}" style="display:inline-flex;align-items:center;justify-content:center;width:100%;height:100%;overflow:hidden;"><span style="display:inline-flex;transform:scale(${scale});transform-origin:center;">${mediaIconHTML(mediaType, color)}</span></span>`;
        }

        function buildStreamCardHtml(s, idx, groupCity, isLastInGroup, totalGroupStreams) {
          const du = maskedUser(s.user);
          const mType = s.mediaType ?? "";
          const pIcon = platformIcons[s.svcId] || "";
          const platformIconHtml = pIcon ? `<img class="np-inspect-platform-icon" src="${pIcon}" alt="${s.svcId}">` : "";

          if (s.isServer) {
            return `<div class="np-inspect-card" style="cursor:default; min-width:130px; padding:7px 10px;">
              <div class="np-inspect-thumb np-inspect-no-thumb np-geo-server-lottie" style="background: transparent; border: none; overflow: hidden; display: flex; align-items: center; justify-content: center; width: 36px; height: 50px;">
                ${svgMarkupSync('assets/img/maps/live.svg') || ''}
              </div>
              <div class="np-inspect-info" style="gap: 1px; padding-right: 0;">
                <div class="np-inspect-title" style="font-weight: 700; color: var(--text-hi); font-size: 0.68rem; letter-spacing: 0.05em;">${escapeHtml((MQ_CONFIG.siteName || "Marquee").toUpperCase())} SERVER</div>
                <div class="np-inspect-user" style="color: #a0c8e6; font-size: 0.55rem; display: flex; align-items: center; gap: 4px;">
                  <span style="width: 5px; height: 5px; border-radius: 50%; background: #4ade80; display: inline-block; box-shadow: 0 0 6px #4ade80;"></span> ONLINE
                </div>
              </div>
            </div>`;
          }

          const isSquare = mType === "music" || mType === "audiobook";
          const thumbClass = "np-inspect-thumb" + (isSquare ? " np-inspect-thumb-square" : "");
          const thumbBoxH = isSquare ? 44 : 62;
          const isPaused = s.state === "paused";
          const thumbHtml = s.thumb
            ? `<div class="np-inspect-thumb-wrap"><img class="${thumbClass}" src="${s.thumb}" alt=""><span class="np-media-badge">${animatedThumbIcon(mType, s.svcId, 14, 14, isPaused)}</span></div>`
            : `<div class="${thumbClass} np-inspect-no-thumb">${animatedThumbIcon(mType, s.svcId, 44, thumbBoxH, isPaused)}</div>`;

          return `<div class="np-inspect-card clickable-inspect-card" data-stream-idx="${idx}" style="cursor:pointer;">
            ${thumbHtml}
            <div class="np-inspect-info">
              <div class="np-inspect-title">${escapeHtml(s.title || "Unknown")}</div>
              <div class="np-inspect-user">${escapeHtml(du)}</div>
              ${groupCity && isLastInGroup ? `<div class="np-inspect-city"><i class="ti ti-map-pin"></i> ${escapeHtml(groupCity)}</div>` : ""}
            </div>
            ${platformIconHtml}
          </div>`;
        }

        function buildMultiContent() {
          let html = `<div class="np-inspect-container-multi">`;
          g.streams.forEach((s, idx) => {
            if (idx > 0) {
              html += `<div class="np-inspect-divider"></div>`;
            }
            html += buildStreamCardHtml(s, idx, g.city, idx === g.streams.length - 1, g.streams.length);
          });
          html += `</div>`;
          return html;
        }

        // splitTvTitle now lives in js/map/geo-math.js, loaded before this file.

        const WAGON_CENTER = 180, WAGON_RADIUS = 120;

        // Swap the home marker's icon immediately on expand/collapse (rather than waiting for
        // the next periodic re-render to pick up the same isHome+isCurrentlyExpanded logic in
        // the main render loop above) so it responds the instant the wagon wheel opens/closes.
        function buildHomeCollapsedIcon() {
          return L.divIcon({
            className: "np-geo-server-wrap",
            html: `<div class="np-geo-server-dot"></div><span class="np-geo-server-badge">${wagonRealStreams().length}</span>`,
            iconSize: [14, 14], iconAnchor: [7, 7], popupAnchor: [0, 0]
          });
        }
        function buildHomeExpandedIcon() {
          return L.divIcon({
            className: "np-geo-server-wrap expanded-group np-geo-server-wrap-lottie",
            html: `<div class="np-geo-server-lottie">${svgMarkupSync('assets/img/maps/live.svg') || ''}</div>`,
            iconSize: [30, 22], iconAnchor: [15, 11], popupAnchor: [0, 0]
          });
        }

        // Fixed-size card for the wagon wheel specifically — buildStreamCardHtml's cards grow
        // with title length (wraps to multiple lines), which made wagon-wheel entries visibly
        // different sizes. This one is always the same footprint; overflowing text scrolls
        // using the same marquee mechanism as the compact live marquee (.np-ticker-inner).
        function buildWagonCardHtml(s, idx) {
          const du = maskedUser(s.user);
          const mType = s.mediaType ?? "";
          const pIcon = platformIcons[s.svcId] || "";
          const platformIconHtml = pIcon ? `<img class="np-inspect-platform-icon" src="${pIcon}" alt="${s.svcId}">` : "";

          if (s.isServer) {
            return `<div class="np-wagon-card" style="cursor:default;">
              <div class="np-inspect-thumb np-inspect-no-thumb np-geo-server-lottie" style="width:34px;height:48px;background:transparent;border:none;display:flex;align-items:center;justify-content:center;flex-shrink:0;">
                ${svgMarkupSync('assets/img/maps/live.svg') || ''}
              </div>
              <div class="np-wagon-info">
                <div class="np-wagon-title-mask"><div class="np-ticker-inner np-wagon-title">${escapeHtml((MQ_CONFIG.siteName || "Marquee").toUpperCase())} SERVER</div></div>
                <div class="np-wagon-user" style="display:flex;align-items:center;gap:4px;">
                  <span style="width:5px;height:5px;border-radius:50%;background:#4ade80;display:inline-block;box-shadow:0 0 6px #4ade80;"></span> ONLINE
                </div>
              </div>
            </div>`;
          }

          const isSquare = mType === "music" || mType === "audiobook";
          const thumbClass = "np-wagon-thumb" + (isSquare ? " np-wagon-thumb-square" : "");
          const thumbBoxH = isSquare ? 38 : 52;
          const isPaused = s.state === "paused";
          const thumbHtml = s.thumb
            ? `<div class="np-wagon-thumb-wrap"><img class="${thumbClass}" src="${s.thumb}" alt=""><span class="np-wagon-media-badge">${animatedThumbIcon(mType, s.svcId, 12, 12, isPaused)}</span></div>`
            : `<div class="${thumbClass} np-inspect-no-thumb">${animatedThumbIcon(mType, s.svcId, 38, thumbBoxH, isPaused)}</div>`;

          const isTv = mType === "show" || mType === "tv" || mType === "episode";
          const split = isTv ? splitTvTitle(s.title) : null;
          const mainTitle = escapeHtml(split ? split.show : (s.title || "Unknown"));

          return `<div class="np-wagon-card clickable-inspect-card" data-stream-idx="${idx}" style="cursor:pointer;">
            ${thumbHtml}
            <div class="np-wagon-info">
              <div class="np-wagon-title-mask"><div class="np-ticker-inner np-wagon-title">${mainTitle}</div></div>
              ${split ? `<div class="np-wagon-title-mask"><div class="np-ticker-inner np-wagon-sub">${escapeHtml(split.sub)}</div></div>` : ""}
              <div class="np-wagon-title-mask"><div class="np-ticker-inner np-wagon-user">${escapeHtml(du)}</div></div>
            </div>
            ${platformIconHtml}
          </div>`;
        }

        // Measure each masked title/sub/user line after layout and apply the marquee-scroll
        // classes (same ones the compact live ticker uses) to whichever ones overflow.
        function applyWagonTitleScroll(root) {
          root.querySelectorAll(".np-wagon-title-mask").forEach(mask => {
            const inner = mask.querySelector(".np-ticker-inner");
            if (!inner) return;
            inner.classList.remove("np-scroll", "np-scroll-loop");
            inner.style.removeProperty("--np-scroll-dist");
            const overflow = inner.scrollWidth - mask.clientWidth;
            if (overflow > 4) {
              inner.style.setProperty("--np-scroll-dist", `-${overflow + 8}px`);
              inner.classList.add("np-scroll-loop");
            }
          });
        }

        // Slowly orbits each card (and its connecting line) around the fixed center anchor —
        // a real wagon wheel, not a rotating image: only position orbits, each card stays
        // upright/readable throughout. Returns a stop() function to cancel on popup close.
        function startWagonRotation(root, count) {
          const wrapperEls = [], lineEls = [], particleEls = [];
          // Per-spoke traveling-particle phase/speed, same shape as map.js's arcParticles
          // (t 0->1 along the spoke, wrapping) — kept here rather than in a module-level
          // Map since a wheel's spokes don't persist identity across popup open/close the
          // way arc particles persist across now-playing refreshes.
          const particleState = [];
          for (let idx = 0; idx < count; idx++) {
            wrapperEls[idx]  = root.querySelector(`.np-wagon-card-wrapper[data-stream-idx="${idx}"]`);
            lineEls[idx]     = root.querySelector(`.np-wagon-line[data-idx="${idx}"]`);
            particleEls[idx] = root.querySelector(`.np-wagon-particle[data-idx="${idx}"]`);
            particleState[idx] = { t: Math.random(), speed: 0.006 + Math.random() * 0.004 };
          }
          let angleOffset = 0, raf = null;
          function tick() {
            if (!root.isConnected) { raf = null; return; }
            angleOffset += 0.0022; // slow — one full revolution roughly every 47s at 60fps
            const realStreams = wagonRealStreams();
            for (let idx = 0; idx < count; idx++) {
              const angle = (2 * Math.PI / count) * idx - Math.PI / 2 + angleOffset;
              const cx = WAGON_CENTER + Math.cos(angle) * WAGON_RADIUS;
              const cy = WAGON_CENTER + Math.sin(angle) * WAGON_RADIUS;
              const lx1 = WAGON_CENTER + Math.cos(angle) * 16;
              const ly1 = WAGON_CENTER + Math.sin(angle) * 16;
              if (wrapperEls[idx]) { wrapperEls[idx].style.left = `${cx}px`; wrapperEls[idx].style.top = `${cy}px`; }
              if (lineEls[idx]) {
                lineEls[idx].setAttribute("x1", lx1);
                lineEls[idx].setAttribute("y1", ly1);
                lineEls[idx].setAttribute("x2", cx);
                lineEls[idx].setAttribute("y2", cy);
              }
              const particleEl = particleEls[idx];
              const s = realStreams[idx];
              const isPaused = s && s.state === "paused";
              if (particleEl) {
                const p = particleState[idx];
                if (!isPaused) p.t = (p.t + p.speed) % 1;
                particleEl.setAttribute("cx", lx1 + (cx - lx1) * p.t);
                particleEl.setAttribute("cy", ly1 + (cy - ly1) * p.t);
                if (s) {
                  const col = isPaused ? "var(--text-lo)" : streamAccentCSSColor(s.svcId, s.mediaType);
                  particleEl.setAttribute("fill", col);
                  particleEl.style.filter = `drop-shadow(0 0 3px ${col})`;
                }
              }
              // Card badge/thumb icon (built once into the popup's static HTML — g.streams
              // itself is kept live by mutation, per geoMarkerByKey's comment up top, but
              // nothing else re-renders this markup) — only touched on an actual pause<->
              // playing transition, not every frame, so this doesn't fight the marquee-style
              // title/user text scrolling elsewhere in the same card.
              const p2 = particleState[idx];
              if (s && p2 && p2.lastPaused !== isPaused) {
                p2.lastPaused = isPaused;
                const iconWrap = wrapperEls[idx] && wrapperEls[idx].querySelector(".np-animated-thumb-icon");
                if (iconWrap) {
                  iconWrap.classList.toggle("is-paused", isPaused);
                  const colored = iconWrap.querySelector(".np-eq, .np-play, .np-tv, .np-book-wrap");
                  if (colored) colored.style.color = isPaused ? "var(--text-lo)" : streamAccentCSSColor(s.svcId, s.mediaType);
                }
              }
            }
            raf = requestAnimationFrame(tick);
          }
          raf = requestAnimationFrame(tick);
          return () => { if (raf) cancelAnimationFrame(raf); };
        }

        // The synthetic "<SITE> SERVER" pseudo-stream (unshifted into the home group's
        // streams so the collapsed dot's badge count / other popup types include it) doesn't
        // belong in the wagon wheel — it's not a real stream a card should represent there.
        function wagonRealStreams() {
          return g.streams.filter(s => !s.isServer);
        }

        function buildWagonWheelContent() {
          const realStreams = wagonRealStreams();
          const count = realStreams.length;
          let linesHtml = "";
          let cardsHtml = "";

          realStreams.forEach((s, idx) => {
            const angle = (2 * Math.PI / count) * idx - Math.PI / 2;
            const cx = WAGON_CENTER + Math.cos(angle) * WAGON_RADIUS;
            const cy = WAGON_CENTER + Math.sin(angle) * WAGON_RADIUS;

            // Run the full distance to the card's own center — the card sits at a higher
            // z-index than the SVG, so it opaquely covers the overlapping segment. Simpler
            // and more robust than trying to hand-trim the endpoint short of the card,
            // which drifted out of sync with the card's actual rendered size and let a
            // sliver of dashed line show past its edge.
            const lx1 = WAGON_CENTER + Math.cos(angle) * 16;
            const ly1 = WAGON_CENTER + Math.sin(angle) * 16;

            linesHtml += `<line class="np-wagon-line" data-idx="${idx}" x1="${lx1}" y1="${ly1}" x2="${cx}" y2="${cy}" stroke="rgba(160, 200, 230, 0.55)" stroke-width="1.2" stroke-dasharray="3, 4" />`;
            // Traveling particle for this spoke — mirrors the home<->group arc particles
            // (startArcAnimation in map.js): same paused-gray/frozen treatment, live CSS
            // var color so it stays theme-reactive. Position/color/paused-state are all
            // recomputed every tick in startWagonRotation below (this initial cx/cy is
            // just the first frame, before that loop takes over).
            const particleColor = s.state === "paused" ? "var(--text-lo)" : streamAccentCSSColor(s.svcId, s.mediaType);
            linesHtml += `<circle class="np-wagon-particle" data-idx="${idx}" cx="${lx1}" cy="${ly1}" r="2.4" fill="${particleColor}" style="filter:drop-shadow(0 0 3px ${particleColor})" />`;

            const cardHtml = buildWagonCardHtml(s, idx)
              .replace("clickable-inspect-card", "")
              .replace('style="cursor:pointer;"', "")
              .replace('style="cursor:default;"', "");

            const dx = (cx - WAGON_CENTER).toFixed(1), dy = (cy - WAGON_CENTER).toFixed(1);
            cardsHtml += `
              <div class="np-wagon-card-wrapper clickable-inspect-card wagon-card-entering" data-stream-idx="${idx}" style="left:${cx}px; top:${cy}px; cursor:${s.isServer ? 'default' : 'pointer'}; position:absolute; transform:translate(-50%,-50%); --dx:${dx}px; --dy:${dy}px; animation-delay:${(idx * 0.04).toFixed(2)}s;">
                ${cardHtml}
              </div>
            `;
          });

          return `<div class="np-inspect-wagon-wheel" style="width:360px;height:360px;position:relative;">
            <svg class="np-wagon-svg" width="360" height="360" viewBox="0 0 360 360" style="position:absolute;inset:0;pointer-events:none;">
              ${linesHtml}
            </svg>
            ${cardsHtml}
            <div class="np-wagon-center-anchor" style="position:absolute;left:${WAGON_CENTER}px;top:${WAGON_CENTER}px;width:32px;height:32px;transform:translate(-50%,-50%);border-radius:50%;cursor:pointer;pointer-events:auto;z-index:20;"></div>
          </div>`;
        }

        let lastClosedTime = 0;
        let prePopupState = null;

        m.on("click", (ev) => {
          L.DomEvent.stopPropagation(ev);

          if (Date.now() - lastClosedTime < 450) {
            return;
          }

          if (S.activeInspectPopup && S.leafletMap.hasLayer(S.activeInspectPopup.popup)) {
            const latLng = S.activeInspectPopup.popup.getLatLng();
            if (latLng && latLng.lat === g.lat && latLng.lng === g.lon) {
              closeActivePopupAnimated();
              return;
            }
          }


          if (!prePopupState) {
            prePopupState = {
              center: S.leafletMap.getCenter(),
              zoom: S.leafletMap.getZoom()
            };
          }

          const count = g.streams.length;
          if (count === 1) {
            const s = g.streams[0];
            function buildSingleContent() {
              return buildStreamCardHtml(s, 0, g.city, true, 1);
            }

            const popup = L.popup({ className: "np-inspect-popup", offset: [0, -8], closeButton: true, maxWidth: 240 })
              .setLatLng(m.getLatLng())
              .setContent(buildSingleContent())
              .openOn(S.leafletMap);
            S.activeInspectPopup = { popup, buildContent: buildSingleContent };

            const iconEl = m.getElement();
            if (iconEl) iconEl.classList.add("expanded-group");

            popup.on("remove", () => {
              const el = m.getElement();
              if (el) el.classList.remove("expanded-group");
              S.activeInspectPopup = null;
              lastClosedTime = Date.now();
              if (prePopupState) {
                S.leafletMap.setView(prePopupState.center, prePopupState.zoom, { animate: true });
                prePopupState = null;
              }
            });

            setTimeout(() => {
              const el = popup.getElement();
              if (el) {
                const card = el.querySelector(".clickable-inspect-card");
                if (card) {
                  card.addEventListener("click", (e) => {
                    L.DomEvent.stopPropagation(e);
                    if (s.isServer) return;
                    openStreamDetail(s);
                    S.leafletMap.closePopup();
                  });
                }
              }
            }, 50);

          } else if (count >= 2 && count <= 5) {
            const popup = L.popup({ className: "np-wagon-popup", offset: [0, 180], closeButton: false, closeOnClick: true, autoClose: true, maxWidth: 360 })
              .setLatLng(m.getLatLng())
              .setContent(buildWagonWheelContent())
              .openOn(S.leafletMap);
            S.activeInspectPopup = { popup, buildContent: buildWagonWheelContent };

            const iconEl = m.getElement();
            if (iconEl) iconEl.classList.add("expanded-group");
            if (isHome) m.setIcon(buildHomeExpandedIcon());

            let stopWagonRotation = null;
            popup.on("remove", () => {
              const el = m.getElement();
              if (el) el.classList.remove("expanded-group");
              if (isHome) m.setIcon(buildHomeCollapsedIcon());
              S.activeInspectPopup = null;
              lastClosedTime = Date.now();
              if (stopWagonRotation) { stopWagonRotation(); stopWagonRotation = null; }
              if (prePopupState) {
                S.leafletMap.setView(prePopupState.center, prePopupState.zoom, { animate: true });
                prePopupState = null;
              }
            });

            setTimeout(() => {
              const el = popup.getElement();
              if (el) {
                applyWagonTitleScroll(el);
                stopWagonRotation = startWagonRotation(el, wagonRealStreams().length);
                const centerAnchor = el.querySelector(".np-wagon-center-anchor");
                if (centerAnchor) {
                  centerAnchor.addEventListener("click", (e) => {
                    L.DomEvent.stopPropagation(e);
                    closeActivePopupAnimated();
                  });
                }
                el.querySelectorAll(".clickable-inspect-card").forEach(card => {
                  card.addEventListener("click", (e) => {
                    L.DomEvent.stopPropagation(e);
                    const sIdx = parseInt(card.dataset.streamIdx, 10);
                    const streamObj = wagonRealStreams()[sIdx];
                    if (streamObj) {
                      if (streamObj.isServer) return;
                      openStreamDetail(streamObj);
                    }
                  });
                });
                // Drop the fly-in class once its animation has finished so the cards revert
                // to plain (unanimated) styling — otherwise the still-attached animation would
                // keep overriding `transform`, blocking the normal :hover scale transition.
                setTimeout(() => {
                  el.querySelectorAll(".wagon-card-entering").forEach(c => c.classList.remove("wagon-card-entering"));
                }, 700);
              }
            }, 50);

          } else {
            const popup = L.popup({ className: "np-inspect-popup", offset: [0, -8], closeButton: true, maxWidth: 240 })
              .setLatLng(m.getLatLng())
              .setContent(buildMultiContent())
              .openOn(S.leafletMap);
            S.activeInspectPopup = { popup, buildContent: buildMultiContent };

            const iconEl = m.getElement();
            if (iconEl) iconEl.classList.add("expanded-group");

            popup.on("remove", () => {
              const el = m.getElement();
              if (el) el.classList.remove("expanded-group");
              S.activeInspectPopup = null;
              lastClosedTime = Date.now();
              if (prePopupState) {
                S.leafletMap.setView(prePopupState.center, prePopupState.zoom, { animate: true });
                prePopupState = null;
              }
            });

            setTimeout(() => {
              const el = popup.getElement();
              if (el) {
                el.querySelectorAll(".clickable-inspect-card").forEach(card => {
                  card.addEventListener("click", (e) => {
                    L.DomEvent.stopPropagation(e);
                    const sIdx = parseInt(card.dataset.streamIdx, 10);
                    const streamObj = g.streams[sIdx];
                    if (streamObj) {
                      if (streamObj.isServer) return;
                      openStreamDetail(streamObj);
                    }
                  });
                });
              }
            }, 50);
          }
        });
      })(group, marker);

        entry = { marker, group, iconSig };
        geoMarkerByKey.set(locKey, entry);
      }
    }

    // Drop markers for clusters that no longer exist (a raw location dropped out, or a
    // zoom-driven re-cluster merged/split it into a differently-keyed group)
    const validClusterKeys = new Set(clusters.map(c => c.key));
    for (const [key, entry] of geoMarkerByKey) {
      if (!validClusterKeys.has(key)) {
        geoDotLayer.removeLayer(entry.marker);
        geoMarkerByKey.delete(key);
      }
    }

    // Arc lines from server to each viewer, + particle animation along them. The server's
    // own marker is no longer handled here — it's just another entry in groupsByLocation
    // now (pre-seeded above), so it flows through the normal cluster-marker loop and can
    // screen-collide/merge with nearby remote nodes like everything else.
    try {
      if (S.cachedHome) {
        const home = S.cachedHome;
        for (const { pos } of streamPositions) {
          L.polyline([[home.lat, home.lon], pos], {
            color: "#a0c8e6", weight: 1, opacity: 0.28,
            dashArray: "5 8", lineCap: "round",
          }).addTo(lines);
        }

        if (streamPositions.length) {
          M.startArcAnimation(home.lat, home.lon, streamPositions);
        } else {
          M.stopArcAnimation();
        }
      }
    } catch {}

    lines.addTo(S.leafletMap);
    geoLayer = lines;

    // Fly to activity bounds — Google Earth style (zoom out → pan → zoom in). Re-fit not just
    // on first open but any time the set of active locations changes (a remote stream is
    // added or drops), so the view smoothly zooms/pans to keep everything in frame. Guarded
    // by a location-signature diff so it doesn't re-fly on every ~10s refresh when nothing
    // about the active locations actually changed (e.g. just a username or progress update).
    const locSig = [...groupsByLocation.keys()].sort().join("|");
    try {
      const bounds = geoDotLayer.getBounds();
      if (bounds.isValid() && (S.lastStreamCount === -1 || locSig !== lastGeoLocSig)) {
        // Hold off clustering for the duration of this flight — it should always land on
        // every stream framed as its own marker, not whatever grouping the pre-flight
        // (often far-zoomed-out) view would have produced.
        hasFitOnce = false;
        setTimeout(() => {
          // A fixed pixel padding eats a much bigger share of a narrow mobile map,
          // forcing it to zoom out far more than the same padding does on desktop —
          // scale it down (and allow a deeper max zoom) on small containers.
          const isNarrow = geo.clientWidth < 500;
          const pad = isNarrow ? 22 : 60;
          // Desktop's fit-cap was lower than mobile's (10 vs 12), which held the auto-fit
          // back from zooming in as far as the padding would otherwise allow — leaving it
          // looking too far out even for a tight, small-area cluster. Match mobile's cap.
          S.leafletMap.flyToBounds(bounds, { padding: [pad, pad], maxZoom: 12, duration: 1.8 });
          S.leafletMap.once("moveend", () => {
            hasFitOnce = true;
            if (S.mapOpen && S.activeMode === "geo") renderGeo();
          });
        }, 200);
      }
    } catch {}
    lastGeoLocSig = locSig;

    S.lastStreamCount = streams.length;

    const total = placed + localCount;
    if (total === 0) {
      M.setStatus("No active streams");
    } else if (placed === 0) {
      M.setStatus(`${localCount} active stream${localCount !== 1 ? "s" : ""} (all local)`);
    } else {
      M.setStatus(`${total} active stream${total !== 1 ? "s" : ""}${localCount ? ` (${localCount} local)` : ""}`);
    }
  }

  window.MarqueeMap.renderGeo = renderGeo;
  window.MarqueeMap.closeActiveGeoPopup = closeActivePopupAnimated;
})();
