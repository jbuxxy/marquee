const { configStore } = require('../config');
const { readJsonBody, sendJson, clientIp, isJsonRequest } = require('../lib/http');
const { isAuthenticated } = require('../auth/requireAuth');
const { verifyCsrf, generateToken } = require('../auth/csrf');
const { createIpLimiter } = require('../auth/rateLimit');
const { generateSecret, matchTotpStep, otpauthUri } = require('../auth/totp');
const session = require('../auth/session');
const visitor = require('../auth/visitorSession');
const logger = require('../lib/logger');

// OWNER SIGN-IN WITH AN AUTHENTICATOR CODE
// The owner can sign in on the dashboard with a 6-digit code from an authenticator app,
// reached through a hidden trigger. A valid code gives the owner view on the dashboard
// and signs in to /admin too. Off until the owner sets it up in /admin → Security
// (or sets OWNER_TOTP_SECRET).
//
// Protections: JSON-only POSTs (no cross-site form login), a per-IP lockout, a global cap
// of 30 failures an hour from anywhere (a distributed guesser can't grind through the
// 1-in-a-million space), and every code works once.

const GLOBAL_MAX_FAILS = 30;
const GLOBAL_WINDOW_MS = 60 * 60 * 1000;
const PENDING_TTL_MS = 15 * 60 * 1000;
const limiter = createIpLimiter();
let globalFails = [];
let lastStep = -1;

function ownerSecret() {
  return process.env.OWNER_TOTP_SECRET || configStore.get('admin.ownerTotp.secret', '') || '';
}
function ownerCodeEnabled() { return !!ownerSecret(); }
function ownerName() { return configStore.get('admin.ownerTotp.name', '') || 'Owner'; }

function globallyLocked() {
  const cutoff = Date.now() - GLOBAL_WINDOW_MS;
  globalFails = globalFails.filter((t) => t > cutoff);
  return globalFails.length >= GLOBAL_MAX_FAILS;
}

// A code's time step is accepted once; anything at or before the last used step is refused.
function claimStep(step) {
  if (step <= lastStep) return false;
  lastStep = step;
  return true;
}

function setAdminCookies(req, res) {
  res.appendHeader('Set-Cookie', session.buildSetCookie(req, session.SESSION_COOKIE, session.createSession(), { maxAgeSeconds: 60 * 60 * 24, httpOnly: true }));
  res.appendHeader('Set-Cookie', session.buildSetCookie(req, session.CSRF_COOKIE, generateToken(), { maxAgeSeconds: 60 * 60 * 24, httpOnly: false }));
}

function setVisitorCookies(req, res, token) {
  const maxAge = Math.floor(visitor.SESSION_TTL_MS / 1000);
  res.appendHeader('Set-Cookie', visitor.buildSetCookie(req, visitor.SESSION_COOKIE, token, { maxAgeSeconds: maxAge, httpOnly: true }));
  res.appendHeader('Set-Cookie', visitor.buildSetCookie(req, visitor.CSRF_COOKIE, generateToken(), { maxAgeSeconds: maxAge, httpOnly: false }));
}

// POST /api/visitor-auth/owner { code }
async function handleOwnerLogin(req, res) {
  if (!isJsonRequest(req)) return sendJson(res, 415, { error: 'expected application/json' });
  const secret = ownerSecret();
  if (!secret) return sendJson(res, 404, { error: 'not available' });
  const ip = clientIp(req);
  if (limiter.ipLockedUntil(ip) || globallyLocked()) {
    res.setHeader('Retry-After', '900');
    return sendJson(res, 429, { error: 'too many attempts — try again later' });
  }
  let body;
  try { body = await readJsonBody(req, 1000); } catch { return sendJson(res, 400, { error: 'invalid body' }); }
  const step = matchTotpStep(secret, body?.code != null ? String(body.code) : '');
  if (step === -1 || !claimStep(step)) {
    limiter.recordIpFailure(ip);
    globalFails.push(Date.now());
    return sendJson(res, 401, { error: 'invalid code' });
  }
  limiter.resetIp(ip);
  const plex = configStore.isServiceConfigured('plex') ? configStore.resolved().services.plex : null;
  const token = visitor.createVisitorSession({
    provider: 'owner',
    username: ownerName(),
    owner: true,
    plexToken: plex?.token || null,
    plexAccountId: null,
  });
  setVisitorCookies(req, res, token);
  setAdminCookies(req, res);
  logger.log(`owner signed in with an authenticator code from ${ip}`);
  sendJson(res, 200, { ok: true, username: ownerName() });
}

