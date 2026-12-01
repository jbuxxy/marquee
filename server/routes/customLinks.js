const crypto = require('crypto');
const { isAuthenticated } = require('../auth/requireAuth');
const { verifyCsrf } = require('../auth/csrf');
const { readJsonBody, sendJson } = require('../lib/http');
const { testUpstream } = require('../lib/httpProxy');
const { configStore, getAtPath } = require('../config');
const apps = require('../lib/apps');

// Admin API for Apps (every dashboard card). Storage and rules live in server/lib/apps.js.
//
// The editor groups apps by what they're for and edits each one's connection in place:
// a built-in's lives in Settings (the same fields as the Services tab, env-locked ones
// read-only), a known kind's lives with the app.

// Where each built-in's connection lives in Settings.
const SERVICE_CONNECTIONS = {
  seerr: { url: 'services.seerr.url', key: 'services.seerr.apiKey', publicUrl: 'services.seerr.publicUrl' },
  llibro: { url: 'services.llibro.url', key: 'services.llibro.apiKey', publicUrl: 'services.llibro.publicUrl' },
  plex: { url: 'services.plex.url', key: 'services.plex.token', publicUrl: 'services.plex.publicUrl' },
  jellyfin: { url: 'services.jellyfin.url', key: 'services.jellyfin.apiKey', publicUrl: 'services.jellyfin.publicUrl' },
  abs: { url: 'services.abs.url', key: 'services.abs.apiKey', publicUrl: 'services.abs.publicUrl' },
  tautulli: { url: 'services.tautulli.url', key: 'services.tautulli.apiKey' },
  jellystat: { url: 'services.jellystat.url', key: 'services.jellystat.apiKey' },
};
const SERVICE_NOTES = {
  seerr: 'Movie and TV requests, Recent Requests and recommendations. Its API key is in Seerr → Settings → General.',
  llibro: 'Audiobook requests and audiobook recommendations. Its API key is in Llibro → Settings → General.',
  plex: 'Now playing, Recently Added, search and sign-in with Plex.',
  jellyfin: 'Now playing, Recently Added, search and sign-in with Jellyfin.',
  abs: 'Listeners show in the waveform, on its card and on the map; audiobooks in Recently Added.',
  tautulli: 'Plex history: Activity Insights, the heatmap, and where Plex viewers are.',
  jellystat: 'Jellyfin history: Activity Insights and the heatmap.',
};

// Visible apps, in order: what the dashboard renders. (Name kept from when these were
// "custom links".)
function getCustomLinks() {
  return apps.visibleApps().map(apps.publicApp);
}

function serviceConnections() {
  const out = {};
  for (const [service, paths] of Object.entries(SERVICE_CONNECTIONS)) {
    const field = (path, secret) => {
      const source = configStore.fieldSource(path);
      const v = getAtPath(configStore.resolved(), path);
      return secret ? { set: v !== undefined && v !== null && v !== '', source } : { value: v ?? '', source };
    };
    out[service] = {
      configured: configStore.isServiceConfigured(service),
      url: field(paths.url),
      key: field(paths.key, true),
      ...(paths.publicUrl ? { publicUrl: field(paths.publicUrl) } : {}),
      note: SERVICE_NOTES[service],
    };
  }
  return out;
}

async function handleGetCustomLinks(req, res) {
  if (!isAuthenticated(req)) return sendJson(res, 401, { error: 'authentication required' });
  const { status } = require('../lib/activity');
  const known = Object.fromEntries(Object.entries(apps.KNOWN).map(([k, d]) => [k, { ...d, role: apps.roleOf({ kind: k }) }]));
  sendJson(res, 200, {
    links: apps.getApps().map((a) => {
      const p = apps.publicApp(a);
      const live = p.activity || apps.ADAPTER_KINDS.has(a.kind);
      return live ? { ...p, liveStatus: status(a.id) } : p;
    }),
    builtins: Object.fromEntries(Object.entries(apps.BUILTINS).map(([k, d]) => [k, { ...d, role: apps.roleOf({ service: k }) }])),
    known,
    roles: apps.ROLES,
    services: serviceConnections(),
    colorMode: configStore.resolved().site.colorMode === 'app' ? 'app' : 'theme',
    colorModeLocked: configStore.fieldSource('site.colorMode') === 'env',
  });
}

