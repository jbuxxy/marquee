// ════════════════════════════════════════════════════════════════════
// COMMAND PALETTE — ? key, VS Code-style fuzzy action launcher
// ════════════════════════════════════════════════════════════════════
(function() {
  const overlay  = document.getElementById("cmd-overlay");
  const modal    = document.getElementById("cmd-modal");
  const input    = document.getElementById("cmd-input");
  const results  = document.getElementById("cmd-results");
  if (!overlay || !input) return;

  let open   = false;
  let focusIdx = -1;

  // All commands registered in the palette
  const COMMANDS = [
    // Navigation
    { group:"Navigate", label:"Movies & TV",      icon:"ti-movie",        hint:"",        action: () => { document.querySelector('.carousel-tab[data-cat="movies"]')?.click(); document.getElementById("carousel-section")?.scrollIntoView({behavior:"smooth"}); } },
    { group:"Navigate", label:"TV Shows",          icon:"ti-device-tv",    hint:"",        action: () => { document.querySelector('.carousel-tab[data-cat="tv"]')?.click(); document.getElementById("carousel-section")?.scrollIntoView({behavior:"smooth"}); } },
    { group:"Navigate", label:"Audiobooks",        icon:"ti-book",         hint:"",        action: () => { document.querySelector('.carousel-tab[data-cat="books"]')?.click(); document.getElementById("carousel-section")?.scrollIntoView({behavior:"smooth"}); } },
    { group:"Navigate", label:"Music",             icon:"ti-music",        hint:"",        action: () => { document.querySelector('.carousel-tab[data-cat="music"]')?.click(); document.getElementById("carousel-section")?.scrollIntoView({behavior:"smooth"}); } },
    { group:"Navigate", label:"Requests",          icon:"ti-plus",         hint:"",        action: () => document.getElementById("req-section")?.scrollIntoView({ behavior:"smooth" }) },
    // Search
    { group:"Search",   label:"Search",            icon:"ti-search",       hint:"/",       action: () => expandSearch() },
    // Views
    { group:"Views",    label:"Activity Heatmap",  icon:"ti-chart-dots-3", hint:"",        guest:true, action: () => document.getElementById("heatmap-btn")?.click() },
    { group:"Views",    label:"Live Map",           icon:"ti-world",        hint:"",        guest:true, action: () => document.getElementById("np-map-btn")?.click() },
    { group:"Views",    label:"Now Casting Mode",  icon:"ti-cast",         hint:"Shift+F", action: () => window._castingToggle?.() },
    // Toggles
    { group:"Toggles",  label:"Anonymous Mode",    icon:"ti-user-off",     hint:"",        guest:true, action: () => document.getElementById("anon-btn")?.click() },
    { group:"Toggles",  label:"Theme",             icon:"ti-sun",          hint:"",        action: () => document.getElementById("theme-btn")?.click() },
    { group:"Toggles",  label:"Seasonal",          icon:"ti-confetti",     hint:"",        guest:true, action: () => window._seasonalToggle?.() },
    // External links
    // External links (only services with a public URL set in /admin)
    ...(PLEX_WEB ? [{ group:"Open", label:"Plex", icon:"ti-external-link", hint:"", action: () => openLink("plex", PLEX_WEB) }] : []),
    ...(JELLYFIN_WEB ? [{ group:"Open", label:"Jellyfin", icon:"ti-external-link", hint:"", action: () => openLink("jellyfin", JELLYFIN_WEB) }] : []),
    ...(SEERR_WEB ? [{ group:"Open", label:"Seerr", icon:"ti-external-link", hint:"", action: () => window.open(SEERR_WEB, "_blank", "noopener") }] : []),
    ...(ABS_WEB ? [{ group:"Open", label:"AudioBookShelf", icon:"ti-external-link", hint:"", action: () => openLink("abs", ABS_WEB) }] : []),
    // Refresh
    { group:"System",   label:"Refresh Data",        icon:"ti-refresh",      hint:"",        action: () => refresh() },
    { group:"System",   label:"Waveform Debug",      icon:"ti-wave-sine",    hint:"Shift+E", guest:true, action: () => { const p = document.getElementById("ekg-dbg"); if (p) p.style.display = p.style.display === "flex" ? "none" : "flex"; } },
    { group:"System",   label:"Keyboard Shortcuts",  icon:"ti-keyboard",     hint:"Shift+?", action: () => typeof openShortcuts === "function" && openShortcuts() },
  ];

  // A command is inert for guests when it's flagged `guest:true` — same boundary as
  // every other guest-locked control (anon-btn, heatmap-btn, etc.), just enforced here
  // too since this palette calls those buttons' actions directly via .click()/global
  // hooks rather than going through an actual pointer click, which would otherwise
  // bypass their own `pointer-events:none` guest styling.
  function isBlocked(cmd) {
    return cmd.guest && typeof isGuestMode === "function" && isGuestMode();
  }

  function fuzzy(str, query) {
    if (!query) return true;
    const s = str.toLowerCase();
    const q = query.toLowerCase();
    let si = 0;
    for (let qi = 0; qi < q.length; qi++) {
      const idx = s.indexOf(q[qi], si);
      if (idx === -1) return false;
      si = idx + 1;
    }
    return true;
  }

  function renderResults(query) {
    focusIdx = -1;
    const q = (query || "").trim();
    const filtered = COMMANDS.filter(c => fuzzy(c.label, q) || fuzzy(c.group, q));

    if (!filtered.length) {
      results.innerHTML = `<div class="cmd-no-results">No commands found</div>`;
      return;
    }

    // Group
    const grouped = {};
    for (const c of filtered) {
      (grouped[c.group] = grouped[c.group] || []).push(c);
    }

    let html = "";
    for (const [group, items] of Object.entries(grouped)) {
      html += `<div class="cmd-section-label">${group}</div>`;
      for (let i = 0; i < items.length; i++) {
        const c = items[i];
        const gi = filtered.indexOf(c);
        const blocked = isBlocked(c);
        html += `<button class="cmd-item${blocked ? " cmd-item-locked" : ""}" data-idx="${gi}" tabindex="-1" ${blocked ? 'aria-disabled="true"' : ""}>
          <i class="ti ${c.icon} cmd-item-icon"></i>
          <span class="cmd-item-label">${c.label}</span>
          ${c.hint ? `<span class="cmd-item-hint">${c.hint}</span>` : ""}
        </button>`;
      }
    }
    results.innerHTML = html;
    results.querySelectorAll(".cmd-item").forEach(btn => {
      btn.addEventListener("click", () => {
        const idx = parseInt(btn.dataset.idx, 10);
        run(filtered[idx]);
      });
    });
  }

  function focusItem(delta) {
    const items = results.querySelectorAll(".cmd-item");
    if (!items.length) return;
    items[focusIdx]?.classList.remove("focused");
    focusIdx = Math.max(0, Math.min(items.length - 1, focusIdx + delta));
    const el = items[focusIdx];
    el.classList.add("focused");
    el.scrollIntoView({ block: "nearest" });
  }

  function run(cmd) {
    if (!cmd || isBlocked(cmd)) return;
    closePalette();
    setTimeout(() => cmd.action(), 80);
  }

  function openPalette() {
    open = true;
    overlay.classList.add("open");
    overlay.removeAttribute("aria-hidden");
    input.value = "";
    focusIdx = -1;
    renderResults("");
    // Lock body scroll on iOS
    const sy = window.scrollY;
    document.body.dataset.paletteSY = sy;
    document.body.style.position = "fixed";
    document.body.style.top      = `-${sy}px`;
    document.body.style.width    = "100%";
    // On mobile, use visualViewport API to push the bottom sheet above the keyboard
    if (modal && window.visualViewport && window.innerWidth <= 700) {
      const adj = () => {
        const gap = window.innerHeight - window.visualViewport.height - window.visualViewport.offsetTop;
        modal.style.marginBottom = Math.max(0, gap) + "px";
      };
      adj();
      window.visualViewport.addEventListener("resize", adj);
      window.visualViewport.addEventListener("scroll", adj);
      modal._vpCleanup = () => {
        window.visualViewport.removeEventListener("resize", adj);
        window.visualViewport.removeEventListener("scroll", adj);
        modal.style.marginBottom = "";
      };
    }
    requestAnimationFrame(() => input.focus());
  }

  function closePalette() {
    open = false;
    overlay.classList.remove("open");
    overlay.setAttribute("aria-hidden", "true");
    input.blur();
    modal?._vpCleanup?.();
    if (modal) { delete modal._vpCleanup; modal.style.marginBottom = ""; }
    const sy = parseInt(document.body.dataset.paletteSY || "0", 10);
    document.body.style.position = "";
    document.body.style.top      = "";
    document.body.style.width    = "";
    window.scrollTo(0, sy);
  }


  // Bottom bar button
  document.getElementById("cmd-bar-btn")?.addEventListener("click", openPalette);

  // Open on "?"
  document.addEventListener("keydown", e => {
    if (e.key === "?" && !e.target.matches("input,textarea,select")) {
      e.preventDefault();
      open ? closePalette() : openPalette();
      return;
    }
    if (!open) return;
    if (e.key === "Escape")   { closePalette(); return; }
    if (e.key === "ArrowDown"){ e.preventDefault(); focusItem(1);  return; }
    if (e.key === "ArrowUp")  { e.preventDefault(); focusItem(-1); return; }
    if (e.key === "Enter") {
      const items = results.querySelectorAll(".cmd-item");
      const el = items[focusIdx] || items[0];
      if (el) {
        const idx = parseInt(el.dataset.idx, 10);
        const q = input.value.trim();
        const filtered = COMMANDS.filter(c => fuzzy(c.label, q) || fuzzy(c.group, q));
        run(filtered[idx]);
      }
    }
  });

  input.addEventListener("input", () => renderResults(input.value));
  overlay.addEventListener("click", e => { if (e.target === overlay) closePalette(); });
  document.getElementById("cmd-close-btn")?.addEventListener("click", closePalette);

  // Swipe-down-to-dismiss on the mobile bottom-sheet drag handle. The handle bar looks
  // exactly like a native iOS sheet grabber, so users instinctively try to slide it down —
  // without a gesture wired up here, that drag would just scroll the results list instead,
  // since #cmd-modal itself is the scroll container on mobile.
  const dragHandle = document.getElementById("cmd-drag-handle");
  let dragStartY = null, dragY = 0, dragging = false;
  dragHandle?.addEventListener("touchstart", e => {
    dragStartY = e.touches[0].clientY;
    dragY = 0;
    dragging = true;
    modal.style.transition = "none";
  }, { passive: true });
  dragHandle?.addEventListener("touchmove", e => {
    if (!dragging) return;
    dragY = Math.max(0, e.touches[0].clientY - dragStartY); // downward only
    modal.style.transform = `translateY(${dragY}px)`;
    e.preventDefault();
  }, { passive: false });
  dragHandle?.addEventListener("touchend", () => {
    if (!dragging) return;
    dragging = false;
    const shouldClose = dragY > 90;
    modal.style.transition = "";
    requestAnimationFrame(() => {
      modal.style.transform = "";
      if (shouldClose) closePalette();
    });
  });

  // Background scroll guard — registered at init time so iOS Safari respects { passive: false }.
  // Modal is the scroll container; we allow all touches inside it and block backdrop touches.
  document.addEventListener("touchmove", (e) => {
    if (!open) return;
    if (e.target.closest("#cmd-modal")) return; // modal scrolls — allow it
    e.preventDefault();                          // backdrop — block body scroll
  }, { passive: false });
})();

