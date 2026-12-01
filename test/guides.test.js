const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');
const http = require('http');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marquee-test-guides-'));
process.env.MARQUEE_CONFIG_DIR = dir;
process.env.APPS_NO_DISCOVERY = '1';
delete process.env.DATABASE_URL;
// A guide saved by an earlier version: PDF only, label + sublabel.
const OLD_ID = '0b9c8f5e-1111-4222-8333-944455556666';
fs.mkdirSync(path.join(dir, 'guides'));
fs.writeFileSync(path.join(dir, 'guides', `${OLD_ID}.pdf`), '%PDF-1.4 old');
fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ site: { guides: [{ id: OLD_ID, label: 'Old guide', sublabel: 'v1', fileName: `${OLD_ID}.pdf` }] } }));

const store = require('../server/lib/store');
const { configStore } = require('../server/config');
const apps = require('../server/lib/apps');
const { Router } = require('../server/router');
const register = require('../server/routes/register');
const { createSession } = require('../server/auth/session');
const { renderIndex } = require('../server/lib/renderIndex');

let server, cookie;
test.before(async () => {
  await store.initStore({ sqliteFile: path.join(dir, 'marquee.db') });
  await configStore.attachStore(store);
  await apps.loadApps();
  const router = new Router();
  register(router);
  server = http.createServer((req, res) => {
    const m = router.match(req.method, new URL(req.url, 'http://x').pathname);
    if (m) return Promise.resolve(m.handler(req, res, m.params));
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  cookie = `marquee_session=${createSession()}; marquee_csrf=tok`;
});
test.after(() => server.close());

function call(method, urlPath, body) {
  return new Promise((resolve) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({ port: server.address().port, path: urlPath, method, headers: {
      Cookie: cookie, 'X-CSRF-Token': 'tok', ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
    } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString();
        let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.end(data);
  });
}
const pdf = (s) => `data:application/pdf;base64,${Buffer.from(`%PDF-1.4 ${s}`).toString('base64')}`;

test('old PDF guides come through with defaults', async () => {
  const r = await call('GET', '/admin/api/guides');
  assert.deepEqual(r.json.guides[0], { id: OLD_ID, label: 'Old guide', sublabel: 'v1', icon: 'ti:file-text', color: '', type: 'pdf', fileName: `${OLD_ID}.pdf` });
});

test('guides: upload, links, icons, colors, reorder and rename without re-uploading', async () => {
  assert.equal((await call('POST', '/admin/api/guides/upload', { data: 'data:text/html;base64,PGI+' })).status, 400);
  assert.equal((await call('POST', '/admin/api/guides/upload', { data: `data:application/pdf;base64,${Buffer.from('<html>').toString('base64')}` })).status, 400, 'must really be a PDF');
  const up = await call('POST', '/admin/api/guides/upload', { data: pdf('stream') });
  assert.equal(up.status, 200);
  assert.match(up.json.fileName, /^[a-f0-9-]{36}\.pdf$/);

  const save = (guides) => call('POST', '/admin/api/guides', { guides });
  assert.equal((await save([{ label: 'Bad link', type: 'link', url: 'javascript:alert(1)' }])).status, 400);
  assert.equal((await save([{ label: 'No file', type: 'pdf' }])).status, 400);
  assert.equal((await save([{ label: 'Forged', type: 'pdf', fileName: '../settings.json' }])).status, 400);

  const r = await save([
    { label: 'Stream Guide', sublabel: 'Roku · Fire TV', icon: 'ti:device-tv', color: 'gold', type: 'pdf', fileName: up.json.fileName },
    { label: 'App Guide', sublabel: 'Apps & PWA', icon: 'si:android', color: '#123abc', type: 'link', url: 'https://example.com/apps' },
    { id: OLD_ID, label: 'Renamed', sublabel: '', icon: 'nonsense', color: 'red', type: 'pdf' },
  ]);
  assert.equal(r.status, 200);
  const [a, b, c] = r.json.guides;
  assert.deepEqual([a.label, a.icon, a.color, a.type], ['Stream Guide', 'ti:device-tv', 'gold', 'pdf']);
  assert.deepEqual([b.type, b.url, b.color, b.icon], ['link', 'https://example.com/apps', '#123abc', 'si:android']);
  assert.deepEqual([c.id, c.label, c.fileName, c.icon, c.color], [OLD_ID, 'Renamed', `${OLD_ID}.pdf`, 'ti:file-text', ''], 'renamed, file kept');

  // Reorder.
  const again = await save([c, a, b]);
  assert.deepEqual(again.json.guides.map((g) => g.label), ['Renamed', 'Stream Guide', 'App Guide']);

  // Page: icons, colors, links; PDFs served with headers, links redirect.
  const { html } = renderIndex();
  assert.match(html, /href="\/guides\/[^"]+"[^>]*style="--pill-color: var\(--gold\)"[\s\S]*?ti-device-tv/);
  assert.match(html, /href="https:\/\/example\.com\/apps"[^>]*style="--pill-color: #123abc"[\s\S]*?\/api\/app-icon\/si\/android\.svg/);
  assert.ok(html.indexOf('Renamed') < html.indexOf('Stream Guide'));
  const file = await call('GET', `/guides/${a.id}`);
  assert.equal(file.status, 200);
  assert.equal(file.headers['content-type'], 'application/pdf');
  assert.equal(file.headers['x-content-type-options'], 'nosniff');
  assert.match(file.headers['content-disposition'], /^inline; filename="Stream Guide\.pdf"$/);
  assert.match(file.text, /stream/);
  const link = await call('GET', `/guides/${b.id}`);
  assert.equal(link.status, 302);
  assert.equal(link.headers.location, 'https://example.com/apps');

  // Delete removes the file.
  assert.equal((await call('DELETE', `/admin/api/guides/${a.id}`)).status, 200);
  assert.ok(!fs.existsSync(path.join(dir, 'guides', a.fileName)));
  const pub = require('../server/routes/configPublic').buildPublicConfig();
  assert.equal(pub.guides.length, 2);
  assert.doesNotMatch(JSON.stringify(pub.guides), /fileName|\.pdf/);
});

test('guides need an admin session and CSRF', async () => {
  const saved = cookie;
  cookie = 'marquee_csrf=tok';
  assert.equal((await call('POST', '/admin/api/guides', { guides: [] })).status, 401);
  cookie = saved.replace('marquee_csrf=tok', 'marquee_csrf=other');
  assert.equal((await call('POST', '/admin/api/guides', { guides: [] })).status, 403);
  cookie = saved;
});
