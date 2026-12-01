const crypto = require('crypto');
const store = require('./store');
const { configStore } = require('../config');
const logger = require('./logger');

// APPS — every card on the dashboard, in display order, stored in the database.
//
// An app is either built in (bound to an integration Marquee talks to: `service` is
// seerr, llibro, plex, jellyfin or abs — its status dot, now playing, stream counts and
// waves come from that integration) or added by the admin (any site). Both kinds can be
// renamed, re-described, given another logo or color, moved between rows, reordered or
// hidden. Built-ins can't be deleted, only hidden, so they don't silently come back.
//
// { id, service?, kind?, role?, label, description, url, logo, color, placement, hidden?,
//   openWith?, activity?, connection? }
//   service: a built-in integration whose address and key live in Settings (schema.js)
//   kind: a known app Marquee can talk to (KNOWN below); its connection lives with the app
//   role: what a custom app is for (requester | player | stats | link), for the editor
//   activity (custom apps): { url, key, hook, history? } — a now-playing feed Marquee polls
//   server-side, or { mode: 'push', hook } — the app POSTs its sessions to its webhook
//   (server/lib/activity.js). Keys never leave the server.
//   connection (known kinds): { url, key, user? } — how the server reaches it (DJ Llama,
//   Subsonic, Emby). Keys never leave the server.
//   placement: 'card' (Request row) | 'watch' (Watch & Listen row) | 'bookmark' (bottom
//   bar) | 'none' (no card: e.g. used only to open audiobooks/music)
//   url: for a built-in, '' means "the service's public URL"

const BUILTINS = {
  seerr: { label: 'Movies & TV', description: 'Request films and shows via Seerr', placement: 'card', color: '#e5a00d' },
  llibro: { label: 'Audiobooks', description: 'Request titles via Llibro', placement: 'card', color: '#cb86ff' },
  plex: { label: 'Plex', description: '', placement: 'watch', color: '#e5a00d' },
  jellyfin: { label: 'Jellyfin', description: '', placement: 'watch', color: '#29abe2' },
  abs: { label: 'AudioBookShelf', description: '', placement: 'watch', color: '#cb86ff' },
  // History only: no card unless the admin gives them one.
  tautulli: { label: 'Tautulli', description: 'Plex statistics', placement: 'none', color: '#e5a00d', logo: 'di:tautulli' },
  jellystat: { label: 'Jellystat', description: 'Jellyfin statistics', placement: 'none', color: '#29abe2', logo: 'di:jellystat' },
};
const SERVICE_KEYS = Object.keys(BUILTINS);

// Apps Marquee knows how to talk to beyond the built-ins, offered first when adding an app.
// `connection` lists what the server needs to reach it; it's kept with the app.
const KNOWN = {
  djllama: { label: 'Music requests', description: 'Song requests via DJ Llama', placement: 'card', color: '#83c02a', logo: 'mdi:playlist-music', connection: ['url', 'key'],
    note: 'Status dot from DJ Llama; feeds the Music recommendations. Its key is in DJ Llama → Settings → Administration → API Key (or DJLLAMA_INTEGRATIONS_TOKEN).' },
  llamaamp: { label: 'LlamaAmp', description: 'Music and audiobooks', placement: 'none', color: '', logo: 'site',
    note: 'Opens audiobook and music links; pair it to show its listeners live.' },
  subsonic: { label: 'Navidrome', description: 'Music', placement: 'watch', color: '', logo: 'di:navidrome', connection: ['url', 'user', 'key'],
    note: 'Any Subsonic server (Navidrome, Gonic, Airsonic, Ampache…): its listeners show live.' },
  emby: { label: 'Emby', description: '', placement: 'watch', color: '#52b54b', logo: 'di:emby', connection: ['url', 'key'],
    note: 'Its viewers show live, like Jellyfin.' },
  mealie: { label: 'Recipes', description: 'Recipes via Mealie', placement: 'card', color: '#e58325', logo: 'di:mealie',
    note: 'Status dot from Mealie.' },
};
const KIND_KEYS = Object.keys(KNOWN);
// Players whose now-playing Marquee reads with their own API (server/lib/playerAdapters.js).
const ADAPTER_KINDS = new Set(['subsonic', 'emby']);

