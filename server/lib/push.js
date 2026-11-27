const crypto = require('crypto');
const { sanitizePlexSessionsForGuest, sanitizeJellyfinSessionsForGuest, sanitizeAbsSessionsForGuest } = require('./guestRedact');
const { fetchJson, testUpstream } = require('./httpProxy');
const { isPlexSectionExcluded } = require('./libraryFilter');
const { configStore } = require('../config');
const { peekVisitorSession } = require('../auth/visitorSession');
const logger = require('./logger');
const { redactForSession } = require('./memberRedact');
const activity = require('./activity');

// PUSH ARCHITECTURE — one upstream feed per media server, fanned out to every connected
// browser over Server-Sent Events, instead of every tab polling Plex/Jellyfin itself.
//   Plex:     webhook-triggered refresh of /status/sessions, plus a 30s safety-net poll
//             (a killed client never sends media.stop).
//   Jellyfin: a single server-side poll of /Sessions — 3s while anyone is watching the
//             page, 30s otherwise. Jellyfin's WebSocket would be cheaper, but it never
//             sends `Sessions` messages to API-key connections, only to user sessions.
//   ABS:      one server-side poll (10s with viewers, 60s otherwise) merging its online
//             users, recent listening sessions and user names, instead of every tab
//             making those three calls itself.
// Health for every card (Seerr, Llibro, custom links…) is checked here too, once a
// minute, and pushed with the media servers' in `event: status`.
const sharedState = { plex: null, jellyfin: null, abs: null }; // last-known raw (unredacted) state
const sseSubscribers = new Set(); // { res, token, ip }

// null = not configured, true = reachable, false = failing. Sent to browsers as
// `event: status` so the header dots reflect the server's real view of each service.
const serviceHealth = { plex: null, jellyfin: null, abs: null };

function writeAll(frame) {
  for (const sub of sseSubscribers) {
    try { sub.res.write(frame); } catch { /* gone; its 'close' handler cleans up */ }
  }
}

function statusFrame() {
  return `event: status\ndata: ${JSON.stringify(serviceHealth)}\n\n`;
}

function setHealth(service, value) {
  if (serviceHealth[service] === value) return;
  serviceHealth[service] = value;
  writeAll(statusFrame());
}

// What one subscriber may see. Re-resolved on every broadcast (not captured at connect
// time), so a signed-out or expired session drops to the guest view immediately.

function payloadFor(service, token) {
  const raw = sharedState[service];
  if (raw === null) return null;
  const session = token ? peekVisitorSession(token) : null;
  if (!session) {
    if (service === 'plex') return sanitizePlexSessionsForGuest(raw);
    if (service === 'abs') return sanitizeAbsSessionsForGuest(raw);
    return sanitizeJellyfinSessionsForGuest(raw);
  }
  return redactForSession(raw, session);
}

function broadcastSSE(service) {
  if (sharedState[service] === null) return;
  for (const sub of sseSubscribers) {
    const payload = payloadFor(service, sub.token);
    try { sub.res.write(`event: ${service}\ndata: ${JSON.stringify(payload)}\n\n`); } catch { /* gone */ }
  }
}

// Content-free signal ("go re-fetch X"); identical for every subscriber.
function broadcastSignal(eventName) {
  writeAll(`event: ${eventName}\ndata: {}\n\n`);
}

// ── Plex ─────────────────────────────────────────────────────────────────
// One refresh in flight at a time; webhooks that arrive meanwhile queue exactly one
// follow-up run (so a burst of play/pause events can't race and paint stale data).
let plexInFlight = null;
let plexRerun = false;
let plexFailures = 0;

async function refreshPlexSessions() {
  if (plexInFlight) { plexRerun = true; return plexInFlight; }
  plexInFlight = (async () => {
    do {
      plexRerun = false;
      if (!configStore.isServiceConfigured('plex')) {
        setHealth('plex', null);
        sharedState.plex = null;
        return;
      }
      const plex = configStore.resolved().services.plex;
      try {
        const json = await fetchJson(`${plex.url}/status/sessions`, { headers: { 'X-Plex-Token': plex.token } });
        const metadata = (json?.MediaContainer?.Metadata || []).filter((m) => !isPlexSectionExcluded(m.librarySectionID));
        sharedState.plex = { ...json, MediaContainer: { ...json?.MediaContainer, Metadata: metadata } };
        plexFailures = 0;
        setHealth('plex', true);
        broadcastSSE('plex');
      } catch (err) {
        plexFailures += 1;
        setHealth('plex', false);
        logger.warn('refreshPlexSessions failed:', err.message);
        // Two misses in a row: stop showing streams that may have ended long ago.
        if (plexFailures >= 2 && sharedState.plex !== null) {
          sharedState.plex = { MediaContainer: { size: 0, Metadata: [] } };
          broadcastSSE('plex');
        }
      }
    } while (plexRerun);
  })().finally(() => { plexInFlight = null; });
  return plexInFlight;
}

