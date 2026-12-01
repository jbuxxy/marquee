const { fetchJson } = require('../lib/httpProxy');
const { sendJson } = require('../lib/http');
const { configStore } = require('../config');
const { swrCache } = require('../lib/swr');
const { isPlexSectionExcluded } = require('../lib/libraryFilter');
const { resolvePlexAccountId, plexNameFor } = require('./recommendationsMovies');

// MUSIC RECOMMENDATIONS — the Music pill of New Recommendations, from DJ Llama's own
// recommendation queue (GET /api/v1/integrations/recommendations, Bearer key), scored
// against its whole library and taste profile. Turned on by adding a DJ Llama app with a
// connection (Apps → Requesters). DJ Llama is single-user, so its queue is one shared
// cache entry; only the "based on your listening of …" artists are per person, from that
// visitor's own Plex plays.

const QUEUE_CACHE_MS = 60 * 60 * 1000;
const SEEDS_CACHE_MS = 60 * 60 * 1000;

const djllama = () => require('../lib/apps').connectionOf('djllama');
const plexCfg = () => configStore.resolved().services.plex;

const queue = swrCache({
  ttl: QUEUE_CACHE_MS,
  label: 'music recommendations from DJ Llama',
  isValid: (v) => Array.isArray(v?.items),
  async compute() {
    const c = djllama();
    if (!c?.key) return { items: [] };
    const data = await fetchJson(`${c.url}/api/v1/integrations/recommendations`, {
      headers: { Authorization: `Bearer ${c.key}` }, timeoutMs: 15000,
    });
    if (!data) throw new Error('no answer');
    // Only what the dashboard shows, rebuilt field by field.
    const mbid = (v) => (typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v) ? v : null);
    const items = (Array.isArray(data.items) ? data.items : []).slice(0, 40).map((r) => ({
      artist: typeof r.artist === 'string' ? r.artist.slice(0, 200) : '',
      album: typeof r.album === 'string' ? r.album.slice(0, 200) : '',
      coverUrl: typeof r.coverUrl === 'string' && /^https?:\/\//.test(r.coverUrl) ? r.coverUrl : null,
      kind: r.kind === 'album' ? 'album' : 'artist',
      artistMbid: mbid(r.artistMbid),
      releaseGroupMbid: mbid(r.releaseGroupMbid),
    })).filter((r) => r.artist || r.album);
    return { items };
  },
});

// "Based on your listening of ___, ___ and ___": this visitor's own recent Plex plays.
async function fetchPlexMusicSeeds(session) {
  const plex = plexCfg();
  if (!['plex', 'owner'].includes(session.provider) || !plex?.url || !session.plexToken) return [];
  const accountId = await resolvePlexAccountId(session);
  // No resolvable account: no seeds, rather than an unfiltered (everyone's) history.
  if (accountId == null) return [];
  const seeds = [], seen = new Set();
  const add = (e) => {
    if (e.type === 'track' && e.grandparentTitle && !isPlexSectionExcluded(e.librarySectionID) && !seen.has(e.grandparentTitle)) {
      seen.add(e.grandparentTitle); seeds.push(e.grandparentTitle);
    }
  };
  try {
    const now = await fetchJson(`${plex.url}/status/sessions?X-Plex-Token=${session.plexToken}`);
    const name = await plexNameFor(session);
    for (const s of now?.MediaContainer?.Metadata ?? []) if (name && s.User?.title === name) add(s);
  } catch { /* best-effort */ }
  const PAGE = 200;
  try {
    for (let page = 0; page < 5 && seeds.length < 3; page++) {
      const hist = await fetchJson(`${plex.url}/status/sessions/history/all?X-Plex-Token=${session.plexToken}&sort=viewedAt:desc&accountID=${accountId}`, {
        headers: { 'X-Plex-Container-Size': String(PAGE), 'X-Plex-Container-Start': String(page * PAGE) },
      });
      const entries = hist?.MediaContainer?.Metadata ?? [];
      for (const e of entries) { add(e); if (seeds.length >= 3) break; }
      if (entries.length < PAGE) break;
    }
  } catch { /* best-effort */ }
  return seeds.slice(0, 3);
}
const seeds = swrCache({ ttl: SEEDS_CACHE_MS, compute: (key) => fetchPlexMusicSeeds(seedSessions.get(key)), label: 'music seeds' });
const seedSessions = new Map();

async function handleMusicRecommendations(res, session) {
  if (!djllama()?.key) return sendJson(res, 200, { items: [], basedOnArtists: [] });
  const { items = [] } = (await queue.get()) || {};
  const key = `${session.provider}:${session.username}`;
  seedSessions.set(key, session);
  const basedOnArtists = await seeds.get(key).catch(() => []) || [];
  seedSessions.delete(key);
  sendJson(res, 200, { items, basedOnArtists });
}

module.exports = { handleMusicRecommendations, queue };
