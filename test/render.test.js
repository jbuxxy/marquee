const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');
const http = require('http');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'marquee-test-render-'));
process.env.MARQUEE_CONFIG_DIR = tmpDir;
fs.writeFileSync(path.join(tmpDir, 'settings.json'), JSON.stringify({
  site: {
    siteName: 'Hub <script>',
    customLinks: [
      { id: 'a', label: 'Music"><img src=x onerror=alert(1)>', description: 'desc', url: 'https://music.example.com', icon: 'music', color: '#80c030', placement: 'card' },
      { id: 'b', label: 'Teal', url: 'https://teal.example.com', icon: 'star', color: '#00ffcc', placement: 'card' },
      { id: 'c', label: 'Bad', url: 'javascript:alert(1)', icon: 'x', color: '#000000', placement: 'bookmark' },
      { id: 'd', label: 'Player', url: 'https://player.example.com', placement: 'none', openWith: { music: '/albums/{plexAlbumId}' } },
    ],
    needAccessMessage: 'owner@example.com',
  },
}));
process.env.SEERR_URL = 'http://seerr.invalid';
process.env.SEERR_KEY = 'k';
process.env.JELLYFIN_URL = 'http://jf.invalid';
process.env.JELLYFIN_KEY = 'k';

const store = require('../server/lib/store');
const { configStore } = require('../server/config');
const apps = require('../server/lib/apps');
const { renderIndex, accentFor } = require('../server/lib/renderIndex');

test.before(async () => {
  await store.initStore({ sqliteFile: path.join(tmpDir, 'marquee.db') });
  await configStore.attachStore(store);
  await apps.loadApps();
});
const { serveStatic } = require('../server/static');

test('custom card colors snap to a built-in accent only when close', () => {
  assert.equal(accentFor('#83c02a').cls, 'accent-green');
  assert.equal(accentFor('#e58325').cls, 'accent-orange');
  assert.deepEqual(accentFor('#00ffcc'), { cls: 'custom', rgb: [0, 255, 204] });
});

test('rendered page escapes every admin-supplied string and drops unsafe links', () => {
  const { html, etag } = renderIndex();
  assert.ok(etag);
  assert.match(html, /<title>Hub &lt;script&gt;<\/title>/);
  assert.doesNotMatch(html, /<img src=x onerror/);
  assert.match(html, /Music&quot;&gt;&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /javascript:alert/);
  assert.match(html, /class="card accent-green card-animate" href="https:\/\/music\.example\.com"/);
  assert.match(html, /class="card custom card-animate" href="https:\/\/teal\.example\.com" target="_blank" rel="noopener" style="--card-rgb:0,255,204"/);
  // Seerr has no public URL here: its card renders without a link
  assert.match(html, /<div class="card movies card-animate" data-disabled>/);
  assert.match(html, /mailto:owner@example\.com/);
  assert.doesNotMatch(html, /href="https:\/\/player\.example\.com/, 'a playback-only app gets no card');
  // Jellyfin's built-in watch card keeps its integration hooks
  assert.match(html, /class="watch-card jellyfin watch-animate"/);
  assert.match(html, /id="wave-jellyfin"/);
  // the embedded settings can't break out of their <script> block
  const json = html.match(/<script type="application\/json" id="mq-config">(.*?)<\/script>/s)[1];
  assert.doesNotMatch(json, /</);
  assert.equal(JSON.parse(json).siteName, 'Hub <script>');
  assert.doesNotMatch(html, /<!--MQ:/);
});

function request(pathname, headers = {}) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => serveStatic(req, res, new URL(req.url, 'http://x').pathname));
    server.listen(0, () => {
      http.get({ port: server.address().port, path: pathname, headers }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }); });
      });
    });
  });
}

test('static files: 304 on matching ETag, byte ranges, long cache for assets, no dotfiles', async () => {
  const first = await request('/assets/fonts/LICENSE.md');
  assert.equal(first.status, 200);
  assert.match(first.headers['cache-control'], /max-age=604800/);
  const again = await request('/assets/fonts/LICENSE.md', { 'If-None-Match': first.headers.etag });
  assert.equal(again.status, 304);
  const part = await request('/assets/fonts/LICENSE.md', { Range: 'bytes=0-9' });
  assert.equal(part.status, 206);
  assert.equal(part.body.length, 10);
  assert.match(part.headers['content-range'], /^bytes 0-9\/\d+$/);
  assert.equal((await request('/assets/fonts/LICENSE.md', { Range: 'bytes=999999-' })).status, 416);
  assert.equal((await request('/.git/config')).status, 404);
  const page = await request('/');
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /script-src 'self'/);
  assert.equal((await request('/', { 'If-None-Match': page.headers.etag })).status, 304);
});
