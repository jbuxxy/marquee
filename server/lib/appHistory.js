const { fetchJson } = require('./httpProxy');
const { sendJson } = require('./http');

// APP HISTORY — listening history from players that offer it (the now-playing contract's
// optional history call, docs/ACTIVITY.md), summarized for Activity Insights and the
// heatmap next to Tautulli's and Jellystat's:
//
//   GET <history url>?from=<ms>&to=<ms>   Authorization: Bearer <key>
//   { "plays": [ { user, title, subtitle?, type, at (ms), duration (ms listened), allDay? } ] }
//   allDay: a day's total without a time (e.g. audiobook listening) — counted per day,
//   left out of the hour-of-day view.
//
// Summaries are per app, cached 5 minutes, and carry no addresses, keys or titles beyond
// the single most-played one (signed-in viewers only).

const CACHE_MS = 5 * 60 * 1000;
const MAX_PLAYS = 20000;
const cache = new Map(); // `${id}:${days}` -> { at, value }

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function summarize(plays, days) {
  const byDate = {}, byHour = Array(24).fill(0), byDow = Array(7).fill(0);
  const titles = new Map(), users = new Map();
  let ms = 0;
  for (const p of plays) {
    const d = new Date(p.at);
    byDate[ymd(d)] = (byDate[ymd(d)] || 0) + 1;
    byDow[d.getDay()] += 1;
    if (!p.allDay) byHour[d.getHours()] += 1;
    ms += p.duration || 0;
    const t = p.subtitle && p.type === 'music' ? p.subtitle : p.title;
    if (t) titles.set(t, (titles.get(t) || 0) + 1);
    if (p.user) users.set(p.user, (users.get(p.user) || 0) + 1);
  }
  const top = (m) => { let best = null; for (const [k, v] of m) if (!best || v > best.count) best = { name: k, count: v }; return best; };
  const music = plays.filter((p) => p.type === 'music').length;
  return { days, plays: plays.length, ms, byDate, byHour, byDow, top: top(titles), topKind: music >= plays.length / 2 ? 'artist' : 'title', topUser: top(users) };
}

async function historyFor(src, days) {
  const key = `${src.app.id}:${days}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const to = Date.now(), from = to - days * 86400000;
  let plays = null;
  try {
    const data = await fetchJson(`${src.history}${src.history.includes('?') ? '&' : '?'}from=${from}&to=${to}`, {
      headers: src.key ? { Authorization: `Bearer ${src.key}` } : {}, timeoutMs: 10000, redirects: 0,
    });
    plays = data?.plays;
  } catch { /* keep the last good summary */ }
  if (!Array.isArray(plays)) return hit?.value || null;
  const clean = plays.slice(0, MAX_PLAYS).filter((p) => p && Number.isFinite(p.at) && p.at >= from && p.at <= to).map((p) => ({
    user: typeof p.user === 'string' ? p.user.slice(0, 80) : '',
    title: typeof p.title === 'string' ? p.title.slice(0, 200) : '',
    subtitle: typeof p.subtitle === 'string' ? p.subtitle.slice(0, 200) : '',
    type: p.type === 'audiobook' ? 'audiobook' : p.type === 'music' ? 'music' : 'video',
    at: p.at,
    duration: Number.isFinite(p.duration) && p.duration > 0 ? Math.min(p.duration, 86400000) : 0,
    allDay: p.allDay === true,
  }));
  const value = summarize(clean, days);
  cache.set(key, { at: Date.now(), value });
  return value;
}

// Every history-capable app's summary for the last N days.
async function summaries(days) {
  const activity = require('./activity');
  const apps = require('./apps');
  const n = Math.max(1, Math.min(365, parseInt(days, 10) || 7));
  const list = activity.sources().filter((s) => s.type === 'feed' && s.history);
  const out = await Promise.all(list.map(async (s) => {
    const sum = await historyFor(s, n).catch(() => null);
    const color = apps.colorOf(s.app);
    return sum && { key: `app-${s.app.id}`, label: s.app.label, color: /^#[0-9a-f]{6}$/i.test(color) ? color : '', ...sum };
  }));
  return { apps: out.filter(Boolean) };
}

// GET /api/app-history?days=N — signed-in viewers (like Tautulli's and Jellystat's stats).
async function handleAppHistory(req, res) {
  const { requireVisitorAuth } = require('../auth/requireVisitorAuth');
  if (!requireVisitorAuth(req, res)) return;
  const days = new URL(req.url, 'http://x').searchParams.get('days');
  sendJson(res, 200, await summaries(days));
}

module.exports = { summaries, summarize, handleAppHistory };
