const crypto = require('crypto');
const apps = require('./apps');
const { fetchJson, forwardImage } = require('./httpProxy');
const { stableAnonName } = require('./guestRedact');
const { redactForSession } = require('./memberRedact');
const { peekVisitorSession } = require('../auth/visitorSession');
const { sendJson } = require('./http');
const logger = require('./logger');

// ACTIVITY FEEDS — any custom app can report what's playing on it, so it gets the same
// live treatment as Plex, Jellyfin and AudioBookShelf: a waveform strand, a stream count
// on its card, entries in the now-playing bar and dots on the map.
//
// The app serves a small JSON document (the "now playing" contract, docs/ACTIVITY.md):
//   GET <feed url>   Authorization: Bearer <key>
//   { "sessions": [ { "id", "user", "title", "subtitle"?, "type", "state",
//                     "position"?, "duration"?, "client"?, "device"?, "ip"?, "artUrl"? } ] }
//   type: music | audiobook | movie | episode | video     state: playing | paused | buffering
//   position / duration: milliseconds
//
// Marquee polls it server-side (the key never reaches a browser): every 5s while anyone
// has the dashboard open, every 60s otherwise. Apps that would rather send can POST the
// same document to their webhook ("push"), and Subsonic servers and Emby are read with
// their own APIs (server/lib/playerAdapters.js). Sessions are rebuilt field by field from
// that whitelist, then redacted per viewer exactly like the media servers' (guests: no
// titles, art or IPs; members: IPs tokenized). Artwork is proxied, and only from the
// app's own origin, so a feed can't point browsers (or this server) anywhere else.

const FAST_MS = 5000;
const IDLE_MS = 60000;
const MAX_SESSIONS = 50;
const TYPES = new Set(['music', 'audiobook', 'movie', 'episode', 'video']);
const STATES = new Set(['playing', 'paused', 'buffering']);
const PUSH_TTL_MS = 3 * 60 * 1000; // pushed sessions without a newer push are dropped after this
const MAX_PUSH_BYTES = 64 * 1024;

const state = new Map(); // app id -> { sessions, sig, failures, art: Map(key -> url), at, lastError }
const pendingStatus = new Map(); // feeds that haven't answered yet (for the admin's status line)
let timer = null;
let subscribers = null; // the SSE subscriber set, handed over by push.js

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : typeof v === 'number' ? String(v) : '');
const ms = (v) => (Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), 1e9 * 1000) : null);

// How Marquee follows one app: { app, type: feed|push|subsonic|emby, url, key, user?, hook, history? }
function sourceOf(a) {
  if (apps.ADAPTER_KINDS.has(a.kind)) {
    return { app: a, type: a.kind, url: a.connection.url, key: a.connection.key, user: a.connection.user || '', hook: '' };
  }
  if (a.activity?.mode === 'push') return { app: a, type: 'push', url: a.url, key: '', hook: a.activity.hook };
  return { app: a, type: 'feed', url: a.activity.url, key: a.activity.key || '', hook: a.activity.hook || '', history: a.activity.history || '' };
}
const sources = () => apps.activityApps().map(sourceOf);
const sourceFor = (id) => { const a = apps.activityApps().find((x) => x.id === id); return a ? sourceOf(a) : null; };

function sameOrigin(url, src) {
  try {
    const u = new URL(url, src.url || src.app.url);
    if (!/^https?:$/.test(u.protocol)) return null;
    const allowed = [src.url, src.app.url].filter(Boolean).map((x) => new URL(x).origin);
    return allowed.includes(u.origin) ? u.toString() : null;
  } catch { return null; }
}

// One session from the feed, rebuilt from the whitelist, or null.
function normalizeSession(raw, src, art) {
  const app = src.app;
  if (!raw || typeof raw !== 'object') return null;
  const title = str(raw.title, 200);
  if (!title) return null;
  const id = str(raw.id, 100) || crypto.createHash('sha1').update(`${raw.user}|${title}|${raw.device}`).digest('hex').slice(0, 12);
  const s = {
    id,
    user: str(raw.user, 80) || 'Someone',
    title,
    subtitle: str(raw.subtitle, 200) || null,
    type: TYPES.has(raw.type) ? raw.type : 'video',
    state: STATES.has(raw.state) ? raw.state : 'playing',
    position: ms(raw.position),
    duration: ms(raw.duration),
    client: str(raw.client, 60) || null,
    device: str(raw.device, 60) || null,
    ip: str(raw.ip, 60) || null,
    art: null,
  };
  const artUrl = typeof raw.artUrl === 'string' ? sameOrigin(raw.artUrl, src) : null;
  if (artUrl) {
    const key = crypto.createHash('sha256').update(artUrl).digest('hex').slice(0, 16);
    art.set(key, artUrl);
    s.art = `/api/app-art/${encodeURIComponent(app.id)}/${key}`;
  }
  return s;
}

