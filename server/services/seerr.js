const { parse } = require('url');
const { forward, fetchJson, testUpstream } = require('../lib/httpProxy');
const { readJsonBody, sendJson } = require('../lib/http');
const { getVisitorSession, requireVisitorAuth } = require('../auth/requireVisitorAuth');
const { CSRF_COOKIE: VISITOR_CSRF_COOKIE } = require('../auth/visitorSession');
const { verifyCsrf } = require('../auth/csrf');
const { configStore } = require('../config');
const { createWindowLimiter } = require('../auth/rateLimit');
const { sanitizeSeerrRequestsForGuest, lockedMediaDetail } = require('../lib/guestRedact');
const { broadcastSignal } = require('../lib/push');
const logger = require('../lib/logger');
const { sendForViewer, relayForViewer } = require('../lib/memberRedact');

function seerrHeaders(cfg) {
  return { 'X-Api-Key': cfg.apiKey };
}

function test(cfg) {
  return testUpstream(`${cfg.url}/api/v1/status`, { headers: seerrHeaders(cfg) });
}

// One shared copy of the request list instead of a Seerr call per tab per poll. Kept
// current by the Seerr webhook and by our own request creation (refreshRequestsSoon), with
// a 5-minute expiry as the safety net for a missed webhook.
const REQUESTS_TTL_MS = 5 * 60 * 1000;
let requestsCache = { key: '', data: null, at: 0 };
let requestsInFlight = null;
let refreshDebounce = null;

function seerrCfg() { return configStore.resolved().services.seerr; }

function loadRequests(force = false) {
  const cfg = seerrCfg();
  const key = `${cfg.url}|${cfg.apiKey}`;
  if (!force && requestsCache.key === key && requestsCache.data && Date.now() - requestsCache.at < REQUESTS_TTL_MS) {
    return Promise.resolve(requestsCache.data);
  }
  if (requestsInFlight) return requestsInFlight;
  requestsInFlight = fetchJson(`${cfg.url}/api/v1/request?take=150&sort=added&filter=all`, { headers: seerrHeaders(cfg) })
    .then(async (data) => {
      if (!Array.isArray(data?.results)) throw new Error('unexpected Seerr response');
      // Best-effort: a failure here just leaves Coming Soon with requests only.
      const processing = await loadProcessingMovies(cfg, data.results).catch((err) => {
        logger.warn('Seerr processing-movie lookup failed:', err.message);
        return [];
      });
      data = { ...data, processing };
      requestsCache = { key, data, at: Date.now() };
      return data;
    })
    .finally(() => { requestsInFlight = null; });
  return requestsInFlight;
}

// Movies Radarr is waiting on that have no request in the list above: added straight
// in Radarr, or requested so long ago the request has scrolled off. Seerr syncs Radarr,
// so these show up as "processing" media with no request of their own. Only the
// Coming Soon strip uses them (js/feature/requests.js), never Recent Requests. Seerr's
// media list carries no title or dates, so each movie's detail is looked up here and
// kept for 12 hours: one lookup per title for every open tab, not one per tab.
const PROCESSING_DETAIL_TTL_MS = 12 * 60 * 60 * 1000;
const processingDetailCache = new Map(); // tmdbId -> { at, value }

async function processingDetail(cfg, tmdbId) {
  const hit = processingDetailCache.get(tmdbId);
  if (hit && Date.now() - hit.at < PROCESSING_DETAIL_TTL_MS) return hit.value;
  const d = await fetchJson(`${cfg.url}/api/v1/movie/${tmdbId}`, { headers: seerrHeaders(cfg) });
  const value = {
    tmdbId,
    title: d.title || d.originalTitle || null,
    posterPath: d.posterPath || null,
    backdropPath: d.backdropPath || null,
    overview: d.overview || null,
    releaseDate: d.releaseDate || null,
    digitalRelease: d.digitalRelease || null,
    physicalRelease: d.physicalRelease || null,
  };
  processingDetailCache.set(tmdbId, { at: Date.now(), value });
  return value;
}

