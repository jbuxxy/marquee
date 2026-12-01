const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const crypto = require('crypto');
const { isAuthenticated } = require('../auth/requireAuth');
const { verifyCsrf } = require('../auth/csrf');
const { readJsonBody, sendJson } = require('../lib/http');
const { CONFIG_DIR, configStore } = require('../config');

// GUIDES — the row of pills under the cards ("Stream Guide", "App Guide", …). Each is a
// PDF uploaded here or a link to a page anywhere, with its own icon, color and order.
// None ship by default: they're whatever the admin adds.
//
//   { id, label, sublabel, icon, color, type: 'pdf'|'link', fileName? (pdf), url? (link) }
//   icon:  ti:<tabler icon> | di:<dashboard icon> | si:<simple icon>   (default ti:file-text)
//   color: #rrggbb | a theme color name (PALETTE) | '' (next in the palette)
//
// Stored at site.guides (a list, persisted only like the apps' old customLinks); PDFs in
// <config>/guides/<file>.pdf, served publicly at /guides/<id>.

const GUIDES_DIR = path.join(CONFIG_DIR, 'guides');
const MAX_BYTES = 10 * 1024 * 1024; // PDFs run larger than logo/favicon uploads
const MAX_GUIDES = 20;
const PALETTE = ['gold', 'green', 'indigo', 'purple', 'orange', 'accent'];
const ICON_RE = /^ti:[a-z0-9-]{1,60}$|^(di|si):[a-z0-9][a-z0-9-]{0,80}$/;
const ID_RE = /^[a-zA-Z0-9-]{1,64}$/;
const FILE_RE = /^[a-f0-9-]{36}\.pdf$/;

function requireAuthOr401(req, res) {
  if (!isAuthenticated(req)) {
    sendJson(res, 401, { error: 'authentication required' });
    return false;
  }
  return true;
}

function requireCsrfOr403(req, res) {
  if (!verifyCsrf(req)) {
    sendJson(res, 403, { error: 'csrf token missing or invalid' });
    return false;
  }
  return true;
}

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// A stored guide with every field filled in (older ones were PDF-only, label+sublabel).
function normalize(g) {
  return {
    id: g.id,
    label: g.label,
    sublabel: g.sublabel || '',
    icon: ICON_RE.test(g.icon || '') ? g.icon : 'ti:file-text',
    color: /^#[0-9a-f]{6}$/i.test(g.color || '') || PALETTE.includes(g.color) ? g.color : '',
    type: g.type === 'link' ? 'link' : 'pdf',
    ...(g.type === 'link' ? { url: g.url } : { fileName: g.fileName }),
  };
}

function getGuides() {
  return (configStore.get('site.guides', []) || []).filter((g) => g && g.id && g.label).map(normalize);
}

// What the dashboard gets: where each pill goes, never the file name on disk.
function publicGuides() {
  return getGuides().map((g) => ({
    id: g.id, label: g.label, sublabel: g.sublabel, icon: g.icon, color: g.color, type: g.type,
    href: g.type === 'link' ? g.url : `/guides/${g.id}`,
  }));
}

async function handleGetGuides(req, res) {
  if (!requireAuthOr401(req, res)) return;
  sendJson(res, 200, { guides: getGuides(), palette: PALETTE });
}

function parseDataUri(dataUri) {
  const match = /^data:([^;]+);base64,(.+)$/s.exec(dataUri || '');
  if (!match) return null;
  return { mime: match[1], buffer: Buffer.from(match[2], 'base64') };
}

const fileExists = (name) => FILE_RE.test(name || '') && fs.existsSync(path.join(GUIDES_DIR, name));

// POST /admin/api/guides/upload { data: "data:application/pdf;base64,…" } → { fileName }
// The file is kept once a saved guide refers to it (orphans go on the next save).
async function handleUploadGuideFile(req, res) {
  if (!requireAuthOr401(req, res)) return;
  if (!requireCsrfOr403(req, res)) return;
  let body;
  try {
    body = await readJsonBody(req, Math.ceil(MAX_BYTES * 1.4) + 10_000);
  } catch {
    return sendJson(res, 400, { error: 'invalid request body (PDFs up to 10MB)' });
  }
  const parsed = parseDataUri(body.data);
  if (!parsed) return sendJson(res, 400, { error: 'expected a base64 data URI' });
  if (parsed.mime !== 'application/pdf' || parsed.buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
    return sendJson(res, 400, { error: 'guides must be PDF files' });
  }
  if (parsed.buffer.length > MAX_BYTES) return sendJson(res, 400, { error: 'file too large (max 10MB)' });
  await fsp.mkdir(GUIDES_DIR, { recursive: true, mode: 0o700 });
  const fileName = `${crypto.randomUUID()}.pdf`;
  await fsp.writeFile(path.join(GUIDES_DIR, fileName), parsed.buffer, { mode: 0o600 });
  sendJson(res, 200, { ok: true, fileName });
}