// What an app is for, which groups it in the admin editor: requester (where people ask for
// things), player (where they watch and listen: live activity), stats (history for
// Activity Insights), link (anything else).
const ROLES = ['requester', 'player', 'stats', 'link'];
const ROLE_OF = {
  seerr: 'requester', llibro: 'requester', djllama: 'requester',
  plex: 'player', jellyfin: 'player', abs: 'player', llamaamp: 'player', subsonic: 'player', emby: 'player',
  tautulli: 'stats', jellystat: 'stats',
  mealie: 'link',
};
const roleOf = (a) => ROLE_OF[a.service || a.kind] || (ROLES.includes(a.role) ? a.role : a.activity ? 'player' : 'link');
const PLACEMENTS = new Set(['card', 'watch', 'bookmark', 'none']);
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const LOGO_RE = /^(di|si):[a-z0-9][a-z0-9-]{0,80}$|^mdi:[a-z0-9-]{1,60}$|^site$|^file:[a-f0-9-]{36}\.(?:png|jpg|webp|svg)$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
// "Open with" path templates, appended to the app's URL. Only these placeholders, only
// URL-path characters: values are inserted URL-encoded by the dashboard.
const OPEN_WITH_KINDS = ['audiobook', 'music'];
const TEMPLATE_RE = /^\/(?:[A-Za-z0-9._~!$&'()*+,;=:@/-]|\{(?:absItemId|plexItemId|plexAlbumId)\})*$/;

let cache = [];

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// One app from untrusted input (the admin form, an old settings file), or null.
function sanitizeApp(raw, { existing } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const service = SERVICE_KEYS.includes(raw.service) ? raw.service : null;
  // A built-in's identity comes from the stored app, never from the request: the form can
  // restyle a built-in but can't turn a custom app into one (or the reverse). The one way
  // to add a built-in is for a service that's configured and has no app yet (the editor's
  // "Add → Tautulli" saves the connection to Settings first).
  const prior = existing?.find((a) => a.id === raw.id);
  if (prior && (prior.service || null) !== service) return null;
  if (!prior && service && (existing?.some((a) => a.service === service) || !configStore.isServiceConfigured(service))) return null;
  // Same for a known kind: chosen when the app is added, fixed after that.
  // (A plain link can become a known app once, e.g. through an import; never the reverse.)
  const kind = prior?.kind ? prior.kind : (!service && KIND_KEYS.includes(raw.kind) ? raw.kind : null);
  const label = str(raw.label, 60) || (service ? BUILTINS[service].label : kind ? KNOWN[kind].label : '');
  const url = str(raw.url, 500);
  if (!label) return null;
  if (url && !/^https?:\/\//i.test(url)) return null;
  if (!service && !url) return null;
  let logo = str(raw.logo, 90).toLowerCase();
  if (!LOGO_RE.test(logo)) {
    // links saved before apps had logos: an MDI icon name
    const icon = str(raw.icon, 60).toLowerCase().replace(/^mdi[-\s]?/, '');
    logo = /^[a-z0-9-]{1,60}$/.test(icon) ? `mdi:${icon}` : '';
  }
  const openWith = {};
  for (const kind of OPEN_WITH_KINDS) {
    const t = str(raw.openWith?.[kind], 200);
    if (t && TEMPLATE_RE.test(t)) openWith[kind] = t;
  }
  // Activity (custom apps only, not the ones read with their own API). An empty key in the
  // form keeps the stored one. The secret in the app's webhook URL (server/lib/activity.js)
  // is kept for the app's life.
  let activity;
  const hook = /^[a-f0-9]{48}$/.test(prior?.activity?.hook || '') ? prior.activity.hook : crypto.randomBytes(24).toString('hex');
  const canFeed = !service && !ADAPTER_KINDS.has(kind);
  const feedUrl = canFeed ? str(raw.activity?.url, 500) : '';
  if (canFeed && raw.activity?.mode === 'push') {
    activity = { mode: 'push', hook };
  } else if (feedUrl && /^https?:\/\//i.test(feedUrl)) {
    const key = str(raw.activity?.key, 500) || (prior?.activity?.url ? prior.activity.key || '' : '');
    // A history address comes from discovery or pairing, never the form; kept while the feed is.
    const history = prior?.activity?.url === feedUrl && /^https?:\/\//.test(prior?.activity?.history || '') ? prior.activity.history : '';
    activity = { url: feedUrl, key, hook, ...(history ? { history } : {}) };
  }
  // How the server reaches a known app: address, key (an empty one keeps the stored key), user.
  let connection;
  if (kind && KNOWN[kind].connection) {
    const cUrl = str(raw.connection?.url, 500);
    if (cUrl && /^https?:\/\//i.test(cUrl)) {
      const cKey = str(raw.connection?.key, 500) || prior?.connection?.key || '';
      const cUser = KNOWN[kind].connection.includes('user') ? str(raw.connection?.user, 100) : '';
      connection = { url: cUrl, key: cKey, ...(cUser ? { user: cUser } : {}) };
    }
  }
  const newId = ID_RE.test(raw.id || '') && !existing?.some((a) => a.id === raw.id) ? raw.id : crypto.randomUUID();
  return {
    id: prior ? prior.id : service ? `builtin-${service}` : newId,
    ...(service ? { service } : {}),
    ...(kind ? { kind } : {}),
    ...(!service && !kind && ROLES.includes(raw.role) ? { role: raw.role } : {}),
    label,
    description: str(raw.description, 80),
    url,
    logo,
    color: HEX_COLOR_RE.test(str(raw.color, 7)) ? str(raw.color, 7).toLowerCase() : '',
    placement: PLACEMENTS.has(raw.placement) ? raw.placement : (service ? BUILTINS[service].placement : kind ? KNOWN[kind].placement : 'card'),
    ...(raw.hidden === true ? { hidden: true } : {}),
    ...(Object.keys(openWith).length ? { openWith } : {}),
    ...(activity ? { activity } : {}),
    ...(connection ? { connection } : {}),
    // The address last checked for a now-playing feed (discoverFeeds), so clearing a
    // detected feed doesn't bring it back.
    ...(prior?.probed && prior.url === url ? { probed: prior.probed } : {}),
    // Pulled from the logo (refreshLogoColors), kept while logo and address stay the same.
    ...(prior?.logoColor && prior.logo === logo && prior.url === url ? { logoColor: prior.logoColor } : {}),
  };
}

// An app's color: the one set by the admin, else the one pulled from its logo, else its
// kind's.
const colorOf = (a) => a.color || a.logoColor || (a.kind ? KNOWN[a.kind].color : '') || '';

// An app as the browser may see it: keys are replaced by whether one is set.
function publicApp(a) {
  const { activity, connection, ...rest } = a;
  return {
    ...rest,
    role: roleOf(a),
    ...(activity ? { activity: {
      url: activity.url || '', mode: activity.mode === 'push' ? 'push' : 'feed', keySet: !!activity.key,
      history: !!activity.history, hookPath: `/api/activity-hook/${a.id}/${activity.hook}`,
    } } : {}),
    ...(connection ? { connection: { url: connection.url, keySet: !!connection.key, ...(connection.user ? { user: connection.user } : {}) } } : {}),
  };
}

// Built-in apps for configured services that don't have one yet, appended in order.
function withBuiltins(apps) {
  const out = [...apps];
  for (const service of SERVICE_KEYS) {
    if (out.some((a) => a.service === service) || !configStore.isServiceConfigured(service)) continue;
    const d = BUILTINS[service];
    // Request cards go before custom cards; watch cards after the other watch cards.
    const app = { id: `builtin-${service}`, service, label: d.label, description: d.description, url: '', logo: d.logo || '', color: d.color, placement: d.placement };
    const firstSameRow = out.findIndex((a) => a.placement === d.placement && !a.service);
    if (d.placement === 'card' && firstSameRow !== -1) out.splice(firstSameRow, 0, app);
    else out.push(app);
  }
  return out;
}

// Startup: load from the database; the first time, import the links stored in settings by
// earlier versions; add built-ins for configured services.
async function loadApps() {
  let apps = await store.listApps();
  await replaceReadMeABook(apps);
  if (!apps.length) {
    const legacy = configStore.get('site.customLinks', []) || [];
    apps = legacy.map((l) => sanitizeApp({ ...l, placement: l.placement || 'card' })).filter(Boolean);
    if (legacy.length) logger.log(`moved ${apps.length} custom link(s) from settings into apps`);
  }
  const next = withBuiltins(apps);
  if (JSON.stringify(next) !== JSON.stringify(await store.listApps())) await store.replaceApps(next);
  if (configStore.get('site.customLinks') !== undefined) await configStore.set('site.customLinks', undefined);
  cache = next;
  refreshLogoColors();
  discoverFeeds();
}

// ReadMeABook was replaced by Llibro: its built-in card becomes Llibro's (kept where it
// was, with its styling), and its settings are dropped — its address and token mean
// nothing to Llibro, which is set up under Services → Llibro.
async function replaceReadMeABook(apps) {
  for (const a of apps) {
    if (a.service !== 'rmab') continue;
    a.service = 'llibro';
    if (a.id === 'builtin-rmab' && !apps.some((b) => b.id === 'builtin-llibro')) a.id = 'builtin-llibro';
    if (!a.description || /readmeabook/i.test(a.description)) a.description = BUILTINS.llibro.description;
    logger.log('the ReadMeABook card is now Llibro');
  }
  if (configStore.get('services.rmab') !== undefined) {
    await configStore.set('services.rmab', undefined);
    logger.log('ReadMeABook settings removed (set up Llibro under Services)');
  }
}

// Pulls a color from the logo of every custom app left on "auto" color, in the background
// (icons may need fetching), and saves any that were found.
let colorRun = null;
function refreshLogoColors() {
  if (colorRun) return colorRun;
  colorRun = (async () => {
    const { logoColor } = require('../services/appIcons');
    let changed = false;
    for (const a of cache) {
      if (a.service || a.color || a.logoColor || !a.logo) continue;
      const c = await logoColor(a);
      if (c && cache.includes(a)) { a.logoColor = c; changed = true; }
    }
    if (changed) await store.replaceApps(cache);
  })().catch((err) => logger.warn('logo colors:', err.message)).finally(() => { colorRun = null; });
  return colorRun;
}

// After settings change (a service configured), make sure its built-in app exists.
async function syncBuiltins() {
  const next = withBuiltins(cache);
  if (next.length !== cache.length) { await store.replaceApps(next); cache = next; }
}

// Replaces the whole list from the admin editor. Built-ins missing from the list are kept,
// hidden, so they can be shown again later.
async function saveApps(list) {
  const existing = cache;
  const next = (Array.isArray(list) ? list : []).slice(0, 100).map((a) => sanitizeApp(a, { existing })).filter(Boolean);
  for (const prior of existing) {
    if (prior.service && !next.some((a) => a.id === prior.id)) next.push({ ...prior, hidden: true });
  }
  const unique = next.filter((a, i) => next.findIndex((b) => b.id === a.id || (a.service && b.service === a.service)) === i);
  await store.replaceApps(unique);
  cache = unique;
  refreshLogoColors();
  await discoverFeeds();
  return cache;
}

// After pairing: the feed, its key and its history address, stored with the app.
async function setActivity(id, { url, key, history }) {
  const a = cache.find((x) => x.id === id);
  if (!a || a.service || ADAPTER_KINDS.has(a.kind)) throw new Error('not an app that can have a feed');
  a.activity = { url, key, ...(history ? { history } : {}), hook: ensureHook(id) };
  a.probed = a.url;
  await store.replaceApps(cache);
  return a;
}
// The app's webhook secret, made now if it has none (pairing hands the app its webhook URL).
function ensureHook(id) {
  const a = cache.find((x) => x.id === id);
  if (!a) return null;
  if (!/^[a-f0-9]{48}$/.test(a.activity?.hook || '')) a.activity = { ...(a.activity || { url: '', key: '' }), hook: crypto.randomBytes(24).toString('hex') };
  return a.activity.hook;
}

// Apps that say they have a now-playing feed (GET /.well-known/now-playing) get it turned
// on automatically, once per address. Runs after every save and at startup.
let discoverRun = null;
function discoverFeeds() {
  if (discoverRun) return discoverRun;
  discoverRun = (async () => {
    const { discover } = require('./activity');
    let changed = false;
    for (const a of cache) {
      if (process.env.APPS_NO_DISCOVERY || a.service || ADAPTER_KINDS.has(a.kind) || a.activity || !a.url || a.probed === a.url) continue;
      const found = await discover(a.url);
      if (!cache.includes(a)) continue;
      a.probed = a.url;
      changed = true;
      if (found) {
        a.activity = { url: found.feed, key: '', hook: crypto.randomBytes(24).toString('hex'), ...(found.history ? { history: found.history } : {}) };
        logger.log(`"${a.label}" has a now-playing feed: turned on (${found.feed})`);
      }
    }
    if (changed) await store.replaceApps(cache);
  })().catch((err) => logger.warn('feed discovery:', err.message)).finally(() => { discoverRun = null; });
  return discoverRun;
}

const getApps = () => cache;
const visibleApps = () => cache.filter((a) => !a.hidden);
// Apps whose now-playing Marquee follows: a feed it polls, a push webhook, or a player it
// reads with its own API (server/lib/activity.js turns each into a source).
const activityApps = () => cache.filter((a) => !a.hidden && !a.service && (
  ADAPTER_KINDS.has(a.kind) ? !!(a.connection?.url && a.connection.key) : !!(a.activity?.url || (a.activity?.mode === 'push' && a.activity.hook))));
// The connection of the first visible app of a kind (DJ Llama's, for recommendations).
function connectionOf(kind) {
  const a = cache.find((x) => !x.hidden && x.kind === kind && x.connection?.url);
  return a ? { ...a.connection, url: a.connection.url.replace(/\/+$/, '') } : null;
}

module.exports = {
  colorOf, refreshLogoColors, loadApps, syncBuiltins, saveApps, getApps, visibleApps, activityApps, publicApp, sanitizeApp,
  setActivity, ensureHook, connectionOf, roleOf, BUILTINS, KNOWN, ROLES, ADAPTER_KINDS,
};
