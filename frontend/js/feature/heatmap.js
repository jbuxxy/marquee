// ════════════════════════════════════════════════════════════════════
// HEATMAP — Activity visualization powered by Tautulli
// ════════════════════════════════════════════════════════════════════
(function() {
  let activeTab    = "calendar";
  let activeDays   = 30;
  let dataCache    = {};

  const DAYS_OF_WEEK = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
  const MONTHS       = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

  // ── Palette picker ───────────────────────────────────────────────
  const PALETTES = {
    cyber:  { l1:"rgba(41,171,226,0.20)",  l2:"rgba(41,171,226,0.42)",  l3:"rgba(41,171,226,0.66)",  l4:"rgba(203,134,255,0.68)", l5:"rgba(203,134,255,0.94)" },
    ember:  { l1:"rgba(229,160,13,0.22)",  l2:"rgba(229,160,13,0.50)",  l3:"rgba(255,112,30,0.68)",  l4:"rgba(239,68,68,0.76)",   l5:"rgba(239,68,68,0.96)"   },
    matrix: { l1:"rgba(34,197,94,0.18)",   l2:"rgba(34,197,94,0.38)",   l3:"rgba(34,197,94,0.62)",   l4:"rgba(131,192,42,0.78)",  l5:"rgba(131,192,42,0.96)"  },
    sakura: { l1:"rgba(255,182,193,0.25)", l2:"rgba(255,105,180,0.42)", l3:"rgba(236,72,153,0.62)",  l4:"rgba(219,39,119,0.78)",  l5:"rgba(190,24,93,0.95)"   },
    gold:   { l1:"rgba(246,190,78,0.22)",  l2:"rgba(246,190,78,0.46)",  l3:"rgba(229,160,13,0.68)",  l4:"rgba(180,110,0,0.80)",   l5:"rgba(180,110,0,0.96)"   },
    ocean:  { l1:"rgba(6,182,212,0.18)",   l2:"rgba(6,182,212,0.38)",   l3:"rgba(20,184,166,0.62)",  l4:"rgba(5,150,105,0.76)",   l5:"rgba(4,120,87,0.95)"    },
    mono:   { l1:"rgba(255,255,255,0.11)", l2:"rgba(255,255,255,0.26)", l3:"rgba(255,255,255,0.48)", l4:"rgba(255,255,255,0.72)", l5:"rgba(255,255,255,0.92)" },
  };

  const modal = document.getElementById("heatmap-modal");
  let activePalette = localStorage.getItem("hm-palette") || "cyber";

  function applyPalette(id) {
    const p = PALETTES[id] || PALETTES.cyber;
    for (let i = 1; i <= 5; i++) modal?.style.setProperty(`--hm-l${i}`, p[`l${i}`]);
    document.querySelectorAll(".hm-pal-swatch").forEach(s => s.classList.toggle("active", s.dataset.palette === id));
    activePalette = id;
    localStorage.setItem("hm-palette", id);
    // Re-draw geo layers with new palette if geo tab is active
    if (activeTab === "map" && hmMap && hmGeoIpCounts) drawHmGeoLayers();
  }

  // ── Floating tooltip (replaces CSS ::after clips) ─────────────────
  let _hmTip = null;
  function getHmTip() {
    if (_hmTip) return _hmTip;
    _hmTip = document.createElement("div");
    _hmTip.id = "hm-float-tip";
    _hmTip.setAttribute("aria-hidden", "true");
    document.body.appendChild(_hmTip);
    return _hmTip;
  }

  function _renderHmTip(text) {
    const tip = getHmTip();
    const parts = text.split("\n");
    tip.innerHTML = `<span class="hm-tip-main">${escapeHtml(parts[0])}</span>`
      + (parts[1] ? `<span class="hm-tip-titles">${escapeHtml(parts[1])}</span>` : "");
    tip.classList.add("visible");
    return tip;
  }

  function _placeHmTip(tip, rectOrPoint) {
    const tw  = tip.offsetWidth  || 150;
    const th  = tip.offsetHeight || 38;
    const gap = 4; const pad = 6;
    const cx  = rectOrPoint.left + (rectOrPoint.width ?? 0) / 2;
    const ty  = rectOrPoint.top;
    const by  = rectOrPoint.bottom ?? ty;
    let left  = cx - tw / 2;
    let top   = ty - th - gap;
    left = Math.max(pad, Math.min(left, window.innerWidth - tw - pad));
    if (top < pad) top = by + gap;
    tip.style.left = left + "px";
    tip.style.top  = top  + "px";
  }

  function showHmTip(cell) {
    const text = cell.dataset.tip;
    if (!text) return;
    _placeHmTip(_renderHmTip(text), cell.getBoundingClientRect());
  }

  // Used by geo map circle markers (Leaflet mouseover gives clientX/Y)
  function showHmTipXY(text, clientX, clientY) {
    _placeHmTip(_renderHmTip(text), { left: clientX, width: 0, top: clientY, bottom: clientY });
  }

  function hideHmTip() { _hmTip?.classList.remove("visible"); }

  function attachHmTipListeners(root) {
    root.querySelectorAll(".hm-cell, .hm-24-cell").forEach(cell => {
      cell.addEventListener("mouseenter", () => showHmTip(cell));
      cell.addEventListener("mouseleave", hideHmTip);
    });
  }

  document.querySelectorAll(".hm-pal-swatch").forEach(btn => {
    btn.addEventListener("click", () => applyPalette(btn.dataset.palette));
  });

  // Apply saved palette immediately
  applyPalette(activePalette);

  // ── Tab switching ────────────────────────────────────────────────
  document.querySelectorAll(".hm-tab").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".hm-tab").forEach(t => t.classList.remove("active"));
      btn.classList.add("active");
      // Tear down geo map if leaving that tab
      if (activeTab === "map" && btn.dataset.hmTab !== "map" && hmMap) {
        hmMap.remove(); hmMap = null;
      }
      activeTab = btn.dataset.hmTab;
      renderActive();
    });
  });

  // ── Preset switching ─────────────────────────────────────────────
  document.querySelectorAll(".hm-preset").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".hm-preset").forEach(p => p.classList.remove("active"));
      btn.classList.add("active");
      activeDays = parseInt(btn.dataset.days, 10);
      dataCache  = {}; // bust cache on range change
      renderActive();
    });
  });

  // Presets only shown for calendar and 24h tabs (not geo map)
  function syncPresetVisibility() {
    const presets = document.getElementById("hm-presets");
    if (presets) presets.style.display = (activeTab === "calendar" || activeTab === "24h") ? "flex" : "none";
  }

  function renderHeatmap() {
    syncPresetVisibility();
    renderActive();
  }

  // ── Modal open/close wiring ───────────────────────────────────────
  const heatmapBtn     = document.getElementById("heatmap-btn");
  const heatmapOverlay = document.getElementById("heatmap-overlay");
  const heatmapCloseBtn = document.getElementById("hm-close-btn");

  function openHeatmap() {
    heatmapOverlay.classList.add("open");
    document.body.style.overflow = "hidden";
    heatmapBtn.classList.add("active");
    renderHeatmap();
  }
  function closeHeatmap() {
    heatmapOverlay.classList.remove("open");
    document.body.style.overflow = "";
    heatmapBtn.classList.remove("active");
  }

  if (heatmapBtn && heatmapOverlay) {
    heatmapBtn.addEventListener("click", () => {
      if (typeof isGuestMode === "function" && isGuestMode()) return; // disabled for guests
      openHeatmap();
    });
    heatmapCloseBtn?.addEventListener("click", closeHeatmap);
    heatmapOverlay.addEventListener("click", e => { if (e.target === heatmapOverlay) closeHeatmap(); });
    document.addEventListener("keydown", e => { if (e.key === "Escape" && heatmapOverlay.classList.contains("open")) closeHeatmap(); });
  }

  // Each tab/preset click starts a new render generation. Renders check it after every
  // await, so a slower earlier fetch can't paint its (wrong-range or wrong-tab) result over
  // the newer one — e.g. a geo map being built into the calendar tab after switching away.
  let renderGen = 0;
  const stale = gen => gen !== renderGen || !heatmapOverlay?.classList.contains("open");

  async function renderActive() {
    renderGen++;
    syncPresetVisibility();
    if (activeTab === "calendar") await renderCalendar();
    else if (activeTab === "24h") await render24h();
    else if (activeTab === "map") await renderGeoMap();
  }

  // ── Fetch Tautulli data with simple in-memory cache ───────────────
  async function fetchTautulli(cmd, extra = "") {
    const key = `${cmd}:${activeDays}${extra}`;
    if (dataCache[key]) return dataCache[key];
    const url = `${TAUTULLI_URL}?cmd=${cmd}&time_range=${activeDays}${extra}`;
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) return null;
      const j = await r.json();
      const d = j?.response?.data ?? null;
      dataCache[key] = d;
      return d;
    } catch { return null; }
  }

  // ── Jellystat fetch layer (Jellyfin-side counterpart to Tautulli, for a Jellyfin-
  // authenticated session — see authProvider() in js/feature/auth.js) ──────────────────────────
  // Every function below normalizes Jellystat's own shape into whatever shape the
  // existing renderCalendar()/render24h()/renderGeoMap() below already expect from
  // Tautulli, so those render functions never need to know or care which source backs
  // them — only the fetch layer is provider-aware.
  function isJellyfinInsights() { return statsSource() === "jellystat"; }

  async function fetchJellystat(cmd, qs = "") {
    try {
      const r = await fetch(`${JELLYSTAT_URL}?cmd=${cmd}${qs}`, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) return null;
      return await r.json();
    } catch { return null; }
  }

  // Sums a Jellystat per-library {count,duration} day/hour/weekday row into one total count.
  function jellystatRowCount(row) {
    return Object.entries(row).reduce((sum, [k, v]) => k === "Key" ? sum : sum + (v?.count ?? 0), 0);
  }

  // ── Players with listening history (docs/ACTIVITY.md) ────────────────────
  // Their plays join every view as extra series (each view already sums all series).
  async function fetchAppHistory() {
    const key = `appHistory:${activeDays}`;
    if (dataCache[key]) return dataCache[key];
    try {
      const r = await fetch(`/api/app-history?days=${activeDays}`, { signal: AbortSignal.timeout(10000) });
      if (!r.ok) return [];
      const apps = (await r.json()).apps || [];
      dataCache[key] = apps;
      return apps;
    } catch { return []; }
  }
  const ymdLocal = (d) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
  async function withAppSeries(result, kind) {
    const apps = (await fetchAppHistory()).filter(a => a.plays);
    if (!apps.length) return result;
    if (kind === "date") {
      let categories = result?.categories;
      if (!categories?.length) {
        categories = [];
        const today = new Date(); today.setHours(0,0,0,0);
        for (let i = activeDays - 1; i >= 0; i--) { const d = new Date(today); d.setDate(d.getDate() - i); categories.push(ymdLocal(d)); }
      }
      return { categories, series: [...(result?.series ?? []), ...apps.map(a => ({ name: a.label, data: categories.map(c => a.byDate?.[c] ?? 0) }))] };
    }
    const field = kind === "hour" ? "byHour" : "byDow";
    const categories = result?.categories ?? (kind === "hour" ? Array.from({length:24},(_,h)=>h) : ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"]);
    return { categories, series: [...(result?.series ?? []), ...apps.map(a => ({ name: a.label, data: (a[field] ?? []).slice(0, categories.length) }))] };
  }

  // → {categories:[...YYYY-MM-DD], series:[{data:[...counts]}]}, matching Tautulli's
  // get_plays_by_date shape that renderCalendar() already builds countByDate from.
  async function fetchDateSeries() {
    const key = `dateSeries:${activeDays}`;
    if (dataCache[key]) return dataCache[key];
    let result = null;
    if (isJellyfinInsights()) {
      const raw = await fetchJellystat("getViewsOverTime", `&days=${activeDays}`);
      if (raw) {
        const categories = [], counts = [];
        for (const day of raw.stats ?? []) {
          const d = new Date(day.Key); // Jellystat's Key is "Jul 11, 2026"-style, JS-parseable
          if (isNaN(d)) continue;
          categories.push(`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`);
          counts.push(jellystatRowCount(day));
        }
        result = { categories, series: [{ data: counts }] };
      }
    } else {
      result = await fetchTautulli("get_plays_by_date");
    }
    result = await withAppSeries(result, "date");
    if (result) dataCache[key] = result;
    return result;
  }

  // → {categories:[0..23], series:[{data:[...counts]}]}, matching get_plays_by_hourofday.
  async function fetchHourOfDaySeries() {
    const key = `hourSeries:${activeDays}`;
    if (dataCache[key]) return dataCache[key];
    let result = null;
    if (isJellyfinInsights()) {
      const raw = await fetchJellystat("getViewsByHour", `&days=${activeDays}`);
      if (raw) {
        const byHour = {};
        for (const row of raw.stats ?? []) byHour[row.Key] = jellystatRowCount(row);
        result = { categories: Array.from({length:24},(_,h)=>h), series: [{ data: Array.from({length:24},(_,h)=>byHour[h] ?? 0) }] };
      }
    } else {
      result = await fetchTautulli("get_plays_by_hourofday");
    }
    result = await withAppSeries(result, "hour");
    if (result) dataCache[key] = result;
    return result;
  }

  // → {categories:[Sunday..Saturday], series:[{data:[...counts]}]}, matching
  // get_plays_by_dayofweek — render24h() indexes dowTotals[0..6] as Sun..Sat, so this must
  // return in that fixed order regardless of whatever order Jellystat's own rows came in.
  async function fetchDayOfWeekSeries() {
    const key = `dowSeries:${activeDays}`;
    if (dataCache[key]) return dataCache[key];
    let result = null;
    if (isJellyfinInsights()) {
      const raw = await fetchJellystat("getViewsByDays", `&days=${activeDays}`);
      if (raw) {
        const byDay = {};
        for (const row of raw.stats ?? []) byDay[row.Key] = jellystatRowCount(row);
        const order = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
        result = { categories: order, series: [{ data: order.map(d => byDay[d] ?? 0) }] };
      }
    } else {
      result = await fetchTautulli("get_plays_by_dayofweek");
    }
    result = await withAppSeries(result, "dow");
    if (result) dataCache[key] = result;
    return result;
  }

  // Tautulli's get_history rows carry no library/section field at all (unlike Plex's own
  // /search), so a per-row title/name filter would be a silent no-op. get_history DOES
  // accept a section_id query param to scope results TO one library though — used here in
  // reverse: pull each excluded library's own history once to collect its rating_keys, then
  // every other Tautulli-backed view below excludes rows whose rating_key is in that set.
  // Memoized per page load; exclusions change rarely.
  let excludedRatingKeysPromise = null;
  async function getExcludedRatingKeys() {
    if (excludedRatingKeysPromise) return excludedRatingKeysPromise;
    excludedRatingKeysPromise = (async () => {
      try {
        const sections = await getPlexSections(); // global, defined in js/ui/carousel/recently-added.js
        const excludedIds = (sections || []).filter(s => isPlexSectionExcluded(s.key)).map(s => s.key);
        if (!excludedIds.length) return new Set();
        const sets = await Promise.all(excludedIds.map(async id => {
          try {
            const r = await fetch(`${TAUTULLI_URL}?cmd=get_history&section_id=${id}&length=5000`, { signal: AbortSignal.timeout(8000) });
            if (!r.ok) return [];
            const rows = (await r.json())?.response?.data?.data ?? [];
            return rows.map(row => row.rating_key).filter(Boolean);
          } catch { return []; }
        }));
        return new Set(sets.flat());
      } catch { return new Set(); }
    })();
    return excludedRatingKeysPromise;
  }

  // Up-to-3 recently-played titles for one calendar day — backs the calendar cell tooltip
  // enrichment (Tautulli's get_history / Jellystat's date-filtered getPlaybackActivity).
  async function fetchDayTitles(dateStr) {
    if (isJellyfinInsights()) {
      try {
        const filters = encodeURIComponent(JSON.stringify([
          { field: "ActivityDateInserted", min: `${dateStr}T00:00:00`, max: `${dateStr}T23:59:59` },
        ]));
        const r = await fetch(`${JELLYSTAT_URL}?cmd=getPlaybackActivity&size=20&page=1&filters=${filters}`, { signal: AbortSignal.timeout(4000) });
        if (!r.ok) return [];
        const rows = (await r.json())?.results ?? [];
        return [...new Set(rows.map(row => row.SeriesName || row.NowPlayingItemName || "").filter(Boolean))].slice(0, 3);
      } catch { return []; }
    }
    try {
      const r = await fetch(`${TAUTULLI_URL}?cmd=get_history&start_date=${dateStr}&length=5`, { signal: AbortSignal.timeout(4000) });
      if (!r.ok) return [];
      const rows = (await r.json())?.response?.data?.data ?? [];
      const excludedKeys = await getExcludedRatingKeys();
      return [...new Set(rows.filter(row => !excludedKeys.has(row.rating_key)).map(row => row.grandparent_title || row.title || "").filter(Boolean))].slice(0, 3);
    } catch { return []; }
  }

  // Recent play-history IPs (up to ~1000) — backs the geo map tab. Tautulli's rows carry
  // ip_address; Jellystat's carry RemoteEndPoint — normalized to a flat array of IP strings
  // either way, since renderGeoMap() below only ever needs to count/geolocate the IPs.
  async function fetchRecentActivityIPs() {
    if (isJellyfinInsights()) {
      try {
        const r = await fetch(`${JELLYSTAT_URL}?cmd=getPlaybackActivity&size=1000&page=1`, { signal: AbortSignal.timeout(10000) });
        if (!r.ok) return null;
        const rows = (await r.json())?.results ?? [];
        return rows.map(row => row.RemoteEndPoint).filter(Boolean);
      } catch { return null; }
    }
    try {
      const r = await fetch(`${TAUTULLI_URL}?cmd=get_history&length=1000`, { signal: AbortSignal.timeout(10000) });
      if (!r.ok) return null;
      const rows = (await r.json())?.response?.data?.data ?? [];
      const excludedKeys = await getExcludedRatingKeys();
      return rows.filter(row => !excludedKeys.has(row.rating_key)).map(row => row.ip_address).filter(Boolean);
    } catch { return null; }
  }

  // Cache holds whichever provider's data was last fetched, keyed only by cmd:days — safe
  // only because a browser session has exactly one active provider at a time, but that
  // means switching providers (login/logout) must invalidate it, or a re-opened heatmap
  // would show the previous session's data under the new session's identity. Same class of
  // "stale data outlives the session that fetched it" issue already fixed for the carousel,
  // marquee, and Activity Insights.
  document.addEventListener("mq-auth-changed", () => { dataCache = {}; excludedRatingKeysPromise = null; });

  // ── Calendar heatmap (52-week GitHub-style grid) ──────────────────
  async function renderCalendar() {
    const gen = renderGen;
    const body = document.getElementById("hm-body");
    body.innerHTML = `<div class="hm-loading"><i class="ti ti-loader" style="animation:spin 0.9s linear infinite;display:inline-block"></i> Loading…</div>`;

    const data = await fetchDateSeries();
    if (stale(gen)) return;
    if (!data) { body.innerHTML = `<div class="hm-loading">${isJellyfinInsights() ? "Jellystat" : "Tautulli"} unavailable</div>`; return; }

    // data.categories = date strings, data.series[].data = play counts per date
    const dates  = data.categories ?? [];
    const series = data.series     ?? [];

    // Sum across all series for each date
    const countByDate = {};
    for (const s of series) {
      (s.data ?? []).forEach((val, i) => {
        const d = dates[i];
        if (d) countByDate[d] = (countByDate[d] ?? 0) + val;
      });
    }

    const maxCount = Math.max(1, ...Object.values(countByDate));

    // Build grid: one cell per day, starting from (activeDays) ago going forward
    const today    = new Date();
    today.setHours(0,0,0,0);
    const dayCount = activeDays;
    const days     = [];
    for (let i = dayCount - 1; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      days.push(d);
    }

    // Pad front with empty cells to align to Sunday
    const firstDow   = days[0].getDay(); // 0=Sun
    const paddedDays = Array(firstDow).fill(null).concat(days);

    // Month label positions
    const monthPositions = [];
    let lastMonth = -1;
    paddedDays.forEach((d, idx) => {
      if (!d) return;
      const col = Math.floor(idx / 7);
      if (d.getMonth() !== lastMonth) {
        monthPositions.push({ col, label: MONTHS[d.getMonth()] });
        lastMonth = d.getMonth();
      }
    });

    // Fixed cell size: always use the 90-day column count (≈14 cols) to derive size,
    // so every date range renders identically-sized squares. Short ranges leave space;
    // long ranges (1yr) scroll horizontally.
    const gapPx    = 2;
    const REF_COLS = 14; // ≈90 day column count — anchors the cell size
    const bodyW    = (document.getElementById("hm-body")?.clientWidth || 680) - 36;
    const cellPx   = Math.max(10, Math.floor((bodyW - gapPx * (REF_COLS - 1)) / REF_COLS));
    const colStep  = cellPx + gapPx;

    // Month label row
    let monthRow = `<div class="hm-month-row">`;
    let curCol = 0;
    for (const { col, label } of monthPositions) {
      const gap = col - curCol;
      monthRow += `<span style="display:inline-block;width:${gap * colStep}px"></span><span class="hm-month-label">${label}</span>`;
      curCol = col;
    }
    monthRow += `</div>`;

    // Day labels
    const dayLabels = ["S","M","T","W","T","F","S"];
    const dayLabelHtml = dayLabels.map(d => `<div class="hm-day-label" style="line-height:${cellPx}px">${d}</div>`).join("");

    // Peak day
    const peakKey = Object.entries(countByDate).reduce((best, [k, v]) => v > (countByDate[best] ?? 0) ? k : best, "");

    // Stats: total plays, avg/day, best streak
    const totalPlays = Object.values(countByDate).reduce((a, b) => a + b, 0);
    const avgPerDay  = totalPlays / activeDays;
    let bestStreak = 0, curStreak = 0;
    for (const d of days) {
      const k = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
      if ((countByDate[k] ?? 0) > 0) { curStreak++; bestStreak = Math.max(bestStreak, curStreak); }
      else curStreak = 0;
    }

    // Month totals
    const monthTotals = {};
    for (const d of days) {
      const k = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
      const mKey = `${MONTHS[d.getMonth()]} '${String(d.getFullYear()).slice(2)}`;
      monthTotals[mKey] = (monthTotals[mKey] ?? 0) + (countByDate[k] ?? 0);
    }
    const monthTotalsHtml = Object.entries(monthTotals)
      .map(([m, c]) => `<span class="hm-mt-chip"><span class="hm-mt-label">${m}</span><span class="hm-mt-count">${c}</span></span>`)
      .join("");

    // Calendar cells
    let cells = "";
    let colIdx = 0;
    for (let ci = 0; ci < paddedDays.length; ci++) {
      colIdx = Math.floor(ci / 7);
      const d = paddedDays[ci];
      if (!d) { cells += `<div class="hm-cell" style="--hm-col:${colIdx}"></div>`; continue; }
      const key   = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
      const count = countByDate[key] ?? 0;
      const level = count === 0 ? 0 : Math.min(5, Math.ceil((count / maxCount) * 5));
      const isPeak = key === peakKey && count > 0;
      const dateStr = d.toLocaleDateString(navigator.language, { month: "short", day: "numeric" });
      const tip   = isPeak
        ? `🏆 Best day: ${count} play${count !== 1 ? "s" : ""} on ${dateStr}`
        : `${count} play${count !== 1 ? "s" : ""} · ${dateStr}`;
      const peakCls = isPeak ? " hm-peak" : "";
      cells += `<div class="hm-cell${peakCls}"${level ? ` data-level="${level}"` : ""} data-tip="${tip}" data-date="${key}" style="--hm-col:${colIdx}"></div>`;
    }

    const statsBar = `<div class="hm-stats-bar">
      <span><i class="ti ti-chart-bar"></i> <strong>${totalPlays}</strong> plays</span>
      <span class="hm-stats-sep">·</span>
      <span><strong>${avgPerDay.toFixed(1)}</strong>/day avg</span>
      <span class="hm-stats-sep">·</span>
      <span><i class="ti ti-flame"></i> <strong>${bestStreak}</strong>-day streak</span>
    </div>`;

    body.innerHTML = `
      ${statsBar}
      <div class="hm-calendar-outer">
        <div class="hm-day-labels" style="grid-template-rows:repeat(7,${cellPx}px);gap:${gapPx}px">${dayLabelHtml}</div>
        <div class="hm-calendar-scroll">
          ${monthRow}
          <div class="hm-calendar" style="grid-auto-columns:${cellPx}px;grid-template-rows:repeat(7,${cellPx}px);gap:${gapPx}px">
            ${cells.replace(/style="(--hm-col:\d+)"/g, `style="$1;width:${cellPx}px;height:${cellPx}px"`)}
          </div>
          ${monthTotalsHtml ? `<div class="hm-month-totals">${monthTotalsHtml}</div>` : ""}
        </div>
      </div>`;

    attachHmTipListeners(body);

    // Tooltip enrichment: on first hover, fetch top titles for that day
    body.querySelectorAll(".hm-cell[data-date]").forEach(cell => {
      cell.addEventListener("mouseenter", async () => {
        if (cell.dataset.enriched || !cell.dataset.date) return;
        cell.dataset.enriched = "1";
        const titles = await fetchDayTitles(cell.dataset.date);
        if (titles.length) cell.dataset.tip += `\n${titles.join(", ")}`;
      });
    });
  }

  // ── 24h heatmap (hour × day-of-week grid) ─────────────────────────
  async function render24h() {
    const gen = renderGen;
    const body = document.getElementById("hm-body");
    body.innerHTML = `<div class="hm-loading"><i class="ti ti-loader" style="animation:spin 0.9s linear infinite;display:inline-block"></i> Loading…</div>`;

    const [hourData, dowData] = await Promise.all([
      fetchHourOfDaySeries(),
      fetchDayOfWeekSeries(),
    ]);
    if (stale(gen)) return;

    if (!hourData || !dowData) { body.innerHTML = `<div class="hm-loading">${isJellyfinInsights() ? "Jellystat" : "Tautulli"} unavailable</div>`; return; }

    // hourData: categories = [0..23], series[].data per hour
    // dowData:  categories = days, series[].data per day
    const hourTotals = Array(24).fill(0);
    for (const s of (hourData.series ?? [])) {
      (s.data ?? []).forEach((v, i) => { hourTotals[i] = (hourTotals[i] ?? 0) + v; });
    }
    const dowTotals = Array(7).fill(0);
    for (const s of (dowData.series ?? [])) {
      (s.data ?? []).forEach((v, i) => { dowTotals[i] = (dowTotals[i] ?? 0) + v; });
    }

    // Build 7×24 matrix: estimate cell(dow, hour) = dow_weight * hour_weight normalized
    const totalPlays  = hourTotals.reduce((a,b)=>a+b,0) || 1;
    const matrix      = [];
    for (let d = 0; d < 7; d++) {
      const row = [];
      for (let h = 0; h < 24; h++) {
        const estimated = (dowTotals[d] / totalPlays) * hourTotals[h];
        row.push(estimated);
      }
      matrix.push(row);
    }
    const maxVal = Math.max(1, ...matrix.flat());

    // Peak viewing window: 3 consecutive hours with highest combined plays
    const fmtHour = h => h === 0 ? "12am" : h < 12 ? `${h}am` : h === 12 ? "12pm" : `${h - 12}pm`;
    let peakHourStart = 0, peakHourMax = 0;
    for (let h = 0; h < 24; h++) {
      const sum = [0, 1, 2].reduce((s, o) => s + (hourTotals[(h + o) % 24] ?? 0), 0);
      if (sum > peakHourMax) { peakHourMax = sum; peakHourStart = h; }
    }
    const peakHourEnd = (peakHourStart + 2) % 24;
    const peakWindowLabel = `${fmtHour(peakHourStart)}–${fmtHour(peakHourEnd + 1 < 24 ? peakHourEnd + 1 : 0)}`;

    // Peak days: top 2 days of week by total plays
    const DOW_FULL = ["Sundays","Mondays","Tuesdays","Wednesdays","Thursdays","Fridays","Saturdays"];
    const dowRanked = dowTotals.map((v, i) => [i, v]).sort((a, b) => b[1] - a[1]);
    const topDays = dowRanked.slice(0, 2).filter(([, v]) => v > 0).map(([i]) => DOW_FULL[i]);
    const patternLabel = topDays.length && peakHourMax > 0
      ? `<div class="hm-pattern-label"><i class="ti ti-bulb"></i> You watch most between <strong>${peakWindowLabel}</strong>${topDays.length ? ` on <strong>${topDays.slice(0,2).join(" &amp; ")}</strong>` : ""}</div>`
      : "";

    // Hour labels header
    const hourLabels = Array.from({length:24}, (_,h) => {
      const label = h === 0 ? "12a" : h < 12 ? `${h}a` : h === 12 ? "12p" : `${h-12}p`;
      return `<div class="hm-24-hour-label">${label}</div>`;
    }).join("");

    // Grid rows
    let gridRows = "";
    for (let d = 0; d < 7; d++) {
      gridRows += `<div class="hm-24-row-label">${DAYS_OF_WEEK[d]}</div>`;
      for (let h = 0; h < 24; h++) {
        const val   = matrix[d][h];
        const level = val === 0 ? 0 : Math.min(5, Math.ceil((val / maxVal) * 5));
        const tip   = `${DAYS_OF_WEEK[d]} ${h}:00 — est. ${Math.round(val)} plays`;
        gridRows += `<div class="hm-24-cell"${level ? ` data-level="${level}"` : ""} data-tip="${tip}"></div>`;
      }
    }

    body.innerHTML = `
      ${patternLabel}
      <div class="hm-24-wrap">
        <div class="hm-24-header"><div></div>${hourLabels}</div>
        <div class="hm-24-grid">${gridRows}</div>
      </div>`;
    attachHmTipListeners(body);
  }

  // ── Geo Map — play history locations from Tautulli ────────────────
  let hmMap = null;
  let hmGeoIpCounts = null;
  let hmGeoLocs = null;
  let hmGeoLayers = [];   // track drawn layers so we can clear on palette change

  // Heat plugin is optional — circles are drawn instead if it fails to load.
  function ensureLeafletHeat() {
    return loadAssetOnce(...MAP_LIBS.heatJs).catch(() => {});
  }


  // isPrivateIP() / geoLookup() are defined globally in geo-utils.js (loaded before heatmap.js)

  function drawHmGeoLayers() {
    if (!hmMap || !hmGeoIpCounts || !hmGeoLocs) return;
    // Clear previous layers
    hmGeoLayers.forEach(l => { try { hmMap.removeLayer(l); } catch {} });
    hmGeoLayers = [];

    const _cs = modal ? getComputedStyle(modal) : null;
    const palL2 = _cs?.getPropertyValue("--hm-l2").trim() || "rgba(41,171,226,0.38)";
    const palL4 = _cs?.getPropertyValue("--hm-l4").trim() || "rgba(203,134,255,0.68)";
    const palL5 = _cs?.getPropertyValue("--hm-l5").trim() || "rgba(203,134,255,0.94)";

    const maxCount = Math.max(1, ...Object.values(hmGeoIpCounts));
    const heatPoints = [];
    for (const [ip, count] of Object.entries(hmGeoIpCounts)) {
      const loc = hmGeoLocs[ip];
      if (!loc || loc.status === "fail" || !loc.lat || !loc.lon) continue;
      heatPoints.push([loc.lat, loc.lon, count / maxCount]);
    }

    if (window.L?.heatLayer) {
      const hl = L.heatLayer(heatPoints, {
        radius: 28, blur: 18, maxZoom: 8,
        gradient: { 0.2: palL2, 0.6: palL4, 0.9: palL5, 1.0: "#fff" }
      }).addTo(hmMap);
      hmGeoLayers.push(hl);
    } else {
      for (const [lat, lon, intensity] of heatPoints) {
        const cm = L.circleMarker([lat, lon], {
          radius: 4 + intensity * 10, className: "hm-geo-pulse-dot",
          color: palL5, fillColor: palL4, fillOpacity: 0.4 + intensity * 0.5, weight: 1,
        }).addTo(hmMap);
        hmGeoLayers.push(cm);
      }
    }

    for (const [ip, count] of Object.entries(hmGeoIpCounts)) {
      const loc = hmGeoLocs[ip];
      if (!loc || loc.status === "fail" || !loc.lat || !loc.lon) continue;
      const intensity = count / maxCount;
      const city = loc.city ? `${loc.city}, ${loc.country || ""}` : (loc.country || ip);
      const tipText = `${count} play${count !== 1 ? "s" : ""} · ${city}`;
      const cm = L.circleMarker([loc.lat, loc.lon], {
        radius: 3 + intensity * 7, className: "hm-geo-pulse-dot",
        color: palL5, fillColor: palL4, fillOpacity: 0.5 + intensity * 0.4, weight: 1.5,
      })
        .on("mouseover", e => showHmTipXY(tipText, e.originalEvent.clientX, e.originalEvent.clientY))
        .on("mouseout", hideHmTip)
        .addTo(hmMap);
      hmGeoLayers.push(cm);
    }
  }

  async function renderGeoMap() {
    const gen = renderGen;
    const body = document.getElementById("hm-body");
    body.innerHTML = `<div class="hm-loading"><i class="ti ti-loader" style="animation:spin 0.9s linear infinite;display:inline-block"></i> Loading play history…</div>`;

    // Fetch history — a large recent-activity pull (time_range isn't supported by either
    // source's history endpoint, so this is always "recent N", not range-scoped).
    const ips = await fetchRecentActivityIPs();
    if (stale(gen)) return;
    if (ips === null) { body.innerHTML = `<div class="hm-loading">${isJellyfinInsights() ? "Jellystat" : "Tautulli"} unavailable</div>`; return; }

    if (!ips.length) { body.innerHTML = `<div class="hm-loading">No play history found</div>`; return; }

    // Count plays per IP (skip private)
    const ipCounts = {};
    for (const ip of ips) {
      if (ip && !isPrivateIP(ip)) {
        ipCounts[ip] = (ipCounts[ip] || 0) + 1;
      }
    }
    const uniqueIPs = Object.keys(ipCounts);
    if (!uniqueIPs.length) {
      body.innerHTML = `<div class="hm-loading">All recent plays are from your local network</div>`;
      return;
    }

    body.innerHTML = `<div class="hm-loading"><i class="ti ti-loader" style="animation:spin 0.9s linear infinite;display:inline-block"></i> Geolocating ${uniqueIPs.length} location${uniqueIPs.length !== 1 ? "s" : ""}…</div>`;

    const locs = await geoLookup(uniqueIPs);
    if (stale(gen)) return;

    // Load Leaflet + heat plugin
    await ensureMapLibs();
    if (stale(gen)) return;
    await ensureLeafletHeat();
    if (stale(gen)) return;

    body.innerHTML = `<div id="hm-geo-map-el" style="width:100%;height:360px;border-radius:10px;overflow:hidden;"></div>
      <p class="hm-geo-note">Last 1,000 plays · dot size = relative play count from that location</p>`;

    await new Promise(r2 => requestAnimationFrame(r2));
    if (stale(gen)) return;

    // Destroy previous map instance if exists
    if (hmMap) { hmMap.remove(); hmMap = null; }
    hmGeoIpCounts = null; hmGeoLocs = null; hmGeoLayers = [];

    const mapEl = document.getElementById("hm-geo-map-el");
    const isLight = isLightFamilyTheme();

    hmMap = L.map(mapEl, { zoomControl: true, scrollWheelZoom: false, minZoom: 1, maxZoom: 10 }).setView([20, 0], 2);
    createBasemapLayer(isLight).addTo(hmMap);

    // Build heat points and also collect bounds for auto-zoom
    const heatPoints = [];
    const bounds = [];
    const maxCount = Math.max(1, ...Object.values(ipCounts));

    for (const [ip, count] of Object.entries(ipCounts)) {
      const loc = locs[ip];
      if (!loc || loc.status === "fail" || !loc.lat || !loc.lon) continue;
      const intensity = count / maxCount;
      heatPoints.push([loc.lat, loc.lon, intensity]);
      bounds.push([loc.lat, loc.lon]);
    }

    if (!heatPoints.length) {
      body.innerHTML = `<div class="hm-loading">Geo lookup failed — check /api/geo</div>`;
      if (hmMap) { hmMap.remove(); hmMap = null; }
      return;
    }

    hmGeoIpCounts = ipCounts;
    hmGeoLocs = locs;
    drawHmGeoLayers();

    // Zoom to fit
    if (bounds.length > 0) {
      const lb = L.latLngBounds(bounds);
      if (lb.isValid()) hmMap.fitBounds(lb, { padding: [40, 40], maxZoom: 6, animate: false });
    }

    setTimeout(() => { if (hmMap) hmMap.invalidateSize(); }, 100);
  }

})();