// POST /admin/api/guides { guides: [ … ] } — the whole list, in display order. A PDF guide
// keeps its stored file unless it names a newly uploaded one.
async function handleSaveGuides(req, res) {
  if (!requireAuthOr401(req, res)) return;
  if (!requireCsrfOr403(req, res)) return;
  let body;
  try {
    body = await readJsonBody(req, 100_000);
  } catch {
    return sendJson(res, 400, { error: 'invalid request body' });
  }
  if (!Array.isArray(body.guides)) return sendJson(res, 400, { error: 'guides must be a list' });
  if (body.guides.length > MAX_GUIDES) return sendJson(res, 400, { error: `maximum ${MAX_GUIDES} guides` });

  const prior = getGuides();
  const next = [];
  for (const raw of body.guides) {
    const label = str(raw?.label, 60);
    if (!label) return sendJson(res, 400, { error: 'every guide needs a label' });
    const old = prior.find((g) => g.id === raw.id);
    const id = old ? old.id : (ID_RE.test(raw.id || '') && !prior.some((g) => g.id === raw.id) ? raw.id : crypto.randomUUID());
    const type = raw.type === 'link' ? 'link' : 'pdf';
    const entry = { id, label, sublabel: str(raw.sublabel, 80), icon: str(raw.icon, 90), color: str(raw.color, 7), type };
    if (type === 'link') {
      const url = str(raw.url, 500);
      if (!/^https?:\/\/[^\s"'<>]+$/i.test(url)) return sendJson(res, 400, { error: `"${label}": links start with http:// or https://` });
      entry.url = url;
    } else {
      const fileName = fileExists(raw.fileName) ? raw.fileName : old?.type === 'pdf' && fileExists(old.fileName) ? old.fileName : null;
      if (!fileName) return sendJson(res, 400, { error: `"${label}": upload a PDF` });
      entry.fileName = fileName;
    }
    next.push(normalize(entry));
  }
  if (new Set(next.map((g) => g.id)).size !== next.length) return sendJson(res, 400, { error: 'duplicate guide' });

  await configStore.set('site.guides', next);
  await removeOrphans(next);
  sendJson(res, 200, { ok: true, guides: next });
}

async function removeOrphans(guides) {
  const keep = new Set(guides.filter((g) => g.type === 'pdf').map((g) => g.fileName));
  let names = [];
  try { names = await fsp.readdir(GUIDES_DIR); } catch { return; }
  // Leave files uploaded in the last hour: an editor may still be about to save them.
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const name of names) {
    if (keep.has(name) || !/\.pdf$/.test(name)) continue;
    const p = path.join(GUIDES_DIR, name);
    try { if ((await fsp.stat(p)).mtimeMs < cutoff || !FILE_RE.test(name)) await fsp.rm(p, { force: true }); } catch { /* gone */ }
  }
}

async function handleDeleteGuide(req, res, params) {
  if (!requireAuthOr401(req, res)) return;
  if (!requireCsrfOr403(req, res)) return;

  const guides = getGuides();
  const target = guides.find((g) => g.id === params.id);
  if (!target) return sendJson(res, 404, { error: 'guide not found' });

  if (target.type === 'pdf' && target.fileName && !guides.some((g) => g !== target && g.fileName === target.fileName)) {
    await fsp.rm(path.join(GUIDES_DIR, path.basename(target.fileName)), { force: true });
  }
  const next = guides.filter((g) => g.id !== params.id);
  await configStore.set('site.guides', next);
  sendJson(res, 200, { ok: true, guides: next });
}

// Public (no auth) — same trust level as /branding/* assets, just a file to view. No
// script-related CSP here: Chrome's PDF viewer refuses to run under object-src 'none'.
function handleServeGuideFile(req, res, params) {
  const target = getGuides().find((g) => g.id === params.id);
  const notFound = () => { res.writeHead(404, { 'Content-Type': 'text/plain', 'X-Content-Type-Options': 'nosniff' }); res.end('Not found'); };
  if (!target) return notFound();
  if (target.type === 'link') {
    res.writeHead(302, { Location: target.url, 'Cache-Control': 'no-cache' });
    return res.end();
  }
  const filePath = path.join(GUIDES_DIR, path.basename(target.fileName || ''));
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) return notFound();
    const name = `${target.label.replace(/[^A-Za-z0-9 ._-]/g, '').trim() || 'guide'}.pdf`;
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Length': stat.size,
      'Content-Disposition': `inline; filename="${name}"`,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Content-Security-Policy': "frame-ancestors 'self'",
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath).pipe(res);
  });
}

module.exports = {
  handleGetGuides, handleSaveGuides, handleUploadGuideFile, handleDeleteGuide, handleServeGuideFile,
  getGuides, publicGuides, GUIDES_DIR, PALETTE,
};
