const { configStore } = require('../config');
const { publicServiceStatus } = require('../services/registry');
const { getCustomLinks } = require('./customLinks');
const { getGuides } = require('./guides');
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
      .map(({ activity, logoColor, ...l }) => ({ ...l, color: l.color || logoColor || '', ...(activity ? { live: true } : {}) })),
    // Everything that reports live streams, in waveform order: the media servers that are
    // configured, then apps with an activity feed (server/lib/activity.js).
    activity: activitySources(),
    // Plex sectionKeys only — Jellyfin exclusions are stored as on-disk
    // folder paths, not worth exposing client-side (server-side filtering in
    // server/services/jellyfin.js's handleLatest already covers it, no
    // frontend involvement needed there).
    excludedPlexSections: getExcludedLibraries().filter((e) => e.service === 'plex').map((e) => e.id),
    guides: getGuides().map((g) => ({ id: g.id, label: g.label, sublabel: g.sublabel, fileUrl: `/guides/${g.id}` })),
    needAccessMessage: resolved.site.needAccessMessage || '',
    // Only whether the owner's authenticator sign-in exists (it shows the hidden trigger).
    ownerCode: require('./ownerAuth').ownerCodeEnabled(),
  };
}

function activitySources() {
  const out = ['plex', 'jellyfin', 'abs'].filter((s) => configStore.isServiceConfigured(s)).map((key) => ({ key }));
  for (const a of require('../lib/apps').activityApps()) {
    const color = require('../lib/apps').colorOf(a);
    out.push({ key: `app-${a.id}`, id: a.id, label: a.label, color: /^#[0-9a-f]{6}$/i.test(color) ? color : '' });
  }
  return out;
}

function handleConfigPublic(req, res) {
  sendJson(res, 200, buildPublicConfig());
}

module.exports = { handleConfigPublic, buildPublicConfig };
