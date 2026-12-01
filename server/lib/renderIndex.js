const fs = require('fs');
const crypto = require('crypto');
const { stampHtml } = require('./assetStamp');
const path = require('path');
const { buildPublicConfig } = require('../routes/configPublic');

// Renders the dashboard page. The cards, guides and links that depend on what the admin
// configured are filled in here, server-side, and the public settings are embedded as a
// JSON data block — so the browser gets a complete page in one request (no layout jump,
// no extra config fetch), scripts that look up cards at load find them, and every
// admin-supplied string is escaped in one place.

const INDEX_PATH = path.join(__dirname, '..', '..', 'frontend', 'index.html');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u) ? u : null);
const safeId = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, '');

// Built-in card accents. A custom card whose color is close to one of these uses that
// accent's class, so every theme's styling for it applies; anything else gets a generic
// card driven by --card-rgb.
const ACCENTS = { movies: [229, 160, 13], books: [203, 134, 255], 'accent-green': [131, 192, 42], 'accent-orange': [229, 131, 37] };
function hexToRgb(hex) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}
function accentFor(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return { cls: 'custom', rgb: null };
  let best = null, bestD = Infinity;
  for (const [cls, a] of Object.entries(ACCENTS)) {
    const d = Math.hypot(rgb[0] - a[0], rgb[1] - a[1], rgb[2] - a[2]);
    if (d < bestD) { bestD = d; best = cls; }
  }
  return bestD <= 60 ? { cls: best, rgb } : { cls: 'custom', rgb };
}

// An app's logo: a Dashboard Icons / Simple Icons logo served by Marquee, a Material
// Design icon, or a plain link glyph.
function logoHtml(logo, { size = 'card', id = '' } = {}) {
  if (logo === 'site' && id) return `<img class="app-logo app-logo-${size}" src="/api/app-icon/site/${safeId(id)}" alt="" loading="lazy">`;
  const f = /^file:([a-f0-9-]{36}\.(?:png|jpg|webp|svg))$/.exec(logo || '');
  if (f) return `<img class="app-logo app-logo-${size}" src="/api/app-icon/file/${f[1]}" alt="" loading="lazy">`;
  const m = /^(di|si):([a-z0-9][a-z0-9-]{0,80})$/.exec(logo || '');
  if (m) return `<img class="app-logo app-logo-${size}" src="/api/app-icon/${m[1]}/${m[2]}.svg" alt="" loading="lazy">`;
  const mdi = /^mdi:([a-z0-9-]{1,60})$/.exec(logo || '');
  if (mdi) return `<i class="mdi mdi-${mdi[1]}" aria-hidden="true"></i>`;
  return '<i class="ti ti-link" aria-hidden="true"></i>';
}

function requestCard({ cls, href, dot, icon, iconHtml, label, desc, rgb }) {
  const tag = href ? 'a' : 'div';
  const attrs = href ? ` href="${esc(href)}" target="_blank" rel="noopener"` : ' data-disabled';
  const style = rgb ? ` style="--card-rgb:${Array.isArray(rgb) ? rgb.join(',') : rgb}"` : '';
  return `
      <${tag} class="card ${cls} card-animate"${attrs}${style}>
        <div class="card-shine"></div>
        <div class="noir-wiper-bar noir-wiper-bar-l" aria-hidden="true"></div>
        <div class="noir-wiper-bar noir-wiper-bar-r" aria-hidden="true"></div>
        <div class="health-dot" id="dot-${esc(dot)}"></div>
        <div class="card-top"><div class="icon-wrap">${iconHtml || `<i class="${esc(icon)}" aria-hidden="true"></i>`}</div></div>
        <div class="card-label">${esc(label)}</div>
        ${desc ? `<div class="card-desc">${esc(desc)}</div>` : ''}
        ${href ? '<div class="card-arrow">Open ↗</div>' : ''}
      </${tag}>`;
}

// Every card comes from the app list (server/lib/apps.js), in the admin's order. A built-in
// app keeps its integration hooks (status dot, stream badge, wave canvas) whatever it's
// called or wherever it's placed; its link is its own URL or else the service's public URL.
const SERVICE_ICONS = { seerr: 'ti ti-device-tv', llibro: 'ti ti-headphones', plex: 'ti ti-player-play', jellyfin: 'ti ti-device-tv', abs: 'ti ti-book' };
const SERVICE_LOGO_FILES = { plex: 'plex', jellyfin: 'jellyfin', abs: 'audiobookshelf' };
const WATCH_SERVICES = new Set(['plex', 'jellyfin', 'abs']);

