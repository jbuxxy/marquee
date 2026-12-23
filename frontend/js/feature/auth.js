// ════════════════════════════════════════════════════════════════════
// AUTH — Plex / Jellyfin visitor sign-in + guest-mode state
// ════════════════════════════════════════════════════════════════════
// Single source of truth for "is this browser a signed-in session or a guest right now".
// Everything else (helpers.js's isAnonMode, nowplaying/stats/heatmap/search guards,
// carousel/requests locked-card rendering) reads window.__mqGuest or listens for the
// "mq-auth-changed" event this file dispatches — nothing else talks to /api/visitor-auth/*.
// The site owner manages the site at /admin; that's a separate login.

const AUTH_CACHE_KEY = "mq-auth-cache";      // optimistic UI cache only — never trusted for real gating, that's all server-side
const DISMISSED_KEY  = "mq-login-dismissed"; // "1" once the user dismisses the first-load modal

// Defaults to guest (fail-safe-closed) until checkSession() resolves. The <head> inline
// script (index.html) already set document.documentElement.dataset.guest from a cached
// value before first paint — this just mirrors that into a plain JS flag other files check.
window.__mqGuest = document.documentElement.dataset.guest !== "false";
function isGuestMode() { return window.__mqGuest === true; }
// 'plex' | 'jellyfin' | null (guest) — lets js/ui/carousel/recently-added.js and
// js/feature/search.js decide
// whether to source Movies/TV/Music from Plex or Jellyfin for this session.
// Seeded from the same optimistic cache the <head> script used, so modules that branch on
// provider at startup (Plex vs Jellyfin carousels/search) start on the right one.
window.__mqProvider = (() => {
  if (window.__mqGuest) return null;
  try { return JSON.parse(localStorage.getItem(AUTH_CACHE_KEY) || "null")?.provider || "plex"; }
  catch { return "plex"; }
})();
function authProvider() { return window.__mqProvider; }

// Which media server to browse for this visitor: their own sign-in's server when this site
// has it, otherwise the site's preferred one (guests, or a Plex visitor on a site that
// also/only runs Jellyfin). null when neither is configured.
function mediaSource() {
  const p = authProvider();
  if (p === "jellyfin" && serviceEnabled("jellyfin")) return "jellyfin";
  if (p === "plex" && serviceEnabled("plex")) return "plex";
  const preferJellyfin = MQ_CONFIG.preferredMediaServer === "jellyfin" && serviceEnabled("jellyfin");
  if (serviceEnabled("plex") && !preferJellyfin) return "plex";
  return serviceEnabled("jellyfin") ? "jellyfin" : null;
}

// Activity stats source for this visitor: Tautulli for Plex sign-ins, Jellystat for
// Jellyfin sign-ins, when configured. Guests get none.
function statsSource() {
  const p = authProvider();
  if (p === "owner") return serviceEnabled("tautulli") ? "tautulli" : serviceEnabled("jellystat") ? "jellystat" : null;
  if (p === "jellyfin") return serviceEnabled("jellystat") ? "jellystat" : null;
  if (p === "plex") return serviceEnabled("tautulli") ? "tautulli" : null;
  return null;
}

// "mq-auth-changed" fires only when guest/provider actually changes. It used to fire on
// every checkSession() — i.e. every page load — even when the session just confirmed the
// cached state, which reconnected the SSE stream, refetched every carousel (skeleton
// flash), recommendations and requests, and re-rolled the anon names a second time.
let _authSig = `${window.__mqGuest}|${window.__mqProvider}`;

async function checkSession() {
  try {
    const r = await fetchT("/api/visitor-auth/session", {}, 6000);
    const data = await r.json();
    data.admin = !!data.owner;
    window.__mqGuest = !data.authenticated;
    try {
      localStorage.setItem(AUTH_CACHE_KEY, JSON.stringify({ authenticated: !!data.authenticated, username: data.username || null, admin: !!data.admin, provider: data.provider || null }));
    } catch {}
    applyAuthUI(!!data.authenticated, data.username || null, !!data.admin, data.provider || null);
    return true;
  } catch {
    // Network hiccup — keep whatever the optimistic cache/<head> script already applied.
    return false;
  }
}