// Built-ins' connections from the editor, into Settings. A blank key keeps the stored one;
// { disconnect: true } clears the service. Env-sourced fields are never written.
async function applyServiceConnections(connections) {
  if (!connections || typeof connections !== 'object') return;
  const updates = {};
  const put = (path, v) => { if (configStore.fieldSource(path) !== 'env') updates[path] = v; };
  for (const [service, c] of Object.entries(connections)) {
    const paths = SERVICE_CONNECTIONS[service];
    if (!paths || !c || typeof c !== 'object') continue;
    if (c.disconnect === true) {
      for (const p of Object.values(paths)) put(p, null);
      continue;
    }
    for (const [field, path] of Object.entries(paths)) {
      if (typeof c[field] !== 'string') continue;
      const v = c[field].trim().slice(0, 500);
      if (field === 'key' && !v) continue;
      if ((field === 'url' || field === 'publicUrl') && v && !/^https?:\/\//i.test(v)) throw new Error(`${service}: addresses start with http:// or https://`);
      put(path, v ? (field === 'url' ? v.replace(/\/+$/, '') : v) : null);
    }
  }
  if (Object.keys(updates).length) await configStore.setMany(updates);
}

async function handleSaveCustomLinks(req, res) {
  if (!isAuthenticated(req)) return sendJson(res, 401, { error: 'authentication required' });
  if (!verifyCsrf(req)) return sendJson(res, 403, { error: 'csrf token missing or invalid' });
  let body;
  try {
    body = await readJsonBody(req, 200_000);
  } catch {
    return sendJson(res, 400, { error: 'invalid request body' });
  }
  if (!Array.isArray(body.links)) return sendJson(res, 400, { error: 'links must be an array' });
  try {
    await applyServiceConnections(body.connections);
  } catch (err) {
    return sendJson(res, 400, { error: err.message });
  }
  if ((body.colorMode === 'app' || body.colorMode === 'theme') && configStore.fieldSource('site.colorMode') !== 'env') {
    await configStore.set('site.colorMode', body.colorMode);
  }
  const saved = await apps.saveApps(body.links);
  await apps.syncBuiltins();
  sendJson(res, 200, { ok: true, links: saved.map(apps.publicApp) });
}

// POST /admin/api/apps/test { kind, id?, url, key?, user? } — "Test" for a known kind's
// connection. A blank key uses the stored one for that app.
async function testKind(kind, c) {
  const base = String(c.url || '').replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) return { ok: false, error: 'enter an http(s) address' };
  if (kind === 'subsonic') {
    const salt = crypto.randomBytes(6).toString('hex');
    const t = crypto.createHash('md5').update((c.key || '') + salt).digest('hex');
    try {
      const { fetchJson } = require('../lib/httpProxy');
      const data = await fetchJson(`${base}/rest/ping.view?u=${encodeURIComponent(c.user || '')}&t=${t}&s=${salt}&v=1.16.1&c=Marquee&f=json`, { timeoutMs: 6000 });
      const r = data?.['subsonic-response'];
      return r?.status === 'ok' ? { ok: true } : { ok: false, error: r?.error?.message || 'unexpected answer' };
    } catch (err) { return { ok: false, error: err.message }; }
  }
  if (kind === 'emby') return testUpstream(`${base}/System/Info`, { headers: { 'X-Emby-Token': c.key || '' }, timeoutMs: 6000 });
  if (kind === 'djllama') return testUpstream(`${base}/api/v1/integrations/recommendations`, { headers: { Authorization: `Bearer ${c.key || ''}` }, timeoutMs: 6000 });
  return { ok: false, error: 'nothing to test for this app' };
}
async function handleTestKind(req, res) {
  if (!isAuthenticated(req)) return sendJson(res, 401, { error: 'authentication required' });
  if (!verifyCsrf(req)) return sendJson(res, 403, { error: 'csrf token missing or invalid' });
  let body;
  try { body = await readJsonBody(req, 4096); } catch { return sendJson(res, 400, { error: 'invalid request body' }); }
  const prior = apps.getApps().find((a) => a.id === body?.id);
  const kind = prior?.kind || body?.kind;
  if (!apps.KNOWN[kind]?.connection) return sendJson(res, 400, { error: 'unknown kind' });
  const c = { url: body.url, user: body.user, key: body.key || prior?.connection?.key || '' };
  const r = await testKind(kind, c);
  sendJson(res, 200, r.ok ? { ok: true } : { ok: false, error: r.error || (r.status ? `HTTP ${r.status}` : 'no answer') });
}

