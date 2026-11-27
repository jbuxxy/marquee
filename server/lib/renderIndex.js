const fs = require('fs');
const crypto = require('crypto');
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
  const m = /^(di|si):([a-z0-9][a-z0-9-]{0,80})$/.exec(logo || '');
  if (m) return `<img class="app-logo app-logo-${size}" src="/api/app-icon/${m[1]}/${m[2]}.svg" alt="" loading="lazy">`;
  const mdi = /^mdi:([a-z0-9-]{1,60})$/.exec(logo || '');
  if (mdi) return `<i class="mdi mdi-${mdi[1]}" aria-hidden="true"></i>`;
  return '<i class="ti ti-link" aria-hidden="true"></i>';
}

function requestCard({ cls, href, dot, icon, iconHtml, label, desc, rgb }) {
  const tag = href ? 'a' : 'div';
  const attrs = href ? ` href="${esc(href)}" target="_blank" rel="noopener"` : ' data-disabled';
  const style = rgb ? ` style="--card-rgb:${rgb.join(',')}"` : '';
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

function requestCards(cfg) {
  return cfg.customLinks.filter((a) => a.placement === 'card' && appUsable(cfg, a)).map((a) => {
    const { cls, rgb } = accentFor(a.color || '#29abe2');
    return requestCard({
      cls, rgb: cls === 'custom' ? rgb : null, href: appHref(cfg, a), dot: appDot(a),
      iconHtml: appIcon(a, 'card'), label: a.label, desc: a.description,
    });
  }).join('');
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
    const rgb = hexToRgb(a.color) || [41, 171, 226];
    // An app with an activity feed gets the media servers' live hooks too.
    const live = a.live ? `
        <canvas class="watch-wave" id="wave-app-${safeId(a.id)}" data-wave-key="app-${safeId(a.id)}" aria-hidden="true"></canvas>
        <div class="stream-badge" id="badge-app-${safeId(a.id)}"></div>` : '';
    return `
      <${tag} class="watch-card app watch-animate"${link} style="--card-rgb:${rgb.join(',')}">
        <div class="watch-shine"></div>
        <div class="noir-wiper-bar noir-wiper-bar-l" aria-hidden="true"></div>
        <div class="noir-wiper-bar noir-wiper-bar-r" aria-hidden="true"></div>${live}
        <div class="health-dot" id="dot-${esc(appDot(a))}"></div>
        <div class="service-logo app-watch-logo">${appIcon(a, 'watch')}</div>
        <div class="watch-label">${esc(a.label)}</div>
        ${href ? '<div class="watch-arrow">Open ↗</div>' : ''}
      </${tag}>`;
  }).join('');
}

const PILL_COLORS = ['var(--gold)', 'var(--green)', 'var(--indigo)', 'var(--purple)', 'var(--orange)'];
function resourceDock(cfg) {
  const pills = cfg.guides.map((g, i) => `
      <a class="resource-pill" href="${esc(g.fileUrl)}" target="_blank" rel="noopener" style="--pill-color: ${PILL_COLORS[i % PILL_COLORS.length]}">
        <i class="ti ti-file-text resource-pill-icon" aria-hidden="true"></i>
        <div class="resource-pill-body">
          <span class="resource-pill-label">${esc(g.label)}</span>
          ${g.sublabel ? `<span class="resource-pill-sub">${esc(g.sublabel)}</span>` : ''}
        </div>
        <span class="resource-pill-action"><i class="ti ti-file-text"></i> <span class="resource-pill-action-text">Open</span></span>
      </a>`);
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
  return links.map((l, i) => `${i ? '\n    <div class="bar-divider"></div>' : ''}
    <a class="bottom-link" href="${esc(l.url)}" title="${esc(l.label)}" target="_blank" rel="noopener">
      <span class="bar-link-logo"${l.color ? ` style="color:${esc(l.color)}"` : ''}>${logoHtml(l.logo, { size: 'bar', id: l.id })}</span>
      <span class="bottom-link-text">${esc(l.label)}</span>
    </a>`).join('');
}

let template = null, templateMtime = 0;
let cache = { key: '', html: '', etag: '' };

function renderIndex() {
  const stat = fs.statSync(INDEX_PATH);
  if (!template || stat.mtimeMs !== templateMtime) {
    template = fs.readFileSync(INDEX_PATH, 'utf8');
    templateMtime = stat.mtimeMs;
    cache.key = '';
  }
  const cfg = buildPublicConfig();
  const key = JSON.stringify(cfg);
  if (cache.key === key) return cache;

  const json = JSON.stringify(cfg).replace(/</g, '\\u003c');
  const html = template
    .replace(/<!--MQ:SITE_NAME-->/g, esc(cfg.siteName || 'Marquee'))
    .replace(/<!--MQ:TAGLINE-->/g, esc(cfg.tagline || 'Request, watch and listen — all in one place'))
    .replace('<!--MQ:CONFIG-->', `<script type="application/json" id="mq-config">${json}</script>`)
    .replace('<!--MQ:REQUEST_CARDS-->', requestCards(cfg))
    .replace('<!--MQ:WATCH_CARDS-->', watchCards(cfg))
    .replace('<!--MQ:RESOURCE_DOCK-->', resourceDock(cfg))
    .replace('<!--MQ:BOTTOM_LINKS-->', bottomLinks(cfg));
  cache = { key, html, etag: `"${crypto.createHash('sha1').update(html).digest('base64url').slice(0, 16)}"` };
  return cache;
}

module.exports = { renderIndex, accentFor };