// Right after a login action, the server has already set a valid session cookie — a
// failure here is just this one follow-up request hiccuping (flaky mobile networks
// especially), not a real "not logged in". Without retries, a single silent failure
// leaves the modal closed but the UI stuck showing guest/the Plex banner, indistinguishable
// from the login doing nothing at all. Retry a couple times before accepting defeat.
async function checkSessionAfterLogin(retries = 3, delayMs = 900) {
  for (let i = 0; i < retries; i++) {
    if (await checkSession()) return;
    if (i < retries - 1) await new Promise(res => setTimeout(res, delayMs));
  }
}

function applyAuthUI(authenticated, username, admin, provider) {
  document.documentElement.dataset.guest = authenticated ? "false" : "true";
  window.__mqProvider = authenticated ? (provider || "plex") : null;

  const signedInEl = document.getElementById("mq-signed-in");
  const signedInDivider = document.getElementById("mq-signed-in-divider");
  const banner     = document.getElementById("mq-guest-banner");
  // The owner gets a shortcut to /admin in the bottom bar (the owner code also signs in there).
  for (const id of ["mq-apps-btn", "mq-apps-divider"]) { const el = document.getElementById(id); if (el) el.hidden = !(authenticated && admin); }

  if (authenticated) {
    if (signedInEl) {
      signedInEl.removeAttribute("hidden");
      signedInDivider?.removeAttribute("hidden");
      const nameEl = signedInEl.querySelector("[data-username]");
      if (nameEl) nameEl.textContent = username || "";
      signedInEl.title = admin ? "Signed in as the owner" : provider === "jellyfin" ? "Signed in with Jellyfin" : "Signed in with Plex";
    }
    banner?.setAttribute("hidden", "");
  } else {
    signedInEl?.setAttribute("hidden", "");
    signedInDivider?.setAttribute("hidden", "");
    if (banner) {
      // No corner "Sign in" button anymore — the banner (once the first-load modal has
      // been seen and dismissed) and the modal itself are the only login entry points.
      if (localStorage.getItem(DISMISSED_KEY) === "1") banner.removeAttribute("hidden");
      else banner.setAttribute("hidden", ""); // still-unopened first-load modal covers this case
    }
  }

  // Tiny top-right "how am I signed in" badge, platform-colored; the server owner gets
  // an "Owner" badge in green.
  const authBadge = document.getElementById("mq-auth-badge");
  if (authBadge) {
    if (authenticated) {
      const label = admin ? "Owner" : provider === "jellyfin" ? "Jellyfin" : "Plex";
      const color = admin ? "#83c02a" : provider === "jellyfin" ? "#00a4dc" : "#e5a00d";
      authBadge.textContent = label;
      authBadge.style.setProperty("--auth-color", color);
      authBadge.removeAttribute("hidden");
    } else {
      authBadge.setAttribute("hidden", "");
    }
  }

  // Shared corner slot: sign-in (guest) <-> sign-out (signed in).
  const cornerBtn = document.getElementById("mq-corner-action");
  if (cornerBtn) {
    if (authenticated) {
      cornerBtn.innerHTML = '<i class="ti ti-logout"></i>';
      cornerBtn.classList.add("is-logout");
      cornerBtn.setAttribute("aria-label", "Sign Out");
      cornerBtn.removeAttribute("aria-hidden");
      cornerBtn.title = "Sign Out";
    } else if (MQ_CONFIG.ownerCode) {
      // The owner's secret lock: a low-key crown that opens the code prompt after three
      // quick taps. Deliberately unlabeled; visitors sign in from the banner or modal.
      cornerBtn.innerHTML = '<i class="ti ti-crown"></i>';
      cornerBtn.classList.remove("is-logout");
      cornerBtn.setAttribute("aria-hidden", "true");
      cornerBtn.removeAttribute("aria-label");
      cornerBtn.removeAttribute("title");
    } else {
      cornerBtn.innerHTML = '<i class="ti ti-login"></i>';
      cornerBtn.classList.remove("is-logout");
      cornerBtn.removeAttribute("aria-hidden");
      cornerBtn.setAttribute("aria-label", "Sign In");
      cornerBtn.title = "Sign In";
    }
  }

  // Clears the client-side anon-name cache (nowplaying.js listens for this too) and lets
  // every guarded module (search input, insights header, heatmap/map buttons, carousel
  // tabs) re-check its own inert/enabled state without needing a full page reload.
  const sig = `${window.__mqGuest}|${window.__mqProvider}`;
  if (sig === _authSig) return;
  _authSig = sig;
  if (typeof clearAnonCache === "function") clearAnonCache();
  document.dispatchEvent(new Event("mq-auth-changed"));
}

