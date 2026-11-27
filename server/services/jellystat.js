const { parse } = require('url');
const { fetchJson: httpFetchJson } = require('../lib/httpProxy');
const { sendJson, readJsonBody, isJsonRequest } = require('../lib/http');
const { sendForViewer } = require('../lib/memberRedact');
const { requireVisitorAuth } = require('../auth/requireVisitorAuth');

// Jellystat's own statistics API (the Jellyfin-side counterpart of Tautulli), for signed-in
// Jellyfin visitors. Only these read-only commands are reachable, and only the parameters
// they need are passed on, each validated.
const COMMANDS = new Set([
  'getViewsOverTime', 'getMostViewedByType', 'getMostActiveUsers', 'getMostUsedClient',
  'getMostViewedLibraries', 'getViewsByHour', 'getViewsByDays', 'getPlaybackActivity',
]);
const QUERY_PARAMS = {
  days: /^\d{1,4}$/,
  size: /^\d{1,4}$/,
  page: /^\d{1,4}$/,
  filters: /^[\x20-\x7e]{1,500}$/,
};
const MEDIA_TYPES = new Set(['Movie', 'Series', 'Episode', 'Audio', 'MusicAlbum', 'Book']);

function jellystatHeaders(cfg) {
  return { 'x-api-token': cfg.apiKey, Accept: 'application/json' };
}

function test(cfg) {
  return httpFetchJson(`${cfg.url}/api/getLibraries`, { headers: jellystatHeaders(cfg), timeoutMs: 8000 })
    .then(() => ({ ok: true }), (err) => ({ ok: false, error: err.message }));
}

async function handleCommand(req, res, params, cfg) {
  const session = requireVisitorAuth(req, res);
  if (!session) return;
  // Jellystat tracks Jellyfin; a Plex visitor's stats come from Tautulli.
  if (session.provider !== 'jellyfin' && session.provider !== 'owner') return sendJson(res, 403, { error: 'not available for a Plex session' });
  const { query } = parse(req.url, true);
  if (!COMMANDS.has(query.cmd)) return sendJson(res, 400, { error: 'unsupported command' });

  const qs = new URLSearchParams();
  for (const [key, re] of Object.entries(QUERY_PARAMS)) {
    if (typeof query[key] === 'string' && re.test(query[key])) qs.set(key, query[key]);
  }

  let body;
  if (req.method === 'POST') {
    // JSON only: blocks cross-site form posts. Only known fields are forwarded.
    if (!isJsonRequest(req)) return sendJson(res, 415, { error: 'expected application/json' });
    let raw;
    try { raw = await readJsonBody(req, 2000); } catch { return sendJson(res, 400, { error: 'invalid body' }); }
    body = {};
    if (Number.isInteger(raw.days) && raw.days > 0 && raw.days <= 3650) body.days = raw.days;
    if (MEDIA_TYPES.has(raw.type)) body.type = raw.type;
  }

  let data;
  try {
    data = await httpFetchJson(`${cfg.url}/stats/${query.cmd}${qs.toString() ? `?${qs}` : ''}`, {
      method: req.method === 'POST' ? 'POST' : 'GET',
      headers: jellystatHeaders(cfg),
      body,
      timeoutMs: 10000,
    });
  } catch {
    return sendJson(res, 502, { error: 'upstream unavailable' });
  }
  sendForViewer(req, res, data ?? {});
}

module.exports = {
  test,
  routes: [
    { method: 'GET', matcher: '/api/jellystat', handler: handleCommand },
    { method: 'POST', matcher: '/api/jellystat', handler: handleCommand },
  ],
};
