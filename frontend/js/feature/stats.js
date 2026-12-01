// ════════════════════════════════════════════════════════════════════
// TAUTULLI STATS CHIPS
// ════════════════════════════════════════════════════════════════════
// Wraps a chip's dynamic content in the uniform scroll viewport (.chip-scroll +
// .np-ticker-inner) every chip uses — short entries render at their own natural
// (smaller) width since this is only a max-width cap, long entries get the
// now-playing marquee's own scroll-on-overflow treatment instead of clipping.
function chipScroll(html, entryId) {
  const idAttr = entryId ? ` id="${entryId}"` : "";
  return `<span class="chip-scroll"><span class="np-ticker-inner"${idAttr}>${html}</span></span>`;
}

// Measures every chip's .chip-scroll viewport and applies scroll-on-overflow —
// reuses the now-playing ticker's exact technique (--np-scroll-dist/-duration,
// .np-scroll-loop, .np-ticker-fade). Safe to call repeatedly (anon toggle, re-render).
function wireChipScroll() {
  document.querySelectorAll("#stats-chips .chip-scroll").forEach(wrap => {
    const inner = wrap.querySelector(".np-ticker-inner");
    if (!inner) return;
    inner.classList.remove("np-scroll", "np-scroll-loop");
    wrap.classList.remove("np-ticker-fade");
    requestAnimationFrame(() => {
      const overflow = inner.scrollWidth - wrap.clientWidth;
      const scrolling = overflow > 4;
      wrap.classList.toggle("np-ticker-fade", scrolling);
      if (scrolling) {
        inner.style.setProperty("--np-scroll-dist", `-${overflow + 6}px`);
        inner.style.setProperty("--np-scroll-duration", npScrollDuration(overflow, true));
        inner.classList.add("np-scroll-loop");
      }
    });
  });
}

function applyAnonToInsights() {
  const nameEl = document.getElementById("chip-top-user-name");
  if (nameEl) {
    const real = nameEl.dataset.real || "—";
    // Use maskedUser for a stable funny name; pass real name for consistent hash
    nameEl.textContent = maskedUser(real);
  }
  wireChipScroll();
}

// Shared by both stats sources below — renders the built chip list and (first call only)
// wires the collapse/expand toggle. A no-op if nothing came back (leaves #insights-wrap at
// its default hidden state) — same behavior as the guest-401 case.
// Bumped on auth change: a fetch started before logout must not render its (real) stats
// into the now-guest page after the wipe below.
let _insightsGen = 0;

function finishInsightsRender(rows, gen) {
  if (gen !== _insightsGen) return;
  const chips = document.getElementById("stats-chips");
  const wrap  = document.getElementById("insights-wrap");
  if (!chips || !wrap || !rows.length) return;
  chips.innerHTML = rows.join("");
  wrap.style.display = "";

  const hdr = document.getElementById("insights-header");
  if (hdr && !hdr._wired) {
    hdr._wired = true;
    hdr.addEventListener("click", () => {
      if (typeof isGuestMode === "function" && isGuestMode()) return; // stays collapsed, inert for guests
      const open = wrap.classList.toggle("open");
      hdr.setAttribute("aria-expanded", open);
      applyAnonToInsights();
    });
  }
  applyAnonToInsights();
}

