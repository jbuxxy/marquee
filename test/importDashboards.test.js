const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marquee-test-import-'));
process.env.MARQUEE_CONFIG_DIR = dir;
process.env.APPS_NO_DISCOVERY = '1';
delete process.env.DATABASE_URL;
for (const k of ['TAUTULLI_URL', 'TAUTULLI_KEY', 'SEERR_URL', 'SEERR_KEY']) delete process.env[k];

const store = require('../server/lib/store');
const { configStore } = require('../server/config');
const apps = require('../server/lib/apps');
const { preview, mapIcon, detect } = require('../server/lib/importDashboards');

const HOMEPAGE = `
- Media:
    - Overseerr:
        href: https://requests.example.com
        icon: overseerr.png
        description: Ask for movies
        widget:
          type: overseerr
          url: http://overseerr:5055
          key: "{{HOMEPAGE_VAR_OVERSEERR_KEY}}"
    - Tautulli:
        href: https://tautulli.example.com
        icon: tautulli.png
        widget:
          type: tautulli
          url: http://tautulli:8181
          key: abc123
    - Navidrome:
        href: https://music.example.com
        icon: navidrome.png
        widget:
          type: navidrome
          url: http://navidrome:4533
          user: dj
          token: t0k
          salt: s4lt
    - Emby:
        href: https://emby.example.com
        icon: emby.png
        widget: { type: emby, url: "http://emby:8096", key: embykey }
- Tools:
    - Infra:
        - Proxmox:
            href: https://pve.example.com:8006
            icon: si-proxmox-#E57000
        - Broken:
            href: "javascript:alert(1)"
        - Docs:
            href: https://docs.example.com
            icon: mdi-book-open
`;

const BOOKMARKS = `
- Developer:
    - Github:
        - abbr: GH
          href: https://github.com/
          icon: si-github
`;

const DASHY = `
pageInfo: { title: Home }
sections:
  - name: Media
    items:
      - title: Jellyfin
        url: https://jf.example.com
        icon: hl-jellyfin
      - title: Recipes
        description: Family cookbook
        url: https://mealie.example.com
        icon: https://cdn.jsdelivr.net/gh/walkxcode/dashboard-icons/png/mealie.png
  - name: Other
    items:
      - title: Router
        url: http://192.168.1.1
        icon: favicon
`;

const HOMARR = JSON.stringify({ apps: [
  { name: 'Sonarr', url: 'http://sonarr:8989', behaviour: { externalUrl: 'https://sonarr.example.com' }, appearance: { iconUrl: 'https://cdn.jsdelivr.net/gh/walkxcode/dashboard-icons/png/sonarr.png' } },
  { name: 'Llibro', href: 'https://books.example.com', iconUrl: 'https://books.example.com/icon.png' },
] });

const OLDER_INSTALL = JSON.stringify([
  { id: 'abs', kind: 'abs', label: 'AudioBookShelf', url: 'https://abs.example.com', logo: '', placement: 'watch', connection: { url: 'http://abs:80', key: 'abskey' } },
  { id: 'llamaamp', kind: 'llamaamp', label: 'LlamaAmp', url: 'https://amp.example.com', logo: 'site', placement: 'none', openWith: { music: '/albums/{plexAlbumId}' } },
  { id: 'hive', label: 'Hive', url: 'https://hive.example.com', logo: 'img:assets/img/brand/x.png', placement: 'bookmark', color: '#AABBCC' },
]);

test.before(async () => {
  await store.initStore({ sqliteFile: path.join(dir, 'marquee.db') });
  await configStore.attachStore(store);
  await apps.loadApps();
});

test('icons from every dashboard map to Marquee logos', () => {
  assert.equal(mapIcon('sonarr.png'), 'di:sonarr');
  assert.equal(mapIcon('si-proxmox-#E57000'), 'si:proxmox');
  assert.equal(mapIcon('mdi-book-open'), 'mdi:book-open');
  assert.equal(mapIcon('hl-jellyfin'), 'di:jellyfin');
  assert.equal(mapIcon('favicon'), 'site');
  assert.equal(mapIcon('https://cdn.jsdelivr.net/gh/walkxcode/dashboard-icons/svg/plex.svg'), 'di:plex');
  assert.equal(mapIcon('https://my.site/logo.png'), 'site');
  assert.equal(mapIcon('fas fa-rocket'), '');
  assert.equal(mapIcon('{{HOMEPAGE_VAR_ICON}}'), '');
});

