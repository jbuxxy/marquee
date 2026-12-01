// ════════════════════════════════════════════════════════════════════
// GUIDES EDITOR (/admin → Apps → Guides) — the pills under the cards. Each is a PDF
// uploaded here or a link, with its own label, sub-label, icon and color, in the order
// shown. Saved as one list with the Apps tab's save bar (server/routes/guides.js). The
// "Need access?" pill's contact is edited here too.
// ════════════════════════════════════════════════════════════════════
const GuidesEditor = (() => {
  const SUGGESTED_ICONS = ['file-text', 'device-tv', 'headphones', 'apps', 'book', 'music', 'movie', 'device-mobile', 'world', 'help-circle', 'download', 'key'];
  let guides = [], palette = [], needAccess = '', needAccessSaved = '', dirty = false, root = null, nextKey = 1;
  const open = new Set();
  const esc = escapeHtml;
  const $ = (sel, el = root) => el.querySelector(sel);
  const keyOf = (g) => g.id || (g._k ||= `new-${nextKey++}`);
  const cssColor = (c, i) => (/^#[0-9a-f]{6}$/i.test(c || '') ? c : `var(--${palette.includes(c) ? c : ['gold', 'green', 'indigo', 'purple', 'orange'][i % 5]})`);

  function iconHtml(icon) {
    let m;
    if ((m = /^ti:([a-z0-9-]+)$/.exec(icon || ''))) return `<i class="ti ti-${m[1]}"></i>`;
    if ((m = /^(di|si):([a-z0-9-]+)$/.exec(icon || ''))) return `<img src="/api/app-icon/${m[1]}/${m[2]}.svg" alt="" width="22" height="22">`;
    return '<i class="ti ti-file-text"></i>';
  }

  function itemHtml(g, i) {
    const k = keyOf(g);
    const isOpen = open.has(k);
    const color = cssColor(g.color, i);
    const where = g.type === 'link' ? (g.url || 'no link yet').replace(/^https?:\/\//, '') : g.fileName ? (g.pendingName || 'PDF uploaded') : 'no PDF yet';
    return `
    <div class="app-item guide-item${isOpen ? ' is-open' : ''}" data-i="${i}">
      <div class="app-sum">
        <span class="app-order"><button type="button" class="app-move" data-move="-1" aria-label="Move up"><i class="ti ti-chevron-up"></i></button><button type="button" class="app-move" data-move="1" aria-label="Move down"><i class="ti ti-chevron-down"></i></button></span>
        <span class="app-ico" style="--c:${esc(color)}">${iconHtml(g.icon)}</span>
        <button type="button" class="app-name" data-toggle><strong>${esc(g.label || 'New guide')}</strong><span>${esc(g.sublabel ? `${g.sublabel} · ` : '')}${esc(where)}</span></button>
        <span class="app-chips"><span class="chip chip-tag">${g.type === 'link' ? 'Link' : 'PDF'}</span>${g.type === 'pdf' && !g.fileName ? '<span class="chip chip-warn">Needs a PDF</span>' : ''}</span>
        <button type="button" class="app-caret" data-toggle aria-label="Settings"><i class="ti ti-chevron-down"></i></button>
      </div>
      ${isOpen ? `<div class="app-body">
        <section class="app-sec">
          <div class="app-grid">
            <label>Label <input type="text" data-g="label" value="${esc(g.label)}" placeholder="Stream Guide" maxlength="60"></label>
            <label>Sub-label <input type="text" data-g="sublabel" value="${esc(g.sublabel || '')}" placeholder="Roku · Fire TV · Apple TV (optional)" maxlength="80"></label>
            <label>It opens
              <select data-g="type"><option value="pdf"${g.type !== 'link' ? ' selected' : ''}>A PDF uploaded here</option><option value="link"${g.type === 'link' ? ' selected' : ''}>A link</option></select>
            </label>
            ${g.type === 'link'
              ? `<label>Link <input type="text" data-g="url" value="${esc(g.url || '')}" placeholder="https://…"></label>`
              : `<label>PDF <span class="inline"><input type="file" accept="application/pdf" data-g-file><span class="status-text" data-g-file-status>${g.fileName ? (g.pendingName ? `New: ${esc(g.pendingName)}` : 'Uploaded; choose a file to replace it') : 'Up to 10 MB'}</span></span></label>`}
            <label>Icon
              <span class="inline"><span class="logo-now" style="--c:${esc(color)}">${iconHtml(g.icon)}</span><input type="text" data-g="icon" value="${esc(g.icon || '')}" placeholder="ti:file-text" title="ti:name (Tabler), di:name (Dashboard Icons) or si:name (Simple Icons)"><button type="button" class="secondary" data-g-find>Find</button></span>
            </label>
            <label>Color
              <span class="guide-swatches">
                <button type="button" class="guide-swatch auto${!g.color ? ' is-on' : ''}" data-swatch="" title="Next in the theme's palette"></button>
                ${palette.map((p) => `<button type="button" class="guide-swatch${g.color === p ? ' is-on' : ''}" data-swatch="${p}" style="--sw:var(--${p})" title="${p}"></button>`).join('')}
                <input type="color" data-g="colorPicker" value="${/^#[0-9a-f]{6}$/i.test(g.color || '') ? esc(g.color) : '#29abe2'}" title="Any color">
              </span>
              <small>The palette colors follow the theme.</small>
            </label>
          </div>
          <div class="logo-search" hidden>
            <input type="text" class="logo-search-input" placeholder="Search app logos, or pick an icon below">
            <div class="logo-search-results">${SUGGESTED_ICONS.map((n) => `<button type="button" class="logo-pick" data-g-pick="ti:${n}"><i class="ti ti-${n}"></i><span>${n}</span></button>`).join('')}</div>
          </div>
        </section>
        <div class="app-foot"><button type="button" class="danger" data-remove><i class="ti ti-trash"></i> Remove ${esc(g.label || 'this guide')}</button></div>
      </div>` : ''}
    </div>`;
  }

  function render() {
    $('#guide-items').innerHTML = guides.length ? guides.map(itemHtml).join('') : '<p class="empty">No guides yet. Add one to show a row of pills under the cards.</p>';
    SaveBar.update();
  }

  function readRows() {
    root.querySelectorAll('.guide-item').forEach((row) => {
      const g = guides[+row.dataset.i];
      const f = (n) => row.querySelector(`[data-g="${n}"]`);
      if (!f('label')) return;
      g.label = f('label').value.trim();
      g.sublabel = f('sublabel').value.trim();
      g.icon = f('icon').value.trim();
      if (f('url')) g.url = f('url').value.trim();
    });
    const na = $('#need-access-input');
    if (na) needAccess = na.value.trim();
  }
  function markDirty() { dirty = true; SaveBar.update(); }

  async function onClick(e) {
    const btn = e.target.closest('button');
    if (!btn) return;
    const row = btn.closest('.guide-item');
    const g = row ? guides[+row.dataset.i] : null;
    if (btn.hasAttribute('data-toggle') && g) {
      readRows();
      const k = keyOf(g);
      open.has(k) ? open.delete(k) : open.add(k);
      render();
    } else if (btn.dataset.move && g) {
      readRows();
      const i = +row.dataset.i, j = i + +btn.dataset.move;
      if (j < 0 || j >= guides.length) return;
      [guides[i], guides[j]] = [guides[j], guides[i]];
      markDirty(); render();
    } else if (btn.hasAttribute('data-remove') && g) {
      if (!confirm(`Remove ${g.label || 'this guide'}? (Saved when you press Save.)`)) return;
      readRows();
      guides.splice(+row.dataset.i, 1);
      markDirty(); render();
    } else if (btn.id === 'add-guide') {
      readRows();
      const g2 = { label: '', sublabel: '', icon: 'ti:file-text', color: '', type: 'pdf' };
      guides.push(g2);
      open.add(keyOf(g2));
      markDirty(); render();
      $(`.guide-item[data-i="${guides.length - 1}"] [data-g=label]`)?.focus();
    } else if (btn.dataset.swatch !== undefined && g) {
      readRows();
      g.color = btn.dataset.swatch;
      markDirty(); render();
    } else if (btn.hasAttribute('data-g-find') && row) {
      const box = $('.logo-search', row);
      box.hidden = !box.hidden;
      if (!box.hidden) $('.logo-search-input', box).focus();
    } else if (btn.dataset.gPick && g) {
      readRows();
      g.icon = btn.dataset.gPick;
      markDirty(); render();
    }
  }

  async function onChange(e) {
    const row = e.target.closest('.guide-item');
    const g = row ? guides[+row.dataset.i] : null;
    if (e.target.matches('[data-g="type"]') && g) {
      readRows();
      g.type = e.target.value;
      markDirty(); render();
    } else if (e.target.matches('[data-g="colorPicker"]') && g) {
      readRows();
      g.color = e.target.value;
      markDirty(); render();
    } else if (e.target.matches('[data-g-file]') && g) {
      const file = e.target.files[0];
      const out = $('[data-g-file-status]', row);
      if (!file) return;
      if (file.size > 10 * 1024 * 1024) { out.textContent = 'That PDF is over 10 MB.'; return; }
      out.textContent = 'Uploading…';
      try {
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        const r = await apiPost('/admin/api/guides/upload', { data });
        readRows();
        g.fileName = r.fileName;
        g.pendingName = file.name;
        if (!g.label) g.label = file.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').slice(0, 60);
        markDirty(); render();
      } catch (err) { out.textContent = err.message; }
    }
  }

  async function onInput(e) {
    if (e.target.matches('[data-g], #need-access-input')) markDirty();
    const row = e.target.closest('.guide-item');
    if (row && e.target.matches('.logo-search-input')) {
      clearTimeout(row._t);
      row._t = setTimeout(async () => {
        const q = e.target.value.trim();
        const out = $('.logo-search-results', row);
        const tabler = /^[a-z0-9-]+$/.test(q) ? `<button type="button" class="logo-pick" data-g-pick="ti:${q}"><i class="ti ti-${q}"></i><span>ti:${q}</span></button>` : '';
        if (!q) return;
        try {
          const { results } = await apiGet(`/admin/api/app-icons/search?q=${encodeURIComponent(q)}`);
          out.innerHTML = tabler + results.map((r) => `<button type="button" class="logo-pick" data-g-pick="${esc(r.logo)}" title="${esc(r.label)}">${iconHtml(r.logo)}<span>${esc(r.label)}</span></button>`).join('');
        } catch { out.innerHTML = tabler; }
      }, 250);
    }
  }

  async function save() {
    readRows();
    const body = guides.map(({ _k, pendingName, ...g }) => g);
    const r = await apiPost('/admin/api/guides', { guides: body });
    if (needAccess !== needAccessSaved) {
      await apiPost('/admin/api/settings', { site: { needAccessMessage: needAccess } });
      needAccessSaved = needAccess;
    }
    guides = r.guides;
    dirty = false;
    render();
    return 'Guides saved.';
  }

  async function load() {
    const [r, s] = await Promise.all([apiGet('/admin/api/guides'), apiGet('/admin/api/settings')]);
    guides = r.guides; palette = r.palette || [];
    needAccess = needAccessSaved = s.settings.site.needAccessMessage?.value || '';
    const na = $('#need-access-input');
    if (na) na.value = needAccess;
    dirty = false;
    open.clear();
    render();
  }

  function mount(el) {
    root = el;
    root.innerHTML = `
      <div id="guide-items"></div>
      <button type="button" class="secondary add-btn" id="add-guide"><i class="ti ti-plus"></i> Add a guide</button>
      <label style="margin-top:18px;">"Need access?" pill: an email address, a link, or a short message (leave blank to hide it)
        <input type="text" id="need-access-input" placeholder="e.g. admin@example.com"></label>`;
    root.addEventListener('click', onClick);
    root.addEventListener('change', onChange);
    root.addEventListener('input', onInput);
    SaveBar.register('guides', { isDirty: () => dirty, save, discard: load });
    return load();
  }
  return { mount };
})();