// What one viewer may see of an app's sessions.
function payloadFor(id, token) {
  const entry = state.get(id);
  if (!entry) return null;
  const session = token ? peekVisitorSession(token) : null;
  if (!session) {
    return {
      id,
      sessions: entry.sessions.map((s) => ({
        id: crypto.createHash('sha256').update(`${id}|${s.id}`).digest('hex').slice(0, 12),
        user: stableAnonName(s.user), title: 'Hidden Title', subtitle: s.subtitle ? 'Hidden Title' : null,
        type: s.type, state: s.state, position: s.position, duration: s.duration, client: s.client,
        device: null, ip: null, art: null, _locked: true,
      })),
    };
  }
  return redactForSession({ id, sessions: entry.sessions }, session);
}

function frame(id, token) {
  const payload = payloadFor(id, token);
  return payload ? `event: app\ndata: ${JSON.stringify(payload)}\n\n` : '';
}

function broadcast(id) {
  if (!subscribers) return;
  for (const sub of subscribers) {
    const f = frame(id, sub.token);
    if (f) try { sub.res.write(f); } catch { /* gone */ }
  }
}

// Every app's current state, for a newly connected tab.
function snapshotFrames(token) {
  return [...state.keys()].map((id) => frame(id, token)).join('');
}

function accept(entry, list, src) {
  const art = new Map();
  entry.sessions = (Array.isArray(list) ? list.slice(0, MAX_SESSIONS) : []).map((s) => normalizeSession(s, src, art)).filter(Boolean);
  entry.art = art;
  entry.failures = 0;
  entry.lastError = null;
}
function publish(id, entry) {
  pendingStatus.delete(id);
  if (!state.has(id)) state.set(id, entry);
  const sig = JSON.stringify(entry.sessions.map((s) => [s.id, s.title, s.state, Math.floor((s.position || 0) / 10000), s.user]));
  if (sig !== entry.sig) { entry.sig = sig; broadcast(id); }
}

async function pollOne(src) {
  const id = src.app.id;
  // The entry appears once the app has answered, so a tab connecting meanwhile isn't
  // told "nothing playing" before the first real answer.
  const entry = state.get(id) || pendingStatus.get(id) || { sessions: [], sig: '', failures: 0, art: new Map() };
  if (src.type === 'push') {
    // Nothing to fetch: what was pushed stands until it's old.
    if (entry.pushedAt && Date.now() - entry.pushedAt > PUSH_TTL_MS && entry.sessions.length) { entry.sessions = []; publish(id, entry); }
    if (!state.has(id) && !entry.pushedAt) { entry.lastError = 'waiting for its first update'; entry.failures = 1; pendingStatus.set(id, entry); }
    return;
  }
  entry.at = Date.now();
  try {
    accept(entry, await require('./playerAdapters').fetchSessions(src), src);
  } catch (err) {
    entry.failures += 1;
    entry.lastError = err.status === 401 || err.status === 403 ? 'the app refused the key' : err.message;
    if (!state.has(id)) pendingStatus.set(id, entry);
    if (entry.failures === 1 || entry.failures % 20 === 0) logger.warn(`activity for "${src.app.label}" failed:`, err.message);
    if (entry.failures < 2) return; // one blip doesn't clear what's on screen
    entry.sessions = [];
  }
  publish(id, entry);
}

async function pollAll() {
  const list = sources();
  const ids = new Set(list.map((s) => s.app.id));
  for (const id of [...pendingStatus.keys()]) if (!ids.has(id)) pendingStatus.delete(id);
  for (const id of [...state.keys()]) {
    if (ids.has(id)) continue;
    // Removed, hidden or no longer a feed: tell browsers it's empty, then forget it.
    state.get(id).sessions = [];
    broadcast(id);
    state.delete(id);
  }
  await Promise.allSettled(list.map(pollOne));
}

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    await pollAll();
    schedule();
  }, subscribers && subscribers.size > 0 ? FAST_MS : IDLE_MS);
  timer.unref();
}

function startActivity(subs) {
  subscribers = subs;
  pollAll().finally(schedule);
}