async function fetchTautulliStats() {
  const gen = _insightsGen;
  try {
    const r = await fetchT(`${TAUTULLI_URL}?cmd=get_home_stats&count=5&time_range=7`, {}, 8000);
    if (!r.ok) return;
    const data = await r.json();
    const stats = data?.response?.data ?? [];

    const rows = [];
    let playsTotal = 0;
    let topTitle   = "";

    // Fetch play count for the week + streak from 90-day history + total watch time this week
    try {
      const [r2, r3, r4] = await Promise.all([
        fetchT(`${TAUTULLI_URL}?cmd=get_plays_by_date&time_range=7`, {}, 6000),
        fetchT(`${TAUTULLI_URL}?cmd=get_plays_by_date&time_range=90`, {}, 6000),
        fetchT(`${TAUTULLI_URL}?cmd=get_plays_by_date&time_range=7&y_axis=duration`, {}, 6000),
      ]);
      if (r2.ok) {
        const d2 = await r2.json();
        const series = d2?.response?.data?.series ?? [];
        playsTotal = series.reduce((sum, s) => sum + (s.data?.reduce((a,b) => a+b, 0) ?? 0), 0);
        if (playsTotal > 0) rows.push(`<div class="stat-chip"><i class="ti ti-chart-bar"></i> ${chipScroll(`<strong>${playsTotal}</strong> plays this week`)}</div>`);
      }
      if (r4.ok) {
        const d4 = await r4.json();
        const series4 = d4?.response?.data?.series ?? [];
        const totalSeconds = series4.reduce((sum, s) => sum + (s.data?.reduce((a,b) => a+b, 0) ?? 0), 0);
        if (totalSeconds > 0) {
          const hrs = totalSeconds / 3600;
          const label = hrs >= 10 ? Math.round(hrs).toString() : hrs.toFixed(1);
          rows.push(`<div class="stat-chip"><i class="ti ti-clock"></i> ${chipScroll(`<strong>${label}</strong> hrs streamed this week`)}</div>`);
        }
      }
      if (r3.ok) {
        const d3 = await r3.json();
        const streakData  = d3?.response?.data ?? {};
        const streakDates = streakData.categories ?? [];
        const streakSeries = streakData.series ?? [];
        const countByDate90 = {};
        for (const s of streakSeries)
          (s.data ?? []).forEach((v, i) => { if (streakDates[i]) countByDate90[streakDates[i]] = (countByDate90[streakDates[i]] ?? 0) + v; });
        let streak = 0;
        const tod = new Date(); tod.setHours(0,0,0,0);
        for (let i = 0; i <= 90; i++) {
          const d = new Date(tod); d.setDate(d.getDate() - i);
          const k = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
          if ((countByDate90[k] ?? 0) > 0) streak++;
          else if (i > 0) break; // today may be zero yet — only break after first miss past today
        }
        if (streak >= 2) rows.push(`<div class="stat-chip"><i class="ti ti-flame"></i> ${chipScroll(`<strong>${streak}-day</strong> streak`)}</div>`);
      }
    } catch {}

    for (const s of stats) {
      if (s.stat_id === "top_movies" && s.rows?.[0]) {
        topTitle = s.rows[0].title || "";
        rows.push(`<div class="stat-chip"><i class="ti ti-movie"></i> ${chipScroll(`<strong>${escapeHtml(topTitle)}</strong> most played`)}</div>`);
      } else if (s.stat_id === "top_tv" && s.rows?.[0]) {
        if (!topTitle) topTitle = s.rows[0].title || "";
        rows.push(`<div class="stat-chip"><i class="ti ti-device-tv"></i> ${chipScroll(`<strong>${escapeHtml(s.rows[0].title || "—")}</strong> most watched`)}</div>`);
      } else if (s.stat_id === "top_users" && s.rows?.[0]) {
        const userName = s.rows[0].user || "—";
        const playsLabel = s.rows[0].total_plays ? ` · ${s.rows[0].total_plays} plays` : "";
        rows.push(`<div class="stat-chip" id="chip-top-user"><i class="ti ti-trophy"></i> ${chipScroll(`<strong id="chip-top-user-name" data-real="${escapeHtml(userName)}">${escapeHtml(maskedUser(userName))}</strong><span class="chip-dim">${playsLabel}</span> top streamer`, "chip-top-user-entry")}</div>`);
      } else if (s.stat_id === "top_platforms" && s.rows?.[0]) {
        rows.push(`<div class="stat-chip"><i class="ti ti-device-desktop"></i> ${chipScroll(`<strong>${escapeHtml(s.rows[0].platform || "—")}</strong> top client`)}</div>`);
      } else if (s.stat_id === "top_music" && s.rows?.[0]) {
        rows.push(`<div class="stat-chip"><i class="ti ti-music"></i> ${chipScroll(`<strong>${escapeHtml(s.rows[0].title || "—")}</strong> top artist`)}</div>`);
      } else if (s.stat_id === "top_libraries" && s.rows?.length) {
        // A library the admin excluded (Media server → Excluded libraries) shouldn't surface
        // as the "busiest library" chip: skip to the next-busiest one instead.
        const excluded = (MQ_CONFIG?.excludedPlexSections || []).map(String);
        const top = s.rows.find(r => !excluded.includes(String(r.section_id)));
        if (top) rows.push(`<div class="stat-chip"><i class="ti ti-folder"></i> ${chipScroll(`<strong>${escapeHtml(top.section_name || "—")}</strong> busiest library`)}</div>`);
      } else if (s.stat_id === "most_concurrent" && s.rows?.length) {
        const peak = s.rows.find(r => r.title === "Concurrent Streams");
        if (peak && peak.count >= 2) {
          rows.push(`<div class="stat-chip"><i class="ti ti-bolt"></i> ${chipScroll(`<strong>${peak.count}</strong> streams at once (peak)`)}</div>`);
        }
      }
    }

    finishInsightsRender(rows.concat(await appInsightRows()), gen);
  } catch {}
}