// ── Plex OAuth PIN flow ──────────────────────────────────────────────────────────────
// One PIN is behind both the button and the QR code, so whichever is used first signs in.
let _pinPollTimer = null;
let _pin = null;        // { id, url, linkCode, at }
let _pinRequest = null; // the one being fetched
let _plexPopup = null;
const PIN_TTL_MS = 9 * 60 * 1000;   // a new code after this (the PIN cookie lasts 15 minutes)
const PIN_REUSE_MS = 5 * 60 * 1000; // an older one may run out during a sign-in

function requestPin(maxAgeMs) {
  if (_pin && Date.now() - _pin.at < maxAgeMs) return Promise.resolve(_pin);
  _pinRequest ??= (async () => {
    try {
      const r = await fetchT("/api/visitor-auth/pin", { method: "POST" }, 8000);
      const pin = await r.json();
      if (!pin?.id) throw new Error("no pin");
      const url = "https://app.plex.tv/auth#?" + new URLSearchParams({
        clientID: pin.clientId,
        code: pin.code,
        "context[device][product]": MQ_CONFIG.siteName || "Marquee",
      }).toString();
      _pin = { id: pin.id, url, linkCode: pin.linkCode || "", at: Date.now() };
      return _pin;
    } finally { _pinRequest = null; }
  })();
  return _pinRequest;
}

// Drawn in the browser by a pinned, integrity-checked qrcode-generator (as in admin/owner-code.js).
const QR_LIB = ["https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js", "sha384-8FWZA6BGMXhsfO+BLtrJK0We6gg5o1JyO8xQm6peWDEUs17ACA5ziE/NIAkl9z2k"];
let _qrLoad = null;
function loadQrLib() {
  _qrLoad ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = QR_LIB[0]; s.integrity = QR_LIB[1]; s.crossOrigin = "anonymous";
    s.onload = resolve; s.onerror = () => { _qrLoad = null; reject(new Error("QR library failed to load")); };
    document.head.appendChild(s);
  });
  return _qrLoad;
}

function loginModalOpen() {
  const overlay = document.getElementById("mq-login-overlay");
  return !!overlay && !overlay.classList.contains("hidden");
}

// The QR code beside the button. Without it (Plex or the CDN unreachable) the pop-up is as before.
async function showLoginQr() {
  const wrap = document.getElementById("mq-login-qr");
  const box = document.getElementById("mq-login-qr-code");
  if (!PLEX_LOGIN || !wrap || !box) return;
  try {
    const [pin] = await Promise.all([requestPin(PIN_REUSE_MS), loadQrLib()]);
    if (!loginModalOpen()) return;
    const qr = qrcode(0, "L");
    qr.addData(pin.url);
    qr.make();
    box.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 8, scalable: true });
    document.getElementById("mq-login-code").replaceChildren(...[...pin.linkCode].map((c) => {
      const s = document.createElement("span");
      s.textContent = c;
      return s;
    }));
    document.getElementById("mq-login-link").hidden = !pin.linkCode;
    wrap.hidden = false;
    document.getElementById("mq-login-modal")?.classList.add("has-qr");
    pollPin();
  } catch { hideLoginQr(); }
}
function hideLoginQr() {
  const wrap = document.getElementById("mq-login-qr");
  if (wrap) wrap.hidden = true;
  document.getElementById("mq-login-modal")?.classList.remove("has-qr");
}
function stopPinPoll() { clearInterval(_pinPollTimer); _pinPollTimer = null; }

async function startPlexLogin() {
  showLoginModal({ status: "starting" });
  // Opened synchronously inside the click (popup blockers reject window.open after an
  // await), then pointed at Plex once the PIN exists.
  const popup = window.open("about:blank", "mq-plex-auth", "width=480,height=720");
  let pin;
  try {
    pin = await requestPin(PIN_REUSE_MS);
  } catch {
    try { popup?.close(); } catch {}
    showLoginModal({ status: "error", message: "Could not reach the server. Try again in a moment." });
    return;
  }
  if (popup && !popup.closed) { _plexPopup = popup; popup.location.href = pin.url; }
  else _plexPopup = window.open(pin.url, "mq-plex-auth", "width=480,height=720");
  showLoginModal({ status: "waiting" });
  showLoginQr();
  pollPin();
}