async function loadProcessingMovies(cfg, requests) {
  const requested = new Set(requests.map((r) => r.media?.tmdbId).filter(Boolean));
  const media = await fetchJson(`${cfg.url}/api/v1/media?take=200&filter=processing&sort=added`, { headers: seerrHeaders(cfg) });
  const ids = (media?.results ?? [])
    .filter((m) => m.mediaType === 'movie' && m.tmdbId && !requested.has(m.tmdbId))
    .map((m) => m.tmdbId);
  const live = new Set(ids);
  for (const id of processingDetailCache.keys()) if (!live.has(id)) processingDetailCache.delete(id);
  const out = [];
  // A few at a time, so a cold cache doesn't fire dozens of lookups at Seerr at once.
  for (let i = 0; i < ids.length; i += 6) {
    const batch = await Promise.all(ids.slice(i, i + 6).map((id) => processingDetail(cfg, id).catch(() => null)));
    for (const d of batch) if (d?.title) out.push(d);
  }
  return out;
}

// Debounced refresh, then tell every open tab to re-read the (now fresh) list.
function refreshRequestsSoon() {
  if (!configStore.isServiceConfigured('seerr')) return;
  clearTimeout(refreshDebounce);
  refreshDebounce = setTimeout(() => {
    loadRequests(true).then(() => broadcastSignal('requests-changed')).catch(() => {});
  }, 2000);
}

async function handleRequests(req, res) {
  let data;
  try {
    data = await loadRequests();
  } catch {
    if (!requestsCache.data) return sendJson(res, 502, { error: 'upstream unavailable' });
    data = requestsCache.data; // stale beats nothing
  }
  if (!getVisitorSession(req)) {
    const { processing: _p, ...rest } = data;
    return sendJson(res, 200, sanitizeSeerrRequestsForGuest(rest));
  }
  sendForViewer(req, res, data);
}

// Signed-in only: results say which titles are already on the server.
async function handleSearch(req, res, params, cfg) {
  if (!requireVisitorAuth(req, res)) return;
  const { query } = parse(req.url, true);
  if (typeof query.query !== 'string' || !query.query.trim()) {
    return sendJson(res, 400, { error: 'query parameter required' });
  }
  const page = /^\d{1,3}$/.test(query.page || '') ? query.page : '1';
  const upstreamUrl = `${cfg.url}/api/v1/search?query=${encodeURIComponent(query.query.trim().slice(0, 200))}&page=${page}`;
  await relayForViewer(req, res, upstreamUrl, { headers: seerrHeaders(cfg) });
}

// Overseerr/Jellyseerr permission bitmask — mirrored here (Seerr has no documented "what
// can I do" endpoint) so request overrides (quality profile/root folder/4K) are
// re-validated server-side rather than trusted from the client.
const PERM = {
  ADMIN: 2,
  AUTO_APPROVE: 128,
  AUTO_APPROVE_MOVIE: 256,
  AUTO_APPROVE_TV: 512,
  AUTO_APPROVE_4K: 32768,
  AUTO_APPROVE_4K_MOVIE: 65536,
  AUTO_APPROVE_4K_TV: 131072,
};
const USERS_CACHE_MS = 5 * 60 * 1000;
let usersCache = { key: '', users: null, ts: 0 };

// Every Seerr user (paged — a fixed take=200 silently missed larger servers), cached
// briefly since this is called on card renders and requests.
async function seerrUsers(cfg) {
  const key = `${cfg.url}|${cfg.apiKey}`;
  if (usersCache.key === key && usersCache.users && Date.now() - usersCache.ts < USERS_CACHE_MS) return usersCache.users;
  const users = [];
  for (let skip = 0; skip < 5000; skip += 100) {
    const page = await fetchJson(`${cfg.url}/api/v1/user?take=100&skip=${skip}`, { headers: seerrHeaders(cfg) });
    const results = page?.results || [];
    users.push(...results);
    if (results.length < 100) break;
  }
  usersCache = { key, users, ts: Date.now() };
  return users;
}

// The Seerr user this visitor maps to: by plex.tv account id for Plex logins, by Jellyfin
// user id for Jellyfin logins (Jellyseerr). null when the account was never imported.
async function resolveSeerrUser(session, cfg) {
  const users = await seerrUsers(cfg);
  // The owner (authenticator sign-in) requests as Seerr's first admin user.
  if (session.provider === 'owner') {
    return users.filter((u) => (u.permissions || 0) & PERM.ADMIN).sort((a, b) => a.id - b.id)[0] || null;
  }
  if (session.provider === 'plex' && session.plexAccountId != null) {
    return users.find((u) => u.plexId === session.plexAccountId) || null;
  }
  if (session.provider === 'jellyfin' && session.jellyfinUserId) {
    const want = String(session.jellyfinUserId).replace(/-/g, '').toLowerCase();
    return users.find((u) => String(u.jellyfinUserId || '').replace(/-/g, '').toLowerCase() === want) || null;
  }
  return null;
}