// ── Jellyfin ─────────────────────────────────────────────────────────────
const JELLYFIN_FAST_MS = 3000;
const JELLYFIN_IDLE_MS = 30000;
let jellyfinFailures = 0;
let jellyfinSig = '';
let jellyfinTimer = null;

async function refreshJellyfinSessions() {
  if (!configStore.isServiceConfigured('jellyfin')) {
    setHealth('jellyfin', null);
    sharedState.jellyfin = null;
    jellyfinSig = '';
    return;
  }
  // Lazy require: services/jellyfin.js pulls in the visitor-auth modules.
  const { fetchActiveSessions } = require('../services/jellyfin');
  try {
    const sessions = await fetchActiveSessions(configStore.resolved().services.jellyfin);
    jellyfinFailures = 0;
    setHealth('jellyfin', true);
    // Only now-playing sessions matter to the page; skip the broadcast when nothing
    // changed except idle sessions' LastActivityDate.
    const playing = sessions.filter((s) => s.NowPlayingItem);
    const sig = JSON.stringify(playing.map((s) => [s.Id, s.NowPlayingItem.Id, s.PlayState?.IsPaused, Math.floor((s.PlayState?.PositionTicks || 0) / 1e8)]));
    sharedState.jellyfin = playing;
    if (sig !== jellyfinSig) {
      jellyfinSig = sig;
      broadcastSSE('jellyfin');
    }
  } catch (err) {
    jellyfinFailures += 1;
    setHealth('jellyfin', false);
    if (jellyfinFailures === 1 || jellyfinFailures % 20 === 0) logger.warn('Jellyfin sessions poll failed:', err.message);
    if (jellyfinFailures >= 10 && sharedState.jellyfin?.length) {
      sharedState.jellyfin = [];
      jellyfinSig = '';
      broadcastSSE('jellyfin');
    }
  }
}

function scheduleJellyfinPoll() {
  clearTimeout(jellyfinTimer);
  const delay = sseSubscribers.size > 0 ? JELLYFIN_FAST_MS : JELLYFIN_IDLE_MS;
  jellyfinTimer = setTimeout(async () => {
    await refreshJellyfinSessions();
    scheduleJellyfinPoll();
  }, delay);
  jellyfinTimer.unref();
}

// A new browser tab after an idle stretch shouldn't wait up to 30s for the fast cadence.
function onSubscriberAdded() {
  if (sseSubscribers.size === 1) {
    refreshJellyfinSessions().finally(scheduleJellyfinPoll);
    refreshAbsSessions().finally(scheduleAbsPoll);
    checkCardHealth().finally(scheduleHealth);
    activity.onSubscriberAdded();
  }
}

// ── AudioBookShelf ───────────────────────────────────────────────────────
// Some clients never appear in /users/online, so recent /sessions are merged in too
// (updated within 5 minutes), de-duplicated by session id, and each gets its username.
const ABS_FAST_MS = 10000;
const ABS_IDLE_MS = 60000;
const ABS_RECENT_MS = 5 * 60 * 1000;
let absTimer = null, absFailures = 0, absSig = '';
let absUsers = { at: 0, map: {} };

async function refreshAbsSessions() {
  if (!configStore.isServiceConfigured('abs')) {
    setHealth('abs', null);
    sharedState.abs = null;
    absSig = '';
    return;
  }
  const abs = configStore.resolved().services.abs;
  const opts = { headers: { Authorization: `Bearer ${abs.apiKey}` }, timeoutMs: 8000 };
  try {
    const [online, recent] = await Promise.all([
      fetchJson(`${abs.url}/api/users/online`, opts),
      fetchJson(`${abs.url}/api/sessions?itemsPerPage=10&page=0&sort=updatedAt&desc=1`, opts).catch(() => null),
    ]);
    const names = {};
    for (const u of online?.usersOnline || []) if (u.id && u.username) names[u.id] = u.username;
    let sessions = (online?.usersOnline || []).flatMap((u) => u.openSessions || []);
    const seen = new Set(sessions.map((x) => x.id));
    for (const x of online?.openSessions || []) if (!seen.has(x.id)) { sessions.push(x); seen.add(x.id); }
    const cutoff = Date.now() - ABS_RECENT_MS;
    for (const x of recent?.sessions || []) {
      const ts = x.updatedAt || x.lastUpdate || 0;
      if ((ts > 1e10 ? ts : ts * 1000) > cutoff && !seen.has(x.id)) { sessions.push(x); seen.add(x.id); }
    }
    // User names change rarely: refresh the id → name map at most every 10 minutes.
    if (sessions.some((x) => x.userId && !names[x.userId] && !absUsers.map[x.userId]) && Date.now() - absUsers.at > 10 * 60 * 1000) {
      const users = await fetchJson(`${abs.url}/api/users`, opts).catch(() => null);
      if (users) absUsers = { at: Date.now(), map: Object.fromEntries((users.users || []).filter((u) => u.id && u.username).map((u) => [u.id, u.username])) };
    }
    sessions = sessions.map((x) => ({ ...x, username: names[x.userId] || absUsers.map[x.userId] || x.user?.username || x.username || null }));
    absFailures = 0;
    setHealth('abs', true);
    sharedState.abs = { sessions };
    const sig = JSON.stringify(sessions.map((x) => [x.id, x.libraryItemId, Math.floor((x.currentTime || 0) / 10)]));
    if (sig !== absSig) { absSig = sig; broadcastSSE('abs'); }
  } catch (err) {
    absFailures += 1;
    setHealth('abs', false);
    if (absFailures === 1 || absFailures % 20 === 0) logger.warn('ABS sessions poll failed:', err.message);
    if (absFailures >= 2 && sharedState.abs?.sessions?.length) {
      sharedState.abs = { sessions: [] };
      absSig = '';
      broadcastSSE('abs');
    }
  }
}