function pollPin() {
  stopPinPoll();
  const pin = _pin;
  let busy = false;
  const closePopup = () => { try { _plexPopup?.close(); } catch {} _plexPopup = null; };
  const failed = (state) => { _pin = null; hideLoginQr(); showLoginModal(state); };
  _pinPollTimer = setInterval(async () => {
    if (busy) return;
    if (Date.now() - pin.at > PIN_TTL_MS) {
      if (document.hidden) return;
      stopPinPoll();
      _pin = null;
      if (_plexPopup) { closePopup(); failed({ status: "timeout" }); }
      else { showLoginModal({ status: "prompt" }); showLoginQr(); } // a fresh code in its place
      return;
    }
    let data;
    busy = true;
    try {
      const r = await fetchT(`/api/visitor-auth/pin/${encodeURIComponent(pin.id)}`, {}, 6000);
      data = await r.json();
    } catch { return; } // transient — keep polling
    finally { busy = false; }
    if (data.pending || pin !== _pin || !_pinPollTimer) return;
    // plex.tv out of reach for a moment: the PIN is still good
    if (data.error === "pin lookup failed") return;
    stopPinPoll();
    closePopup();
    if (data.error === "no_server_access") { failed({ status: "no_access" }); return; }
    if (data.error) { failed({ status: "error", message: data.message || "Login failed." }); return; }
    if (data.ok) { _pin = null; hideLoginModal(); await checkSessionAfterLogin(); }
  }, 2000);
}

async function mqLogout() {
  try {
    await fetchT("/api/visitor-auth/logout", { method: "POST", headers: { "X-CSRF-Token": getCsrfCookie() || "" } }, 5000);
  } catch {}
  try { localStorage.removeItem(AUTH_CACHE_KEY); } catch {}
  // Logging out always drops back to Dark, even if this browser had picked Light as a
  // guest before signing in — the signed-in theme pick itself ("marquee-theme-auth",
  // untouched here — see js/ui/theme.js) is what comes back on the next login instead.
  try { localStorage.removeItem("marquee-theme-guest"); } catch {}
  // Real deep-link data (Plex hrefs, TMDB detail, search terms) only ever gets cached
  // during an authenticated session — clear it on logout so it doesn't sit in
  // localStorage, readable via devtools, for whoever uses this browser next.
  if (typeof clearDeepLinkCaches === "function") clearDeepLinkCaches();
  if (typeof clearRecentSearches === "function") clearRecentSearches();
  window.__mqGuest = true;
  // applyAuthUI's guest branch only reveals the banner if DISMISSED_KEY is already "1" —
  // true for anyone who dismissed the first-load modal, but NOT for someone who signed in
  // directly from it without ever clicking "Not now". That left logout with no visible
  // way back in at all (banner hidden, and nothing re-shows the modal on logout). Signing
  // in at all counts as "seen it" going forward, so mark it dismissed and force the banner
  // to show — the modal auto-popping again after every logout would be more annoying than
  // the banner just being there.
  try { localStorage.setItem(DISMISSED_KEY, "1"); } catch {}
  applyAuthUI(false, null);
  document.getElementById("mq-guest-banner")?.removeAttribute("hidden");
}

// ── Logout confirmation guard ────────────────────────────────────────────────────────
function showLogoutConfirm() {
  document.getElementById("mq-logout-overlay")?.classList.remove("hidden");
}
function hideLogoutConfirm() {
  document.getElementById("mq-logout-overlay")?.classList.add("hidden");
}

function dismissLoginModal() {
  try { localStorage.setItem(DISMISSED_KEY, "1"); } catch {}
  hideLoginModal();
  const banner = document.getElementById("mq-guest-banner");
  if (isGuestMode()) banner?.removeAttribute("hidden");
}

// Every sign-in error goes through here, so all of them come out in Title Case
// (titleCaseMessage, js/util/helpers.js), server-passed messages included.
function showAuthError(el, msg) {
  if (el) el.textContent = msg ? titleCaseMessage(msg) : "";
}

