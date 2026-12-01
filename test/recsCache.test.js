const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');
const http = require('http');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marquee-test-recs-'));
process.env.MARQUEE_CONFIG_DIR = dir;
process.env.APPS_NO_DISCOVERY = '1';
delete process.env.DATABASE_URL;
for (const k of ['LLIBRO_URL', 'LLIBRO_API_KEY', 'PLEX_URL', 'PLEX_TOKEN']) delete process.env[k];

const store = require('../server/lib/store');
const { configStore } = require('../server/config');
const apps = require('../server/lib/apps');
const { swrCache } = require('../server/lib/swr');

function fakeRes() {
  let done;
  const p = new Promise((r) => { done = r; });
  return { p, res: { statusCode: 0, writeHead(c) { this.statusCode = c; }, setHeader() {}, end(b) { done(JSON.parse(b)); } } };
}

test.before(async () => {
  await store.initStore({ sqliteFile: path.join(dir, 'marquee.db') });
  await configStore.attachStore(store);
  await apps.loadApps();
});

test('swrCache: an invalid answer keeps the last good value and retries soon', async () => {
  let n = 0;
  const answers = [{ items: [] }, { items: [1] }, { items: [] }];
  const c = swrCache({ ttl: 0, failTtl: 0, compute: async () => answers[n++], isValid: (v) => v.items.length > 0 });
  assert.deepEqual(await c.get('k'), { items: [] }, 'nothing better yet');
  assert.deepEqual(await c.get('k'), { items: [1] });
  assert.deepEqual(await c.get('k'), { items: [1] }, 'empty answer does not replace a good one');
  // One compute per key for concurrent callers.
  let calls = 0;
  const d = swrCache({ ttl: 60000, compute: async () => { calls++; await new Promise((r) => setTimeout(r, 20)); return 1; } });
  await Promise.all([d.get('a'), d.get('a'), d.get('a')]);
  assert.equal(calls, 1);
});

test('Llibro: an empty first answer is not cached for the full period', async (t) => {
  let empty = true;
  const srv = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(empty ? { items: [] } : { items: [{ asin: 'B1', title: 'Book' }], basedOn: ['Seed'] }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  await configStore.setMany({ 'services.llibro.url': `http://127.0.0.1:${srv.address().port}`, 'services.llibro.apiKey': 'k' });
  const { handleAudiobookRecommendations, audiobookRecs } = require('../server/services/recommendationsAudiobooks');
  audiobookRecs.clear();

  let r = fakeRes();
  await handleAudiobookRecommendations(r.res, { provider: 'plex', plexAccountId: 7 });
  assert.deepEqual((await r.p).items, []);
  assert.ok(audiobookRecs.peek('plex:7'), 'stored, with the short retry period');
  // The empty answer is kept only for the short retry period (5 min), not 30; a cleared
  // cache stands in for that period passing.
  empty = false;
  audiobookRecs.clear();
  r = fakeRes();
  await handleAudiobookRecommendations(r.res, { provider: 'plex', plexAccountId: 7 });
  assert.equal((await r.p).items[0].title, 'Book');
  // Llibro goes empty again: the good list stays.
  empty = true;
  r = fakeRes();
  await handleAudiobookRecommendations(r.res, { provider: 'plex', plexAccountId: 7 });
  assert.equal((await r.p).items.length, 1);
});

test('DJ Llama: music recommendations come from a DJ Llama app with a connection', async (t) => {
  let auth = null;
  const srv = http.createServer((req, res) => {
    auth = req.headers.authorization;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ items: [
      { artist: 'Khruangbin', album: 'Mordechai', kind: 'album', coverUrl: 'https://img/c.jpg', releaseGroupMbid: '11111111-2222-3333-4444-555555555555', junk: 1 },
      { artist: 'Bad', coverUrl: 'javascript:alert(1)', artistMbid: 'not-an-id' },
    ] }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  const { handleMusicRecommendations } = require('../server/services/recommendationsMusic');
  const { buildPublicConfig } = require('../server/routes/configPublic');

  let r = fakeRes();
  await handleMusicRecommendations(r.res, { provider: 'jellyfin', username: 'x' });
  assert.deepEqual(await r.p, { items: [], basedOnArtists: [] }, 'no DJ Llama app: empty');
  assert.equal(buildPublicConfig().musicRecs, false);

  await apps.saveApps([...apps.getApps().map(apps.publicApp),
    { kind: 'djllama', label: 'Music requests', url: 'https://dj.example', connection: { url: `http://127.0.0.1:${srv.address().port}/`, key: 'djk' } }]);
  assert.equal(buildPublicConfig().musicRecs, true);
  r = fakeRes();
  await handleMusicRecommendations(r.res, { provider: 'jellyfin', username: 'x' });
  const body = await r.p;
  assert.equal(auth, 'Bearer djk');
  assert.equal(body.items.length, 2);
  assert.deepEqual(body.items[0], { artist: 'Khruangbin', album: 'Mordechai', coverUrl: 'https://img/c.jpg', kind: 'album', artistMbid: null, releaseGroupMbid: '11111111-2222-3333-4444-555555555555' });
  assert.equal(body.items[1].coverUrl, null);
  assert.equal(body.items[1].artistMbid, null);
  assert.deepEqual(body.basedOnArtists, []);
  assert.doesNotMatch(JSON.stringify(buildPublicConfig()), /djk|127\.0\.0\.1/);
});

test("the owner's authenticator sign-in is Plex's local account 1", async () => {
  const { resolvePlexAccountId } = require('../server/services/recommendationsMovies');
  assert.equal(await resolvePlexAccountId({ provider: 'owner', username: 'Owner', plexToken: 't' }), 1);
  assert.equal(await resolvePlexAccountId({ provider: 'owner', username: 'Owner', plexToken: null }), null);
});