// ── Discovery ────────────────────────────────────────────────────────────
// An app advertises its feed at /.well-known/now-playing (under its own path first, then
// at its origin's root):
//   { "version": 1, "feed": "/api/now-playing", "auth": "bearer", "webhook": true,
//     "pair"?: "/api/dashboards/pair", "history"?: "/api/now-playing/history" }
// The feed, pairing and history addresses must be on the app's own origin.
async function discover(appUrl) {
  let base;
  try { base = new URL(appUrl); } catch { return null; }
  const candidates = [new URL('.well-known/now-playing', base.href.endsWith('/') ? base.href : `${base.href}/`).href, new URL('/.well-known/now-playing', base).href];
  for (const url of [...new Set(candidates)]) {
    try {
      const doc = await fetchJson(url, { timeoutMs: 5000, redirects: 1 });
      if (!doc || typeof doc.feed !== 'string') continue;
      const feed = new URL(doc.feed, url);
      if (feed.origin !== base.origin || !/^https?:$/.test(feed.protocol)) continue;
      const own = (v) => { try { const u = typeof v === 'string' ? new URL(v, url) : null; return u && u.origin === base.origin ? u.href : null; } catch { return null; } };
      const pair = own(doc.pair), history = own(doc.history);
      return {
        feed: feed.href, auth: doc.auth === 'bearer' ? 'bearer' : 'none', webhook: doc.webhook === true,
        ...(pair ? { pair } : {}), ...(history ? { history } : {}),
      };
    } catch { /* next */ }
  }
  return null;
}

// ── Webhook ──────────────────────────────────────────────────────────────
// POST /api/activity-hook/:id/:secret — the secret URL is the authentication.
//   No body (or not the format): "something changed" — Marquee re-reads the feed right
//   away instead of at the next poll (coalesced).
//   { "sessions": [ … ] }: the update itself ("push"), taken as is, through the same
//   whitelist and redaction as a polled feed. Without a newer push it expires in 3 minutes.
const hookPending = new Map();
function timingSafeEqualStr(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function readBody(req, max = MAX_PUSH_BYTES) {
  return new Promise((resolve) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > max) { resolve(null); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(null));
  });
}
async function handleHook(req, res, params) {
  const src = sourceFor(params.id);
  if (!src?.hook || !timingSafeEqualStr(params.secret, src.hook)) { req.resume(); return sendJson(res, 404, { error: 'not found' }); }
  const raw = await readBody(req);
  if (raw === null) return sendJson(res, 413, { error: 'too large' });
  let pushed = null;
  try { pushed = raw ? JSON.parse(raw) : null; } catch { /* a bare ping */ }
  sendJson(res, 202, { ok: true });
  const id = src.app.id;
  if (Array.isArray(pushed?.sessions)) {
    const entry = state.get(id) || pendingStatus.get(id) || { sessions: [], sig: '', failures: 0, art: new Map() };
    accept(entry, pushed.sessions, src);
    entry.at = entry.pushedAt = Date.now();
    publish(id, entry);
    return;
  }
  if (src.type === 'push' || hookPending.has(id)) return;
  hookPending.set(id, setTimeout(() => {
    hookPending.delete(id);
    const current = sourceFor(id);
    if (current) pollOne(current);
  }, 300));
}

// ── Pairing ──────────────────────────────────────────────────────────────
// The app shows a one-time code (LlamaAmp: Settings → Dashboards); Marquee trades it at
// the app's pairing address for a feed key, handing over its webhook URL. Returns
// { feed, key, history } or throws with a message for the admin.
async function pairWith(appUrl, code, webhookUrl, name) {
  const found = await discover(appUrl);
  if (!found?.pair) throw new Error("this app doesn't offer pairing");
  let data;
  try {
    data = await fetchJson(found.pair, {
      method: 'POST',
      headers: { 'X-LlamaAmp': '1' },
      body: { code: String(code).slice(0, 20), name, webhookUrl },
      timeoutMs: 8000,
      redirects: 0,
    });
  } catch (err) {
    let msg = err.message;
    try { msg = JSON.parse(err.body || '').error || msg; } catch { /* not JSON */ }
    throw new Error(msg);
  }
  if (typeof data?.key !== 'string' || !data.key) throw new Error('the app sent no key');
  const feed = new URL(data.feed || found.feed, found.feed);
  if (feed.origin !== new URL(found.feed).origin) throw new Error('the app named a feed elsewhere');
  return { feed: feed.href, key: data.key.slice(0, 500), history: found.history || '' };
}

// The address browsers (and apps) reach this Marquee at, for webhook URLs handed out.
function publicBase(req) {
  const proto = (process.env.TRUST_PROXY === 'true' && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()) || (req.socket.encrypted ? 'https' : 'http');
  const host = (process.env.TRUST_PROXY === 'true' && String(req.headers['x-forwarded-host'] || '').split(',')[0].trim()) || req.headers.host || 'localhost';
  return `${/^https?$/.test(proto) ? proto : 'http'}://${host.replace(/[^A-Za-z0-9.:\[\]-]/g, '')}`;
}