test('Homepage services.yaml: widgets become kinds; templated keys are never imported', () => {
  const { format, apps: list } = preview(HOMEPAGE, '', apps);
  assert.equal(format, 'homepage');
  const by = Object.fromEntries(list.map((p) => [p.label, p]));
  assert.deepEqual(Object.keys(by), ['Overseerr', 'Tautulli', 'Navidrome', 'Emby', 'Proxmox', 'Docs']);
  assert.equal(by.Overseerr.service, 'seerr');
  assert.equal(by.Overseerr.needs, 'key');
  assert.equal(by.Overseerr.connection.key, undefined);
  assert.equal(by.Overseerr.placement, 'card');
  assert.deepEqual([by.Tautulli.service, by.Tautulli.connection.key, by.Tautulli.connection.url, by.Tautulli.placement], ['tautulli', 'abc123', 'http://tautulli:8181', 'none']);
  assert.equal(by.Navidrome.kind, 'subsonic');
  assert.equal(by.Navidrome.connection.user, 'dj');
  assert.equal(by.Navidrome.needs, 'key', "Navidrome's widget token isn't the password");
  assert.deepEqual([by.Emby.kind, by.Emby.connection.key, by.Emby.placement, by.Emby.role], ['emby', 'embykey', 'watch', 'player']);
  assert.deepEqual([by.Proxmox.logo, by.Proxmox.group, by.Proxmox.placement], ['si:proxmox', 'Infra', 'bookmark']);
  assert.equal(by.Docs.logo, 'mdi:book-open');
});

