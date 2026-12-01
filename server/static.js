const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { CONFIG_DIR, configStore } = require('./config');
const { renderIndex } = require('./lib/renderIndex');
const { stampHtml } = require('./lib/assetStamp');

const FRONTEND_DIR = path.join(__dirname, '..', 'frontend');
const BRANDING_DIR = path.join(CONFIG_DIR, 'branding');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.pdf': 'application/pdf',
  '.md': 'text/markdown; charset=utf-8',
};

// Branding lookup order: an uploaded file for this exact asset, then (for the light/dark
// logo variants) the uploaded base logo, then Marquee's own shipped artwork.
const LOGO_FILES = (base) => [`${base}.png`, `${base}.svg`, `${base}.jpg`];
const BRANDING_OVERRIDES = {
  '/branding/logo': { candidates: LOGO_FILES('logo'), fallback: 'brand/marquee-logo-dark.png' },
  '/branding/logo-dark': { candidates: [...LOGO_FILES('logo-dark'), ...LOGO_FILES('logo')], fallback: 'brand/marquee-logo-dark.png' },
  '/branding/logo-light': { candidates: [...LOGO_FILES('logo-light'), ...LOGO_FILES('logo')], fallback: 'brand/marquee-logo-light.png' },
  '/branding/favicon': { candidates: ['favicon.ico', 'favicon.png'], fallback: 'brand/marquee-mark-32.png' },
  '/branding/og': { candidates: ['og.png', 'og.jpg'], fallback: 'brand/marquee-og.jpg' },
};

function resolveBrandingAsset(req, res, override) {
  for (const name of override.candidates) {
    const candidatePath = path.join(BRANDING_DIR, name);
    if (fs.existsSync(candidatePath)) return serveFile(req, res, candidatePath);
  }
  return serveFile(req, res, path.join(FRONTEND_DIR, 'public', override.fallback));
}

// The address this request reached the site at, for absolute links in the page (the
// link-preview image must be a full URL). Behind a proxy (TRUST_PROXY=true) its
// X-Forwarded-Proto/Host are used.
function siteOrigin(req) {
  const trust = process.env.TRUST_PROXY === 'true';
  const first = (v) => String(v || '').split(',')[0].trim();
  const proto = (trust && first(req.headers['x-forwarded-proto'])) || (req.socket?.encrypted ? 'https' : 'http');
  const host = (trust && first(req.headers['x-forwarded-host'])) || req.headers.host || '';
  return /^https?$/.test(proto) && /^[A-Za-z0-9.-]+(:\d+)?$|^\[[0-9a-fA-F:]+\](:\d+)?$/.test(host) ? `${proto}://${host}` : '';
}

const PAGE_ALIASES = {
  '/setup': '/setup.html',
  '/admin': '/admin.html',
};

function resolveWithinBase(baseDir, requestedPath) {
  const resolved = path.resolve(baseDir, `.${requestedPath}`);
  if (resolved !== baseDir && !resolved.startsWith(baseDir + path.sep)) return null;
  return resolved;
}

// Enforced Content-Security-Policy for every page. No inline <script> or on* handlers exist
// (tests/csp.test.js keeps it that way); third-party code comes only from jsDelivr, pinned
// with SRI. connect-src lists every origin the browser itself fetches from:
//   openlibrary.org (audiobook covers/metadata), tiles.openfreemap.org (map basemap),
//   cdn.jsdelivr.net (the seasonal Lottie player's WebAssembly renderer).
// 'wasm-unsafe-eval' allows compiling that WebAssembly and nothing else.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' https://cdn.jsdelivr.net 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
  "font-src 'self' data: https://cdn.jsdelivr.net",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob:",
  "connect-src 'self' https://openlibrary.org https://tiles.openfreemap.org https://cdn.jsdelivr.net",
  "worker-src 'self' blob:",
  "frame-ancestors 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

const SECURITY_HEADERS = {
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

const ASSETS_DIR = path.join(FRONTEND_DIR, 'assets') + path.sep;

// Static files with conditional requests (304 on a matching ETag) and byte ranges (iOS
// Safari won't play <video> without them). Theme media and fonts under /assets may be
// cached for a week; code and pages revalidate on every load, which costs a 304.
const pages = new Map(); // path -> { mtimeMs, html, etag }
function servePage(req, res, filePath) {
  let page;
  try {
    const stat = fs.statSync(filePath);
    page = pages.get(filePath);
    if (!page || page.mtimeMs !== stat.mtimeMs) {
      const html = stampHtml(fs.readFileSync(filePath, 'utf8'));
      page = { mtimeMs: stat.mtimeMs, html, etag: `"${crypto.createHash('sha1').update(html).digest('base64url').slice(0, 16)}"` };
      pages.set(filePath, page);
    }
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
    return;
  }
  const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ETag: page.etag, ...SECURITY_HEADERS };
  if (req.headers['if-none-match'] === page.etag) { res.writeHead(304, headers); res.end(); return; }
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : page.html);
}

function serveFile(req, res, filePath) {
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const etag = `"${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}"`;
    const headers = {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': filePath.startsWith(ASSETS_DIR) ? 'public, max-age=604800' : 'no-cache',
      ETag: etag,
      'Accept-Ranges': 'bytes',
      ...SECURITY_HEADERS,
    };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    let start = 0, end = stat.size - 1, status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (range && (range[1] || range[2])) {
      if (range[1]) { start = parseInt(range[1], 10); if (range[2]) end = Math.min(parseInt(range[2], 10), end); }
      else start = Math.max(0, stat.size - parseInt(range[2], 10)); // suffix range: last N bytes
      if (start > end || start >= stat.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}`, ...SECURITY_HEADERS });
        res.end();
        return;
      }
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
    }
    headers['Content-Length'] = end - start + 1;
    res.writeHead(status, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(filePath, { start, end }).pipe(res);
  });
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain' });
    res.end('Method not allowed');
    return;
  }

  const override = BRANDING_OVERRIDES[pathname];
  if (override) return resolveBrandingAsset(req, res, override);

  // The dashboard is only reachable once Seerr + at least one of Plex/Jellyfin
  // are actually configured (whether via env vars or the admin UI) — until
  // then every visit to / is sent to the setup wizard instead of a broken page.
  if (pathname === '/' && !configStore.isSetupComplete()) {
    res.writeHead(302, { Location: '/setup' });
    res.end();
    return;
  }

  // Never serve dotfiles or dot-directories, whatever ends up in the frontend folder.
  if (pathname.split('/').some((seg) => seg.startsWith('.'))) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
    return;
  }

  const requestPath = pathname === '/' ? '/index.html' : (PAGE_ALIASES[pathname] || pathname);

  // The dashboard is rendered with the site's settings filled in (server/lib/renderIndex.js).
  if (requestPath === '/index.html') {
    let page;
    try {
      page = renderIndex(siteOrigin(req));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Failed to render page');
      return;
    }
    const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ETag: page.etag, ...SECURITY_HEADERS };
    if (req.headers['if-none-match'] === page.etag) { res.writeHead(304, headers); res.end(); return; }
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : page.html);
    return;
  }
  const resolved = resolveWithinBase(FRONTEND_DIR, requestPath);
  if (!resolved) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('Bad request');
    return;
  }
  // Other pages (settings, setup) get the same versioned script and style links.
  if (resolved.endsWith('.html')) return servePage(req, res, resolved);
  serveFile(req, res, resolved);
}

module.exports = { serveStatic, CONTENT_SECURITY_POLICY };
