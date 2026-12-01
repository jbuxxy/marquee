// ════════════════════════════════════════════════════════════════════
// PROFILE MENU & SETTINGS — the "Signed in as …" chip in the bottom bar and the badge in
// the top corner open a small menu: who you're signed in as, Settings (the owner: the
// crown code, Plex as the server's owner, or a Jellyfin administrator) and Sign out.
//
// Settings opens the whole admin page (/admin) in a panel over the dashboard, so the
// owner never has to leave it; the owner's sign-in is also the settings sign-in (no
// separate password). When the panel closes after a change, the page reloads to show it.
//
// Loaded after auth.js (applyAuthUI, showLogoutConfirm, isGuestMode).
// ════════════════════════════════════════════════════════════════════
(() => {
  let menu = null, sheet = null, frame = null, changed = false, lastFocus = null;
  const isOwner = () => document.getElementById("mq-auth-badge")?.textContent === "Owner"
    || !document.getElementById("mq-apps-btn")?.hidden;

  function closeMenu() {
    if (!menu) return;
    menu.remove();
    menu = null;
    document.removeEventListener("click", outside, true);
  }
  function outside(e) {
    if (menu && !menu.contains(e.target) && !e.target.closest("#mq-signed-in, #mq-auth-badge")) closeMenu();
  }

  function openMenu(anchor) {
    if (menu) { closeMenu(); return; }
    if (typeof isGuestMode === "function" && isGuestMode()) return;
    const name = document.querySelector("#mq-signed-in [data-username]")?.textContent || "";
    const how = document.getElementById("mq-signed-in")?.title || "";
    menu = document.createElement("div");
    menu.id = "mq-profile-menu";
    menu.setAttribute("role", "menu");
    menu.innerHTML = `
      <div class="pm-who"><i class="ti ti-user-circle"></i><div><strong>${escapeHtml(name || "Signed in")}</strong><span>${escapeHtml(how)}</span></div></div>
      ${isOwner() ? '<button type="button" role="menuitem" data-pm="settings"><i class="ti ti-settings"></i> Settings</button>' : ""}
      <button type="button" role="menuitem" data-pm="signout"><i class="ti ti-logout"></i> Sign out</button>`;
    document.body.appendChild(menu);
    const r = anchor.getBoundingClientRect();
    const w = menu.offsetWidth, h = menu.offsetHeight;
    const below = r.top < window.innerHeight / 2;
    menu.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w))}px`;
    menu.style.top = `${below ? r.bottom + 8 : Math.max(8, r.top - h - 8)}px`;
    menu.addEventListener("click", (e) => {
      const b = e.target.closest("[data-pm]");
      if (!b) return;
      closeMenu();
      if (b.dataset.pm === "settings") openSettings();
      else if (typeof showLogoutConfirm === "function") showLogoutConfirm();
    });
    setTimeout(() => document.addEventListener("click", outside, true));
    menu.querySelector("button")?.focus();
  }

  function openSettings(path = "") {
    lastFocus = document.activeElement;
    if (!sheet) {
      sheet = document.createElement("div");
      sheet.id = "mq-settings";
      sheet.setAttribute("role", "dialog");
      sheet.setAttribute("aria-modal", "true");
      sheet.setAttribute("aria-label", "Settings");
      sheet.innerHTML = `
        <div class="ms-panel">
          <div class="ms-head"><i class="ti ti-settings"></i><span>Settings</span>
            <a class="ms-pop" href="/admin" target="_blank" rel="noopener" title="Open in its own tab"><i class="ti ti-external-link"></i></a>
            <button type="button" class="ms-close" aria-label="Close settings" title="Close (Esc)"><i class="ti ti-x"></i></button></div>
          <iframe title="Settings"></iframe>
        </div>`;
      document.body.appendChild(sheet);
      frame = sheet.querySelector("iframe");
      sheet.querySelector(".ms-close").addEventListener("click", closeSettings);
      sheet.addEventListener("click", (e) => { if (e.target === sheet) closeSettings(); });
    }
    changed = false;
    frame.src = `/admin?embed=1${path}`;
    sheet.classList.add("open");
    document.body.style.overflow = "hidden";
    sheet.querySelector(".ms-close").focus();
  }

  function closeSettings() {
    if (!sheet?.classList.contains("open")) return;
    // Unsaved edits in the editor: let it ask first (it says so in its save bar).
    try {
      const w = frame.contentWindow;
      if (w?.SaveBar?.anyDirty?.() && !w.confirm("You have unsaved changes in Settings. Close anyway?")) return;
    } catch { /* not loaded yet */ }
    sheet.classList.remove("open");
    document.body.style.overflow = "";
    frame.src = "about:blank";
    lastFocus?.focus?.();
    if (changed) location.reload();
  }

  window.addEventListener("message", (e) => {
    if (e.origin !== location.origin || !e.data || typeof e.data !== "object") return;
    if (e.data.mqAdmin === "changed") changed = true;
    if (e.data.mqAdmin === "close") closeSettings();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (menu) closeMenu();
    else if (sheet?.classList.contains("open")) closeSettings();
  });

  for (const id of ["mq-signed-in", "mq-auth-badge"]) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.removeAttribute("aria-hidden");
    el.setAttribute("role", "button");
    el.setAttribute("tabindex", "0");
    el.setAttribute("aria-haspopup", "menu");
    el.classList.add("is-profile");
    el.addEventListener("click", (e) => { e.stopPropagation(); openMenu(el); });
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openMenu(el); } });
  }
  // The owner's bar button opens Settings in place (its /admin link is the no-script fallback).
  document.getElementById("mq-apps-btn")?.addEventListener("click", (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return; // a new tab on purpose
    e.preventDefault();
    openSettings();
  });

  window.MarqueeSettings = { open: openSettings, close: closeSettings };
})();
