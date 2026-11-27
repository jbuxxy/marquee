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
// { id, service?, label, description, url, logo, color, placement, hidden?, openWith?, activity? }
//   activity (custom apps): { url, key } — a now-playing feed Marquee polls server-side
//   (see server/lib/activity.js). The key never leaves the server.
//   placement: 'card' (Request row) | 'watch' (Watch & Listen row) | 'bookmark' (bottom
//   bar) | 'none' (no card: e.g. used only to open audiobooks/music)
//   url: for a built-in, '' means "the service's public URL"

const BUILTINS = {
  seerr: { label: 'Movies & TV', description: 'Request films and shows via Seerr', placement: 'card', color: '#e5a00d' },
  llibro: { label: 'Audiobooks', description: 'Request titles via Llibro', placement: 'card', color: '#cb86ff' },
  plex: { label: 'Plex', description: '', placement: 'watch', color: '#e5a00d' },
  jellyfin: { label: 'Jellyfin', description: '', placement: 'watch', color: '#29abe2' },
  abs: { label: 'AudioBookShelf', description: '', placement: 'watch', color: '#cb86ff' },
};
const SERVICE_KEYS = Object.keys(BUILTINS);
const PLACEMENTS = new Set(['card', 'watch', 'bookmark', 'none']);
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const LOGO_RE = /^(di|si):[a-z0-9][a-z0-9-]{0,80}$|^mdi:[a-z0-9-]{1,60}$|^site$/;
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
  // restyle a built-in but can't turn a custom app into one (or the reverse).
  const prior = existing?.find((a) => a.id === raw.id);
  if (prior && (prior.service || null) !== service) return null;
  if (!prior && service) return null;
  const label = str(raw.label, 60) || (service ? BUILTINS[service].label : '');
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
  // Activity feed (custom apps only). An empty key in the form keeps the stored one.
  let activity;
  const feedUrl = service ? '' : str(raw.activity?.url, 500);
  if (feedUrl && /^https?:\/\//i.test(feedUrl)) {
    const key = str(raw.activity?.key, 500) || (prior?.activity?.url ? prior.activity.key || '' : '');
    // The secret in the app's webhook URL (server/lib/activity.js), kept for the app's life.
    const hook = /^[a-f0-9]{48}$/.test(prior?.activity?.hook || '') ? prior.activity.hook : crypto.randomBytes(24).toString('hex');
    activity = { url: feedUrl, key, hook };
  }
  return {
    id: ID_RE.test(raw.id || '') ? raw.id : crypto.randomUUID(),
    ...(service ? { service } : {}),
    label,
    description: str(raw.description, 80),
    url,
    logo,
    color: HEX_COLOR_RE.test(str(raw.color, 7)) ? str(raw.color, 7).toLowerCase() : '',
    placement: PLACEMENTS.has(raw.placement) ? raw.placement : (service ? BUILTINS[service].placement : 'card'),
    ...(raw.hidden === true ? { hidden: true } : {}),
    ...(Object.keys(openWith).length ? { openWith } : {}),
    ...(activity ? { activity } : {}),
    // The address last checked for a now-playing feed (discoverFeeds), so clearing a
    // detected feed doesn't bring it back.
    ...(prior?.probed && prior.url === url ? { probed: prior.probed } : {}),
    // Pulled from the logo (refreshLogoColors), kept while logo and address stay the same.
    ...(prior?.logoColor && prior.logo === logo && prior.url === url ? { logoColor: prior.logoColor } : {}),
  };
}

// An app's color: the one set by the admin, else the one pulled from its logo.
const colorOf = (a) => a.color || a.logoColor || '';

// An app as the browser may see it: the feed's key is replaced by whether one is set.
function publicApp(a) {
  if (!a.activity) return a;
  const { activity, ...rest } = a;
  return { ...rest, activity: { url: activity.url, keySet: !!activity.key, hookPath: `/api/activity-hook/${a.id}/${activity.hook}` } };
}

// Built-in apps for configured services that don't have one yet, appended in order.
function withBuiltins(apps) {
  const out = [...apps];
  for (const service of SERVICE_KEYS) {
    if (out.some((a) => a.service === service) || !configStore.isServiceConfigured(service)) continue;
    const d = BUILTINS[service];
    // Request cards go before custom cards; watch cards after the other watch cards.
    const app = { id: `builtin-${service}`, service, label: d.label, description: d.description, url: '', logo: '', color: d.color, placement: d.placement };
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
  const unique = next.filter((a, i) => next.findIndex((b) => b.id === a.id) === i);
  await store.replaceApps(unique);
  cache = unique;
  refreshLogoColors();
  await discoverFeeds();
  return cache;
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
      if (a.service || a.activity || !a.url || a.probed === a.url) continue;
      const found = await discover(a.url);
      if (!cache.includes(a)) continue;
      a.probed = a.url;
      changed = true;
      if (found) {
        a.activity = { url: found.feed, key: '', hook: crypto.randomBytes(24).toString('hex') };
        logger.log(`"${a.label}" has a now-playing feed: turned on (${found.feed})`);
      }
    }
    if (changed) await store.replaceApps(cache);
  })().catch((err) => logger.warn('feed discovery:', err.message)).finally(() => { discoverRun = null; });
  return discoverRun;
}

const getApps = () => cache;
const visibleApps = () => cache.filter((a) => !a.hidden);
const activityApps = () => cache.filter((a) => !a.hidden && !a.service && a.activity?.url);

module.exports = { colorOf, refreshLogoColors, loadApps, syncBuiltins, saveApps, getApps, visibleApps, activityApps, publicApp, sanitizeApp, BUILTINS };
