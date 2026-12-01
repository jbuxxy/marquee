// Pre-paint: resolves guest/auth state from the cached auth flag, then applies the matching
// persisted theme before first paint (loaded synchronously in <head>), avoiding a flash of
// the wrong theme or of unlocked guest styling while the session check is in flight.
// Guests and signed-in visitors keep separate theme choices. Fails closed (guest, Dark).
// A file rather than an inline <script> so the Content-Security-Policy can forbid inline script.
(function() {
  // /admin shown inside the dashboard's Settings panel (js/feature/profile.js): no page
  // header, back link or log-out row (the panel has its own).
  if (/^\/admin/.test(location.pathname) && /[?&]embed=1\b/.test(location.search) && window.parent !== window) {
    document.documentElement.classList.add("admin-embed");
  }
  // Site settings embedded by the server (see server/lib/renderIndex.js).
  var cfg = {};
  try { cfg = JSON.parse(document.getElementById("mq-config").textContent) || {}; } catch (e) {}
  var extraThemes = cfg.enableExtraThemes !== false;
  var siteDefault = cfg.theme || "dark";
  var guest = true;
  try {
    var cached = JSON.parse(localStorage.getItem("mq-auth-cache") || "null");
    guest = !(cached && cached.authenticated);
  } catch (e) {}
  document.documentElement.dataset.guest = guest ? "true" : "false";
  // What the theme below was picked for; js/ui/theme.js corrects it if the session check
  // finishes (and flips guest/signed-in) before that script has loaded.
  document.documentElement.dataset.paintGuest = guest ? "true" : "false";
  try {
    var t;
    if (guest) {
      t = localStorage.getItem("marquee-theme-guest") || (siteDefault === "light" ? "light" : "dark");
      if (t !== "dark" && t !== "light") t = "dark";
    } else {
      var storedAuth = localStorage.getItem("marquee-theme-auth");
      // No stored choice at all means this is the first signed-in visit ever —
      // matches loadOrInitAuthThemeChoice() in js/ui/theme.js, which persists
      // "random" as the choice the first time it sees a null key. Resolve that
      // here too, or first-time users would paint Dark on this load (the very
      // load loadOrInitAuthThemeChoice is trying to land on Random for) and only
      // get Random starting next visit.
      t = storedAuth === null ? (extraThemes ? "random" : siteDefault) : storedAuth;
      if (!extraThemes && t !== "dark" && t !== "light") t = siteDefault === "light" ? "light" : "dark";
      if (t === "random") {
        // Roll the concrete theme right here, before first paint, instead of parking
        // on "dark" and letting js/ui/theme.js re-roll and switch after it loads — that
        // switch was a visible flash from Dark to whatever got rolled. js/ui/theme.js's
        // own startup IIFE now adopts whatever data-theme ends up holding here rather
        // than rolling again. Keep this id list in sync with THEME_LIST (js/ui/theme.js).
        var randomThemes = ["dark", "light", "cyberpunk", "synthwave", "nord", "dracula",
          "solarized", "matrix", "abyss", "galaxy", "frost", "volcanic", "royal",
          "retrocrt", "pixel", "sakura", "firefly", "noir", "pirate"];
        t = randomThemes[Math.floor(Math.random() * randomThemes.length)];
      }
    }
    // Inside the dashboard's Settings panel: the theme the dashboard is showing.
    if (document.documentElement.classList.contains("admin-embed")) {
      try { t = window.parent.document.documentElement.getAttribute("data-theme") || t; } catch (e) {}
    }
    document.documentElement.setAttribute("data-theme", t);
    // Mirrors LIGHT_FAMILY_THEMES in js/util/helpers.js — duplicated here since that
    // file hasn't loaded yet and this class must be set before first paint.
    document.documentElement.classList.toggle("theme-light-family",
      t === "light" || t === "solarized" || t === "frost" || t === "retrocrt");
  } catch (e) {}
})();
