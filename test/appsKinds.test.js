const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marquee-test-kinds-'));
process.env.MARQUEE_CONFIG_DIR = dir;
delete process.env.DATABASE_URL;

const store = require('../server/lib/store');
const { configStore } = require('../server/config');
const apps = require('../server/lib/apps');
const activity = require('../server/lib/activity');
const visitor = require('../server/auth/visitorSession');

const listen = async (t, handler) => {
  const srv = http.createServer(handler);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  return `http://127.0.0.1:${srv.address().port}`;
};
const current = () => apps.getApps().map(apps.publicApp);

// Calls the webhook route the way the server would, with an optional body.
function callHook(urlPath, body) {
  const router = { routes: [], post(re, fn) { this.routes.push([re, fn]); }, get() {} };
  activity.registerRoutes(router);
  const [re, fn] = router.routes.find(([r]) => r instanceof RegExp && /activity-hook/.test(r.source));
  return new Promise((resolve) => {
    const m = re.exec(urlPath);
    if (!m) return resolve(404);
    const req = Object.assign(new EventEmitter(), { resume() {}, destroy() {}, headers: {} });
    const res = { statusCode: 0, writeHead(c) { this.statusCode = c; }, setHeader() {}, end() { resolve(this.statusCode); } };
    fn(req, res, m.groups);
    setImmediate(() => {
      if (body !== undefined) req.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)));
      req.emit('end');
    });
  });
}

test.before(async () => {
  process.env.APPS_NO_DISCOVERY = '1';
  await store.initStore({ sqliteFile: path.join(dir, 'marquee.db') });
  await configStore.attachStore(store);
  await apps.loadApps();
});

test('push mode: posted sessions are taken, redacted and size-capped', async () => {
  await apps.saveApps([...current(), { label: 'Pusher', url: 'https://push.example', placement: 'watch', activity: { mode: 'push' } }]);
  const app = apps.getApps().find((a) => a.label === 'Pusher');
  assert.equal(app.activity.mode, 'push');
  assert.match(app.activity.hook, /^[a-f0-9]{48}$/);
  assert.equal(apps.publicApp(app).activity.mode, 'push');
  assert.ok(activity.sources().some((s) => s.app.id === app.id && s.type === 'push'));

  const hookPath = `/api/activity-hook/${app.id}/${app.activity.hook}`;
  assert.equal(await callHook(hookPath, { sessions: [{ id: 'p1', user: 'carol', title: 'Kind of Blue', type: 'music', ip: '198.51.100.7', secret: 'x' }] }), 202);
  const guest = activity.payloadFor(app.id, null);
  assert.equal(guest.sessions.length, 1);
  assert.equal(guest.sessions[0].title, 'Hidden Title');
  const owner = activity.payloadFor(app.id, visitor.createVisitorSession({ provider: 'owner', username: 'o', owner: true }));
  assert.equal(owner.sessions[0].title, 'Kind of Blue');
  assert.equal(owner.sessions[0].secret, undefined);
  assert.ok(activity.status(app.id).pushedAt);

  assert.equal(await callHook(hookPath, 'x'.repeat(70 * 1024)), 413);
  assert.equal(await callHook(`/api/activity-hook/${app.id}/${'f'.repeat(48)}`, { sessions: [] }), 404);
});