function appHref(cfg, a) {
  return safeUrl(a.url) || (a.service ? safeUrl(cfg.services[a.service]?.publicUrl) : null);
}
function appUsable(cfg, a) {
  return a.service ? !!cfg.services[a.service]?.enabled : !!safeUrl(a.url);
}
function appDot(a) {
  return a.service || `link-${safeId(a.id)}`;
}
function appIcon(a, size) {
  if (a.logo) return logoHtml(a.logo, { size, id: a.id });
  if (a.service && SERVICE_LOGO_FILES[a.service]) return `<img class="app-logo app-logo-${size}" src="assets/img/logos/${SERVICE_LOGO_FILES[a.service]}.svg" alt="">`;
  return `<i class="${a.service ? SERVICE_ICONS[a.service] : 'ti ti-link'}" aria-hidden="true"></i>`;
}

// A custom card's color. Theme colors: its slot in the theme's palette (with its own color
// as the fallback until the script sets it). App colors: its own color.
function cardRgb(cfg, a) {
  const own = (hexToRgb(a.color) || [41, 171, 226]).join(',');
  return cfg.colorMode === 'theme' && Number.isInteger(a.slot) ? `var(--slot-${a.slot}-rgb, ${own})` : own;
}

function requestCards(cfg) {
  return cfg.customLinks.filter((a) => a.placement === 'card' && appUsable(cfg, a)).map((a) => {
    // Built-ins keep each theme's tuned styling for their accent in theme mode; everything
    // else is a generic card in its slot or own color.
    const snap = cfg.colorMode === 'theme' && a.service ? accentFor(a.color || '#29abe2') : { cls: 'custom' };
    const cls = snap.cls;
    return requestCard({
      cls, rgb: cls === 'custom' ? cardRgb(cfg, a) : null, href: appHref(cfg, a), dot: appDot(a),
      iconHtml: appIcon(a, 'card'), label: a.label, desc: a.description,
    });
  });
}

function watchCards(cfg) {
  return cfg.customLinks.filter((a) => a.placement === 'watch' && appUsable(cfg, a)).map((a) => {
    const href = appHref(cfg, a);
    const tag = href ? 'a' : 'div';
    const link = href ? ` href="${esc(href)}" target="_blank" rel="noopener"` : '';
    if (WATCH_SERVICES.has(a.service)) {
      // The integration's own card: stream badge, wave canvas, per-service theme styling.
      const custom = a.logo ? `<div class="service-logo app-watch-logo">${appIcon(a, 'watch')}</div>`
        : `<img class="service-logo" src="assets/img/logos/${SERVICE_LOGO_FILES[a.service]}.svg" alt="${esc(a.label)}"
          data-img-fallback="icon" data-fallback-icon="${SERVICE_ICONS[a.service].replace('ti ', '')}">`;
      return `
      <${tag} class="watch-card ${a.service} watch-animate"${link}>
        <div class="watch-shine"></div>
        <div class="noir-wiper-bar noir-wiper-bar-l" aria-hidden="true"></div>
        <div class="noir-wiper-bar noir-wiper-bar-r" aria-hidden="true"></div>
        <canvas class="watch-wave" id="wave-${a.service}" data-wave-key="${a.service}" aria-hidden="true"></canvas>
        <div class="health-dot" id="dot-${a.service}"></div>
        <div class="stream-badge" id="badge-${a.service}"></div>
        ${custom}
        <div class="watch-label">${esc(a.label)}</div>
        ${href ? '<div class="watch-arrow">Open ↗</div>' : ''}
      </${tag}>`;
    }
    // An app with an activity feed gets the media servers' live hooks too.
    const live = a.live ? `
        <canvas class="watch-wave" id="wave-app-${safeId(a.id)}" data-wave-key="app-${safeId(a.id)}" aria-hidden="true"></canvas>
        <div class="stream-badge" id="badge-app-${safeId(a.id)}"></div>` : '';
    return `
      <${tag} class="watch-card app watch-animate"${link} style="--card-rgb:${cardRgb(cfg, a)}">
        <div class="watch-shine"></div>
        <div class="noir-wiper-bar noir-wiper-bar-l" aria-hidden="true"></div>
        <div class="noir-wiper-bar noir-wiper-bar-r" aria-hidden="true"></div>${live}
        <div class="health-dot" id="dot-${esc(appDot(a))}"></div>
        <div class="service-logo app-watch-logo">${appIcon(a, 'watch')}</div>
        <div class="watch-label">${esc(a.label)}</div>
        ${href ? '<div class="watch-arrow">Open ↗</div>' : ''}
      </${tag}>`;
  });
}