const NO_CAPS = { linked: false, admin: false, autoApproveMovie: false, autoApproveTv: false, autoApprove4kMovie: false, autoApprove4kTv: false };

async function resolveSeerrCapabilities(session, cfg) {
  let user = null;
  try {
    user = await resolveSeerrUser(session, cfg);
  } catch (err) {
    logger.warn('seerr user lookup failed:', err.message);
  }
  if (!user) return NO_CAPS;
  const perm = user.permissions || 0;
  const admin = !!(perm & PERM.ADMIN);
  return {
    linked: true,
    seerrUserId: user.id,
    admin,
    autoApproveMovie: admin || !!(perm & PERM.AUTO_APPROVE) || !!(perm & PERM.AUTO_APPROVE_MOVIE),
    autoApproveTv: admin || !!(perm & PERM.AUTO_APPROVE) || !!(perm & PERM.AUTO_APPROVE_TV),
    autoApprove4kMovie: admin || !!(perm & PERM.AUTO_APPROVE_4K) || !!(perm & PERM.AUTO_APPROVE_4K_MOVIE),
    autoApprove4kTv: admin || !!(perm & PERM.AUTO_APPROVE_4K) || !!(perm & PERM.AUTO_APPROVE_4K_TV),
  };
}

// Requests per Seerr user per hour — generous for people, a ceiling for a stolen session.
const takeRequestToken = createWindowLimiter({ limit: 20, windowMs: 60 * 60 * 1000 });

async function handleMyPermissions(req, res, params, cfg) {
  const session = requireVisitorAuth(req, res);
  if (!session) return;
  const { seerrUserId, ...caps } = await resolveSeerrCapabilities(session, cfg);
  sendJson(res, 200, caps);
}

async function handleServiceList(req, res, params, cfg) {
  const session = requireVisitorAuth(req, res);
  if (!session) return;
  const { svc } = params;
  const caps = await resolveSeerrCapabilities(session, cfg);
  const allowed = caps.admin || (svc === 'sonarr' ? caps.autoApproveTv : caps.autoApproveMovie);
  if (!allowed) return sendJson(res, 403, { error: 'not permitted' });
  await forward(res, `${cfg.url}/api/v1/service/${svc}`, { headers: seerrHeaders(cfg) });
}

async function handleServiceDetail(req, res, params, cfg) {
  const session = requireVisitorAuth(req, res);
  if (!session) return;
  const { svc, id } = params;
  const caps = await resolveSeerrCapabilities(session, cfg);
  const allowed = caps.admin || (svc === 'sonarr' ? caps.autoApproveTv : caps.autoApproveMovie);
  if (!allowed) return sendJson(res, 403, { error: 'not permitted' });
  await forward(res, `${cfg.url}/api/v1/service/${svc}/${id}`, { headers: seerrHeaders(cfg) });
}

