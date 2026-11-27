const { fetchJson } = require('../lib/httpProxy');
const { sendJson } = require('../lib/http');
const { configStore } = require('../config');
const logger = require('../lib/logger');

// AUDIOBOOK RECOMMENDATIONS — straight from Llibro's recommendations feed
// (GET /api/recommendations, X-Api-Key). Llibro builds them from Audible's own lists:
// similar titles for what people are listening to (AudioBookShelf progress and Plex
// history), the next book in series the library has, what the library's books have in
// common, and Audible's bestseller charts for the library's main genres. It has already
// left out everything the library owns (any edition) or has requested, adult titles,
// other languages and pre-orders, so nothing is filtered here.
//
// Per person: Llibro knows Plex accounts, so a Plex visitor gets their own picks
// (?plexId=); anyone else gets the household's. If Llibro isn't configured the feature
// returns an empty result (200, not an error), like every other optional service.
const RECOMMENDATIONS_CACHE_MS = 30 * 60 * 1000;
// Llibro answers from memory once its shelves are built; the very first build after it
// starts takes a few seconds of Audible lookups.
const LLIBRO_TIMEOUT_MS = 60 * 1000;

const cache = new Map(); // key -> { items, basedOnBooks, computedAt }
const inFlight = new Map(); // key -> Promise

async function computeAudiobookRecommendations(plexId) {
  const llibro = configStore.resolved().services.llibro;
  const q = plexId ? `?plexId=${encodeURIComponent(plexId)}` : '';
  const data = await fetchJson(`${llibro.url.replace(/\/+$/, '')}/api/recommendations${q}`, {
    headers: { 'X-Api-Key': llibro.apiKey },
    timeoutMs: LLIBRO_TIMEOUT_MS,
  });
  const items = (data?.items || []).filter((r) => r.asin && r.title).slice(0, 40).map((r) => ({
    asin: r.asin,
    title: r.title,
    author: r.author || (r.authors || []).join(', '),
    coverUrl: r.coverUrl || null,
    description: r.description || null,
    genres: (r.genres || []).slice(0, 5),
    // The book in Llibro, ready to request.
    url: r.url || null,
  }));
  return { items, basedOnBooks: (data?.basedOn || []).slice(0, 3) };
}

async function handleAudiobookRecommendations(res, session) {
  if (!configStore.isServiceConfigured('llibro')) {
    return sendJson(res, 200, { items: [], basedOnBooks: [] });
  }
  const plexId = session?.plexAccountId ? String(session.plexAccountId) : '';
  const key = plexId ? `plex:${plexId}` : 'household';
  let entry = cache.get(key);
  if (!entry || Date.now() - entry.computedAt > RECOMMENDATIONS_CACHE_MS) {
    let p = inFlight.get(key);
    if (!p) {
      p = (async () => {
        try {
          const computed = await computeAudiobookRecommendations(plexId);
          // An empty answer keeps the last good list (Llibro was briefly unreachable).
          if (!computed.items.length && cache.get(key)?.items.length) return cache.get(key);
          return { ...computed, computedAt: Date.now() };
        } catch (err) {
          logger.warn('audiobook recommendations from Llibro:', err.message);
          return cache.get(key) || { items: [], basedOnBooks: [], computedAt: 0 };
        }
      })().finally(() => inFlight.delete(key));
      inFlight.set(key, p);
    }
    entry = await p;
    cache.set(key, entry);
  }
  sendJson(res, 200, { items: entry.items, basedOnBooks: entry.basedOnBooks });
}

setInterval(() => {
  const now = Date.now();
  for (const [key, rec] of cache) if (now - rec.computedAt > 24 * 60 * 60 * 1000) cache.delete(key);
}, 60 * 60 * 1000).unref();

module.exports = { handleAudiobookRecommendations };
