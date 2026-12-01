const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');
const http = require('http');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marquee-test-activity-'));
process.env.MARQUEE_CONFIG_DIR = dir;
delete process.env.DATABASE_URL;

const store = require('../server/lib/store');
const { configStore } = require('../server/config');
const apps = require('../server/lib/apps');
const activity = require('../server/lib/activity');
const visitor = require('../server/auth/visitorSession');

test('activity feed: polled with the key, normalized, redacted per viewer', async (t) => {
  let seenAuth = null;
  const feed = http.createServer((req, res) => {
    seenAuth = req.headers.authorization;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ sessions: [
      { id: 's1', user: 'alice', title: 'Blue Train', subtitle: 'John Coltrane', type: 'music', state: 'playing',
        position: 61000, duration: 400000, device: 'Kitchen', ip: '203.0.113.9', artUrl: '/art/1.jpg', extra: 'dropped' },
      { id: 's2', user: 'bob', title: 'Evil art', artUrl: 'https://elsewhere.example/x.jpg', type: 'nonsense' },
      { title: '' },
    ] }));
  });
  await new Promise((r) => feed.listen(0, '127.0.0.1', r));
  t.after(() => feed.close());
  const base = `http://127.0.0.1:${feed.address().port}`;

  await store.initStore({ sqliteFile: path.join(dir, 'marquee.db') });
  await configStore.attachStore(store);
  await apps.loadApps();
  await apps.saveApps([{ label: 'LlamaAmp', url: base, placement: 'none', activity: { url: `${base}/api/now-playing`, key: 'sekrit' } }]);
  const app = apps.getApps().find((a) => a.label === 'LlamaAmp');
  assert.equal(app.activity.key, 'sekrit');
  const { hookPath, ...shown } = apps.publicApp(app).activity;
  assert.deepEqual(shown, { url: `${base}/api/now-playing`, mode: 'feed', keySet: true, history: false });
  assert.match(hookPath, /^\/api\/activity-hook\/[^/]+\/[a-f0-9]{48}$/);

  // An empty key from the form keeps the stored one.
  await apps.saveApps([{ ...apps.publicApp(app), activity: { url: app.activity.url, key: '' } }]);
  assert.equal(apps.getApps().find((a) => a.id === app.id).activity.key, 'sekrit');

  const subs = new Set();
  const frames = [];
  subs.add({ token: null, res: { write: (f) => frames.push(f) } });
  activity.startActivity(subs);
  for (let i = 0; i < 50 && !frames.length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(seenAuth, 'Bearer sekrit');
  assert.match(frames[0], /^event: app\n/);

  const guest = activity.payloadFor(app.id, null);
  assert.equal(guest.sessions.length, 2);
  assert.equal(guest.sessions[0].title, 'Hidden Title');
  assert.equal(guest.sessions[0].ip, null);
  assert.equal(guest.sessions[0].art, null);
  assert.doesNotMatch(JSON.stringify(guest), /alice|Coltrane|203\.0/);

  const memberTok = visitor.createVisitorSession({ provider: 'plex', username: 'm', owner: false });
  const member = activity.payloadFor(app.id, memberTok);
  assert.equal(member.sessions[0].title, 'Blue Train');
  assert.equal(member.sessions[0].type, 'music');
  assert.equal(member.sessions[0].position, 61000);
  assert.match(member.sessions[0].ip, /^ip-[0-9a-f]{16}$/);
  assert.match(member.sessions[0].art, /^\/api\/app-art\/[^/]+\/[0-9a-f]{16}$/);
  assert.equal(member.sessions[0].extra, undefined);
  assert.equal(member.sessions[1].art, null, 'art from another origin is refused');
  assert.equal(member.sessions[1].type, 'video');

  const ownerTok = visitor.createVisitorSession({ provider: 'owner', username: 'o', owner: true });
  assert.equal(activity.payloadFor(app.id, ownerTok).sessions[0].ip, '203.0.113.9');
  assert.doesNotMatch(JSON.stringify(activity.snapshotFrames(memberTok)), /sekrit/);

  // The public config says only that the app is live: no feed URL, key or webhook secret.
  const pub = JSON.stringify(require('../server/routes/configPublic').buildPublicConfig());
  assert.doesNotMatch(pub, /sekrit|now-playing|activity-hook/);
  assert.match(pub, /"live":true/);
  assert.ok(apps.getApps().find((a) => a.id === app.id).activity.hook.length === 48);
});

// Calls the webhook route the way the server would, with an optional JSON body.
function callHook(path, body) {
  const router = { routes: [], post(re, fn) { this.routes.push([re, fn]); }, get() {} };
  activity.registerRoutes(router);
  const [re, fn] = router.routes.find(([r]) => r instanceof RegExp && /activity-hook/.test(r.source));
  return new Promise((resolve) => {
    const m = re.exec(path);
    if (!m) return resolve(404);
    const { EventEmitter } = require('events');
    const req = Object.assign(new EventEmitter(), { resume() {}, destroy() {}, headers: {} });
    const res = { statusCode: 0, writeHead(c) { this.statusCode = c; }, setHeader() {}, end() { resolve(this.statusCode); } };
    fn(req, res, m.groups);
    setImmediate(() => { if (body !== undefined) req.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))); req.emit('end'); });
  });
}

test('activity: discovery turns a feed on once; the webhook triggers a re-read', async (t) => {
  let feedHits = 0;
  const srv = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/.well-known/now-playing') return res.end(JSON.stringify({ version: 1, feed: '/api/now-playing', auth: 'bearer', webhook: true }));
    if (req.url === '/api/now-playing') { feedHits++; return res.end(JSON.stringify({ sessions: [] })); }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.address().port}`;

  assert.deepEqual(await activity.discover(`${base}/`), { feed: `${base}/api/now-playing`, auth: 'bearer', webhook: true });
  const prior = apps.getApps().map(apps.publicApp);
  await apps.saveApps([...prior, { label: 'Discovered', url: base, placement: 'none' }]);
  const found = apps.getApps().find((a) => a.label === 'Discovered');
  assert.equal(found.activity?.url, `${base}/api/now-playing`);
  assert.equal(found.probed, base);

  // Cleared by the admin: stays off for the same address.
  await apps.saveApps(apps.getApps().map(apps.publicApp).map((a) => (a.id === found.id ? { ...a, activity: { url: '' } } : a)));
  assert.equal(apps.getApps().find((a) => a.id === found.id).activity, undefined);

  // Webhook: wrong secret 404s, right one 202s and re-reads the feed.
  await apps.saveApps(apps.getApps().map(apps.publicApp).map((a) => (a.id === found.id ? { ...a, activity: { url: `${base}/api/now-playing`, key: 'k' } } : a)));
  const hook = apps.getApps().find((a) => a.id === found.id).activity.hook;
  const call = (path) => callHook(path);
  assert.equal(await call(`/api/activity-hook/${found.id}/${'0'.repeat(48)}`), 404);
  const before = feedHits;
  assert.equal(await call(`/api/activity-hook/${found.id}/${hook}`), 202);
  await new Promise((r) => setTimeout(r, 600));
  assert.ok(feedHits > before, 'feed re-read after the webhook');
});
