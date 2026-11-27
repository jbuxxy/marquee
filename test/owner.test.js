const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');
const http = require('http');

process.env.MARQUEE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'marquee-test-owner-'));
const SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // RFC 6238 test key "12345678901234567890"
process.env.OWNER_TOTP_SECRET = SECRET;

const { matchTotpStep, base32Encode, base32Decode, totpAt } = require('../server/auth/totp');
const { Router } = require('../server/router');
const register = require('../server/routes/register');

test('TOTP matches the RFC 6238 reference values', () => {
  assert.equal(base32Encode(Buffer.from('12345678901234567890')), SECRET);
  assert.equal(base32Decode(SECRET).toString(), '12345678901234567890');
  assert.equal(totpAt(base32Decode(SECRET), 1), '287082');           // T = 59s
  assert.equal(totpAt(base32Decode(SECRET), 37037036), '081804');    // T = 1111111109s
  assert.equal(matchTotpStep(SECRET, '287082', 59_000), 1);
  assert.equal(matchTotpStep(SECRET, '287082', 89_000), 1, 'one step of drift is accepted');
  assert.equal(matchTotpStep(SECRET, '287082', 59_000 + 120_000), -1);
  assert.equal(matchTotpStep(SECRET, 'abc123'), -1);
});

function serve() {
  const router = new Router();
  register(router);
  const server = http.createServer((req, res) => {
    const m = router.match(req.method, new URL(req.url, 'http://x').pathname);
    if (m) return m.handler(req, res, m.params);
    res.writeHead(404); res.end();
  });
  return new Promise((r) => server.listen(0, () => r(server)));
}
function post(server, body, type = 'application/json') {
  return new Promise((resolve) => {
    const data = typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request({ port: server.address().port, path: '/api/visitor-auth/owner', method: 'POST', headers: { 'Content-Type': type, 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      let text = ''; res.on('data', (c) => (text += c)); res.on('end', () => resolve({ status: res.statusCode, cookies: res.headers['set-cookie'] || [], text }));
    });
    req.end(data);
  });
}

test('owner code sign-in: valid once, owner + admin cookies, JSON only', async () => {
  const server = await serve();
  try {
    const code = totpAt(base32Decode(SECRET), Math.floor(Date.now() / 30000));
    assert.equal((await post(server, `code=${code}`, 'application/x-www-form-urlencoded')).status, 415);
    assert.equal((await post(server, { code: '000000' === code ? '111111' : '000000' })).status, 401);
    const ok = await post(server, { code });
    assert.equal(ok.status, 200);
    const names = ok.cookies.map((c) => c.split('=')[0]);
    for (const n of ['marquee_visitor', 'marquee_visitor_csrf', 'marquee_session', 'marquee_csrf']) assert.ok(names.includes(n), `missing ${n}`);
    assert.equal((await post(server, { code })).status, 401, 'a code works only once');
  } finally {
    server.close();
  }
});