// ── Login modal (Plex, with a Jellyfin fallback view in the same modal) ───────────────
function showLoginModal(state) {
  const overlay = document.getElementById("mq-login-overlay");
  const body    = document.getElementById("mq-login-body");
  const startBtn = document.getElementById("mq-login-start-btn");
  if (!overlay || !body || !startBtn) return;

  // Every call into the Plex flow (starting/waiting/error/etc.) means the Plex view is
  // what should be showing — the Jellyfin form is a separate, self-contained path
  // (submitJellyfinLogin) that never calls this function.
  showPlexView();

  const copy = {
    prompt:      "Sign in with the Plex account you use for this server to unlock live activity, search, and the activity map. Browsing without signing in still works — you'll just see an anonymized preview.",
    starting:    "Starting Sign-In…",
    waiting:     "Complete sign-in in the Plex window that just opened, then come back here.",
    no_access:   "That Plex account doesn't have access to this server, so it can't be signed in here.",
    error:       state.message || "Something went wrong signing in.",
    timeout:     "Sign-in took too long and timed out. Try again.",
  };
  const isError = ["no_access", "error", "timeout"].includes(state.status);
  if (isError) showAuthError(body, copy[state.status]);
  else body.textContent = copy[state.status] ?? copy.prompt;
  body.classList.toggle("mq-modal-error", isError);
  startBtn.textContent = isError ? "Try Again" : "Sign In with Plex";
  startBtn.disabled = state.status === "starting" || state.status === "waiting";

  overlay.classList.remove("hidden");
}
function hideLoginModal() {
  stopPinPoll();
  hideLoginQr();
  document.getElementById("mq-login-overlay")?.classList.add("hidden");
}

