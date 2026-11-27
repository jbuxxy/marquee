const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { CONFIG_DIR } = require('../config');
const { cookieFromRequest } = require('../lib/cookies');
const { buildSetCookie } = require('./session');
const logger = require('../lib/logger');

// Visitor sessions are a separate trust domain from admin sessions
// (server/auth/session.js) — "can change site settings" and "is a known
// Plex/Jellyfin visitor" are different privilege boundaries and shouldn't
// share cookies, secrets, or storage. Structurally this mirrors session.js
// closely (same signed-opaque-id-in-a-Map shape), but each session record
// also carries the visitor's provider/tokens, which admin sessions have no
// equivalent of.
const SECRET_PATH = path.join(CONFIG_DIR, 'visitor-session-secret');
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days, sliding — visitor login is opt-in/low-friction, a longer window than admin's 24h is appropriate
const SESSION_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000; // absolute cap, however active the session
const TOUCH_INTERVAL_MS = 60 * 60 * 1000; // slide the expiry (and write the database) at most hourly
const REVERIFY_INTERVAL_MS = 24 * 60 * 60 * 1000; // re-check the upstream token daily
const SESSION_COOKIE = 'marquee_visitor';
const CSRF_COOKIE = 'marquee_visitor_csrf';

function loadOrCreateSecret() {
  if (process.env.VISITOR_SESSION_SECRET) return process.env.VISITOR_SESSION_SECRET;
  try {
    return fs.readFileSync(SECRET_PATH, 'utf8').trim();
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const secret = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(SECRET_PATH, secret, { mode: 0o600 });
  return secret;
}

const SESSION_SECRET = loadOrCreateSecret();

// id -> { provider, username, plexToken?, plexAccountId?, jellyfinToken?, jellyfinUserId?,
//         owner?, createdAt, touchedAt, verifiedAt, expiresAt }.
const sessions = new Map();

// Sessions are written through to the database (server/lib/store.js: SQLite by default,
// Postgres with DATABASE_URL) so a restart or redeploy doesn't sign everyone out. The
// in-memory Map stays the source of truth for every synchronous read; writes to the
// database are fire-and-forget and never block a request.
const store = require('../lib/store');

function persistSession(id, session) {
  if (!store.storeKind()) return;
  if (session.expiresAt <= Date.now()) return;
  store.putSession(id, 'visitor', { ...session, verifying: undefined }, session.expiresAt)
    .catch((err) => logger.warn('session persist failed:', err.message));
}

function deletePersistedSession(id) {
  if (!store.storeKind()) return;
  store.deleteSession(id).catch((err) => logger.warn('session delete failed:', err.message));
}

// Restores signed-in visitors at startup (server/index.js), before requests are served.
async function loadSessionsFromStore() {
  try {
    const rows = await store.loadSessions('visitor');
    for (const { id, data } of rows) sessions.set(id, data);
    if (rows.length) logger.log(`restored ${rows.length} visitor session(s)`);
  } catch (err) {
    logger.warn('could not restore visitor sessions:', err.message);
  }
}

function sign(value) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(value).digest('hex');
}

function createVisitorSession(data) {
  const id = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const session = { ...data, createdAt: now, touchedAt: now, verifiedAt: now, expiresAt: now + SESSION_TTL_MS };
  sessions.set(id, session);
  persistSession(id, session);
  return `${id}.${sign(id)}`;
}

function parseVisitorToken(token) {
  if (!token) return null;
  const idx = token.lastIndexOf('.');
  if (idx === -1) return null;
  const id = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  const expected = sign(id);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return id;
}

function liveSession(token) {
  const id = parseVisitorToken(token);
  if (!id) return null;
  const session = sessions.get(id);
  if (!session) return null;
  const now = Date.now();
  if (session.expiresAt < now || (session.createdAt && now - session.createdAt > SESSION_MAX_AGE_MS)) {
    sessions.delete(id);
    deletePersistedSession(id);
    return null;
  }
  return { id, session };
}

// Read-only lookup: no expiry slide, no database write. Used by the SSE broadcaster, which
// re-checks every subscriber on every update.
function peekVisitorSession(token) {
  const hit = liveSession(token);
  return hit ? { id: hit.id, ...hit.session } : null;
}

// Upstream re-verification hook (set by routes/visitorAuth.js, which knows how to ask
// plex.tv / Jellyfin). Returns false only when the upstream definitively rejected the
// token (401/403); network errors keep the session.
let verifyUpstream = null;
function setUpstreamVerifier(fn) { verifyUpstream = fn; }

function maybeReverify(id, session) {
  if (!verifyUpstream || session.verifying) return;
  if (Date.now() - (session.verifiedAt || 0) < REVERIFY_INTERVAL_MS) return;
  session.verifying = true;
  Promise.resolve(verifyUpstream(session))
    .then((ok) => {
      if (ok === false) {
        logger.log(`visitor session for ${session.username || 'unknown'} revoked upstream; signing out`);
        sessions.delete(id);
        deletePersistedSession(id);
      } else {
        session.verifiedAt = Date.now();
        persistSession(id, session);
      }
    })
    .catch(() => {})
    .finally(() => { delete session.verifying; });
}

function getVisitorSessionFromToken(token) {
  const hit = liveSession(token);
  if (!hit) return null;
  const { id, session } = hit;
  const now = Date.now();
  if (now - (session.touchedAt || 0) > TOUCH_INTERVAL_MS) {
    session.touchedAt = now;
    session.expiresAt = now + SESSION_TTL_MS; // sliding expiry
    persistSession(id, session);
  }
  maybeReverify(id, session);
  return { id, ...session };
}

function destroyVisitorSession(token) {
  const id = parseVisitorToken(token);
  if (id) {
    sessions.delete(id);
    deletePersistedSession(id);
  }
}

function visitorSessionCookieFromRequest(req) {
  return cookieFromRequest(req, SESSION_COOKIE);
}

// unref()'d so this background cleanup timer never blocks the process from
// exiting on its own (relevant for `node --test`/one-off scripts) — the real
// server stays alive because of its HTTP listener, not this timer.
setInterval(() => {
  const now = Date.now();
  for (const [id, s] of sessions) if (s.expiresAt < now) sessions.delete(id);
}, 60 * 60 * 1000).unref();

module.exports = {
  SESSION_COOKIE,
  CSRF_COOKIE,
  SESSION_TTL_MS,
  createVisitorSession,
  loadSessionsFromStore,
  getVisitorSessionFromToken,
  peekVisitorSession,
  setUpstreamVerifier,
  destroyVisitorSession,
  visitorSessionCookieFromRequest,
  buildSetCookie,
};
