const { parse } = require('url');
const { fetchJson } = require('../lib/httpProxy');
const { sendJson } = require('../lib/http');

// Release-date lookups barely change, and the requests view asks for the same titles on
// every load from every tab: answer from a shared cache (12h; failures aren't cached).
const TTL_MS = 12 * 60 * 60 * 1000;
const MAX_ENTRIES = 2000;
const cache = new Map(); // `${type}:${id}` -> { data, at }

async function handleReleases(req, res, params, cfg) {
  const { query } = parse(req.url, true);
  const { tmdbId } = query;
  const type = query.type || 'movie';
  if (typeof tmdbId !== 'string' || !/^\d{1,9}$/.test(tmdbId) || (type !== 'movie' && type !== 'tv')) {
    return sendJson(res, 400, { error: 'tmdbId and type=movie|tv are required' });
  }
  const key = `${type}:${tmdbId}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return sendJson(res, 200, hit.data);
  let data = null;
  try {
    data = await fetchJson(`https://api.themoviedb.org/3/${type}/${tmdbId}/release_dates`, {
      headers: { Authorization: `Bearer ${cfg.readToken}` }, timeoutMs: 8000,
    });
  } catch { /* fall through */ }
  if (Array.isArray(data?.results)) {
    if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value);
    cache.set(key, { data, at: Date.now() });
    return sendJson(res, 200, data);
  }
  if (hit) return sendJson(res, 200, hit.data); // stale beats nothing
  sendJson(res, 502, { error: 'upstream unavailable' });
}

module.exports = {
  routes: [{ method: 'GET', matcher: '/api/tmdb/releases', handler: handleReleases }],
};
