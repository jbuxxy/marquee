// Versions every script and stylesheet a page links to with a hash of that file's
// contents, so a browser never pairs a new page with an old cached copy. That matters
// beyond normal updates: when Marquee takes over an address that another site used to
// serve, the old site's files may sit in visitors' caches under the very same paths
// (js/…, css/…), possibly with no cache headers, which browsers treat as fresh for days.
//
// Pages also carry <meta name="mq-build">, a hash over all scripts and styles, which the
// scripts that load other scripts later (workers, waveform modes, seasonal effects) add
// to those URLs.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FRONTEND_DIR = path.join(__dirname, '..', '..', 'frontend');
const REF = /((?:src|href)=")((?:js|css)\/[^"?#]+\.(?:js|css))(?:\?v=[^"]*)?"/g;

const fileHashes = new Map(); // rel path -> { mtimeMs, size, hash }

function hashOf(rel) {
  const full = path.join(FRONTEND_DIR, rel);
  if (!full.startsWith(FRONTEND_DIR + path.sep)) return null;
  let stat;
  try { stat = fs.statSync(full); } catch { return null; }
  const known = fileHashes.get(rel);
  if (known && known.mtimeMs === stat.mtimeMs && known.size === stat.size) return known.hash;
  const hash = crypto.createHash('sha1').update(fs.readFileSync(full)).digest('base64url').slice(0, 10);
  fileHashes.set(rel, { mtimeMs: stat.mtimeMs, size: stat.size, hash });
  return hash;
}

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(js|css)$/.test(entry.name)) out.push(path.relative(FRONTEND_DIR, full).split(path.sep).join('/'));
  }
  return out;
}

let build = null;
// One hash for the whole frontend. Worked out once per process: assets only change with
// a new image (or a restart in development).
function buildId() {
  if (build) return build;
  const h = crypto.createHash('sha1');
  for (const rel of ['js', 'css'].flatMap((d) => { try { return walk(path.join(FRONTEND_DIR, d)); } catch { return []; } }).sort()) {
    h.update(rel).update(hashOf(rel) || '');
  }
  build = h.digest('base64url').slice(0, 10);
  return build;
}

function stampHtml(html) {
  return html
    .replace(REF, (m, attr, rel) => {
      const hash = hashOf(rel);
      return hash ? `${attr}${rel}?v=${hash}"` : m;
    })
    .replace('</head>', `  <meta name="mq-build" content="${buildId()}">\n</head>`);
}

module.exports = { stampHtml, buildId };
