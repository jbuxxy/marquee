const fs = require('fs');
const path = require('path');
const { parse } = require('url');
const { CONFIG_DIR } = require('../config');
const { fetchText } = require('../lib/httpProxy');
const { sendJson } = require('../lib/http');
const { isAuthenticated } = require('../auth/requireAuth');
const logger = require('../lib/logger');

// APP LOGOS — full-color logos from Dashboard Icons (self-hosted and streaming apps) with
// Simple Icons (single-color brand marks + brand colors) as the fallback, the same sources
// Frunk uses. Both indexes and every logo used are downloaded once, cached under
// /config/icon-cache, and served from Marquee itself: browsers never contact the CDN.
// Sources are pinned to exact versions.
const DI_BASE = process.env.DASHBOARD_ICONS_URL || 'https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons@d3b9234dd56f3af5862f06741f0dce101193b3df';
const SI_BASE = process.env.SIMPLE_ICONS_URL || 'https://cdn.jsdelivr.net/npm/simple-icons@16.35.0';
const CACHE_DIR = path.join(CONFIG_DIR, 'icon-cache');
const INDEX_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;

let dash = null;   // Set of Dashboard Icons names ("plex", "plex-light", ...)
let brands = null; // Map slug -> hex
let loading = null;
let failedAt = 0;

function slugify(s) {
  return String(s || '').toLowerCase().replace(/\+/g, 'plus').replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
}

