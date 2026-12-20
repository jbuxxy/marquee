// ════════════════════════════════════════════════════════════════════
// SEERR AUTO-APPROVE REQUEST PICKER — profile/root-folder dialog shown instead of the
// plain confirmation modal (js/feature/recommendations.js) for sessions that can
// auto-approve their own Seerr requests (server/services/seerr.js's resolveSeerrCapabilities). Opening
// this dialog IS the confirmation step for those sessions.
//
// Always requests through whichever server is marked default for the non-4K track —
// there's no server picker; picking a server is exactly the kind of decision this
// dialog is meant to skip past for someone who already trusts their own defaults. A
// session with separate 4K auto-approve permission additionally gets an "also request
// 4K" checkbox, which fires a second, fully independent request against the default 4K
// server's own defaults — Seerr tracks 4K as a completely separate request/media-status
// track (its own is4k flag, its own approval/download state), so "regular + 4K at the
// same time" really is two requests, not one with a flag on it.
// ════════════════════════════════════════════════════════════════════

// Set only while the dialog is open — the submit handler needs to know which card
// (button) and media this picker was opened for.
let _seerrPickerBtn = null;
let _seerrPickerMediaType = null;
let _seerrPickerTmdbId = null;
// The 4K server's own resolved defaults (id/profileId/rootFolder) — captured once at
// open time so submit doesn't need an extra round trip; null when no 4K server exists
// at all or this session lacks 4K auto-approve for this media type (checkbox row stays
// hidden in that case, see below).
let _seerrPicker4k = null;

function seerrPickerService() { return _seerrPickerMediaType === "tv" ? "sonarr" : "radarr"; }

async function openSeerrRequestPicker(btn, mediaType, tmdbId) {
  _seerrPickerBtn = btn;
  _seerrPickerMediaType = mediaType;
  _seerrPickerTmdbId = tmdbId;
  _seerrPicker4k = null;

  const overlay   = document.getElementById("seerr-picker-overlay");
  const title     = document.getElementById("seerr-picker-title");
  const loading   = document.getElementById("seerr-picker-loading");
  const form      = document.getElementById("seerr-picker-form");
  const errorEl   = document.getElementById("seerr-picker-error");
  const fourKWrap = document.getElementById("seerr-picker-4k-wrap");
  const fourKBox  = document.getElementById("seerr-picker-4k-checkbox");
  if (!overlay) return;

  title.textContent = mediaType === "tv" ? "Request TV Show" : "Request Movie";
  errorEl.textContent = "";
  fourKBox.checked = false;
  fourKWrap.hidden = true;
  form.hidden = true;
  loading.hidden = false;
  loading.textContent = "Loading…";
  overlay.classList.remove("hidden");

  try {
    const r = await fetchT(`${SEERR_URL}/service/${seerrPickerService()}`, {}, 10000);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const servers = await r.json();
    const regularServer = servers.find(s => !s.is4k && s.isDefault) || servers.find(s => !s.is4k);
    if (!regularServer) {
      loading.textContent = "No server configured for this in Seerr.";
      return;
    }
    await loadSeerrPickerServerDetail(regularServer.id);

    // 4K checkbox only offered when both a 4K server actually exists AND this session
    // has real 4K auto-approve permission for this media type (a session can have
    // regular auto-approve without it — see resolveSeerrCapabilities in server/services/seerr.js).
    const fourKServer = servers.find(s => s.is4k && s.isDefault) || servers.find(s => s.is4k);
    if (fourKServer && canAutoApprove4k(mediaType)) {
      const dr = await fetchT(`${SEERR_URL}/service/${seerrPickerService()}/${fourKServer.id}`, {}, 10000);
      if (dr.ok) {
        const detail = await dr.json();
        _seerrPicker4k = {
          serverId: fourKServer.id,
          profileId: detail.server?.activeProfileId ?? null,
          rootFolder: detail.server?.activeDirectory ?? null,
        };
        // Both fields come straight from Seerr's own default-server settings — if
        // either is somehow missing there's nothing sensible to submit, so the
        // checkbox stays off the table rather than sending a half-formed request.
        if (_seerrPicker4k.profileId == null || !_seerrPicker4k.rootFolder) _seerrPicker4k = null;
      }
    }
    fourKWrap.hidden = !_seerrPicker4k;

    loading.hidden = true;
    form.hidden = false;
  } catch {
    loading.textContent = "Could not reach the server — try again.";
  }
}

