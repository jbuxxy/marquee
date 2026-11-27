const { parse } = require('url');
const { fetchJson } = require('../lib/httpProxy');
const { sendJson } = require('../lib/http');
const { requireVisitorAuth } = require('../auth/requireVisitorAuth');
const { configStore } = require('../config');

// Artist genres (MusicBrainz, keyless) and a short bio (Last.fm, if an API key is set) for
// the music detail popups. Signed-in visitors only; answers are cached and shared.
// MusicBrainz asks for at most one request per second and an identifying User-Agent.
const UA = 'Marquee/0.3 (https://github.com/jbuxxy/marquee)';
const TTL_MS = 30 * 24 * 60 * 60 * 1000;
const FAIL_TTL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 3000;
const cache = new Map(); // normalized artist -> { info, at, ttl }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let mbQueue = Promise.resolve();
function mbFetch(url) {
  const run = mbQueue.then(() => fetchJson(url, { headers: { 'User-Agent': UA }, timeoutMs: 8000 }).catch(() => null));
  mbQueue = run.then(() => new Promise((r) => setTimeout(r, 1100)));
  return run;
}

async function lookup(artist, mbid) {
  let failed = false;
  const genres = (async () => {
    let id = mbid;
    if (!id) {
      const found = await mbFetch(`https://musicbrainz.org/ws/2/artist/?query=${encodeURIComponent(`artist:"${artist}"`)}&limit=1&fmt=json`);
      if (!found) failed = true;
      id = found?.artists?.[0]?.score >= 90 ? found.artists[0].id : null;
    }
    if (!id) return [];
    const data = await mbFetch(`https://musicbrainz.org/ws/2/artist/${id}?inc=genres&fmt=json`);
    if (!data) failed = true;
    return (data?.genres || []).sort((a, b) => b.count - a.count).slice(0, 5).map((g) => g.name);
  })();
  const bio = (async () => {
    const key = configStore.resolved().services?.lastfm?.apiKey;
    if (!key) return { bio: null, lastfmUrl: null };
    const qs = new URLSearchParams({ method: 'artist.getinfo', artist, api_key: key, format: 'json' });
    const lf = await fetchJson(`https://ws.audioscrobbler.com/2.0/?${qs}`, { timeoutMs: 8000 }).catch(() => null);
    if (!lf) failed = true;
    const summary = lf?.artist?.bio?.summary;
    return {
      bio: summary ? summary.replace(/<a href="[^"]*">Read more on Last\.fm<\/a>\.?\s*$/, '').replace(/<[^>]*>/g, '').trim() || null : null,
      lastfmUrl: typeof lf?.artist?.url === 'string' && /^https:\/\/www\.last\.fm\//.test(lf.artist.url) ? lf.artist.url : null,
    };
  })();
  const [g, b] = await Promise.all([genres, bio]);
  return { info: { genres: g, ...b }, failed };
}

async function handleArtistInfo(req, res) {
  if (!requireVisitorAuth(req, res)) return;
  const { query } = parse(req.url, true);
  const artist = typeof query.artist === 'string' ? query.artist.trim().slice(0, 200) : '';
  if (!artist) return sendJson(res, 400, { error: 'artist required' });
  const mbid = typeof query.mbid === 'string' && UUID.test(query.mbid) ? query.mbid : null;
  const key = artist.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return sendJson(res, 200, hit.info);
  const { info, failed } = await lookup(artist, mbid);
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value);
  cache.set(key, { info, at: Date.now(), ttl: failed ? FAIL_TTL_MS : TTL_MS });
  sendJson(res, 200, info);
}

module.exports = {
  test: (cfg) => fetchJson(`https://ws.audioscrobbler.com/2.0/?method=artist.getinfo&artist=Radiohead&api_key=${encodeURIComponent(cfg.apiKey)}&format=json`, { timeoutMs: 6000 })
    .then((d) => ({ ok: !!d?.artist }), (err) => ({ ok: false, error: err.message })),
  registerRoutes(router) {
    router.get('/api/music/artist-info', handleArtistInfo);
  },
};
