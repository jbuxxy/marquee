const { parse } = require('url');
const { forward, forwardImage, fetchJson, testUpstream, jellyfinAuthHeaders } = require('../lib/httpProxy');
const { sendJson } = require('../lib/http');
const { getVisitorSession, requireVisitorAuth } = require('../auth/requireVisitorAuth');
const { isAuthenticated } = require('../auth/requireAuth');
const {
  sanitizeJellyfinSessionsForGuest,
  sanitizeJellyfinLatestForGuest,
} = require('../lib/guestRedact');
const { isJellyfinPathExcluded } = require('../lib/libraryFilter');
const { sendForViewer, relayForViewer } = require('../lib/memberRedact');

// Every call authenticates with the Authorization header — Jellyfin 10.11+/12 returns
// 401 for the legacy `?api_key=` parameter.
const auth = (cfg) => ({ headers: jellyfinAuthHeaders(cfg.apiKey) });

// Shared by the REST route and the push poll (lib/push.js). Library exclusions don't
// apply here: they hide a library's listings (Recently Added, recommendations), not
// what someone is watching right now, the same as Plex sessions.
async function fetchActiveSessions(cfg) {
  const data = await fetchJson(`${cfg.url}/Sessions?ActiveWithinSeconds=960`, auth(cfg));
  return Array.isArray(data) ? data : [];
}

async function handleSessions(req, res, params, cfg) {
  let data;
  try {
    data = await fetchActiveSessions(cfg);
  } catch (err) {
    return sendJson(res, 502, { error: 'upstream unavailable' });
  }
  if (!getVisitorSession(req)) return sendJson(res, 200, sanitizeJellyfinSessionsForGuest(data));
  sendForViewer(req, res, data);
}

function test(cfg) {
  return testUpstream(`${cfg.url}/System/Info`, auth(cfg));
}

const SAFE_ID = /^[A-Fa-f0-9-]{32,36}$/;
const IMAGE_TYPES = new Set(['Primary', 'Backdrop', 'Thumb', 'Logo', 'Banner', 'Art']);

async function handleImage(req, res, params, cfg) {
  if (!requireVisitorAuth(req, res)) return;
  const { query } = parse(req.url, true);
  const id = query.itemId ?? query.id;
  const type = query.imageType ?? query.type ?? 'Primary';
  const size = (v) => (typeof v === 'string' && /^\d{1,4}$/.test(v) ? v : null);
  if (typeof id !== 'string' || !SAFE_ID.test(id) || typeof type !== 'string' || !IMAGE_TYPES.has(type)
      || (query.tag !== undefined && !/^[0-9a-f]{1,64}$/i.test(query.tag))) {
    return sendJson(res, 400, { error: 'invalid image request' });
  }
  const qs = new URLSearchParams();
  qs.set('maxHeight', size(query.maxHeight) || (size(query.maxWidth) ? '' : '600'));
  if (size(query.maxWidth)) qs.set('maxWidth', size(query.maxWidth));
  if (!qs.get('maxHeight')) qs.delete('maxHeight');
  if (query.tag) qs.set('tag', query.tag);
  await forwardImage(res, `${cfg.url}/Items/${id}/Images/${type}?${qs}`, auth(cfg).headers);
}

// Libraries and recently added items. A signed-in Jellyfin visitor reads with their own
// token, so Jellyfin applies their library access. Everyone else (guests, or a Plex visitor
// on a site that browses Jellyfin) reads with the server key: guests get titles hidden,
// signed-in visitors the usual member redaction. Admin-excluded libraries are removed.
let foldersCache = { at: 0, folders: [], excludedIds: new Set() };
async function libraryFolders(cfg) {
  if (Date.now() - foldersCache.at < 10 * 60 * 1000) return foldersCache;
  const folders = await fetchJson(`${cfg.url}/Library/VirtualFolders`, auth(cfg)).catch(() => null);
  if (Array.isArray(folders)) {
    const excludedIds = new Set(folders.filter((f) => (f.Locations || []).some((loc) => isJellyfinPathExcluded(loc))).map((f) => f.ItemId));
    foldersCache = { at: Date.now(), folders, excludedIds };
  }
  return foldersCache;
}
const ownJellyfin = (session) => session?.provider === 'jellyfin' && session.jellyfinToken ? session : null;

async function handleLibraries(req, res, params, cfg) {
  const session = getVisitorSession(req);
  const { folders, excludedIds } = await libraryFolders(cfg);
  let items;
  if (ownJellyfin(session)) {
    let views;
    try {
      views = await fetchJson(`${cfg.url}/Users/${session.jellyfinUserId}/Views`, { headers: jellyfinAuthHeaders(session.jellyfinToken) });
    } catch {
      return sendJson(res, 502, { error: 'upstream unavailable' });
    }
    items = (views?.Items || []).map((v) => ({ Id: v.Id, Name: v.Name, CollectionType: v.CollectionType }));
  } else {
    items = folders.map((f) => ({ Id: f.ItemId, Name: f.Name, CollectionType: f.CollectionType }));
  }
  sendJson(res, 200, { Items: items.filter((v) => v.Id && !excludedIds.has(v.Id)) });
}