// Populates Profile/Root Folder (and, when present, Language Profile) for the default
// (non-4K) server resolved in openSeerrRequestPicker above.
async function loadSeerrPickerServerDetail(serverId) {
  const profileSelect    = document.getElementById("seerr-picker-profile");
  const rootFolderSelect = document.getElementById("seerr-picker-rootfolder");
  const langWrap         = document.getElementById("seerr-picker-lang-wrap");
  const langSelect       = document.getElementById("seerr-picker-lang");
  const errorEl          = document.getElementById("seerr-picker-error");

  try {
    const r = await fetchT(`${SEERR_URL}/service/${seerrPickerService()}/${serverId}`, {}, 10000);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const detail = await r.json();

    profileSelect.innerHTML = "";
    for (const p of detail.profiles ?? []) {
      const opt = document.createElement("option");
      opt.value = String(p.id);
      opt.textContent = p.name;
      profileSelect.appendChild(opt);
    }
    if (detail.server?.activeProfileId != null) profileSelect.value = String(detail.server.activeProfileId);

    rootFolderSelect.innerHTML = "";
    for (const f of detail.rootFolders ?? []) {
      const opt = document.createElement("option");
      opt.value = f.path;
      opt.textContent = f.path;
      rootFolderSelect.appendChild(opt);
    }
    if (detail.server?.activeDirectory) rootFolderSelect.value = detail.server.activeDirectory;

    // Sonarr-only, and only present at all on older/legacy-language-profile Sonarr setups
    // — most current v3 servers report an empty array, so the row stays hidden entirely
    // rather than showing a select with nothing meaningful to pick.
    if (detail.languageProfiles?.length) {
      langSelect.innerHTML = "";
      for (const lp of detail.languageProfiles) {
        const opt = document.createElement("option");
        opt.value = String(lp.id);
        opt.textContent = lp.name;
        langSelect.appendChild(opt);
      }
      if (detail.server?.activeLanguageProfileId != null) langSelect.value = String(detail.server.activeLanguageProfileId);
      langWrap.hidden = false;
    } else {
      langWrap.hidden = true;
      langSelect.innerHTML = "";
    }
  } catch {
    errorEl.textContent = "Could not load profiles/folders for that server.";
  }
}

function closeSeerrRequestPicker() {
  document.getElementById("seerr-picker-overlay")?.classList.add("hidden");
  _seerrPickerBtn = null;
  _seerrPickerMediaType = null;
  _seerrPickerTmdbId = null;
  _seerrPicker4k = null;
}

async function submitSeerrPicker() {
  const submitBtn        = document.getElementById("seerr-picker-submit-btn");
  const errorEl          = document.getElementById("seerr-picker-error");
  const profileSelect    = document.getElementById("seerr-picker-profile");
  const rootFolderSelect = document.getElementById("seerr-picker-rootfolder");
  const langWrap         = document.getElementById("seerr-picker-lang-wrap");
  const langSelect       = document.getElementById("seerr-picker-lang");
  const fourKBox         = document.getElementById("seerr-picker-4k-checkbox");
  if (!_seerrPickerBtn || !_seerrPickerMediaType || _seerrPickerTmdbId == null) return;
  const mediaType = _seerrPickerMediaType, tmdbId = _seerrPickerTmdbId;

  errorEl.textContent = "";
  submitBtn.disabled = true;
  submitBtn.textContent = "Requesting…";
  // The 4K ask rides along on the same call: the proxy fires it as its own separate,
  // best-effort Seerr request after the regular one (handleCreateRequest in
  // server/services/seerr.js). A second call of our own was a duplicate regular request
  // with the 4K server's profile, since the proxy only reads the *4k fields with also4k.
  const want4k = fourKBox.checked && _seerrPicker4k;
  const overrides = {
    profileId: Number(profileSelect.value),
    rootFolder: rootFolderSelect.value,
    ...(!langWrap.hidden && langSelect.value ? { languageProfileId: Number(langSelect.value) } : {}),
    ...(want4k ? {
      also4k: true,
      serverId4k: _seerrPicker4k.serverId,
      profileId4k: _seerrPicker4k.profileId,
      rootFolder4k: _seerrPicker4k.rootFolder,
    } : {}),
  };
  const result = await postSeerrRequest(mediaType, tmdbId, overrides);
  if (!result.ok) {
    submitBtn.disabled = false;
    submitBtn.textContent = "Request";
    errorEl.textContent = result.message || "Request Failed: Try Again";
    return;
  }

  submitBtn.disabled = false;
  submitBtn.textContent = "Request";
  markCardRequested(_seerrPickerBtn);
  closeSeerrRequestPicker();
}

document.addEventListener("DOMContentLoaded", () => {
  document.getElementById("seerr-picker-submit-btn")?.addEventListener("click", submitSeerrPicker);
  document.getElementById("seerr-picker-cancel-btn")?.addEventListener("click", closeSeerrRequestPicker);
  document.getElementById("seerr-picker-close")?.addEventListener("click", closeSeerrRequestPicker);
  document.getElementById("seerr-picker-overlay")?.addEventListener("click", e => {
    if (e.target.id === "seerr-picker-overlay") closeSeerrRequestPicker();
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && !document.getElementById("seerr-picker-overlay")?.classList.contains("hidden")) {
      closeSeerrRequestPicker();
    }
  });
});
