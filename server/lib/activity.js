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
// has the dashboard open, every 60s otherwise. Sessions are rebuilt field by field from
// that whitelist, then redacted per viewer exactly like the media servers' (guests: no
// titles, art or IPs; members: IPs tokenized). Artwork is proxied, and only from the
// app's own origin, so a feed can't point browsers (or this server) anywhere else.

const FAST_MS = 5000;
const IDLE_MS = 60000;
const MAX_SESSIONS = 50;
const TYPES = new Set(['music', 'audiobook', 'movie', 'episode', 'video']);
const STATES = new Set(['playing', 'paused', 'buffering']);

const state = new Map(); // app id -> { sessions, sig, failures, art: Map(key -> url), at, lastError }
const pendingStatus = new Map(); // feeds that haven't answered yet (for the admin's status line)
let timer = null;
let subscribers = null; // the SSE subscriber set, handed over by push.js

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : typeof v === 'number' ? String(v) : '');
const ms = (v) => (Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), 1e9 * 1000) : null);

function sameOrigin(url, app) {
  try {
    const u = new URL(url, app.activity.url);
    if (!/^https?:$/.test(u.protocol)) return null;
    const allowed = [app.activity.url, app.url].filter(Boolean).map((x) => new URL(x).origin);
    return allowed.includes(u.origin) ? u.toString() : null;
  } catch { return null; }
}

// One session from the feed, rebuilt from the whitelist, or null.
function normalizeSession(raw, app, art) {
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
  const artUrl = typeof raw.artUrl === 'string' ? sameOrigin(raw.artUrl, app) : null;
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

async function pollOne(app) {
  // The entry appears once the feed has answered, so a tab connecting meanwhile isn't
  // told "nothing playing" before the first real answer.
  const entry = state.get(app.id) || pendingStatus.get(app.id) || { sessions: [], sig: '', failures: 0, art: new Map() };
  entry.at = Date.now();
  const commit = () => { if (!state.has(app.id)) state.set(app.id, entry); };
  try {
    const headers = app.activity.key ? { Authorization: `Bearer ${app.activity.key}` } : {};
    const data = await fetchJson(app.activity.url, { headers, timeoutMs: 6000, redirects: 0 });
    const art = new Map();
    const list = Array.isArray(data?.sessions) ? data.sessions.slice(0, MAX_SESSIONS) : [];
    entry.sessions = list.map((s) => normalizeSession(s, app, art)).filter(Boolean);
    entry.art = art;
    entry.failures = 0;
    entry.lastError = null;
    pendingStatus.delete(app.id);
    commit();
  } catch (err) {
    entry.failures += 1;
    entry.lastError = err.status === 401 || err.status === 403 ? 'the app refused the key' : err.message;
    if (!state.has(app.id)) pendingStatus.set(app.id, entry);
    if (entry.failures === 1 || entry.failures % 20 === 0) logger.warn(`activity feed for "${app.label}" failed:`, err.message);
    if (entry.failures < 2) return; // one blip doesn't clear what's on screen
    entry.sessions = [];
    commit();
  }
  const sig = JSON.stringify(entry.sessions.map((s) => [s.id, s.title, s.state, Math.floor((s.position || 0) / 10000), s.user]));
  if (sig !== entry.sig) { entry.sig = sig; broadcast(app.id); }
}

async function pollAll() {
  const list = apps.activityApps();
  const ids = new Set(list.map((a) => a.id));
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
// at its origin's root):  { "version": 1, "feed": "/api/now-playing", "auth": "bearer", "webhook": true }
// The feed must be on the app's own origin.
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
      return { feed: feed.href, auth: doc.auth === 'bearer' ? 'bearer' : 'none', webhook: doc.webhook === true };
    } catch { /* next */ }
  }
  return null;
}

// ── Webhook ──────────────────────────────────────────────────────────────
// POST /api/activity-hook/:id/:secret — the app says "something changed"; Marquee re-reads
// its feed right away instead of at the next poll. The body is ignored (nothing pushed is
// trusted: the feed is always read with the key), and refreshes are coalesced.
const hookPending = new Map();
function timingSafeEqualStr(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function handleHook(req, res, params) {
  req.resume();
  const app = apps.activityApps().find((a) => a.id === params.id);
  if (!app?.activity.hook || !timingSafeEqualStr(params.secret, app.activity.hook)) return sendJson(res, 404, { error: 'not found' });
  sendJson(res, 202, { ok: true });
  if (hookPending.has(app.id)) return;
  hookPending.set(app.id, setTimeout(() => {
    hookPending.delete(app.id);
    const current = apps.activityApps().find((a) => a.id === app.id);
    if (current) pollOne(current);
  }, 300));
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
  return e ? { ok: e.failures === 0, error: e.lastError || null, sessions: e.sessions?.length || 0, at: e.at || null } : null;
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
  const app = apps.activityApps().find((a) => a.id === params.id);
  if (!app || !sameOrigin(url, app)) return sendJson(res, 404, { error: 'not found' });
  const sameAsFeed = new URL(url).origin === new URL(app.activity.url).origin;
  return forwardImage(res, url, sameAsFeed && app.activity.key ? { Authorization: `Bearer ${app.activity.key}` } : {});
}

module.exports = {
  startActivity,
  discover,
  status,
  onSubscriberAdded,
  snapshotFrames,
  payloadFor,
  normalizeSession,
  registerRoutes(router) {
    router.get('/admin/api/apps/detect-activity', handleDetect);
    router.post(/^\/api\/activity-hook\/(?<id>[A-Za-z0-9_-]{1,64})\/(?<secret>[a-f0-9]{48})$/, handleHook);
    router.get(/^\/api\/app-art\/(?<id>[A-Za-z0-9_-]{1,64})\/(?<key>[a-f0-9]{16})$/, handleArt);
  },
};