// POST /admin/api/apps/pair { id, code }
async function handlePair(req, res) {
  const { isAuthenticated } = require('../auth/requireAuth');
  const { verifyCsrf } = require('../auth/csrf');
  const { readJsonBody } = require('./http');
  if (!isAuthenticated(req)) return sendJson(res, 401, { error: 'authentication required' });
  if (!verifyCsrf(req)) return sendJson(res, 403, { error: 'csrf token missing or invalid' });
  let body;
  try { body = await readJsonBody(req, 2048); } catch { return sendJson(res, 400, { error: 'invalid request body' }); }
  const app = apps.getApps().find((a) => a.id === body?.id);
  if (!app || app.service || apps.ADAPTER_KINDS.has(app.kind) || !/^https?:\/\//.test(app.url) || typeof body?.code !== 'string' || !body.code.trim()) {
    return sendJson(res, 400, { error: 'save the app with its address first, then enter the code' });
  }
  try {
    const hook = apps.ensureHook(app.id);
    const { configStore } = require('../config');
    const name = configStore.resolved().site.siteName || 'Marquee';
    const { feed, key, history } = await pairWith(app.url, body.code.trim(), `${publicBase(req)}/api/activity-hook/${app.id}/${hook}`, name);
    await apps.setActivity(app.id, { url: feed, key, history });
    await pollNow(app.id).catch(() => {});
    sendJson(res, 200, { ok: true, feed, status: status(app.id) });
  } catch (err) {
    sendJson(res, 400, { error: `Pairing failed: ${err.message}` });
  }
}

// Read one app now (right after pairing, so the editor shows it connected).
async function pollNow(id) {
  const src = sourceFor(id);
  if (src) await pollOne(src);
}

// GET /admin/api/apps/detect-activity?url= — the admin's "Detect" button.
async function handleDetect(req, res) {
  if (!require('../auth/requireAuth').isAuthenticated(req)) return sendJson(res, 401, { error: 'authentication required' });
  const url = new URL(req.url, 'http://x').searchParams.get('url') || '';
  if (!/^https?:\/\//i.test(url) || url.length > 500) return sendJson(res, 400, { error: 'enter an http(s) address' });
  sendJson(res, 200, (await discover(url)) || { feed: null });
}

// What the admin sees about each feed: when it last answered, and how.
function status(id) {
  const e = state.get(id) || pendingStatus.get(id);
  return e ? { ok: e.failures === 0, error: e.lastError || null, sessions: e.sessions?.length || 0, at: e.at || null, pushedAt: e.pushedAt || null } : null;
}

// Back to the fast cadence as soon as someone opens the page after an idle stretch.
function onSubscriberAdded() {
  pollAll().finally(schedule);
}

// GET /api/app-art/:id/:key — artwork for a session a signed-in viewer can see.
function handleArt(req, res, params) {
  const { getVisitorSession } = require('../auth/requireVisitorAuth');
  const { isAuthenticated } = require('../auth/requireAuth');
  if (!isAuthenticated(req) && !getVisitorSession(req)) return sendJson(res, 401, { error: 'sign in to see artwork' });
  const entry = state.get(params.id);
  const url = entry?.art.get(params.key);
  if (!url) return sendJson(res, 404, { error: 'not found' });
  const src = sourceFor(params.id);
  if (!src || !sameOrigin(url, src)) return sendJson(res, 404, { error: 'not found' });
  // Feeds get their bearer key on their own origin; Subsonic/Emby art URLs carry their auth.
  const sameAsFeed = src.type === 'feed' && new URL(url).origin === new URL(src.url).origin;
  return forwardImage(res, url, sameAsFeed && src.key ? { Authorization: `Bearer ${src.key}` } : {});
}

module.exports = {
  startActivity,
  discover,
  pairWith,
  pollNow,
  sources,
  status,
  onSubscriberAdded,
  snapshotFrames,
  payloadFor,
  normalizeSession,
  registerRoutes(router) {
    router.get('/admin/api/apps/detect-activity', handleDetect);
    router.post('/admin/api/apps/pair', handlePair);
    router.get('/api/app-history', (req, res) => require('./appHistory').handleAppHistory(req, res));
    router.post(/^\/api\/activity-hook\/(?<id>[A-Za-z0-9_-]{1,64})\/(?<secret>[a-f0-9]{48})$/, handleHook);
    router.get(/^\/api\/app-art\/(?<id>[A-Za-z0-9_-]{1,64})\/(?<key>[a-f0-9]{16})$/, handleArt);
  },
};