// POST /admin/api/apps/import/preview { format?, text } → { format, apps: [proposals] }
async function handleImportPreview(req, res) {
  if (!isAuthenticated(req)) return sendJson(res, 401, { error: 'authentication required' });
  if (!verifyCsrf(req)) return sendJson(res, 403, { error: 'csrf token missing or invalid' });
  let body;
  try { body = await readJsonBody(req, 1_100_000); } catch { return sendJson(res, 400, { error: 'that file is over 1 MB' }); }
  try {
    const out = require('../lib/importDashboards').preview(body.text, body.format, apps);
    // Keys found in the file are used on import but not echoed back to the page.
    out.apps = out.apps.map(({ connection, ...p }) => ({ ...p, ...(connection ? { connection: { url: connection.url, user: connection.user, keySet: !!connection.key } } : {}) }));
    sendJson(res, 200, out);
  } catch (err) {
    sendJson(res, 400, { error: err.message });
  }
}

// POST /admin/api/apps/import { format?, text, pick: [ { index, placement?, label? } ] }
// Re-reads the same text server-side (so keys never round-trip through the browser) and
// adds the picked apps after the existing ones. A built-in's connection goes to Settings
// only if that service isn't set up yet.
async function handleImport(req, res) {
  if (!isAuthenticated(req)) return sendJson(res, 401, { error: 'authentication required' });
  if (!verifyCsrf(req)) return sendJson(res, 403, { error: 'csrf token missing or invalid' });
  let body;
  try { body = await readJsonBody(req, 1_200_000); } catch { return sendJson(res, 400, { error: 'that file is over 1 MB' }); }
  let found;
  try { found = require('../lib/importDashboards').preview(body.text, body.format, apps); } catch (err) { return sendJson(res, 400, { error: err.message }); }
  const picks = Array.isArray(body.pick) ? body.pick : [];
  const added = [], skipped = [];
  const connections = {};
  const rows = [];
  const upgrades = new Map(); // existing app id -> { kind, connection }
  for (const pick of picks) {
    const p = found.apps[pick?.index];
    if (!p) continue;
    if (p.duplicate) { skipped.push({ label: p.label, reason: p.duplicate }); continue; }
    if (p.connects) {
      connections[p.service] = { url: p.connection.url, key: p.connection.key, ...(SERVICE_CONNECTIONS[p.service].publicUrl && p.url ? { publicUrl: p.url } : {}) };
      added.push(`${p.label} (connected)`);
      continue;
    }
    if (p.upgrades) {
      upgrades.set(p.upgrades, { kind: p.kind, ...(p.connection ? { connection: p.connection } : {}), ...(p.openWith ? { openWith: p.openWith } : {}) });
      added.push(`${p.label} (now ${p.kind})`);
      continue;
    }
    const row = {
      label: str(pick.label, 60) || p.label, description: p.description, url: p.url, logo: p.logo, color: p.color || '',
      placement: ['card', 'watch', 'bookmark', 'none'].includes(pick.placement) ? pick.placement : p.placement,
      ...(p.kind ? { kind: p.kind } : {}), ...(p.role && !p.kind && !p.service ? { role: p.role } : {}),
      ...(p.hidden ? { hidden: true } : {}), ...(p.openWith ? { openWith: p.openWith } : {}),
      ...(p.kind && p.connection ? { connection: p.connection } : {}),
    };
    if (p.service) {
      if (!configStore.isServiceConfigured(p.service)) {
        if (!p.connection?.key) { skipped.push({ label: p.label, reason: `add its key under Apps → ${apps.BUILTINS[p.service].label}` }); continue; }
        connections[p.service] = { url: p.connection.url, key: p.connection.key, ...(SERVICE_CONNECTIONS[p.service].publicUrl ? { publicUrl: p.url } : {}) };
      }
      row.service = p.service;
      row.url = SERVICE_CONNECTIONS[p.service].publicUrl ? '' : p.url;
    }
    rows.push(row);
    added.push(row.label);
  }
  try { await applyServiceConnections(connections); } catch (err) { return sendJson(res, 400, { error: err.message }); }
  const existing = apps.getApps().map(apps.publicApp);
  // A built-in that exists hidden is shown again instead of added twice.
  const merged = existing.map((a) => {
    if (a.service && (rows.some((r) => r.service === a.service) || connections[a.service])) return { ...a, hidden: false };
    const up = upgrades.get(a.id);
    return up ? { ...a, ...up, logo: a.logo || up.logo || '' } : a;
  });
  const saved = await apps.saveApps([...merged, ...rows.filter((r) => !r.service || !existing.some((a) => a.service === r.service))]);
  await apps.syncBuiltins();
  sendJson(res, 200, { ok: true, added, skipped, links: saved.map(apps.publicApp) });
}
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

module.exports = { handleImportPreview, handleImport, handleGetCustomLinks, handleSaveCustomLinks, handleTestKind, getCustomLinks, sanitizeLink: apps.sanitizeApp, SERVICE_CONNECTIONS };