test('Subsonic and Emby are read with their own APIs; connections stay server-side', async (t) => {
  let subAuthOk = false;
  const base = await listen(t, (req, res) => {
    const u = new URL(req.url, 'http://x');
    res.setHeader('Content-Type', 'application/json');
    if (u.pathname === '/rest/getNowPlaying.view') {
      const salt = u.searchParams.get('s');
      subAuthOk = u.searchParams.get('u') === 'dj' && u.searchParams.get('t') === crypto.createHash('md5').update(`pw${salt}`).digest('hex');
      return res.end(JSON.stringify({ 'subsonic-response': { status: 'ok', nowPlaying: { entry: [
        { id: 't1', username: 'dj', title: 'So What', artist: 'Miles Davis', duration: 545, minutesAgo: 2, playerId: 3, playerName: 'Feishin', coverArt: 'al-1' },
      ] } } }));
    }
    if (u.pathname === '/Sessions') {
      if (req.headers['x-emby-token'] !== 'ek') { res.statusCode = 401; return res.end('{}'); }
      return res.end(JSON.stringify([
        { Id: 'e1', UserName: 'erin', Client: 'Emby Web', DeviceName: 'TV', RemoteEndPoint: '192.0.2.4',
          PlayState: { IsPaused: true, PositionTicks: 600000000 }, NowPlayingItem: { Id: 'i9', Name: 'Pilot', SeriesName: 'Show', Type: 'Episode', RunTimeTicks: 18000000000 } },
        { Id: 'e2', UserName: 'idle' },
      ]));
    }
    res.statusCode = 404; res.end('{}');
  });

  const { fetchSessions } = require('../server/lib/playerAdapters');
  const sub = await fetchSessions({ app: { id: 'n' }, type: 'subsonic', url: base, user: 'dj', key: 'pw' });
  assert.ok(subAuthOk, 'token auth: md5(password + salt)');
  assert.deepEqual([sub[0].title, sub[0].subtitle, sub[0].position, sub[0].duration], ['So What', 'Miles Davis', 120000, 545000]);
  assert.match(sub[0].artUrl, /getCoverArt\.view\?id=al-1/);

  const em = await fetchSessions({ app: { id: 'e' }, type: 'emby', url: base, key: 'ek' });
  assert.equal(em.length, 1);
  assert.deepEqual([em[0].type, em[0].state, em[0].position, em[0].duration, em[0].subtitle], ['episode', 'paused', 60000, 1800000, 'Show']);
  await assert.rejects(fetchSessions({ app: { id: 'e' }, type: 'emby', url: base, key: 'bad' }), /refused \(401\)/);

  await apps.saveApps([...current(),
    { kind: 'subsonic', label: 'Navidrome', url: 'https://music.example', placement: 'watch', connection: { url: base, user: 'dj', key: 'pw' } },
    { kind: 'emby', label: 'Emby', url: 'https://emby.example', placement: 'watch', connection: { url: base, key: 'ek' }, activity: { url: `${base}/feed` } }]);
  const nav = apps.getApps().find((a) => a.kind === 'subsonic');
  const emb = apps.getApps().find((a) => a.kind === 'emby');
  assert.deepEqual(nav.connection, { url: base, key: 'pw', user: 'dj' });
  assert.equal(emb.activity, undefined, 'adapter kinds have no feed');
  assert.deepEqual(apps.publicApp(nav).connection, { url: base, keySet: true, user: 'dj' });

  // A blank key keeps the stored one; the kind can't be changed after the fact.
  await apps.saveApps(current().map((a) => (a.id === nav.id ? { ...a, kind: 'emby', connection: { url: base, user: 'dj', key: '' } } : a)));
  const nav2 = apps.getApps().find((a) => a.id === nav.id);
  assert.equal(nav2.kind, 'subsonic');
  assert.equal(nav2.connection.key, 'pw');
  assert.ok(activity.sources().some((s) => s.app.id === nav.id && s.type === 'subsonic'));

  await activity.pollNow(emb.id);
  assert.equal(activity.status(emb.id).sessions, 1);
  const pub = JSON.stringify(require('../server/routes/configPublic').buildPublicConfig());
  assert.doesNotMatch(pub, /"pw"|"ek"|127\.0\.0\.1/);
  assert.match(pub, /"kind":"subsonic"[^}]*"live":true/);
});

test('pairing trades a code for a key, reads the feed right away, and history is summarized', async (t) => {
  let paired = null;
  const base = await listen(t, (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/.well-known/now-playing') return res.end(JSON.stringify({ version: 1, feed: '/api/np', pair: '/api/pair', history: '/api/np/history', auth: 'bearer' }));
    if (req.url === '/api/pair' && req.method === 'POST') {
      let b = '';
      req.on('data', (c) => { b += c; });
      req.on('end', () => {
        paired = JSON.parse(b);
        if (paired.code !== '123456') { res.statusCode = 400; return res.end(JSON.stringify({ error: 'wrong code' })); }
        res.end(JSON.stringify({ key: 'paired-key', feed: '/api/np' }));
      });
      return;
    }
    if (req.url === '/api/np') return res.end(JSON.stringify({ sessions: req.headers.authorization === 'Bearer paired-key' ? [{ id: 'x', user: 'u', title: 'Song' }] : [] }));
    if (req.url.startsWith('/api/np/history')) {
      const now = Date.now();
      return res.end(JSON.stringify({ plays: [
        { user: 'u', title: 'Song', subtitle: 'Band', type: 'music', at: now - 3600000, duration: 200000 },
        { user: 'u', title: 'Song 2', subtitle: 'Band', type: 'music', at: now - 7200000, duration: 100000 },
        { user: 'v', title: 'Book', type: 'audiobook', at: now - 86400000, duration: 3600000, allDay: true },
        { user: 'old', title: 'Ancient', type: 'music', at: 1000 },
      ] }));
    }
    res.statusCode = 404; res.end('{}');
  });

  await apps.saveApps([...current(), { label: 'Amp', url: base, placement: 'none' }]);
  const app = apps.getApps().find((a) => a.label === 'Amp');
  assert.equal(app.activity, undefined);

  await assert.rejects(activity.pairWith(base, '000000', 'http://m/hook', 'Marquee'), /wrong code/);
  const hook = apps.ensureHook(app.id);
  const got = await activity.pairWith(base, '123456', `http://m/api/activity-hook/${app.id}/${hook}`, 'My Site');
  assert.deepEqual(got, { feed: `${base}/api/np`, key: 'paired-key', history: `${base}/api/np/history` });
  assert.equal(paired.name, 'My Site');
  assert.match(paired.webhookUrl, /\/api\/activity-hook\/.+\/[a-f0-9]{48}$/);
  await apps.setActivity(app.id, { url: got.feed, key: got.key, history: got.history });
  await activity.pollNow(app.id);
  assert.equal(activity.status(app.id).sessions, 1);
  assert.equal(apps.getApps().find((a) => a.id === app.id).activity.hook, hook, 'the webhook handed over stays valid');

  // A later save from the editor keeps the key and history address.
  await apps.saveApps(current());
  const kept = apps.getApps().find((a) => a.id === app.id).activity;
  assert.equal(kept.key, 'paired-key');
  assert.equal(kept.history, `${base}/api/np/history`);

  const { summaries } = require('../server/lib/appHistory');
  const sum = (await summaries(7)).apps.find((x) => x.key === `app-${app.id}`);
  assert.equal(sum.plays, 3, 'plays outside the window are dropped');
  assert.deepEqual(sum.top, { name: 'Band', count: 2 });
  assert.equal(sum.topKind, 'artist');
  assert.equal(sum.byHour.reduce((a, b) => a + b, 0), 2, 'all-day totals stay out of the hour view');
  assert.doesNotMatch(JSON.stringify(sum), /paired-key|127\.0\.0\.1/);
});