// No auth check previously existed here at all — any visitor to the public
// dashboard could create a real Seerr request. Gating this behind a visitor
// session is both the correct fix on its own and a prerequisite for the
// auto-approve picker, which needs a real session to check capabilities
// against.
async function handleCreateRequest(req, res, params, cfg) {
  const session = requireVisitorAuth(req, res);
  if (!session) return;
  if (!verifyCsrf(req, VISITOR_CSRF_COOKIE)) return sendJson(res, 403, { error: 'invalid csrf token' });

  let body;
  try {
    body = await readJsonBody(req);
  } catch {
    return sendJson(res, 400, { error: 'invalid request body' });
  }
  const mediaId = Number(body.mediaId);
  if (!Number.isInteger(mediaId) || mediaId <= 0 || !['movie', 'tv'].includes(body.mediaType)) {
    return sendJson(res, 400, { error: 'mediaId and mediaType (movie|tv) are required' });
  }

  // Requests are made AS the visitor's own Seerr user (X-Api-User), so Seerr applies that
  // user's permissions, quotas and auto-approve rules and shows them as the requester.
  // Without it every request was the admin's, and auto-approved.
  const caps = await resolveSeerrCapabilities(session, cfg);
  if (!caps.linked) {
    return sendJson(res, 403, { error: 'not_linked', message: "Your account isn't set up in Seerr yet. Ask the server owner to import it." });
  }
  if (!takeRequestToken(String(caps.seerrUserId))) {
    return sendJson(res, 429, { error: 'too many requests — try again later' });
  }
  const asUser = { ...seerrHeaders(cfg), 'X-Api-User': String(caps.seerrUserId) };
  const canOverride = caps.admin || (body.mediaType === 'tv' ? caps.autoApproveTv : caps.autoApproveMovie);

  // Overrides (quality profile/root folder/server) are only ever honored
  // after the capability re-check above — a client sending them without the
  // permission to back it up just gets them silently dropped, falling
  // through to Seerr's own configured defaults.
  const payload = { mediaId, mediaType: body.mediaType };
  if (body.mediaType === 'tv') {
    payload.seasons = Array.isArray(body.seasons) && body.seasons.every((n) => Number.isInteger(n) && n >= 0)
      ? body.seasons.slice(0, 200)
      : 'all';
  }
  if (canOverride) {
    if (body.serverId != null) payload.serverId = body.serverId;
    if (body.profileId != null) payload.profileId = body.profileId;
    if (body.rootFolder) payload.rootFolder = body.rootFolder;
    if (body.languageProfileId != null) payload.languageProfileId = body.languageProfileId;
  }

  let primary;
  try {
    primary = await fetchJson(`${cfg.url}/api/v1/request`, { method: 'POST', headers: asUser, body: payload });
  } catch (err) {
    return sendJson(res, err.status || 502, { error: 'request failed' });
  }

  // 4K is a fully independent request/media-status track in Seerr, not a
  // flag on the primary one — fired as its own separate call, only when the
  // session specifically has 4K auto-approve for this media type.
  let also4k = null;
  if (canOverride && body.also4k) {
    const can4k = caps.admin || (body.mediaType === 'tv' ? caps.autoApprove4kTv : caps.autoApprove4kMovie);
    if (can4k) {
      const payload4k = { ...payload, is4k: true };
      delete payload4k.serverId; delete payload4k.profileId; delete payload4k.rootFolder;
      if (body.serverId4k != null) payload4k.serverId = body.serverId4k;
      if (body.profileId4k != null) payload4k.profileId = body.profileId4k;
      if (body.rootFolder4k) payload4k.rootFolder = body.rootFolder4k;
      try {
        also4k = await fetchJson(`${cfg.url}/api/v1/request`, { method: 'POST', headers: asUser, body: payload4k });
      } catch (err) {
        logger.warn('4k request failed:', err.message);
      }
    }
  }

  // Refresh the shared list and tell every tab (including this requester's) to re-read it.
  refreshRequestsSoon();

  sendJson(res, 200, { ...primary, also4k });
}

async function handleMovie(req, res, params, cfg) {
  if (!getVisitorSession(req)) return sendJson(res, 200, lockedMediaDetail());
  await relayForViewer(req, res, `${cfg.url}/api/v1/movie/${params.id}`, { headers: seerrHeaders(cfg) });
}

async function handleTv(req, res, params, cfg) {
  if (!getVisitorSession(req)) return sendJson(res, 200, lockedMediaDetail());
  await relayForViewer(req, res, `${cfg.url}/api/v1/tv/${params.id}`, { headers: seerrHeaders(cfg) });
}

module.exports = {
  refreshRequestsSoon,
  test,
  routes: [
    { method: 'GET', matcher: '/api/seerr/requests', handler: handleRequests },
    { method: 'GET', matcher: '/api/seerr/search', handler: handleSearch },
    { method: 'GET', matcher: '/api/seerr/my-permissions', handler: handleMyPermissions },
    { method: 'GET', matcher: /^\/api\/seerr\/service\/(?<svc>radarr|sonarr)$/, handler: handleServiceList },
    { method: 'GET', matcher: /^\/api\/seerr\/service\/(?<svc>radarr|sonarr)\/(?<id>\d+)$/, handler: handleServiceDetail },
    { method: 'POST', matcher: '/api/seerr/request', handler: handleCreateRequest },
    { method: 'GET', matcher: /^\/api\/seerr\/movie\/(?<id>\d+)$/, handler: handleMovie },
    { method: 'GET', matcher: /^\/api\/seerr\/tv\/(?<id>\d+)$/, handler: handleTv },
  ],
};