// Any number of cards, in balanced rows: at most `perRow` a row, the rows as even as they
// can be (5 → 3+2, 7 → 4+3, 10 → 4+3+3), no lone half-width card. Each card spans
// 12 / (cards in its row) of a 12-column grid, set per breakpoint by --span-d (desktop)
// and --span-m (phones); css/layout.css applies them.
function spans(n, perRow) {
  const rows = Math.ceil(n / perRow) || 1;
  const base = Math.floor(n / rows), extra = n % rows;
  const out = [];
  for (let r = 0; r < rows; r++) for (let i = 0, k = base + (r < extra ? 1 : 0); i < k; i++) out.push(12 / k);
  return out;
}
function withSpans(htmls, wide, narrow) {
  const d = spans(htmls.length, wide), m = spans(htmls.length, narrow);
  return htmls.map((h, i) => {
    const vars = `--span-d:${d[i]};--span-m:${m[i]}`;
    const end = h.indexOf('>');
    const open = h.slice(0, end);
    const tagged = open.includes(' style="') ? open.replace(' style="', ` data-span style="${vars};`) : `${open} data-span style="${vars}"`;
    return tagged + h.slice(end);
  }).join('');
}

const PILL_COLORS = ['gold', 'green', 'indigo', 'purple', 'orange'];
const PILL_TOKENS = new Set([...PILL_COLORS, 'accent']);
function pillColor(color, i) {
  if (/^#[0-9a-f]{6}$/i.test(color || '')) return color;
  return `var(--${PILL_TOKENS.has(color) ? color : PILL_COLORS[i % PILL_COLORS.length]})`;
}
function guideIcon(icon) {
  const ti = /^ti:([a-z0-9-]{1,60})$/.exec(icon || '');
  if (ti) return `<i class="ti ti-${ti[1]} resource-pill-icon" aria-hidden="true"></i>`;
  const logo = /^(di|si):([a-z0-9][a-z0-9-]{0,80})$/.exec(icon || '');
  if (logo) return `<img class="resource-pill-icon resource-pill-logo" src="/api/app-icon/${logo[1]}/${logo[2]}.svg" alt="" loading="lazy">`;
  return '<i class="ti ti-file-text resource-pill-icon" aria-hidden="true"></i>';
}
function resourceDock(cfg) {
  const pills = cfg.guides.map((g, i) => {
    const href = g.type === 'link' ? safeUrl(g.href) : `/guides/${safeId(g.id)}`;
    if (!href) return '';
    const action = g.type === 'link' ? '<i class="ti ti-external-link"></i> <span class="resource-pill-action-text">Open</span>' : '<i class="ti ti-file-text"></i> <span class="resource-pill-action-text">Open</span>';
    return `
      <a class="resource-pill" href="${esc(href)}" target="_blank" rel="noopener" style="--pill-color: ${esc(pillColor(g.color, i))}">
        ${guideIcon(g.icon)}
        <div class="resource-pill-body">
          <span class="resource-pill-label">${esc(g.label)}</span>
          ${g.sublabel ? `<span class="resource-pill-sub">${esc(g.sublabel)}</span>` : ''}
        </div>
        <span class="resource-pill-action">${action}</span>
      </a>`;
  });
  const msg = (cfg.needAccessMessage || '').trim();
  if (msg) {
    const email = /^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/i.test(msg) ? msg : null;
    const url = safeUrl(msg);
    const href = email ? `mailto:${email}?subject=${encodeURIComponent(`${cfg.siteName} access request`)}` : url;
    const tag = href ? 'a' : 'div';
    pills.push(`
      <${tag} class="resource-pill"${href ? ` href="${esc(href)}"${url ? ' target="_blank" rel="noopener"' : ''}` : ''} style="--pill-color: var(--accent)">
        <i class="ti ti-lock resource-pill-icon pill-lock" aria-hidden="true"></i>
        <div class="resource-pill-body">
          <span class="resource-pill-label">Need Access?</span>
          <span class="resource-pill-sub">${esc(email || url ? 'Contact the admin' : msg)}</span>
        </div>
        ${href ? `<span class="resource-pill-action"><i class="ti ti-${email ? 'mail' : 'external-link'}"></i> <span class="resource-pill-action-text">${email ? 'Email' : 'Open'}</span></span>` : ''}
      </${tag}>`);
  }
  return pills.join('');
}

function bottomLinks(cfg) {
  const links = cfg.customLinks.filter((l) => l.placement === 'bookmark' && appUsable(cfg, l) && appHref(cfg, l))
    .map((l) => ({ ...l, url: appHref(cfg, l) }));
  const html = links.map((l, i) => `${i ? '\n    <div class="bar-divider"></div>' : ''}
    <a class="bottom-link" href="${esc(l.url)}" title="${esc(l.label)}" target="_blank" rel="noopener">
      <span class="bar-link-logo"${l.color ? ` style="color:${esc(l.color)}"` : ''}>${logoHtml(l.logo, { size: 'bar', id: l.id })}</span>
      <span class="bottom-link-text">${esc(l.label)}</span>
    </a>`).join('');
  return { html, count: links.length };
}

let template = null, templateMtime = 0;
let cache = { key: '', html: '', etag: '' };

// The link-preview image's version (so chat apps refetch after a new upload).
function ogVersion() {
  const { CONFIG_DIR } = require('../config');
  for (const f of ['og.png', 'og.jpg']) {
    try { return Math.floor(fs.statSync(path.join(CONFIG_DIR, 'branding', f)).mtimeMs / 1000); } catch { /* next */ }
  }
  return 0;
}

function renderIndex(origin = '') {
  const stat = fs.statSync(INDEX_PATH);
  if (!template || stat.mtimeMs !== templateMtime) {
    template = stampHtml(fs.readFileSync(INDEX_PATH, 'utf8'));
    templateMtime = stat.mtimeMs;
    cache.key = '';
  }
  const cfg = buildPublicConfig();
  const og = ogVersion();
  const key = JSON.stringify(cfg) + origin + og;
  if (cache.key === key) return cache;

  const json = JSON.stringify(cfg).replace(/</g, '\\u003c');
  const cards = requestCards(cfg), watch = watchCards(cfg), bookmarks = bottomLinks(cfg);
  // Sections with nothing in them aren't shown (css/layout.css).
  const flags = [!cards.length && 'data-no-request', !watch.length && 'data-no-watch', !cfg.activity.length && 'data-no-activity'].filter(Boolean);
  const html = template
    .replace('<body>', `<body${flags.map((f) => ` ${f}`).join('')}>`)
    .replace('<div class="cards-grid" id="request-grid">', `<div class="cards-grid" id="request-grid" data-count="${cards.length}">`)
    .replace('<div class="watch-grid" id="watch-grid">', `<div class="watch-grid" id="watch-grid" data-count="${watch.length}">`)
    .replace('<footer class="bottom-bar">', `<footer class="bottom-bar" data-bookmarks="${bookmarks.count}">`)
    .replace(/<!--MQ:SITE_NAME-->/g, esc(cfg.siteName || 'Marquee'))
    .replace(/<!--MQ:TAGLINE-->/g, esc(cfg.tagline || 'Request, watch and listen — all in one place'))
    .replace('<!--MQ:OG_IMAGE-->', origin ? `<meta property="og:image" content="${esc(`${origin}/branding/og?v=${og}`)}">
  <meta property="og:url" content="${esc(origin)}/">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:image" content="${esc(`${origin}/branding/og?v=${og}`)}">` : '')
    .replace('<!--MQ:CONFIG-->', `<script type="application/json" id="mq-config">${json}</script>`)
    .replace('<!--MQ:REQUEST_CARDS-->', withSpans(cards, 4, 2))
    .replace('<!--MQ:WATCH_CARDS-->', withSpans(watch, 3, 3))
    .replace('<!--MQ:RESOURCE_DOCK-->', resourceDock(cfg))
    .replace('<!--MQ:BOTTOM_LINKS-->', bookmarks.html);
  cache = { key, html, etag: `"${crypto.createHash('sha1').update(html).digest('base64url').slice(0, 16)}"` };
  return cache;
}

module.exports = { renderIndex, accentFor, spans };