async function cachedIndex(file, url) {
  const p = path.join(CACHE_DIR, file);
  try {
    const stat = fs.statSync(p);
    if (Date.now() - stat.mtimeMs < INDEX_MAX_AGE_MS) return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch { /* fetch below */ }
  try {
    const text = await fetchText(url, { timeoutMs: 20000 });
    const data = JSON.parse(text);
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(p, text);
    return data;
  } catch (err) {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { throw err; } // stale beats nothing
  }
}

function loadIndexes() {
  if (dash && brands) return Promise.resolve();
  if (loading) return loading;
  if (Date.now() - failedAt < 10 * 60 * 1000) return Promise.resolve();
  loading = Promise.all([
    cachedIndex('dashboard-icons.json', `${DI_BASE}/tree.json`).then((tree) => {
      dash = new Set((tree.svg || []).map((f) => f.replace(/\.svg$/, '')).filter((n) => NAME_RE.test(n)));
    }),
    cachedIndex('simple-icons.json', `${SI_BASE}/data/simple-icons.json`).then((list) => {
      brands = new Map();
      for (const i of Array.isArray(list) ? list : list.icons || []) {
        const slug = i.slug || slugify(i.title);
        if (NAME_RE.test(slug) && /^[0-9a-f]{6}$/i.test(i.hex)) brands.set(slug, i.hex.toLowerCase());
      }
    }),
  ]).catch((err) => {
    failedAt = Date.now();
    logger.warn('could not load app logo indexes:', err.message);
  }).finally(() => { loading = null; });
  return loading;
}

// Candidate keys for an app: its name ("YouTube Music" → youtubemusic), then its hostname.
function keysFor(name, url) {
  const keys = [slugify(name)];
  try {
    const host = new URL(url).hostname.split('.').slice(0, -1).filter((p) => !['www', 'app', 'open', 'web'].includes(p));
    keys.push(slugify([...host].reverse().join('')), ...host.map(slugify));
  } catch { /* no usable URL */ }
  return [...new Set(keys.filter(Boolean))];
}

// The best logo and color for an app: { logo: 'di:name' | 'si:slug' | '', color: '#hex' | '' }.
async function suggest(name, url) {
  await loadIndexes();
  const keys = keysFor(name, url);
  let logo = '';
  if (dash) {
    const byKey = new Map([...dash].map((n) => [n.replace(/-/g, ''), n]));
    for (const k of keys) if (byKey.has(k)) { logo = `di:${byKey.get(k)}`; break; }
  }
  let color = '';
  if (brands) {
    for (const k of keys) {
      if (brands.has(k)) {
        color = `#${brands.get(k)}`;
        if (!logo) logo = `si:${k}`;
        break;
      }
    }
  }
  return { logo, color };
}

// Logos whose name contains the query, Dashboard Icons first.
async function search(q) {
  await loadIndexes();
  const needle = slugify(q);
  if (!needle) return [];
  const out = [];
  for (const n of dash || []) if (n.replace(/-/g, '').includes(needle)) out.push({ logo: `di:${n}`, label: n });
  for (const [slug, hex] of brands || []) if (slug.includes(needle)) out.push({ logo: `si:${slug}`, label: slug, color: `#${hex}` });
  return out.sort((a, b) => a.label.length - b.label.length).slice(0, 30);
}

const SVG_HEADERS = {
  'Content-Type': 'image/svg+xml',
  'Cache-Control': 'public, max-age=2592000',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  'X-Content-Type-Options': 'nosniff',
};

// A known logo's SVG text, from the disk cache or fetched once. Throws { status } if not.
async function loadCatalogIcon(src, name) {
  if (!NAME_RE.test(name)) throw Object.assign(new Error('invalid name'), { status: 400 });
  await loadIndexes();
  const known = src === 'di' ? dash?.has(name) : brands?.has(name);
  if (!known) throw Object.assign(new Error('unknown logo'), { status: 404 });
  const file = path.join(CACHE_DIR, src, `${name}.svg`);
  try { return fs.readFileSync(file, 'utf8'); } catch { /* fetch below */ }
  let svg;
  try {
    svg = await fetchText(src === 'di' ? `${DI_BASE}/svg/${name}.svg` : `${SI_BASE}/icons/${name}.svg`, { accept: 'image/svg+xml', timeoutMs: 8000 });
  } catch {
    throw Object.assign(new Error('logo unavailable'), { status: 502 });
  }
  if (!/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(svg) || svg.length > 200000) throw Object.assign(new Error('not an svg'), { status: 502 });
  // Simple Icons are single-color black marks: paint them in the brand's color.
  if (src === 'si') svg = svg.replace(/<svg\b/i, `<svg fill="#${brands.get(name)}"`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, svg);
  return svg;
}

// GET /api/app-icon/(di|si)/:name
async function handleIcon(req, res, params) {
  let svg;
  try { svg = await loadCatalogIcon(params.src, params.name); } catch (err) { return sendJson(res, err.status || 502, { error: err.message }); }
  res.writeHead(200, SVG_HEADERS);
  res.end(req.method === 'HEAD' ? undefined : svg);
}

// ── An app's own icon ("site" logo) ─────────────────────────────────────
// For apps not in either catalog (your own apps): the icon the site itself declares
// (apple-touch-icon, then icon links, then /favicon.ico), fetched once from the app's
// admin-entered address, checked to be a real image under 512 KB, and cached by app id.
const SITE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico', 'image/svg+xml': 'svg' };
const SITE_MAX_BYTES = 512 * 1024;
const http = require('http');
const https = require('https');

function fetchImage(url, redirects = 2) {
  return new Promise((resolve) => {
    let target;
    try { target = new URL(url); } catch { return resolve(null); }
    if (!/^https?:$/.test(target.protocol)) return resolve(null);
    const req = (target.protocol === 'https:' ? https : http).get(target, { timeout: 8000, headers: { 'User-Agent': 'Marquee', Accept: 'image/*' } }, (up) => {
      if (up.statusCode >= 300 && up.statusCode < 400 && up.headers.location && redirects > 0) {
        up.resume();
        return resolve(fetchImage(new URL(up.headers.location, target).href, redirects - 1));
      }
      const type = String(up.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (up.statusCode !== 200 || !SITE_TYPES[type]) { up.resume(); return resolve(null); }
      const chunks = []; let size = 0;
      up.on('data', (c) => { size += c.length; if (size > SITE_MAX_BYTES) { req.destroy(); resolve(null); } else chunks.push(c); });
      up.on('end', () => size <= SITE_MAX_BYTES && resolve({ type, buf: Buffer.concat(chunks) }));
      up.on('error', () => resolve(null));
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

async function findSiteIcon(appUrl) {
  const candidates = [];
  try {
    const html = await fetchText(appUrl, { accept: 'text/html', timeoutMs: 8000 });
    const links = [...html.slice(0, 200000).matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]);
    const attr = (tag, name) => (new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, 'i').exec(tag) || [])[1];
    for (const rel of ['apple-touch-icon', 'icon', 'shortcut icon']) {
      for (const tag of links) if ((attr(tag, 'rel') || '').toLowerCase().split(/\s+/).join(' ') === rel && attr(tag, 'href')) candidates.push(new URL(attr(tag, 'href'), appUrl).href);
    }
  } catch { /* fall back to /favicon.ico */ }
  try { candidates.push(new URL('/favicon.ico', appUrl).href); } catch { return null; }
  for (const url of [...new Set(candidates)]) {
    const img = await fetchImage(url);
    if (img) return img;
  }
  return null;
}

const siteInflight = new Map();
// An app's own icon ({ type, buf }) from the cache, or found and cached once; null if none.
async function loadSiteIcon(app) {
  const dir = path.join(CACHE_DIR, 'site');
  const key = require('crypto').createHash('sha1').update(app.url).digest('hex').slice(0, 16);
  let hit = null;
  try { hit = JSON.parse(fs.readFileSync(path.join(dir, `${key}.json`), 'utf8')); hit.buf = fs.readFileSync(path.join(dir, `${key}.img`)); } catch { hit = null; }
  if (!hit) {
    if (!siteInflight.has(key)) siteInflight.set(key, findSiteIcon(app.url).finally(() => siteInflight.delete(key)));
    hit = await siteInflight.get(key);
    if (!hit) return null;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${key}.img`), hit.buf);
    fs.writeFileSync(path.join(dir, `${key}.json`), JSON.stringify({ type: hit.type }));
  }
  return hit;
}

async function handleSiteIcon(req, res, params) {
  const id = params.id;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return sendJson(res, 400, { error: 'invalid id' });
  const app = require('../routes/customLinks').getCustomLinks().find((l) => l.id === id && l.logo === 'site');
  if (!app) return sendJson(res, 404, { error: 'unknown app' });
  const hit = await loadSiteIcon(app);
  if (!hit) return sendJson(res, 404, { error: 'no icon found' });
  res.writeHead(200, { ...SVG_HEADERS, 'Content-Type': hit.type, 'Cache-Control': 'public, max-age=86400' });
  res.end(hit.buf);
}

// GET /admin/api/app-icons/site?url= — an address's own icon, before the app is saved
// (the editor's "Its own icon" preview). Admin only: it fetches whatever address is given.
async function handleSitePreview(req, res) {
  if (!isAuthenticated(req)) return sendJson(res, 401, { error: 'authentication required' });
  const url = String(parse(req.url, true).query.url || '').slice(0, 500);
  if (!/^https?:\/\//i.test(url)) return sendJson(res, 400, { error: 'enter an http(s) address' });
  const hit = await loadSiteIcon({ url });
  if (!hit) return sendJson(res, 404, { error: 'no icon found' });
  res.writeHead(200, { ...SVG_HEADERS, 'Content-Type': hit.type, 'Cache-Control': 'private, max-age=3600' });
  res.end(hit.buf);
}

async function handleSuggest(req, res) {
  if (!isAuthenticated(req)) return sendJson(res, 401, { error: 'authentication required' });
  const { query } = parse(req.url, true);
  sendJson(res, 200, await suggest(String(query.name || '').slice(0, 80), String(query.url || '').slice(0, 500)));
}

async function handleSearch(req, res) {
  if (!isAuthenticated(req)) return sendJson(res, 401, { error: 'authentication required' });
  const { query } = parse(req.url, true);
  sendJson(res, 200, { results: await search(String(query.q || '').slice(0, 60)) });
}

// The color pulled from an app's logo ('#rrggbb'), or '' — used when its color is "auto".
// ── Uploaded logos ("file:<name>") ────────────────────────────────────────
// For an app with no logo in either catalog and no usable site icon (your own artwork):
// an image uploaded in the editor, kept in /config/app-logos and served by Marquee.
const UPLOAD_DIR = path.join(CONFIG_DIR, 'app-logos');
const UPLOAD_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/svg+xml': 'svg' };
const UPLOAD_MAX_BYTES = 512 * 1024;
const FILE_LOGO_RE = /^file:([a-f0-9-]{36}\.(?:png|jpg|webp|svg))$/;
const MAGIC = { png: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), jpg: (b) => b[0] === 0xff && b[1] === 0xd8,
  webp: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
  svg: (b) => /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(b.subarray(0, 4096).toString('utf8')) };

// POST /admin/api/app-icons/upload { data: "data:image/png;base64,…" } → { logo: "file:<name>" }
async function handleUpload(req, res) {
  if (!isAuthenticated(req)) return sendJson(res, 401, { error: 'authentication required' });
  if (!require('../auth/csrf').verifyCsrf(req)) return sendJson(res, 403, { error: 'csrf token missing or invalid' });
  let body;
  try { body = await require('../lib/http').readJsonBody(req, Math.ceil(UPLOAD_MAX_BYTES * 1.4) + 2000); } catch { return sendJson(res, 400, { error: 'logos can be up to 512 KB' }); }
  const m = /^data:([^;]+);base64,(.+)$/s.exec(body?.data || '');
  const ext = m && UPLOAD_TYPES[m[1]];
  if (!ext) return sendJson(res, 400, { error: 'a PNG, JPEG, WebP or SVG image' });
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > UPLOAD_MAX_BYTES) return sendJson(res, 400, { error: 'logos can be up to 512 KB' });
  if (!MAGIC[ext](buf)) return sendJson(res, 400, { error: `that isn't a ${ext.toUpperCase()} image` });
  fs.mkdirSync(UPLOAD_DIR, { recursive: true, mode: 0o700 });
  const name = `${require('crypto').randomUUID()}.${ext}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, name), buf, { mode: 0o600 });
  sendJson(res, 200, { ok: true, logo: `file:${name}` });
}

// GET /api/app-icon/file/:name — public, like the catalog logos (SVGs sandboxed).
function handleFile(req, res, params) {
  const m = FILE_LOGO_RE.exec(`file:${params.name}`);
  if (!m) return sendJson(res, 404, { error: 'not found' });
  let buf;
  try { buf = fs.readFileSync(path.join(UPLOAD_DIR, m[1])); } catch { return sendJson(res, 404, { error: 'not found' }); }
  const ext = m[1].split('.').pop();
  const type = Object.keys(UPLOAD_TYPES).find((t) => UPLOAD_TYPES[t] === ext);
  res.writeHead(200, { ...SVG_HEADERS, 'Content-Type': type, 'Cache-Control': 'public, max-age=2592000, immutable' });
  res.end(req.method === 'HEAD' ? undefined : buf);
}

async function logoColor(app) {
  const { imageColor, svgColor } = require('../lib/imageColor');
  const m = /^(di|si):(.+)$/.exec(app.logo || '');
  try {
    if (m && m[1] === 'si') { await loadIndexes(); return brands?.has(m[2]) ? `#${brands.get(m[2])}` : ''; }
    if (m) return svgColor(await loadCatalogIcon('di', m[2])) || '';
    if (app.logo === 'site' && app.url) return imageColor(await loadSiteIcon(app)) || '';
    const f = FILE_LOGO_RE.exec(app.logo || '');
    if (f) {
      const buf = fs.readFileSync(path.join(UPLOAD_DIR, f[1]));
      return (f[1].endsWith('.svg') ? svgColor(buf.toString('utf8')) : imageColor({ type: `image/${f[1].endsWith('.jpg') ? 'jpeg' : f[1].split('.').pop()}`, buf })) || '';
    }
  } catch { /* no color */ }
  return '';
}

module.exports = {
  suggest,
  logoColor,
  NAME_RE,
  registerRoutes(router) {
    router.get(/^\/api\/app-icon\/(?<src>di|si)\/(?<name>[^/]+)\.svg$/, handleIcon);
    router.get(/^\/api\/app-icon\/file\/(?<name>[a-f0-9-]{36}\.(?:png|jpg|webp|svg))$/, handleFile);
    router.post('/admin/api/app-icons/upload', handleUpload);
    router.get(/^\/api\/app-icon\/site\/(?<id>[^/]+)$/, handleSiteIcon);
    router.get('/admin/api/app-icons/suggest', handleSuggest);
    router.get('/admin/api/app-icons/site', handleSitePreview);
    router.get('/admin/api/app-icons/search', handleSearch);
  },
};