// ── Jellyfin login form (same modal, alternate view) — a single direct request, no
// popup/polling needed since Jellyfin auth isn't a third-party OAuth redirect. ────────
function showJellyfinView() {
  document.getElementById("mq-login-plex-view")?.setAttribute("hidden", "");
  document.getElementById("mq-login-jellyfin-view")?.removeAttribute("hidden");
  const err = document.getElementById("mq-jellyfin-error");
  showAuthError(err, "");
  document.getElementById("mq-jellyfin-username")?.focus();
}
function showPlexView() {
  document.getElementById("mq-login-jellyfin-view")?.setAttribute("hidden", "");
  document.getElementById("mq-login-plex-view")?.removeAttribute("hidden");
}
async function submitJellyfinLogin() {
  const userEl = document.getElementById("mq-jellyfin-username");
  const passEl = document.getElementById("mq-jellyfin-password");
  const errEl  = document.getElementById("mq-jellyfin-error");
  const btn    = document.getElementById("mq-jellyfin-submit-btn");
  const username = userEl?.value.trim() || "";
  const password = passEl?.value || "";
  if (!username || !password) { showAuthError(errEl, "Enter a username and password."); return; }
  if (btn) btn.disabled = true;
  showAuthError(errEl, "");
  try {
    const r = await fetchT("/api/visitor-auth/jellyfin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    }, 8000);
    if (r.status === 429) { showAuthError(errEl, "Too many attempts — try again shortly."); return; }
    if (r.status === 401) { showAuthError(errEl, "Invalid username or password."); return; }
    if (!r.ok) { showAuthError(errEl, "Could not reach Jellyfin. Try again in a moment."); return; }
    if (passEl) passEl.value = "";
    hideLoginModal();
    await checkSessionAfterLogin();
  } catch {
    showAuthError(errEl, "Could not reach the server.");
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ── Owner sign-in: authenticator code behind the secret lock ──────────────────────────
function showOwnerCodeModal() {
  const overlay = document.getElementById("mq-owner-overlay");
  const input   = document.getElementById("mq-owner-input");
  const error   = document.getElementById("mq-owner-error");
  if (!overlay) return;
  showAuthError(error, "");
  if (input) { input.value = ""; input.disabled = false; }
  overlay.classList.remove("hidden");
  input?.focus();
}
function hideOwnerCodeModal() {
  document.getElementById("mq-owner-overlay")?.classList.add("hidden");
}
async function submitOwnerCode(code) {
  const input = document.getElementById("mq-owner-input");
  const error = document.getElementById("mq-owner-error");
  if (input) input.disabled = true;
  try {
    const r = await fetchT("/api/visitor-auth/owner", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    }, 8000);
    if (r.status === 429) { showAuthError(error, "Too many attempts — try again later."); return; }
    if (!r.ok) {
      showAuthError(error, "Invalid code.");
      if (input) { input.disabled = false; input.value = ""; input.focus(); }
      return;
    }
    hideOwnerCodeModal();
    await checkSessionAfterLogin();
  } catch {
    showAuthError(error, "Could not reach the server.");
    if (input) input.disabled = false;
  }
}
// Three taps within 1.5s on the crown.
let _crownTaps = [];
function handleCrownTap() {
  const now = Date.now();
  _crownTaps = _crownTaps.filter((t) => now - t < 1500);
  _crownTaps.push(now);
  if (_crownTaps.length >= 3) { _crownTaps = []; showOwnerCodeModal(); }
}

// Only offer the sign-in methods this site actually has: a Jellyfin-only site opens
// straight to the Jellyfin form and never mentions Plex, and vice versa.
const PLEX_LOGIN = serviceEnabled("plex");
const JELLYFIN_LOGIN = serviceEnabled("jellyfin");
function openLoginModal() {
  if (!PLEX_LOGIN && JELLYFIN_LOGIN) {
    document.getElementById("mq-login-overlay")?.classList.remove("hidden");
    showJellyfinView();
  } else {
    showLoginModal({ status: "prompt" });
    showLoginQr();
  }
}
function applyProviderAvailability() {
  document.getElementById("mq-login-jellyfin-link")?.toggleAttribute("hidden", !JELLYFIN_LOGIN);
  document.getElementById("mq-login-use-plex-link")?.toggleAttribute("hidden", !PLEX_LOGIN);
  const bannerBtn = document.getElementById("mq-banner-login-btn");
  if (bannerBtn) bannerBtn.textContent = PLEX_LOGIN ? "Sign In with Plex" : "Sign In with Jellyfin";
}

checkSession();

document.addEventListener("DOMContentLoaded", () => {
  applyProviderAvailability();
  if (isGuestMode() && localStorage.getItem(DISMISSED_KEY) !== "1") {
    openLoginModal();
  } else if (isGuestMode()) {
    document.getElementById("mq-guest-banner")?.removeAttribute("hidden");
  }

  // The banner button opens the full modal (Plex primary + Jellyfin fallback link) rather
  // than jumping straight into Plex's popup flow — otherwise, once the first-load modal is
  // dismissed, the banner would be the only remaining entry point and it'd skip past the
  // Jellyfin option entirely.
  document.getElementById("mq-banner-login-btn")?.addEventListener("click", openLoginModal);
  document.getElementById("mq-login-start-btn")?.addEventListener("click", startPlexLogin);
  document.getElementById("mq-login-dismiss-btn")?.addEventListener("click", dismissLoginModal);
  document.getElementById("mq-login-close")?.addEventListener("click", dismissLoginModal);
  document.getElementById("mq-login-jellyfin-link")?.addEventListener("click", showJellyfinView);
  document.getElementById("mq-login-use-plex-link")?.addEventListener("click", showPlexView);
  document.getElementById("mq-jellyfin-submit-btn")?.addEventListener("click", submitJellyfinLogin);
  document.getElementById("mq-jellyfin-password")?.addEventListener("keydown", e => { if (e.key === "Enter") submitJellyfinLogin(); });

  // Shared slot — guests get sign-in, signed-in sessions get sign-out (with a confirmation
  // guard so it's not one accidental tap away).
  document.getElementById("mq-corner-action")?.addEventListener("click", () => {
    if (!isGuestMode()) showLogoutConfirm();
    else if (MQ_CONFIG.ownerCode) handleCrownTap();
    else openLoginModal();
  });
  document.getElementById("mq-owner-close")?.addEventListener("click", hideOwnerCodeModal);
  const ownerInput = document.getElementById("mq-owner-input");
  if (ownerInput) {
    ownerInput.addEventListener("input", () => {
      const v = ownerInput.value.replace(/\D/g, "").slice(0, 6);
      ownerInput.value = v;
      if (v.length === 6) submitOwnerCode(v);
    });
  }
  document.getElementById("mq-logout-confirm-btn")?.addEventListener("click", () => { hideLogoutConfirm(); mqLogout(); });
  document.getElementById("mq-logout-cancel-btn")?.addEventListener("click", hideLogoutConfirm);
  document.getElementById("mq-logout-overlay")?.addEventListener("click", e => {
    if (e.target.id === "mq-logout-overlay") hideLogoutConfirm();
  });

});
