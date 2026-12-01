// ════════════════════════════════════════════════════════════════════
// APPS EDITOR (/admin → Apps) — every app on the dashboard, grouped by what it is:
// requesters, players, stats, other apps. Each is a one-line summary (what it is, where
// it shows, whether it's connected or live) that opens into its settings: the card, the
// connection (a built-in's lives in Settings, a known app's with the app), live activity
// (pairing, a feed, or push), and "open media with it". Apps can also be imported from
// another dashboard's config. Server side: server/routes/customLinks.js, lib/apps.js.
//
// Uses apiGet/apiPost (js/admin/api.js) and escapeHtml (js/admin/util.js).
// ════════════════════════════════════════════════════════════════════
const AppsEditor = (() => {
  const ROLES = [
    { id: 'requester', title: 'Requesters', icon: 'ti-message-plus', blurb: 'Where people ask for new things: films and shows, audiobooks, songs.', add: 'Add a requester' },
    { id: 'player', title: 'Players', icon: 'ti-player-play', blurb: "Where people watch and listen. Players that report what's playing join the waveform, the now-playing bar and the map.", add: 'Add a player' },
    { id: 'stats', title: 'Stats', icon: 'ti-chart-bar', blurb: 'Viewing and listening history for Activity Insights and the heatmap. With none, those are hidden.', add: 'Add a stats app' },
    { id: 'link', title: 'Other apps', icon: 'ti-apps', blurb: 'Anything else worth a card or a bottom-bar link.', add: 'Add an app' },
  ];
  const PLACEMENTS = [['card', 'Request row'], ['watch', 'Watch & Listen'], ['bookmark', 'Bottom bar'], ['none', 'No card']];
  const DEFAULT_PLACEMENT = { requester: 'card', player: 'watch', stats: 'none', link: 'bookmark' };
  const NAMES = {
    seerr: 'Seerr', plex: 'Plex', jellyfin: 'Jellyfin', abs: 'AudioBookShelf', llibro: 'Llibro', tautulli: 'Tautulli', jellystat: 'Jellystat',
    subsonic: 'Subsonic server', emby: 'Emby', djllama: 'DJ Llama', llamaamp: 'LlamaAmp', mealie: 'Mealie',
  };
  const ADAPTER_KINDS = ['subsonic', 'emby'];
  const KEY_FIELD = { plex: 'token' }; // what registry.testService calls a service's key
  const LOGO_FILES = { plex: 'plex', jellyfin: 'jellyfin', abs: 'audiobookshelf' };
  const ICONS = { seerr: 'device-tv', llibro: 'headphones', djllama: 'playlist', mealie: 'tools-kitchen-2', tautulli: 'chart-bar', jellystat: 'chart-bar', llamaamp: 'music' };

  let apps = [], known = {}, builtins = {}, services = {}, colorMode = 'theme', colorModeLocked = false;
  let conns = {};           // service -> pending connection edits for built-ins
  let dirty = false;
  const open = new Set();   // keys of expanded entries
  let adding = null;        // role whose "add" picker is showing
  let nextKey = 1;
  let root = null;

  const $ = (sel, el = root) => el.querySelector(sel);
  const esc = escapeHtml;
  const keyOf = (a) => a.id || (a._k ||= `new-${nextKey++}`);
  const host = (u) => { try { return new URL(u).host; } catch { return ''; } };
  const roleOf = (a) => (a.service && builtins[a.service]?.role) || (a.kind && known[a.kind]?.role) || a.role || 'link';
  const kindName = (a) => NAMES[a.service || a.kind] || '';
  const hasKindConn = (a) => !!(a.kind && known[a.kind]?.connection);
  const hasFeed = (a) => !a.service && !ADAPTER_KINDS.includes(a.kind) && roleOf(a) === 'player';

  function logoHtml(a, size = 26) {
    const l = a.logo || '';
    let m;
    if ((m = /^(di|si):([a-z0-9-]+)$/.exec(l))) return `<img src="/api/app-icon/${m[1]}/${m[2]}.svg" alt="" width="${size}" height="${size}">`;
    if ((m = /^file:([a-f0-9-]{36}\.(?:png|jpg|webp|svg))$/.exec(l))) return `<img src="/api/app-icon/file/${m[1]}" alt="" width="${size}" height="${size}" style="object-fit:contain">`;
    if (l === 'site') return a.url ? `<img src="/admin/api/app-icons/site?url=${encodeURIComponent(a.url)}" alt="" width="${size}" height="${size}" data-broken-icon>` : '<i class="ti ti-world"></i>';
    if ((m = /^mdi:([a-z0-9-]+)$/.exec(l))) return `<i class="mdi mdi-${m[1]}"></i>`;
    const f = LOGO_FILES[a.service || a.kind];
    if (f) return `<img src="assets/img/logos/${f}.svg" alt="" width="${size}" height="${size}">`;
    return `<i class="ti ti-${ICONS[a.service || a.kind] || ROLES.find((r) => r.id === roleOf(a)).icon.replace('ti-', '')}"></i>`;
  }

  // ── Status chips ───────────────────────────────────────────────────
  function serviceConnected(a) { return !!services[a.service]?.configured; }
  function liveChip(a) {
    if (['plex', 'jellyfin', 'abs'].includes(a.service)) return serviceConnected(a) ? ['ok', 'Live · built in'] : ['warn', 'Needs address & key'];
    const st = a.liveStatus;
    if (ADAPTER_KINDS.includes(a.kind)) {
      if (!(a.connection?.url && a.connection.keySet)) return ['warn', 'Needs address & key'];
      if (st && !st.ok) return ['bad', 'Live · not answering'];
      return ['ok', st ? `Live · ${st.sessions} playing` : 'Live · connected'];
    }
    if (a.activity?.mode === 'push') return st?.pushedAt ? ['ok', `Live · ${st.sessions} playing`] : ['warn', 'Live · waiting for updates'];
    if (st?.ok) return ['ok', `Live · ${st.sessions} playing`];
    if (st && !st.ok) return ['bad', 'Live · not answering'];
    if (a.activity?.url) return a.activity.keySet ? ['warn', 'Live · waiting'] : ['warn', 'Live · pair it'];
    return ['off', 'No live activity'];
  }
  function chips(a) {
    const out = [];
    out.push(a.hidden ? ['off', 'Off'] : ['place', PLACEMENTS.find(([v]) => v === a.placement)?.[1] || '']);
    if (roleOf(a) === 'player') out.push(liveChip(a));
    else if (a.service) out.push(serviceConnected(a) ? ['ok', 'Connected'] : ['warn', 'Needs address & key']);
    else if (hasKindConn(a)) out.push(a.connection?.url && a.connection.keySet ? ['ok', 'Connected'] : ['warn', 'Needs address & key']);
    if (a.service) out.push(['tag', 'Built in']);
    else if (a.kind) out.push(['tag', NAMES[a.kind] || a.kind]);
    return out.map(([c, t]) => `<span class="chip chip-${c}">${esc(t)}</span>`).join('');
  }
  function feedText(a) {
    const st = a.liveStatus;
    if (a.activity?.mode === 'push') return st?.pushedAt ? `Receiving updates: ${st.sessions} playing now.` : 'Waiting for its first update.';
    if (st) return st.ok ? `Connected: ${st.sessions} playing now.` : `Not answering: ${st.error || 'unknown error'}.`;
    if (a.activity?.url) return a.activity.keySet ? 'Saved; waiting for its first answer.' : "It reports what's playing: pair it with a code from the app.";
    return a.id ? "Checked when you save: apps that report what's playing are found automatically." : "Save it first; Marquee then checks whether it reports what's playing.";
  }

  // ── Sections ───────────────────────────────────────────────────────
  function serviceConnHtml(a) {
    const s = services[a.service];
    if (!s) return '';
    const c = conns[a.service] || {};
    const field = (name, label, ph, type = 'text') => {
      const f = s[name];
      if (!f) return '';
      const env = f.source === 'env';
      const val = name === 'key' ? '' : (c[name] ?? f.value ?? '');
      const placeholder = name === 'key' ? (c.key ? 'Entered (saved when you press Save)' : f.set ? 'Saved (leave blank to keep)' : ph) : ph;
      return `<label>${label}${env ? ' <span class="env-note">· set by the environment</span>' : ''}
        <input type="${type}" data-c="${name}" value="${esc(val)}" placeholder="${esc(placeholder)}" autocomplete="off"${env ? ' disabled' : ''}></label>`;
    };
    return `<section class="app-sec">
      <h3>Connection</h3>
      <p class="hint">${esc(s.note || '')} Kept on the server; an internal address is fine.</p>
      <div class="app-grid">
        ${field('url', 'Server address', 'http://192.168.0.10:8080')}
        ${field('key', a.service === 'plex' ? 'Token' : 'API key', a.service === 'plex' ? 'X-Plex-Token' : 'API key', 'password')}
        ${s.publicUrl ? field('publicUrl', 'Public address (for its card and links)', 'https://…') : ''}
      </div>
      <div class="inline"><button type="button" class="secondary" data-test-service>Test</button><span class="test-out" data-test-out></span>
        ${s.configured ? '<button type="button" class="secondary" data-disconnect style="margin-left:auto">Disconnect</button>' : ''}</div>
    </section>`;
  }
  function kindConnHtml(a) {
    const kind = a.kind;
    return `<section class="app-sec">
      <h3>Connection</h3>
      <p class="hint">How Marquee reaches ${esc(NAMES[kind])}. Kept on the server; an internal address is fine.</p>
      <div class="app-grid">
        <label>Server address <input type="text" data-f="connUrl" value="${esc(a.connection?.url || '')}" placeholder="http://192.168.0.10:4533"></label>
        ${kind === 'subsonic' ? `<label>Username <input type="text" data-f="connUser" value="${esc(a.connection?.user || '')}" autocomplete="off" placeholder="An account on it (an admin sees everyone)"></label>` : ''}
        <label>${kind === 'subsonic' ? 'Password' : 'API key'} <input type="password" data-f="connKey" autocomplete="off" placeholder="${a.connection?.key ? 'Entered (saved when you press Save)' : a.connection?.keySet ? 'Saved (leave blank to keep)' : kind === 'subsonic' ? 'Password' : 'API key'}"></label>
      </div>
      <div class="inline"><button type="button" class="secondary" data-test-kind>Test</button><span class="test-out" data-test-out></span></div>
    </section>`;
  }
  function feedHtml(a) {
    const push = a.activity?.mode === 'push';
    return `<section class="app-sec">
      <h3>Live activity</h3>
      <p class="hint" data-feed-status>${esc(feedText(a))}</p>
      ${a.id ? `<div class="inline"><input type="text" data-pair-code placeholder="Pairing code from the app (LlamaAmp: Settings → Dashboards)" autocomplete="off" maxlength="20"><button type="button" class="secondary" data-pair>Pair</button></div>` : ''}
      <details class="more"${push || (a.activity?.url && !a.activity?.keySet) ? ' open' : ''}><summary>Set it up by hand</summary>
        <div class="inline mode-pick">
          <label class="app-hide"><input type="radio" name="mode-${esc(keyOf(a))}" data-f="mode" value="feed"${push ? '' : ' checked'}> Marquee reads its feed</label>
          <label class="app-hide"><input type="radio" name="mode-${esc(keyOf(a))}" data-f="mode" value="push"${push ? ' checked' : ''}> It sends updates to Marquee</label>
        </div>
        ${push ? `<p class="hint">It POSTs <code>{"sessions":[{"user","title","subtitle","type","state","position","duration","client","device","ip"}]}</code> to the webhook below whenever playback changes (an empty list when nothing plays). Updates older than 3 minutes are dropped. Format: <a href="https://github.com/jbuxxy/marquee/blob/main/docs/ACTIVITY.md" target="_blank" rel="noopener">docs/ACTIVITY.md</a>.</p>` : `
        <div class="app-grid">
          <label>Feed address <input type="text" data-f="activityUrl" value="${esc(a.activity?.url || '')}" placeholder="https://app.example.com/api/now-playing"></label>
          <label>Key <input type="password" data-f="activityKey" autocomplete="off" placeholder="${a.activity?.key ? 'Entered (saved when you press Save)' : a.activity?.keySet ? 'Saved (leave blank to keep)' : 'Bearer token'}"></label>
        </div>
        <div class="inline"><button type="button" class="secondary" data-detect>Look for its feed</button></div>`}
        ${a.activity?.hookPath ? `<label>Webhook (the app calls it when playback changes${push ? '' : ', so updates are instant'}) <input type="text" readonly value="${esc(location.origin + a.activity.hookPath)}" data-select></label>` : push ? '<p class="hint">Save to get its webhook address.</p>' : ''}
      </details>
    </section>`;
  }

  // ── One entry ──────────────────────────────────────────────────────
  function itemHtml(a, i) {
    const k = keyOf(a);
    const isOpen = open.has(k);
    const color = a.color || a.logoColor || builtins[a.service]?.color || known[a.kind]?.color || '#29abe2';
    const role = roleOf(a);
    const ow = a.openWith || {};
    const where = host(a.url) || (a.service ? (services[a.service]?.publicUrl?.value ? host(services[a.service].publicUrl.value) : 'its public address') : 'no address yet');
    return `
    <div class="app-item${a.hidden ? ' is-off' : ''}${isOpen ? ' is-open' : ''}" data-i="${i}">
      <div class="app-sum">
        <span class="app-order"><button type="button" class="app-move" data-move="-1" aria-label="Move up"><i class="ti ti-chevron-up"></i></button><button type="button" class="app-move" data-move="1" aria-label="Move down"><i class="ti ti-chevron-down"></i></button></span>
        <span class="app-ico" style="--c:${esc(color)}">${logoHtml(a)}</span>
        <button type="button" class="app-name" data-toggle>
          <strong>${esc(a.label || 'New app')}</strong>
          <span>${esc(where)}${kindName(a) && kindName(a) !== a.label ? ` · ${esc(kindName(a))}` : ''}</span>
        </button>
        <span class="app-chips">${chips(a)}</span>
        <label class="switch" title="${a.hidden ? 'Off: not on the page' : 'On'}"><input type="checkbox" data-f="on"${a.hidden ? '' : ' checked'}><span></span></label>
        <button type="button" class="app-caret" data-toggle aria-label="Settings"><i class="ti ti-chevron-down"></i></button>
      </div>
      ${isOpen ? `<div class="app-body">
        <section class="app-sec">
          <h3>Card</h3>
          <div class="app-grid">
            <label>Name <input type="text" data-f="label" value="${esc(a.label)}" placeholder="Name"></label>
            <label>Address <input type="text" data-f="url" value="${esc(a.url)}" placeholder="${a.service ? (services[a.service]?.publicUrl ? 'Default: its public address' : 'https://…') : 'https://…'}"></label>
            <label class="span2">Description <input type="text" data-f="description" value="${esc(a.description || '')}" placeholder="One line on its card (optional)" maxlength="80"></label>
            <label>Shows in <select data-f="placement">${PLACEMENTS.map(([v, t]) => `<option value="${v}"${a.placement === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
            ${a.service || a.kind ? `<label>What it is <input type="text" value="${esc(ROLES.find((r) => r.id === role).title.replace(/s$/, ''))}" readonly></label>`
              : `<label>What it is <select data-f="role">${ROLES.map((r) => `<option value="${r.id}"${role === r.id ? ' selected' : ''}>${r.title.replace(/s$/, '')}</option>`).join('')}</select></label>`}
            <label>Logo
              <span class="inline"><span class="logo-now" style="--c:${esc(color)}">${logoHtml(a, 22)}</span><input type="text" data-f="logo" value="${esc(a.logo || '')}" placeholder="Default" title="di:name (Dashboard Icons), si:name (Simple Icons), mdi:name, site, or an uploaded image"><button type="button" class="secondary" data-logo-search>Find</button><label class="secondary upload-btn" title="Your own image: PNG, JPEG, WebP or SVG, up to 512 KB">Upload<input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" data-logo-upload hidden></label></span>
            </label>
            <label>Color
              <span class="inline"><input type="color" data-f="colorPicker" value="${esc(color)}"><input type="text" data-f="color" value="${esc(a.color || '')}" placeholder="${a.logoColor ? `auto · ${esc(a.logoColor)}` : 'auto'}"></span>
              <small>${colorMode === 'theme' ? 'Theme colors are on: this is used when App colors are.' : 'Used everywhere it appears.'}</small>
            </label>
          </div>
          <div class="logo-search" hidden><input type="text" class="logo-search-input" placeholder="Search logos (e.g. mealie)"><div class="logo-search-results"></div></div>
        </section>
        ${a.service ? serviceConnHtml(a) : hasKindConn(a) ? kindConnHtml(a) : ''}
        ${hasFeed(a) ? feedHtml(a) : ''}
        ${role === 'player' && !a.service ? `<section class="app-sec">
          <h3>Open media with it</h3>
          <p class="hint">Audiobook and music links on the page open here. Paths after its address: <code>{absItemId}</code>, <code>{plexAlbumId}</code>, <code>{plexItemId}</code>. LlamaAmp: <code>/books/abs/{absItemId}</code>, <code>/albums/{plexAlbumId}</code>.</p>
          <div class="app-grid">
            <label>Audiobooks <input type="text" data-f="openAudiobook" value="${esc(ow.audiobook || '')}" placeholder="/books/abs/{absItemId}"></label>
            <label>Music <input type="text" data-f="openMusic" value="${esc(ow.music || '')}" placeholder="/albums/{plexAlbumId}"></label>
          </div>
        </section>` : ''}
        ${a.service && a.id ? '' : `<div class="app-foot"><button type="button" class="danger" data-remove><i class="ti ti-trash"></i> Remove ${esc(a.label || 'this app')}</button></div>`}
      </div>` : ''}
    </div>`;
  }

  // ── Groups ─────────────────────────────────────────────────────────
  function addOptions(role) {
    const presentKinds = new Set(apps.map((a) => a.kind).filter(Boolean));
    const presentServices = new Set(apps.map((a) => a.service).filter(Boolean));
    const opts = [];
    for (const [k, d] of Object.entries(builtins)) {
      if (d.role === role && !presentServices.has(k)) opts.push({ service: k, label: NAMES[k], note: services[k]?.note || '', logo: d.logo || '' });
    }
    for (const [k, d] of Object.entries(known)) {
      if (d.role === role && !presentKinds.has(k)) opts.push({ kind: k, label: NAMES[k] || d.label, note: d.note || '', logo: d.logo || '' });
    }
    return opts;
  }
  function render() {
    $('#groups').innerHTML = ROLES.map((r) => {
      const items = apps.map((a, i) => [a, i]).filter(([a]) => roleOf(a) === r.id);
      const opts = adding === r.id ? addOptions(r.id) : [];
      return `
      <section class="app-group" data-role="${r.id}">
        <div class="group-head"><i class="ti ${r.icon}"></i><div><h2>${r.title}</h2><p>${r.blurb}</p></div></div>
        <div class="group-items">${items.length ? items.map(([a, i]) => itemHtml(a, i)).join('') : '<p class="empty">None yet.</p>'}</div>
        ${adding === r.id ? `<div class="add-pick">
          ${opts.map((o) => `<button type="button" class="add-opt" data-add="${esc(o.service || o.kind)}" data-add-type="${o.service ? 'service' : 'kind'}"><span class="app-ico">${logoHtml(o)}</span><span><strong>${esc(o.label)}</strong><small>${esc(o.note)}</small></span></button>`).join('')}
          <button type="button" class="add-opt" data-add="custom" data-role="${r.id}"><span class="app-ico"><i class="ti ti-plus"></i></span><span><strong>Something else</strong><small>Any app with an address${r.id === 'player' ? "; Marquee checks whether it reports what's playing" : ''}.</small></span></button>
          <button type="button" class="secondary" data-add-cancel>Cancel</button>
        </div>` : `<button type="button" class="secondary add-btn" data-add-open="${r.id}"><i class="ti ti-plus"></i> ${r.add}</button>`}
      </section>`;
    }).join('');
    root.querySelectorAll('img[data-broken-icon]').forEach((img) => img.addEventListener('error', () => img.replaceWith(Object.assign(document.createElement('i'), { className: 'ti ti-world' })), { once: true }));
    SaveBar.update();
  }

  // Form → state (keeps edits across re-renders).
  function readRows() {
    root.querySelectorAll('.app-item').forEach((row) => {
      const a = apps[+row.dataset.i];
      const f = (n) => row.querySelector(`[data-f="${n}"]`);
      const v = (n) => f(n)?.value.trim();
      a.hidden = !f('on').checked;
      if (!f('label')) return; // collapsed
      a.label = v('label'); a.url = v('url'); a.placement = v('placement');
      a.description = v('description'); a.logo = v('logo'); a.color = v('color');
      if (f('role')) a.role = v('role');
      // Key fields re-render empty (never echoed back), so a blank one keeps what was typed.
      if (f('connUrl')) a.connection = { ...(a.connection || {}), url: v('connUrl'), key: v('connKey') || a.connection?.key || '', ...(f('connUser') ? { user: v('connUser') } : {}) };
      if (f('openAudiobook')) a.openWith = { audiobook: v('openAudiobook'), music: v('openMusic') };
      const mode = row.querySelector('[data-f="mode"]:checked')?.value;
      if (mode === 'push') a.activity = { ...(a.activity || {}), mode: 'push', url: '' };
      else if (f('activityUrl')) a.activity = { ...(a.activity || {}), mode: 'feed', url: v('activityUrl'), key: v('activityKey') || a.activity?.key || '' };
      else if (mode === 'feed' && a.activity?.mode === 'push') a.activity = { mode: 'feed', url: '' };
      if (a.service) {
        const c = {};
        row.querySelectorAll('[data-c]').forEach((inp) => {
          if (inp.disabled || (inp.dataset.c === 'key' && !inp.value.trim())) return;
          c[inp.dataset.c] = inp.value.trim();
        });
        if (Object.keys(c).length) conns[a.service] = { ...(conns[a.service] || {}), ...c };
      }
    });
  }
  const strip = (list) => list.map(({ _k, liveStatus, logoColor, ...a }) => a);
  // Only connections the admin actually changed are sent (blank keys keep the saved one).
  function changedConnections() {
    const out = {};
    for (const [svc, c] of Object.entries(conns)) {
      const s = services[svc];
      if (!s) continue;
      if (c.disconnect) { out[svc] = { disconnect: true }; continue; }
      const diff = {};
      for (const f of ['url', 'publicUrl']) if (c[f] !== undefined && c[f] !== (s[f]?.value || '')) diff[f] = c[f];
      if (c.key) diff.key = c.key;
      if (Object.keys(diff).length) out[svc] = diff;
    }
    return out;
  }

  function markDirty() { dirty = true; SaveBar.update(); }

  // ── Events ─────────────────────────────────────────────────────────
  async function onClick(e) {
    const btn = e.target.closest('button');
    if (!btn || !root.contains(btn)) return;
    const row = btn.closest('.app-item');
    const a = row ? apps[+row.dataset.i] : null;
    if (btn.hasAttribute('data-toggle') && a) {
      readRows();
      const k = keyOf(a);
      open.has(k) ? open.delete(k) : open.add(k);
      render();
    } else if (btn.dataset.move && a) {
      readRows();
      // Swap with the neighbor in the same group (the page keeps one order).
      const role = roleOf(a), dir = +btn.dataset.move;
      const i = +row.dataset.i;
      let j = i + dir;
      while (j >= 0 && j < apps.length && roleOf(apps[j]) !== role) j += dir;
      if (j >= 0 && j < apps.length) { [apps[i], apps[j]] = [apps[j], apps[i]]; markDirty(); render(); }
    } else if (btn.hasAttribute('data-remove') && a) {
      if (!confirm(`Remove ${a.label || 'this app'}? (Saved when you press Save.)`)) return;
      readRows();
      apps.splice(+row.dataset.i, 1);
      if (a.service) delete conns[a.service];
      markDirty();
      render();
    } else if (btn.dataset.addOpen) {
      readRows(); adding = btn.dataset.addOpen; render();
    } else if (btn.hasAttribute('data-add-cancel')) {
      adding = null; render();
    } else if (btn.dataset.add) {
      readRows();
      const k = btn.dataset.add;
      let app;
      if (btn.dataset.addType === 'service') {
        const d = builtins[k];
        app = { service: k, label: d.label, description: d.description || '', placement: d.placement, logo: d.logo || '', color: '', url: '' };
      } else if (btn.dataset.addType === 'kind') {
        const d = known[k];
        app = { kind: k, label: d.label, description: d.description || '', placement: d.placement, logo: d.logo || '', color: '', url: '' };
      } else {
        const role = btn.dataset.role;
        app = { role, label: '', description: '', placement: DEFAULT_PLACEMENT[role], logo: '', color: '', url: '' };
      }
      apps.push(app);
      open.add(keyOf(app));
      adding = null;
      markDirty();
      render();
      $(`.app-item[data-i="${apps.length - 1}"] ${app.service ? '[data-c=url]' : app.kind ? '[data-f=url]' : '[data-f=label]'}`)?.focus();
    } else if (btn.hasAttribute('data-logo-search') && row) {
      const box = $('.logo-search', row);
      box.hidden = !box.hidden;
      if (!box.hidden) { const inp = $('.logo-search-input', box); inp.value ||= $('[data-f=label]', row).value; inp.focus(); search(row); }
    } else if (btn.dataset.pick && row) {
      readRows();
      a.logo = btn.dataset.pick;
      if (btn.dataset.color && !a.color) a.color = btn.dataset.color;
      markDirty();
      render();
    } else if (btn.hasAttribute('data-test-service') && a) {
      const out = $('[data-test-out]', row);
      const body = {};
      row.querySelectorAll('[data-c]').forEach((inp) => {
        if (inp.disabled || !inp.value.trim() || inp.dataset.c === 'publicUrl') return;
        body[inp.dataset.c === 'key' ? (KEY_FIELD[a.service] || 'apiKey') : inp.dataset.c] = inp.value.trim();
      });
      const typedKey = conns[a.service]?.key;
      if (typedKey && !body[KEY_FIELD[a.service] || 'apiKey']) body[KEY_FIELD[a.service] || 'apiKey'] = typedKey;
      testOut(out, () => apiPost(`/admin/api/test/${a.service}`, body));
    } else if (btn.hasAttribute('data-test-kind') && a) {
      const out = $('[data-test-out]', row);
      const v = (n) => $(`[data-f=${n}]`, row)?.value.trim() || '';
      testOut(out, () => apiPost('/admin/api/apps/test', { id: a.id, kind: a.kind, url: v('connUrl'), user: v('connUser'), key: v('connKey') || a.connection?.key || '' }));
    } else if (btn.hasAttribute('data-disconnect') && a) {
      if (!confirm(`Disconnect ${NAMES[a.service]}? Its address and key are cleared when you save.`)) return;
      readRows();
      conns[a.service] = { disconnect: true };
      a.hidden = true;
      markDirty();
      render();
    } else if (btn.hasAttribute('data-pair') && a) {
      const out = $('[data-feed-status]', row);
      const code = $('[data-pair-code]', row).value.trim();
      if (!code) { out.textContent = 'Enter the code the app shows.'; return; }
      if (dirty && !confirm('Pairing saves nothing else: your other unsaved changes stay unsaved. Pair now?')) return;
      out.textContent = 'Pairing…';
      try {
        await apiPost('/admin/api/apps/pair', { id: a.id, code });
        await load({ keepOpen: true });
        SaveBar.flash(`${a.label} is paired: its listeners show on the page now.`);
      } catch (err) { out.textContent = err.message; }
    } else if (btn.hasAttribute('data-detect') && row) {
      const out = $('[data-feed-status]', row);
      const url = $('[data-f=url]', row).value.trim();
      if (!url) { out.textContent = 'Enter its address first.'; return; }
      out.textContent = 'Looking…';
      try {
        const r = await apiGet(`/admin/api/apps/detect-activity?url=${encodeURIComponent(url)}`);
        if (r.feed) {
          $('[data-f=activityUrl]', row).value = r.feed;
          markDirty();
          out.textContent = r.pair ? 'Found it: save, then pair it with a code from the app.' : 'Found its feed: enter its key (if it needs one), then save.';
        } else out.textContent = "It doesn't report what's playing (no /.well-known/now-playing).";
      } catch (err) { out.textContent = err.message; }
    } else if (btn.id === 'apps-export') {
      readRows();
      const blob = new Blob([JSON.stringify({ apps: strip(apps).map(({ activity, connection, ...x }) => x) }, null, 2)], { type: 'application/json' });
      const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'marquee-apps.json' });
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }
  }

  async function testOut(out, fn) {
    out.className = 'test-out';
    out.textContent = 'Testing…';
    try {
      const r = await fn();
      out.textContent = r.ok ? 'Connected' : `Failed${r.error ? `: ${r.error}` : r.status ? `: HTTP ${r.status}` : ''}`;
      out.className = `test-out ${r.ok ? 'ok' : 'fail'}`;
    } catch (err) { out.textContent = err.message; out.className = 'test-out fail'; }
  }

  function onInput(e) {
    const row = e.target.closest('.app-item');
    if (!row) return;
    if (e.target.matches('[data-f=colorPicker]')) $('[data-f=color]', row).value = e.target.value;
    if (e.target.matches('[data-f=color]') && /^#[0-9a-f]{6}$/i.test(e.target.value)) $('[data-f=colorPicker]', row).value = e.target.value;
    if (e.target.matches('.logo-search-input')) { clearTimeout(row._t); row._t = setTimeout(() => search(row), 250); }
    if (e.target.matches('[data-f], [data-c]')) markDirty();
  }
  async function onChange(e) {
    if (e.target.matches('[data-logo-upload]')) {
      const row = e.target.closest('.app-item');
      const file = e.target.files[0];
      if (!row || !file) return;
      if (file.size > 512 * 1024) { SaveBar.flash('Logos can be up to 512 KB.'); return; }
      try {
        const data = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(file); });
        const { logo } = await apiPost('/admin/api/app-icons/upload', { data });
        readRows();
        apps[+row.dataset.i].logo = logo;
        markDirty();
        render();
      } catch (err) { SaveBar.flash(`Not uploaded: ${err.message}`); }
      return;
    }
    if (e.target.matches('[data-f="on"], [data-f="role"], [data-f="placement"], [data-f="mode"]')) { markDirty(); readRows(); render(); return; }
    if (!e.target.matches('input[name="colorMode"]')) return;
    try {
      await apiPost('/admin/api/settings', { site: { colorMode: e.target.value } });
      colorMode = e.target.value;
      readRows();
      render();
      SaveBar.flash('Color setting saved.');
    } catch (err) { SaveBar.flash(`Not saved: ${err.message}`); }
  }

  async function search(row) {
    const q = $('.logo-search-input', row).value.trim();
    const out = $('.logo-search-results', row);
    const url = $('[data-f=url]', row)?.value.trim();
    const own = `<button type="button" class="logo-pick" data-pick="site" title="The icon its website uses">${/^https?:\/\//.test(url || '') ? `<img src="/admin/api/app-icons/site?url=${encodeURIComponent(url)}" alt="" width="26" height="26" data-broken-icon>` : '<i class="ti ti-world"></i>'}<span>Its own icon</span></button>`;
    if (!q) { out.innerHTML = own; return; }
    try {
      const { results } = await apiGet(`/admin/api/app-icons/search?q=${encodeURIComponent(q)}`);
      out.innerHTML = own + results.map((r) => `<button type="button" class="logo-pick" data-pick="${esc(r.logo)}" data-color="${esc(r.color || '')}" title="${esc(r.label)}">${logoHtml({ logo: r.logo })}<span>${esc(r.label)}</span></button>`).join('');
    } catch { out.innerHTML = own; }
    out.querySelectorAll('img[data-broken-icon]').forEach((img) => img.addEventListener('error', () => { img.closest('button').querySelector('img').replaceWith(Object.assign(document.createElement('i'), { className: 'ti ti-world' })); }, { once: true }));
  }

  // ── Save / load ────────────────────────────────────────────────────
  async function save() {
    readRows();
    const sent = strip(apps);
    const r = await apiPost('/admin/api/custom-links', { links: sent, connections: changedConnections() });
    const dropped = sent.filter((x) => x.label && (x.url || x.service)).length - r.links.length;
    await load({ keepOpen: true });
    return dropped > 0 ? 'Saved. Entries without a name and address were left out.' : 'Saved. The page shows it on its next load.';
  }

  async function load({ keepOpen = false } = {}) {
    const r = await apiGet('/admin/api/custom-links');
    apps = r.links; known = r.known || {}; builtins = r.builtins || {}; services = r.services || {};
    colorMode = r.colorMode === 'app' ? 'app' : 'theme';
    colorModeLocked = !!r.colorModeLocked;
    conns = {};
    dirty = false;
    if (!keepOpen) open.clear();
    root.querySelectorAll('input[name="colorMode"]').forEach((el) => { el.checked = el.value === colorMode; el.disabled = colorModeLocked; });
    render();
  }

  function mount(el) {
    root = el;
    root.innerHTML = `
      <div class="color-modes" role="radiogroup" aria-label="Colors">
        <label class="color-mode"><input type="radio" name="colorMode" value="theme"><span><strong>Theme colors</strong><small>Cards, waves and the now-playing bar follow the theme you're viewing; apps get colors made from its palette.</small></span></label>
        <label class="color-mode"><input type="radio" name="colorMode" value="app"><span><strong>App colors</strong><small>Each app keeps its own color everywhere: the one you pick, or the one taken from its logo.</small></span></label>
      </div>
      <div class="editor-top">
        <button type="button" class="secondary" id="apps-import-open"><i class="ti ti-file-import"></i> Import from another dashboard</button>
        <button type="button" class="secondary" id="apps-export"><i class="ti ti-file-export"></i> Export apps</button>
      </div>
      <div class="import-box" id="apps-import" hidden></div>
      <div id="groups"></div>`;
    root.addEventListener('click', onClick);
    root.addEventListener('input', onInput);
    root.addEventListener('change', onChange);
    root.addEventListener('focusin', (e) => { if (e.target.matches('[data-select]')) e.target.select(); });
    SaveBar.register('apps', { isDirty: () => dirty, save, discard: () => load() });
    AppsImport.mount($('#apps-import'), $('#apps-import-open'), () => load());
    return load();
  }

  return { mount, logoHtml: (a) => logoHtml(a), names: NAMES };
})();

// ── Import from another dashboard ──────────────────────────────────────
const AppsImport = (() => {
  const FORMATS = [['', 'Detect it'], ['homepage', 'Homepage (services.yaml or bookmarks.yaml)'], ['dashy', 'Dashy (conf.yml)'], ['homarr', 'Homarr (export)'], ['apps', 'Marquee apps (JSON)']];
  const PLACEMENTS = [['card', 'Request row'], ['watch', 'Watch & Listen'], ['bookmark', 'Bottom bar'], ['none', 'No card']];
  let box, found = null, lastText = '', lastFormat = '', onDone = null;
  const esc = escapeHtml;

  function shell() {
    box.innerHTML = `
      <p class="hint">Paste a config from another dashboard, or choose the file. You'll see what was found before anything is added. Apps it recognizes (Tautulli, Emby, Navidrome…) arrive with their connection; keys written as <code>{{HOMEPAGE_VAR_…}}</code> aren't imported.</p>
      <div class="app-grid">
        <label>From <select data-imp="format">${FORMATS.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>
        <label>File <input type="file" data-imp="file" accept=".yaml,.yml,.json,application/json,text/yaml"></label>
      </div>
      <label>Config <textarea data-imp="text" spellcheck="false" placeholder="- Media:&#10;    - Jellyfin:&#10;        href: https://jellyfin.example.com&#10;        icon: jellyfin.png"></textarea></label>
      <div class="import-actions"><button type="button" data-imp-preview>Preview</button><button type="button" class="secondary" data-imp-close>Close</button><span class="status-text" data-imp-status></span></div>
      <div data-imp-results></div>`;
  }

  function table() {
    const names = AppsEditor.names;
    return `
      <table class="import-table">
        <thead><tr><th><input type="checkbox" data-imp-all checked aria-label="All"></th><th></th><th>Name</th><th class="col-group">Group</th><th class="col-kind">What it is</th><th>Shows in</th><th></th></tr></thead>
        <tbody>${found.apps.map((p, i) => `
          <tr class="${p.duplicate ? 'is-dup' : ''}" data-row="${i}">
            <td><input type="checkbox" data-pick${p.duplicate ? ' disabled' : ' checked'}></td>
            <td><span class="app-ico">${AppsEditor.logoHtml(p)}</span></td>
            <td><input type="text" data-label value="${esc(p.label)}"><small class="status-text">${esc(p.url.replace(/^https?:\/\//, ''))}</small></td>
            <td class="col-group">${esc(p.group || '')}</td>
            <td class="col-kind">${esc(names[p.service || p.kind] || { requester: 'Requester', player: 'Player', stats: 'Stats', link: 'Other app' }[p.role] || '')}</td>
            <td><select data-placement>${PLACEMENTS.map(([v, t]) => `<option value="${v}"${p.placement === v ? ' selected' : ''}>${t}</option>`).join('')}</select></td>
            <td>${p.duplicate ? `<span class="chip chip-off">${esc(p.duplicate)}</span>` : p.connects ? '<span class="chip chip-ok">connects the one you have</span>' : p.upgrades ? `<span class="chip chip-tag">becomes ${esc(names[p.kind] || p.kind)}</span>` : p.needs === 'key' ? '<span class="chip chip-warn">add its key after</span>' : p.connection?.keySet ? '<span class="chip chip-ok">with its key</span>' : ''}</td>
          </tr>`).join('')}</tbody>
      </table>
      <div class="import-actions"><button type="button" data-imp-go>Add selected</button><span class="status-text" data-imp-count></span></div>`;
  }

  async function onClick(e) {
    const btn = e.target.closest('button');
    if (!btn) return;
    const status = box.querySelector('[data-imp-status]');
    if (btn.hasAttribute('data-imp-close')) { box.hidden = true; return; }
    if (btn.hasAttribute('data-imp-preview')) {
      lastText = box.querySelector('[data-imp=text]').value;
      lastFormat = box.querySelector('[data-imp=format]').value;
      status.textContent = 'Reading…';
      try {
        found = await apiPost('/admin/api/apps/import/preview', { text: lastText, format: lastFormat });
        status.textContent = `Found ${found.apps.length} app${found.apps.length === 1 ? '' : 's'} in a ${found.format} config.`;
        box.querySelector('[data-imp-results]').innerHTML = table();
      } catch (err) { status.textContent = err.message; box.querySelector('[data-imp-results]').innerHTML = ''; }
      return;
    }
    if (btn.hasAttribute('data-imp-go')) {
      if (AppsEditor && SaveBar.anyDirty() && !confirm('You have unsaved changes to your apps; importing reloads the list without them. Import anyway?')) return;
      const pick = [...box.querySelectorAll('tr[data-row]')].filter((tr) => tr.querySelector('[data-pick]').checked).map((tr) => ({
        index: +tr.dataset.row, label: tr.querySelector('[data-label]').value.trim(), placement: tr.querySelector('[data-placement]').value,
      }));
      if (!pick.length) { box.querySelector('[data-imp-count]').textContent = 'Nothing selected.'; return; }
      box.querySelector('[data-imp-count]').textContent = 'Adding…';
      try {
        const r = await apiPost('/admin/api/apps/import', { text: lastText, format: found.format, pick });
        const skipped = r.skipped.length ? ` Skipped: ${r.skipped.map((s) => `${s.label} (${s.reason})`).join(', ')}.` : '';
        box.hidden = true;
        found = null;
        await onDone();
        SaveBar.flash(`Added ${r.added.length} app${r.added.length === 1 ? '' : 's'}.${skipped}`, 8000);
      } catch (err) { box.querySelector('[data-imp-count]').textContent = err.message; }
    }
  }

  function mount(el, opener, done) {
    box = el; onDone = done;
    shell();
    opener.addEventListener('click', () => { box.hidden = !box.hidden; if (!box.hidden) box.querySelector('[data-imp=text]').focus(); });
    box.addEventListener('click', onClick);
    box.addEventListener('change', async (e) => {
      if (e.target.matches('[data-imp-all]')) box.querySelectorAll('[data-pick]:not([disabled])').forEach((c) => { c.checked = e.target.checked; });
      if (e.target.matches('[data-imp=file]') && e.target.files[0]) {
        const file = e.target.files[0];
        if (file.size > 1024 * 1024) { box.querySelector('[data-imp-status]').textContent = 'That file is over 1 MB.'; return; }
        box.querySelector('[data-imp=text]').value = await file.text();
        if (/\.json$/i.test(file.name) && !box.querySelector('[data-imp=format]').value) box.querySelector('[data-imp=format]').value = '';
      }
    });
  }
  return { mount };
})();

// ── One floating save bar for every editor on the Apps tab ───────────────
const SaveBar = (() => {
  const editors = new Map();
  let bar = null, statusEl = null, timer = null;
  function ensure() {
    if (bar) return;
    bar = document.createElement('div');
    bar.className = 'save-bar';
    bar.hidden = true;
    bar.innerHTML = '<span class="status-text" data-sb-status>Unsaved changes</span><button type="button" class="secondary" data-sb-discard>Discard</button><button type="button" data-sb-save>Save</button>';
    statusEl = bar.querySelector('[data-sb-status]');
    document.querySelector('.admin-page main').appendChild(bar);
    bar.addEventListener('click', async (e) => {
      if (e.target.closest('[data-sb-discard]')) {
        for (const ed of editors.values()) if (ed.isDirty()) await ed.discard();
        update();
      } else if (e.target.closest('[data-sb-save]')) {
        statusEl.textContent = 'Saving…';
        const msgs = [];
        try {
          for (const ed of editors.values()) if (ed.isDirty()) msgs.push(await ed.save());
          flash(msgs.filter(Boolean).join(' ') || 'Saved.');
        } catch (err) { statusEl.textContent = `Not saved: ${err.message}`; }
      }
    });
  }
  const anyDirty = () => [...editors.values()].some((ed) => ed.isDirty());
  function update() {
    ensure();
    if (bar.classList.contains('is-note')) return;
    bar.hidden = !anyDirty();
    statusEl.textContent = 'Unsaved changes';
  }
  function flash(msg, ms = 3500) {
    ensure();
    statusEl.textContent = msg; bar.hidden = false; bar.classList.add('is-note');
    clearTimeout(timer);
    timer = setTimeout(() => { bar.classList.remove('is-note'); update(); }, ms);
  }
  function register(name, ed) { editors.set(name, ed); ensure(); }
  // (Inside the dashboard's Settings panel the dashboard asks instead, before closing.)
  window.addEventListener('beforeunload', (e) => { if (anyDirty() && window.parent === window) { e.preventDefault(); e.returnValue = ''; } });
  return { register, update, flash, anyDirty };
})();
window.SaveBar = SaveBar;
