// ════════════════════════════════════════════════════════════════════
// LIVE CLOCK — uses browser's local timezone
// ════════════════════════════════════════════════════════════════════
(function() {
  const clockEl = document.getElementById("live-clock");
  const dateEl  = document.getElementById("live-date");
  function tick() {
    const now = new Date();
    if (clockEl) clockEl.textContent = now.toLocaleTimeString(navigator.language, { hour: "numeric", minute: "2-digit", second: "2-digit" });
    if (dateEl)  dateEl.textContent  = now.toLocaleDateString(navigator.language, { weekday: "long", month: "short", day: "numeric" });
  }
  tick(); setInterval(tick, 1000);
})();

// ════════════════════════════════════════════════════════════════════
// GREETING
// ════════════════════════════════════════════════════════════════════
(function() {
  const h    = new Date().getHours();
  const pick = arr => arr[Math.floor(Math.random() * arr.length)];
  const GREETINGS = {
    predawn:   ["Still awake?", "Burning the midnight oil", "The world is asleep", "Just you and the dark", "Night owl mode", "Can't sleep?", "Up before the sun", "You're dedicated"],
    morning:   ["Good morning", "Rise and shine", "Morning", "Good morning", "Early bird", "Morning vibes", "A fresh start", "Here we go", "Morning, sleepy", "Let's get into it"],
    midday:    ["Good midday", "High noon", "Lunch break?", "Midday check-in", "Almost afternoon", "Making it to the middle"],
    afternoon: ["Good afternoon", "Afternoon", "Hope the day's going well", "Golden hours incoming", "Afternoon vibes", "Halfway through", "Making progress"],
    evening:   ["Good evening", "Evening", "Wind-down time", "Evening vibes", "The day's winding down", "Settling in for the night?", "Almost time to relax"],
    night:     ["Up late?", "Late-night streaming", "Night mode", "Dark hours", "Still going?", "Night owl", "Burning the midnight oil", "Late night vibes", "Dark mode: enabled"],
  };
  const range =
    h <  6 ? "predawn"   :
    h < 11 ? "morning"   :
    h < 13 ? "midday"    :
    h < 17 ? "afternoon" :
    h < 21 ? "evening"   : "night";
  const greetingText = pick(GREETINGS[range]);
  const greetingEl = document.getElementById("greeting");
  greetingEl.textContent = greetingText;
  // Nord theme's rune-hover effect (css/layout-divider-headers.css, [data-theme="nord"]
  // .greeting) reads
  // this attribute to show a transliterated Elder Futhark version by default, hazing over
  // to the real text on hover — greeting text is randomized per page load, so unlike the
  // divider labels (hardcoded data-rune in index.html) this needs a runtime transliteration.
  greetingEl.dataset.rune = latinToRunic(greetingText);
})();

// ════════════════════════════════════════════════════════════════════
// INIT — bootstraps the service pollers (service-status.js), Seerr requests
// (requests.js), and "Recently Added" carousel (js/ui/carousel/recently-added.js) once all the
// other page modules have loaded and defined their functions.
// ════════════════════════════════════════════════════════════════════
getPlexMachineId();
refresh();
fetchRequests();
// Safety-net fallback — the "requests-changed" SSE event (service-status.js) is the
// primary signal and normally fires within seconds of a Seerr status change; this catches
// anything a missed/delayed webhook delivery would otherwise leave stale. silent=true
// skips the skeleton flash since fetchRequests() keeps the previous cards on screen for
// the whole fetch anyway (see requests.js).
setInterval(() => fetchRequests(true), 5 * 60 * 1000);
loadCarouselCategory("movies");
setTimeout(() => loadCarouselCategory("tv"),    2000);
setTimeout(() => loadCarouselCategory("music"), 4000);
setTimeout(() => loadCarouselCategory("books"), 6000);
// Safety-net fallback — the "library-changed" SSE event (service-status.js) is the
// primary signal, fired from the Plex `library.new` webhook. Marks all 4 categories stale
// (see carouselStale in js/ui/carousel/recently-added.js) rather than nulling their cached data outright — that
// way, if this refetch fails (Plex hiccup), the last good data stays on screen instead of
// being replaced with a false empty state. Only the active tab force-reloads now; the
// others just pick up the stale flag next time their tab is switched to.
setInterval(() => {
  for (const cat in carouselStale) carouselStale[cat] = true;
  loadCarouselCategory(activeCategory, true);
}, 5 * 60 * 1000);
// Recommendations: no LLM/quota to worry about (server/services/recommendationsMovies.js) — this is a live Seerr/TMDB
// lookup, cached server-side for an hour, so a background poll is cheap. Same 5min
// cadence, same silent=true convention as every other carousel here.
setInterval(() => fetchRecommendations(true), 5 * 60 * 1000);
// Mobile browsers throttle or fully pause setInterval timers while a tab is backgrounded
// (screen locked, switched to another app to e.g. make a request in Overseerr, etc.) —
// so the pollers above can't be trusted to have kept firing while you were away, and even
// once they resume they just wait for their next scheduled tick instead of firing right
// away. Force an immediate silent refresh the moment the page is looked at again, so
// "left, did something elsewhere, came back" always shows current data without a wait.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  fetchRequests(true);
  for (const cat in carouselStale) carouselStale[cat] = true;
  loadCarouselCategory(activeCategory, true);
  fetchRecommendations(true);
});
setInterval(refresh, 10000);
