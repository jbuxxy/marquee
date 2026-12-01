const crypto = require('crypto');
const { fetchJson } = require('./httpProxy');

// PLAYER ADAPTERS — how Marquee learns what's playing on a player that isn't Plex,
// Jellyfin or AudioBookShelf. Each turns the player's own answer into the now-playing
// format (server/lib/activity.js normalizes and redacts it from there):
//   { id, user, title, subtitle?, type, state, position?, duration?, client?, device?, ip?, artUrl? }
//
//   feed      the app serves that format itself (docs/ACTIVITY.md, or anything found at
//             /.well-known/now-playing). GET with the key as a Bearer token.
//   push      the app POSTs that format to its webhook URL instead (scripts, Home
//             Assistant…); nothing is fetched. Handled in activity.js.
//   subsonic  any Subsonic/OpenSubsonic server (Navidrome, Gonic, Airsonic, Ampache…):
//             getNowPlaying. That API has no playback position: it's estimated from how
//             long ago the song started.
//   emby      Emby's /Sessions (Jellyfin's API family).

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');

async function getJson(url, headers = {}) {
  try {
    return await fetchJson(url, { headers, timeoutMs: 6000, redirects: 0 });
  } catch (err) {
    if ([401, 403, 404].includes(err.status)) throw new Error(`refused (${err.status}): check the address and key`);
    throw err;
  }
}

async function feed(src) {
  const data = await getJson(src.url, src.key ? { Authorization: `Bearer ${src.key}` } : {});
  return Array.isArray(data?.sessions) ? data.sessions : [];
}

function subsonicAuth(src) {
  const salt = crypto.randomBytes(6).toString('hex');
  return `u=${encodeURIComponent(src.user || '')}&t=${md5((src.key || '') + salt)}&s=${salt}&v=1.16.1&c=Marquee&f=json`;
}
async function subsonic(src) {
  const base = src.url.replace(/\/+$/, '');
  const data = await getJson(`${base}/rest/getNowPlaying.view?${subsonicAuth(src)}`);
  const r = data?.['subsonic-response'];
  if (r?.status !== 'ok') throw new Error(r?.error?.message ? `refused: ${r.error.message}` : 'unexpected answer');
  const entries = [].concat(r.nowPlaying?.entry || []);
  return entries.map((e) => {
    const duration = Number(e.duration) > 0 ? e.duration * 1000 : null;
    const started = (Number(e.minutesAgo) || 0) * 60000;
    return {
      id: `${e.username}|${e.playerId ?? ''}|${e.id}`,
      user: e.username,
      title: e.title,
      subtitle: e.artist || e.album || null,
      type: e.type === 'podcast' ? 'audiobook' : 'music',
      state: 'playing',
      position: duration ? Math.min(duration, started) : null,
      duration,
      client: e.playerName || null,
      // Server-side only: the browser gets a proxied /api/app-art/ link, never this URL.
      artUrl: e.coverArt ? `${base}/rest/getCoverArt.view?id=${encodeURIComponent(e.coverArt)}&size=160&${subsonicAuth(src)}` : undefined,
    };
  });
}

const EMBY_TYPES = { Movie: 'movie', Episode: 'episode', Audio: 'music', AudioBook: 'audiobook', MusicVideo: 'video', Video: 'video' };
async function emby(src) {
  const base = src.url.replace(/\/+$/, '');
  const list = await getJson(`${base}/Sessions`, { 'X-Emby-Token': src.key });
  return (Array.isArray(list) ? list : []).filter((s) => s.NowPlayingItem).map((s) => {
    const it = s.NowPlayingItem;
    return {
      id: s.Id,
      user: s.UserName,
      title: it.Name,
      subtitle: it.SeriesName || it.AlbumArtist || (it.Artists || [])[0] || null,
      type: EMBY_TYPES[it.Type] || 'video',
      state: s.PlayState?.IsPaused ? 'paused' : 'playing',
      position: s.PlayState?.PositionTicks != null ? Math.round(s.PlayState.PositionTicks / 1e4) : null,
      duration: it.RunTimeTicks ? Math.round(it.RunTimeTicks / 1e4) : null,
      client: s.Client || null,
      device: s.DeviceName || null,
      ip: s.RemoteEndPoint || null,
      artUrl: `${base}/Items/${encodeURIComponent(it.Id)}/Images/Primary?maxHeight=160&api_key=${encodeURIComponent(src.key)}`,
    };
  });
}

const ADAPTERS = { feed, subsonic, emby };
async function fetchSessions(src) {
  const fn = ADAPTERS[src.type];
  if (!fn) throw new Error(`no adapter for ${src.type}`);
  return fn(src);
}

module.exports = { fetchSessions, ADAPTERS };
