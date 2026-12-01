const { configStore } = require('../config');
const { publicServiceStatus } = require('../services/registry');
const { getCustomLinks } = require('./customLinks');
const { publicGuides } = require('./guides');
const { getExcludedLibraries } = require('../lib/libraryFilter');
const { sendJson } = require('../lib/http');

function truthy(val) {
  return val === true || val === 'true';
}

// The single source of truth the frontend reads to decide what to render.
// Deliberately contains zero secrets and zero backend URLs — just booleans
// and cosmetic branding fields, so it's safe to fetch from anywhere,
// unauthenticated, before or after setup completes.
function buildPublicConfig() {
  return withSlots(baseConfig());
}

function baseConfig() {
  const resolved = configStore.resolved();
  return {
    siteName: resolved.site.siteName,
    tagline: resolved.site.tagline || '',
    theme: resolved.site.theme,
    services: publicServiceStatus(),
    setupComplete: configStore.isSetupComplete(),
    preferredMediaServer: resolved.site.preferredMediaServer || null,
    enableGeoMap: truthy(resolved.site.enableGeoMap),
    digitalReleaseDates: truthy(resolved.site.digitalReleaseDates),
    anonymizeUsers: resolved.site.anonymizeUsers || 'optional',
    enableSeasonalEffects: truthy(resolved.site.enableSeasonalEffects ?? 'true'),
    enableExtraThemes: truthy(resolved.site.enableExtraThemes ?? 'true'),
    // Only http(s) links, even if settings.json was edited by hand.
    // Visible apps (every card), in order. Custom apps only with an http(s) address, even if
    // the database was edited by hand; built-ins use their service's public URL.
    // An app's activity feed URL stays server-side; the page only learns that it has one.
    customLinks: getCustomLinks()
      .filter((l) => l.service || (typeof l?.url === 'string' && /^https?:\/\//i.test(l.url)))
      .map(({ activity, connection, logoColor, probed, ...l }) => ({
        ...l, color: require('../lib/apps').colorOf({ ...l, logoColor }),
        ...(activity || require('../lib/apps').ADAPTER_KINDS.has(l.kind) ? { live: true } : {}),
      })),
    // 'theme': cards and strands follow the theme; 'app': each app's own color.
    colorMode: resolved.site.colorMode === 'app' ? 'app' : 'theme',
    // Music recommendations come from a DJ Llama app with a connection.
    musicRecs: !!require('../lib/apps').connectionOf('djllama')?.key,
    // Everything that reports live streams, in waveform order: the media servers that are
    // configured, then apps with an activity feed (server/lib/activity.js).
    activity: activitySources(),
    // Plex sectionKeys only — Jellyfin exclusions are stored as on-disk
    // folder paths, not worth exposing client-side (server-side filtering in
    // server/services/jellyfin.js's handleLatest already covers it, no
    // frontend involvement needed there).
    excludedPlexSections: getExcludedLibraries().filter((e) => e.service === 'plex').map((e) => e.id),
    guides: publicGuides(),
    needAccessMessage: resolved.site.needAccessMessage || '',
    // Only whether the owner's authenticator sign-in exists (it shows the hidden trigger).
    ownerCode: require('./ownerAuth').ownerCodeEnabled(),
  };
}

function activitySources() {
  const out = ['plex', 'jellyfin', 'abs'].filter((s) => configStore.isServiceConfigured(s)).map((key) => ({ key }));
  for (const a of require('../lib/apps').activityApps()) {
    const color = require('../lib/apps').colorOf(a);
    out.push({ key: `app-${a.id}`, id: a.id, label: a.label, color: /^#[0-9a-f]{6}$/i.test(color) ? color : '', history: !!a.activity?.history });
  }
  return out;
}

// Theme colors: every shown app without a built-in's tuned styling, then every activity
// feed, takes the next slot of the theme's palette (js/feature/activity-sources.js sets
// --slot-N-rgb on every theme switch). App colors: no slots, each app its own color.
function withSlots(cfg) {
  if (cfg.colorMode !== 'theme') return { ...cfg, slots: 0 };
  const slotOf = new Map();
  const liveIds = new Set(cfg.activity.filter((s) => s.id).map((s) => s.id));
  for (const l of cfg.customLinks) {
    if (l.service) continue;
    if (l.placement !== 'none' || liveIds.has(l.id)) slotOf.set(l.id, slotOf.size);
  }
  return {
    ...cfg,
    slots: slotOf.size,
    customLinks: cfg.customLinks.map((l) => (slotOf.has(l.id) ? { ...l, slot: slotOf.get(l.id) } : l)),
    activity: cfg.activity.map((s) => (s.id && slotOf.has(s.id) ? { ...s, slot: slotOf.get(s.id) } : s)),
  };
}

function handleConfigPublic(req, res) {
  sendJson(res, 200, buildPublicConfig());
}

module.exports = { handleConfigPublic, buildPublicConfig };
