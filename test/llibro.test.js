const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');
const http = require('http');

// A Marquee from before Llibro: a ReadMeABook card and ReadMeABook settings.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marquee-test-llibro-'));
process.env.MARQUEE_CONFIG_DIR = dir;
delete process.env.DATABASE_URL;
fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ services: { rmab: { url: 'http://rmab.invalid', apiToken: 'old' } } }));
process.env.SEERR_URL = 'http://seerr.invalid';
process.env.SEERR_KEY = 'k';
process.env.PLEX_URL = 'http://plex.invalid';
process.env.PLEX_TOKEN = 't';
for (const k of ['LLIBRO_URL', 'LLIBRO_API_KEY', 'LLIBRO_PUBLIC_URL']) delete process.env[k];

const store = require('../server/lib/store');
const { configStore } = require('../server/config');
const apps = require('../server/lib/apps');
const registry = require('../server/services/registry');
const { handleAudiobookRecommendations } = require('../server/services/recommendationsAudiobooks');

let llibro;
const seen = [];
test.before(async () => {
  llibro = http.createServer((req, res) => {
    seen.push({ url: req.url, key: req.headers['x-api-key'] });
    if (req.headers['x-api-key'] !== 'k3y') { res.statusCode = 401; return res.end('{"error":"API key required"}'); }
    res.setHeader('Content-Type', 'application/json');
    if (req.url.includes('check=1')) return res.end('{"ok":true}');
    res.end(JSON.stringify({
      basedOn: ['The Martian'],
      items: [{ asin: 'B01', title: 'Dark Matter', author: 'Blake Crouch', coverUrl: 'https://img/1.jpg', description: 'Doors.', genres: ['Mystery, Thriller & Suspense'], url: 'https://llibro.example/#/discover?asin=B01' }],
    }));
  });
  await new Promise((r) => llibro.listen(0, '127.0.0.1', r));
  await store.initStore({ sqliteFile: path.join(dir, 'marquee.db') });
  await configStore.attachStore(store);
  await store.replaceApps([{ id: 'builtin-rmab', service: 'rmab', label: 'Books', description: 'Request titles via ReadMeABook', url: '', logo: '', color: '#cb86ff', placement: 'card' }]);
});
test.after(() => llibro.close());

test('llibro: the ReadMeABook card becomes Llibro and its settings go', async () => {
  await apps.loadApps();
  const all = apps.getApps();
  assert.equal(all.some((a) => a.service === 'rmab'), false);
  const a = all.find((x) => x.service === 'llibro');
  assert.equal(a.id, 'builtin-llibro');
  assert.equal(a.label, 'Books', 'keeps its own name');
  assert.equal(a.description, 'Request titles via Llibro');
  assert.equal(configStore.get('services.rmab'), undefined);
});

test('llibro: connection test and per-visitor recommendations', async () => {
  const url = `http://127.0.0.1:${llibro.address().port}`;
  await configStore.set('services.llibro', { url, apiKey: 'k3y' });
  assert.equal(configStore.isServiceConfigured('llibro'), true);
  assert.equal((await registry.testService('llibro')).ok, true);
  assert.match(seen.at(-1).url, /check=1/);

  const body = await new Promise((resolve) => {
    const res = { writeHead() {}, setHeader() {}, end(b) { resolve(JSON.parse(b)); } };
    handleAudiobookRecommendations(res, { provider: 'plex', plexAccountId: 42 });
  });
  assert.deepEqual(body.basedOnBooks, ['The Martian']);
  assert.equal(body.items[0].url, 'https://llibro.example/#/discover?asin=B01');
  assert.deepEqual(body.items[0].genres, ['Mystery, Thriller & Suspense']);
  assert.equal(seen.at(-1).url, '/api/recommendations?plexId=42');
  assert.equal(seen.at(-1).key, 'k3y');
});
