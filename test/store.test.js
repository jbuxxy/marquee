const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marquee-test-store-'));
process.env.MARQUEE_CONFIG_DIR = dir;
delete process.env.DATABASE_URL;
fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
  site: { siteName: 'Imported', customLinks: [{ id: 'old1', label: 'Mealie', url: 'https://mealie.example.com', icon: 'chef-hat', color: '#e58325', placement: 'card' }] },
}));
process.env.SEERR_URL = 'http://seerr.invalid';
process.env.SEERR_KEY = 'k';
process.env.PLEX_URL = 'http://plex.invalid';
process.env.PLEX_TOKEN = 't';

const store = require('../server/lib/store');
const { configStore } = require('../server/config');
const apps = require('../server/lib/apps');

test('SQLite store: migrations, settings import, apps and sessions', async () => {
  await store.initStore({ sqliteFile: path.join(dir, 'marquee.db') });
  assert.equal(store.storeKind(), 'sqlite');
  await configStore.attachStore(store);
  assert.equal(configStore.resolved().site.siteName, 'Imported');
  assert.ok(fs.existsSync(path.join(dir, 'settings.json.imported')), 'settings.json renamed after import');

  await apps.loadApps();
  const list = apps.getApps();
  assert.deepEqual(list.map((a) => a.service || a.label), ['seerr', 'Mealie', 'plex'], 'built-in request card before custom ones; watch card appended');
  assert.equal(list.find((a) => a.label === 'Mealie').logo, 'mdi:chef-hat', 'old icon field migrated');
  assert.equal(configStore.get('site.customLinks'), undefined, 'legacy links removed from settings');

  // Reorder, restyle a built-in, drop a built-in (it comes back hidden), forge a built-in.
  const seerr = list.find((a) => a.service === 'seerr');
  const saved = await apps.saveApps([
    { id: 'old1', label: 'Recipes', url: 'https://mealie.example.com', placement: 'card' },
    { ...seerr, label: 'Movies', placement: 'watch' },
    { id: 'evil', service: 'plex', label: 'Fake Plex', url: 'https://x.example.com' },
  ]);
  assert.deepEqual(saved.map((a) => a.label), ['Recipes', 'Movies', 'Plex']);
  assert.equal(saved.find((a) => a.service === 'plex').hidden, true);
  assert.equal(saved.find((a) => a.service === 'seerr').placement, 'watch');
  assert.ok(!saved.some((a) => a.id === 'evil'), 'a request cannot create a built-in');
  assert.deepEqual((await store.listApps()).map((a) => a.label), ['Recipes', 'Movies', 'Plex'], 'persisted in order');

  await store.putSession('s1', 'visitor', { username: 'a' }, Date.now() + 60000);
  await store.putSession('s2', 'visitor', { username: 'b' }, Date.now() - 1);
  assert.deepEqual((await store.loadSessions('visitor')).map((r) => r.id), ['s1'], 'expired sessions dropped');
});