function scheduleAbsPoll() {
  clearTimeout(absTimer);
  absTimer = setTimeout(async () => {
    await refreshAbsSessions();
    scheduleAbsPoll();
  }, sseSubscribers.size > 0 ? ABS_FAST_MS : ABS_IDLE_MS);
  absTimer.unref();
}

// ── Card health (Seerr, Llibro, custom card links) ──────────────────
// Up = the service answered at all below 500 (a login page or 401 still means it's up).
const HEALTH_FAST_MS = 60000;
const HEALTH_IDLE_MS = 5 * 60 * 1000;
let healthTimer = null;

async function checkCardHealth() {
  const { getCustomLinks } = require('../routes/customLinks');
  const checks = [];
  for (const key of ['seerr', 'llibro']) {
    if (!configStore.isServiceConfigured(key)) { setHealth(key, null); continue; }
    checks.push(require('../services/registry').testService(key).then((r) => setHealth(key, !!r.ok)).catch(() => setHealth(key, false)));
  }
  const links = getCustomLinks().filter((l) => !l.service && (l.placement === 'card' || l.placement === 'watch') && /^https?:\/\//i.test(l.url));
  const linkKeys = new Set(links.map((l) => `link-${String(l.id).replace(/[^A-Za-z0-9_-]/g, '')}`));
  for (const k of Object.keys(serviceHealth)) if (k.startsWith('link-') && !linkKeys.has(k)) delete serviceHealth[k];
  for (const l of links) {
    const key = `link-${String(l.id).replace(/[^A-Za-z0-9_-]/g, '')}`;
    checks.push(testUpstream(l.url, { timeoutMs: 6000 }).then((r) => setHealth(key, !!r.status && r.status < 500)));
  }
  await Promise.allSettled(checks);
}

function scheduleHealth() {
  clearTimeout(healthTimer);
  healthTimer = setTimeout(async () => {
    await checkCardHealth();
    scheduleHealth();
  }, sseSubscribers.size > 0 ? HEALTH_FAST_MS : HEALTH_IDLE_MS);
  healthTimer.unref();
}

const PLEX_WEBHOOK_RELEVANT_EVENTS = new Set([
  'media.play', 'media.pause', 'media.resume', 'media.stop', 'media.scrobble',
]);

// Webhook secrets are generated eagerly at startup so the admin page has a real URL to
// paste into Plex/Seerr before either has ever called us.
async function getOrCreateSecret(key) {
  const existing = configStore.resolved().push?.[key];
  if (existing) return existing;
  const generated = crypto.randomUUID();
  await configStore.set(`push.${key}`, generated);
  return generated;
}
const getOrCreatePlexWebhookSecret = () => getOrCreateSecret('plexWebhookSecret');
const getOrCreateSeerrWebhookSecret = () => getOrCreateSecret('seerrWebhookSecret');

// Called once from server/index.js after the server starts listening. Both feeds re-read
// the config on every tick, so configuring Plex/Jellyfin in /admin needs no restart.
async function startPush() {
  await getOrCreatePlexWebhookSecret();
  await getOrCreateSeerrWebhookSecret();
  refreshPlexSessions();
  refreshJellyfinSessions().finally(scheduleJellyfinPoll);
  refreshAbsSessions().finally(scheduleAbsPoll);
  checkCardHealth().finally(scheduleHealth);
  activity.startActivity(sseSubscribers);
  setInterval(refreshPlexSessions, 30000).unref();
}

module.exports = {
  sharedState,
  sseSubscribers,
  serviceHealth,
  statusFrame,
  payloadFor,
  broadcastSSE,
  broadcastSignal,
  refreshPlexSessions,
  refreshJellyfinSessions,
  onSubscriberAdded,
  getOrCreatePlexWebhookSecret,
  getOrCreateSeerrWebhookSecret,
  startPush,
  PLEX_WEBHOOK_RELEVANT_EVENTS,
};