test('Homepage bookmarks, Dashy, Homarr and apps lists', () => {
  const bm = preview(BOOKMARKS, 'homepage', apps).apps;
  assert.deepEqual(bm.map((p) => [p.label, p.url, p.logo, p.placement]), [['Github', 'https://github.com/', 'si:github', 'bookmark']]);

  const dashy = preview(DASHY, '', apps);
  assert.equal(dashy.format, 'dashy');
  const d = Object.fromEntries(dashy.apps.map((p) => [p.label, p]));
  assert.deepEqual([d.Jellyfin.service, d.Jellyfin.logo], ['jellyfin', 'di:jellyfin']);
  assert.deepEqual([d.Recipes.kind, d.Recipes.logo, d.Recipes.description], ['mealie', 'di:mealie', 'Family cookbook']);
  assert.equal(d.Router.logo, 'site');

  const homarr = preview(HOMARR, '', apps);
  assert.equal(homarr.format, 'homarr');
  assert.deepEqual(homarr.apps.map((p) => [p.label, p.url, p.logo]), [['Sonarr', 'https://sonarr.example.com', 'di:sonarr'], ['Llibro', 'https://books.example.com', 'site']]);
  assert.equal(homarr.apps[1].service, 'llibro', 'Llibro is recognized by name');

  const bux = preview(OLDER_INSTALL, '', apps);
  assert.equal(bux.format, 'apps');
  const b = Object.fromEntries(bux.apps.map((p) => [p.label, p]));
  assert.deepEqual([b.AudioBookShelf.service, b.AudioBookShelf.connection.key], ['abs', 'abskey']);
  assert.deepEqual(b.LlamaAmp.openWith, { music: '/albums/{plexAlbumId}' });
  assert.deepEqual([b.Hive.logo, b.Hive.color], ['site', '#aabbcc']);

  assert.equal(detect([{ Media: [] }]), 'homepage');
  assert.throws(() => preview('', '', apps), /paste a config/);
  assert.throws(() => preview('a: [', '', apps), /couldn't read it/);
  assert.throws(() => preview('x'.repeat(1024 * 1024 + 1), '', apps), /over 1 MB/);
  assert.throws(() => preview('- Empty: []', 'homepage', apps), /no apps/);
});

test('import: picked apps are added; keys go to Settings or the app; duplicates skipped', async () => {
  const { handleImport } = require('../server/routes/customLinks');
  const { createSession } = require('../server/auth/session');
  const { EventEmitter } = require('events');
  const run = (body) => new Promise((resolve) => {
    const req = Object.assign(new EventEmitter(), { headers: { cookie: `marquee_session=${createSession()}; marquee_csrf=t`, 'x-csrf-token': 't', 'content-type': 'application/json' }, method: 'POST', url: '/' });
    const res = { statusCode: 0, writeHead(c) { this.statusCode = c; }, setHeader() {}, end(b) { resolve({ status: this.statusCode, json: JSON.parse(b) }); } };
    handleImport(req, res);
    setImmediate(() => { req.emit('data', Buffer.from(JSON.stringify(body))); req.emit('end'); });
  });
  // Overseerr (no key: skipped), Tautulli (key → Settings), Emby (key with the app), Proxmox.
  const r = await run({ text: HOMEPAGE, pick: [{ index: 0 }, { index: 1 }, { index: 3 }, { index: 4, placement: 'none', label: 'PVE' }] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.added, ['Tautulli', 'Emby', 'PVE']);
  assert.match(r.json.skipped[0].reason, /add its key/);
  assert.equal(configStore.resolved().services.tautulli.apiKey, 'abc123');
  assert.equal(configStore.resolved().services.tautulli.url, 'http://tautulli:8181');
  const all = apps.getApps();
  assert.ok(all.some((a) => a.service === 'tautulli' && !a.hidden));
  const emby = all.find((a) => a.kind === 'emby');
  assert.deepEqual(emby.connection, { url: 'http://emby:8096', key: 'embykey' });
  assert.equal(all.find((a) => a.label === 'PVE').placement, 'none');
  assert.doesNotMatch(JSON.stringify(r.json), /embykey|abc123/);

  // Same file again: everything is a duplicate now.
  const again = preview(HOMEPAGE, '', apps).apps;
  assert.equal(again.find((p) => p.label === 'Tautulli').duplicate, 'already set up');
  assert.match(again.find((p) => p.label === 'Emby').duplicate, /same address/);
  const r2 = await run({ text: HOMEPAGE, pick: [{ index: 3 }] });
  assert.deepEqual(r2.json.added, []);
  assert.equal(apps.getApps().filter((a) => a.kind === 'emby').length, 1);
});

test('import: a plain link becomes the known app; an unconnected built-in gets connected', async () => {
  const { handleImport } = require('../server/routes/customLinks');
  const { createSession } = require('../server/auth/session');
  const { EventEmitter } = require('events');
  const run = (body) => new Promise((resolve) => {
    const req = Object.assign(new EventEmitter(), { headers: { cookie: `marquee_session=${createSession()}; marquee_csrf=t`, 'x-csrf-token': 't', 'content-type': 'application/json' }, method: 'POST', url: '/' });
    const res = { statusCode: 0, writeHead(c) { this.statusCode = c; }, setHeader() {}, end(b) { resolve({ status: this.statusCode, json: JSON.parse(b) }); } };
    handleImport(req, res);
    setImmediate(() => { req.emit('data', Buffer.from(JSON.stringify(body))); req.emit('end'); });
  });
  // An earlier install: a plain "Music" link, and Llibro's card without a connection.
  await apps.saveApps([...apps.getApps().map(apps.publicApp), { label: 'Music', url: 'https://dj.example.com', placement: 'card', logo: 'mdi:music' }]);
  const plain = apps.getApps().find((a) => a.label === 'Music');
  await configStore.setMany({ 'services.llibro.url': 'http://llibro:1', 'services.llibro.apiKey': 'x' });
  await apps.syncBuiltins();
  await configStore.setMany({ 'services.llibro.url': null, 'services.llibro.apiKey': null });
  assert.ok(apps.getApps().some((a) => a.service === 'llibro'));

  const text = JSON.stringify([
    { kind: 'djllama', label: 'Music', url: 'https://dj.example.com', placement: 'card', connection: { url: 'http://dj:8080', key: 'djk' } },
    { kind: 'llibro', label: 'Audiobooks', url: 'https://books.example.com', placement: 'card', connection: { url: 'http://llibro:5000', key: 'lk' } },
  ]);
  const prev = preview(text, 'apps', apps).apps;
  assert.equal(prev[0].upgrades, plain.id);
  assert.ok(prev[1].connects);
  const r = await run({ text, format: 'apps', pick: [{ index: 0 }, { index: 1 }] });
  assert.deepEqual(r.json.added, ['Music (now djllama)', 'Audiobooks (connected)']);
  const music = apps.getApps().find((a) => a.id === plain.id);
  assert.deepEqual([music.kind, music.connection.key, music.logo, music.label], ['djllama', 'djk', 'mdi:music', 'Music']);
  assert.equal(apps.getApps().filter((a) => a.url === 'https://dj.example.com').length, 1);
  assert.deepEqual([configStore.resolved().services.llibro.url, configStore.resolved().services.llibro.apiKey, configStore.resolved().services.llibro.publicUrl], ['http://llibro:5000', 'lk', 'https://books.example.com']);
  assert.ok(require('../server/routes/configPublic').buildPublicConfig().musicRecs);
});