// Jellystat-sourced Activity Insights — used instead of Tautulli for a Jellyfin-
// authenticated session (Tautulli's data is Plex-only and the proxy 403s it for a Jellyfin
// session now, same reasoning as Music being excluded from the carousel/search: no
// relationship between a Jellyfin login and the Plex server's activity). Mirrors
// fetchTautulliStats()'s chip set as closely as Jellystat's own endpoints allow — no
// concurrent-streams-peak chip (no equivalent endpoint) and no top-artist chip (Music
// isn't offered for Jellyfin sessions at all).
async function fetchJellystatStats() {
  const gen = _insightsGen;
  try {
    const rows = [];
    const post = (cmd, body) => fetchT(`${JELLYSTAT_URL}?cmd=${cmd}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }, 8000).catch(() => null);

    const [viewsR, moviesR, tvR, usersR, clientsR, libsR] = await Promise.all([
      fetchT(`${JELLYSTAT_URL}?cmd=getViewsOverTime&days=90`, {}, 8000).catch(() => null),
      post("getMostViewedByType", { days: 30, type: "Movie" }),
      post("getMostViewedByType", { days: 30, type: "Series" }),
      post("getMostActiveUsers", { days: 30 }),
      post("getMostUsedClient", { days: 30 }),
      post("getMostViewedLibraries", { days: 30 }),
    ]);

    if (viewsR?.ok) {
      const stats = (await viewsR.json())?.stats ?? [];
      // Endpoint returns oldest→newest for the requested window — last 7 entries = last 7 days.
      const dayTotal = (day) => Object.entries(day).reduce((sum, [k, v]) => k === "Key" ? sum : sum + (v.count ?? 0), 0);
      const dayMinutes = (day) => Object.entries(day).reduce((sum, [k, v]) => k === "Key" ? sum : sum + (v.duration ?? 0), 0);
      const last7 = stats.slice(-7);
      const playsTotal = last7.reduce((sum, d) => sum + dayTotal(d), 0);
      const minutesTotal = last7.reduce((sum, d) => sum + dayMinutes(d), 0);
      if (playsTotal > 0) rows.push(`<div class="stat-chip"><i class="ti ti-chart-bar"></i> ${chipScroll(`<strong>${playsTotal}</strong> plays this week`)}</div>`);
      if (minutesTotal > 0) {
        const hrs = minutesTotal / 60;
        const label = hrs >= 10 ? Math.round(hrs).toString() : hrs.toFixed(1);
        rows.push(`<div class="stat-chip"><i class="ti ti-clock"></i> ${chipScroll(`<strong>${label}</strong> hrs streamed this week`)}</div>`);
      }
      // Streak — same "consecutive days with any plays" logic as Tautulli's chip, just
      // keyed on this endpoint's own date-string format instead of Tautulli's Y-M-D.
      const countByDate = {};
      for (const day of stats) countByDate[day.Key] = dayTotal(day);
      let streak = 0;
      const tod = new Date(); tod.setHours(0,0,0,0);
      for (let i = 0; i <= 90; i++) {
        const d = new Date(tod); d.setDate(d.getDate() - i);
        const k = d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "2-digit" });
        if ((countByDate[k] ?? 0) > 0) streak++;
        else if (i > 0) break;
      }
      if (streak >= 2) rows.push(`<div class="stat-chip"><i class="ti ti-flame"></i> ${chipScroll(`<strong>${streak}-day</strong> streak`)}</div>`);
    }
    if (moviesR?.ok) {
      const movies = await moviesR.json();
      if (movies?.[0]?.Name) rows.push(`<div class="stat-chip"><i class="ti ti-movie"></i> ${chipScroll(`<strong>${escapeHtml(movies[0].Name)}</strong> most played`)}</div>`);
    }
    if (tvR?.ok) {
      const tv = await tvR.json();
      if (tv?.[0]?.Name) rows.push(`<div class="stat-chip"><i class="ti ti-device-tv"></i> ${chipScroll(`<strong>${escapeHtml(tv[0].Name)}</strong> most watched`)}</div>`);
    }
    if (usersR?.ok) {
      const users = await usersR.json();
      if (users?.[0]?.Name) {
        const userName = users[0].Name;
        const playsLabel = users[0].Plays ? ` · ${users[0].Plays} plays` : "";
        rows.push(`<div class="stat-chip" id="chip-top-user"><i class="ti ti-trophy"></i> ${chipScroll(`<strong id="chip-top-user-name" data-real="${escapeHtml(userName)}">${escapeHtml(maskedUser(userName))}</strong><span class="chip-dim">${playsLabel}</span> top streamer`, "chip-top-user-entry")}</div>`);
      }
    }
    if (clientsR?.ok) {
      const clients = await clientsR.json();
      if (clients?.[0]?.Client) rows.push(`<div class="stat-chip"><i class="ti ti-device-desktop"></i> ${chipScroll(`<strong>${escapeHtml(clients[0].Client)}</strong> top client`)}</div>`);
    }
    if (libsR?.ok) {
      const libs = await libsR.json();
      if (libs?.[0]?.Name) rows.push(`<div class="stat-chip"><i class="ti ti-folder"></i> ${chipScroll(`<strong>${escapeHtml(libs[0].Name)}</strong> busiest library`)}</div>`);
    }

    finishInsightsRender(rows.concat(await appInsightRows()), gen);
  } catch {}
}

// Players that offer listening history (docs/ACTIVITY.md): one or two chips each, from
// /api/app-history (server/lib/appHistory.js).
const HISTORY_APPS = (Array.isArray(MQ_CONFIG?.activity) ? MQ_CONFIG.activity : []).some(s => s.history);
async function appInsightRows() {
  if (!HISTORY_APPS || (typeof isGuestMode === "function" && isGuestMode())) return [];
  try {
    const r = await fetchT("/api/app-history?days=7", {}, 8000);
    if (!r.ok) return [];
    const { apps = [] } = await r.json();
    const rows = [];
    for (const a of apps) {
      if (!a.plays) continue;
      const name = escapeHtml(a.label);
      const hrs = a.ms / 3600000;
      const time = hrs >= 1 ? ` · ${hrs >= 10 ? Math.round(hrs) : hrs.toFixed(1)} hrs` : "";
      rows.push(`<div class="stat-chip"><i class="ti ti-headphones"></i> ${chipScroll(`<strong>${a.plays}</strong> plays on ${name} this week<span class="chip-dim">${time}</span>`)}</div>`);
      if (a.top?.name) rows.push(`<div class="stat-chip"><i class="ti ti-music"></i> ${chipScroll(`<strong>${escapeHtml(a.top.name)}</strong> top ${a.topKind === "artist" ? "artist" : "pick"} on ${name}`)}</div>`);
    }
    return rows;
  } catch { return []; }
}

function refreshInsights() {
  const src = statsSource();
  if (src === "jellystat") fetchJellystatStats();
  else if (src === "tautulli") fetchTautulliStats();
  else if (HISTORY_APPS) { const gen = _insightsGen; appInsightRows().then(rows => finishInsightsRender(rows, gen)); }
}
refreshInsights();
// Update insights name whenever anon mode is toggled
document.getElementById("anon-btn")?.addEventListener("click", applyAnonToInsights);
// Insights is 401'd/403'd entirely for guests and (for Tautulli) Jellyfin sessions — the
// respective fetch functions' `if (!r.ok) return;`/`.catch(() => null)` guards just leave
// #insights-wrap untouched, which on its own would leave a previous session's real stats
// chips sitting in the DOM (just collapsed) after logout — same class of "stale privileged
// data lingers past sign-out" bug already fixed for the carousel and now-playing marquee.
// Blank it immediately and fail closed, then refreshInsights() (through the correct source
// for whichever provider is now active) repopulates it, or leaves it hidden if the new
// source legitimately has nothing to show (guest, or a Jellyfin session vs. Tautulli).
document.addEventListener("mq-auth-changed", () => {
  _insightsGen++;
  const wrap = document.getElementById("insights-wrap");
  if (wrap) {
    wrap.style.display = "none";
    wrap.classList.remove("open");
    const chips = document.getElementById("stats-chips");
    if (chips) chips.innerHTML = "";
  }
  document.getElementById("insights-header")?.setAttribute("aria-expanded", "false");
  refreshInsights();
});