// ── /admin setup ───────────────────────────────────────────────────────
function requireAdmin(req, res, { csrf = true } = {}) {
  if (!isAuthenticated(req)) { sendJson(res, 401, { error: 'authentication required' }); return false; }
  if (csrf && !verifyCsrf(req)) { sendJson(res, 403, { error: 'csrf token missing or invalid' }); return false; }
  return true;
}

// GET /admin/api/owner-code
function handleStatus(req, res) {
  if (!requireAdmin(req, res, { csrf: false })) return;
  sendJson(res, 200, { enabled: ownerCodeEnabled(), envManaged: !!process.env.OWNER_TOTP_SECRET, name: ownerName() });
}

// POST /admin/api/owner-code/setup → a new secret to scan, not active until confirmed.
async function handleSetup(req, res) {
  if (!requireAdmin(req, res)) return;
  if (process.env.OWNER_TOTP_SECRET) return sendJson(res, 409, { error: 'managed by OWNER_TOTP_SECRET' });
  const secret = generateSecret();
  await configStore.set('admin.ownerTotp.pending', { secret, at: Date.now() });
  const issuer = configStore.resolved().site?.siteName || 'Marquee';
  sendJson(res, 200, { secret, uri: otpauthUri(secret, { issuer, account: 'owner' }) });
}

// POST /admin/api/owner-code/confirm { code, name } → turns the pending secret on.
async function handleConfirm(req, res) {
  if (!requireAdmin(req, res)) return;
  let body;
  try { body = await readJsonBody(req, 1000); } catch { return sendJson(res, 400, { error: 'invalid body' }); }
  const pending = configStore.get('admin.ownerTotp.pending', null);
  if (!pending?.secret || Date.now() - pending.at > PENDING_TTL_MS) return sendJson(res, 410, { error: 'setup expired — start again' });
  if (matchTotpStep(pending.secret, String(body?.code ?? '')) === -1) return sendJson(res, 400, { error: "That code doesn't match. Check the time on your device and try the next code." });
  const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 40) : '';
  await configStore.set('admin.ownerTotp', { secret: pending.secret, name: name || 'Owner' });
  lastStep = -1;
  sendJson(res, 200, { ok: true });
}

// POST /admin/api/owner-code/disable
async function handleDisable(req, res) {
  if (!requireAdmin(req, res)) return;
  if (process.env.OWNER_TOTP_SECRET) return sendJson(res, 409, { error: 'managed by OWNER_TOTP_SECRET' });
  await configStore.set('admin.ownerTotp', {});
  sendJson(res, 200, { ok: true });
}

// Signing out of the dashboard as the owner signs out of settings too.
function clearAdminCookies(req, res) {
  const token = session.sessionCookieFromRequest(req);
  if (token) session.destroySession(token);
  res.appendHeader('Set-Cookie', session.buildSetCookie(req, session.SESSION_COOKIE, '', { httpOnly: true }));
  res.appendHeader('Set-Cookie', session.buildSetCookie(req, session.CSRF_COOKIE, '', { httpOnly: false }));
}

module.exports = {
  ownerCodeEnabled,
  setAdminCookies,
  clearAdminCookies,
  registerRoutes(router) {
    router.post('/api/visitor-auth/owner', handleOwnerLogin);
    router.get('/admin/api/owner-code', handleStatus);
    router.post('/admin/api/owner-code/setup', handleSetup);
    router.post('/admin/api/owner-code/confirm', handleConfirm);
    router.post('/admin/api/owner-code/disable', handleDisable);
  },
};