async function handleRecentlyAdded(req, res, params, cfg) {
  const session = getVisitorSession(req);
  const { query } = parse(req.url, true);
  if (typeof query.parentId !== 'string' || !SAFE_ID.test(query.parentId)) return sendJson(res, 400, { error: 'parentId required' });
  if ((await libraryFolders(cfg)).excludedIds.has(query.parentId)) return sendJson(res, 200, []);
  let data;
  try {
    if (ownJellyfin(session)) {
      const qs = new URLSearchParams({ ParentId: query.parentId, Limit: '50', Fields: 'DateCreated,Path' });
      data = await fetchJson(`${cfg.url}/Users/${session.jellyfinUserId}/Items/Latest?${qs}`, { headers: jellyfinAuthHeaders(session.jellyfinToken) });
    } else {
      const qs = new URLSearchParams({
        ParentId: query.parentId, Recursive: 'true', CollapseBoxSetItems: 'false', Limit: '50',
        IncludeItemTypes: 'Movie,Series,Episode,MusicAlbum', SortBy: 'DateCreated', SortOrder: 'Descending', Fields: 'DateCreated,Path',
      });
      data = (await fetchJson(`${cfg.url}/Items?${qs}`, auth(cfg)))?.Items;
    }
  } catch {
    return sendJson(res, 502, { error: 'upstream unavailable' });
  }
  const items = (Array.isArray(data) ? data : []).filter((it) => !isJellyfinPathExcluded(it.Path));
  if (!session) return sendJson(res, 200, sanitizeJellyfinLatestForGuest(items));
  sendForViewer(req, res, items);
}

// A Jellyfin visitor searches as themselves (Jellyfin applies their library access);
// a Plex visitor matching titles against Jellyfin uses the server key.
async function handleSearch(req, res, params, cfg) {
  const session = requireVisitorAuth(req, res);
  if (!session) return;
  const { query } = parse(req.url, true);
  const raw = query.q ?? query.query;
  const term = typeof raw === 'string' ? raw.trim().slice(0, 200) : '';
  if (!term) return sendJson(res, 200, { Items: [] });
  const limit = /^\d{1,3}$/.test(query.limit || '') ? query.limit : '40';
  const qs = new URLSearchParams({
    searchTerm: term,
    Limit: limit,
    Recursive: 'true',
    IncludeItemTypes: 'Movie,Series,Episode,MusicAlbum,Audio',
  });
  const own = session.provider === 'jellyfin' && session.jellyfinToken;
  const url = own ? `${cfg.url}/Users/${session.jellyfinUserId}/Items?${qs}` : `${cfg.url}/Items?${qs}`;
  await relayForViewer(req, res, url, own ? { headers: jellyfinAuthHeaders(session.jellyfinToken) } : auth(cfg));
}

const SAFE_ITEM_TYPES = /^[A-Za-z,]+$/;

async function handleLatest(req, res, params, cfg) {
  const { query } = parse(req.url, true);
  const includeItemTypes = typeof query.includeItemTypes === 'string' && SAFE_ITEM_TYPES.test(query.includeItemTypes)
    ? query.includeItemTypes
    : 'Movie';
  const limit = Math.min(parseInt(/^\d{1,3}$/.test(query.limit || '') ? query.limit : '50', 10), 100);
  // /Items/Latest needs a user id on current Jellyfin (API keys get a 400), so ask /Items
  // for the newest instead. Series sort by when content was last added to them.
  // Over-fetch a bit before filtering — an excluded library's items would otherwise
  // shrink the page below what the caller asked for.
  const qs = new URLSearchParams({
    IncludeItemTypes: includeItemTypes,
    Recursive: 'true',
    CollapseBoxSetItems: 'false', // otherwise movies come back grouped as collections
    SortBy: /Series|MusicAlbum/.test(includeItemTypes) ? 'DateLastContentAdded,DateCreated' : 'DateCreated',
    SortOrder: 'Descending',
    Limit: String(Math.min(limit * 2, 200)),
    Fields: 'Path,DateCreated',
  });
  let data;
  try {
    data = await fetchJson(`${cfg.url}/Items?${qs.toString()}`, auth(cfg));
  } catch (err) {
    return sendJson(res, 502, { error: 'upstream unavailable' });
  }
  const items = (Array.isArray(data?.Items) ? data.Items : [])
    .filter((item) => !isJellyfinPathExcluded(item.Path))
    .slice(0, limit);
  if (!getVisitorSession(req)) return sendJson(res, 200, sanitizeJellyfinLatestForGuest(items));
  sendForViewer(req, res, items);
}

// On-disk folder paths — only the admin's library-exclusion picker needs these.
async function handleLibraryFolders(req, res, params, cfg) {
  if (!isAuthenticated(req)) return sendJson(res, 401, { error: 'authentication required' });
  await forward(res, `${cfg.url}/Library/VirtualFolders`, auth(cfg));
}

module.exports = {
  test,
  fetchActiveSessions,
  routes: [
    { method: 'GET', matcher: '/api/jellyfin/sessions', handler: handleSessions },
    { method: 'GET', matcher: '/api/jellyfin/image', handler: handleImage },
    { method: 'GET', matcher: '/api/jellyfin/search', handler: handleSearch },
    { method: 'GET', matcher: '/api/jellyfin/latest', handler: handleLatest },
    { method: 'GET', matcher: '/api/jellyfin/library-folders', handler: handleLibraryFolders },
    { method: 'GET', matcher: '/api/jellyfin/libraries', handler: handleLibraries },
    { method: 'GET', matcher: '/api/jellyfin/recentlyAdded', handler: handleRecentlyAdded },
  ],
};