test('a built-in can be added once its service is configured; kinds and roles', async () => {
  const before = current();
  await apps.saveApps([...before, { service: 'tautulli', label: 'Tautulli' }]);
  assert.ok(!apps.getApps().some((a) => a.service === 'tautulli'), 'not configured: refused');
  await configStore.setMany({ 'services.tautulli.url': 'http://t', 'services.tautulli.apiKey': 'k' });
  await apps.saveApps([...before, { id: 'tmp-1', service: 'tautulli', label: 'Plex stats' }, { id: 'tmp-2', service: 'tautulli', label: 'Again' }]);
  const t1 = apps.getApps().filter((a) => a.service === 'tautulli');
  assert.equal(t1.length, 1);
  assert.equal(t1[0].id, 'builtin-tautulli');
  assert.equal(t1[0].label, 'Plex stats');
  assert.equal(t1[0].placement, 'none');
  assert.equal(apps.roleOf(t1[0]), 'stats');
  assert.equal(apps.roleOf({ kind: 'djllama' }), 'requester');
  assert.equal(apps.roleOf({ role: 'stats' }), 'stats');
  assert.equal(apps.roleOf({}), 'link');

  await apps.saveApps([...current(), { kind: 'nonsense', label: 'X', url: 'https://x.example', role: 'requester' }]);
  const x = apps.getApps().find((a) => a.label === 'X');
  assert.equal(x.kind, undefined);
  assert.equal(x.role, 'requester');
});

test('uploaded logos: real images only, served sandboxed, usable as an app logo', async () => {
  const { Router } = require('../server/router');
  const router = new Router();
  require('../server/services/appIcons').registerRoutes(router);
  const { createSession } = require('../server/auth/session');
  const cookie = `marquee_session=${createSession()}; marquee_csrf=t`;
  const call = (method, url, body) => new Promise((resolve) => {
    const m = router.match(method, url);
    const req = Object.assign(new EventEmitter(), { method, url, headers: { cookie, 'x-csrf-token': 't', 'content-type': 'application/json' } });
    const res = { statusCode: 0, headers: {}, writeHead(c, h) { this.statusCode = c; Object.assign(this.headers, h || {}); }, setHeader(k, v) { this.headers[k] = v; },
      end(b) { resolve({ status: this.statusCode, headers: this.headers, body: b }); } };
    m.handler(req, res, m.params);
    setImmediate(() => { if (body) req.emit('data', Buffer.from(JSON.stringify(body))); req.emit('end'); });
  });
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
  assert.equal((await call('POST', '/admin/api/app-icons/upload', { data: `data:image/png;base64,${Buffer.from('<html>').toString('base64')}` })).status, 400);
  assert.equal((await call('POST', '/admin/api/app-icons/upload', { data: 'data:text/html;base64,PGI+' })).status, 400);
  const up = await call('POST', '/admin/api/app-icons/upload', { data: `data:image/png;base64,${png.toString('base64')}` });
  const { logo } = JSON.parse(up.body);
  assert.match(logo, /^file:[a-f0-9-]{36}\.png$/);
  const got = await call('GET', `/api/app-icon/file/${logo.slice(5)}`);
  assert.equal(got.status, 200);
  assert.equal(got.headers['Content-Type'], 'image/png');
  assert.match(got.headers['Content-Security-Policy'], /sandbox/);
  await apps.saveApps([...current(), { label: 'Hive', url: 'https://hive.example', placement: 'bookmark', logo }]);
  assert.equal(apps.getApps().find((a) => a.label === 'Hive').logo, logo);
  const { renderIndex } = require('../server/lib/renderIndex');
  assert.match(renderIndex().html, new RegExp(`src="/api/app-icon/file/${logo.slice(5).replace('.', '\\.')}"`));
});
