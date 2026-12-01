const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');

process.env.MARQUEE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'marquee-test-owner-settings-'));
delete process.env.DATABASE_URL;

const visitor = require('../server/auth/visitorSession');
const { isAuthenticated } = require('../server/auth/requireAuth');
const { handleVisitorSession, handleVisitorLogout } = require('../server/routes/visitorAuth');

function call(handler, cookie, { csrf } = {}) {
  const headers = {};
  const req = { method: 'POST', url: '/', headers: { cookie, ...(csrf ? { 'x-csrf-token': csrf } : {}) }, socket: {} };
  return new Promise((resolve) => {
    const res = {
      statusCode: 0,
      appendHeader(k, v) { (headers[k.toLowerCase()] ||= []).push(v); },
      setHeader(k, v) { headers[k.toLowerCase()] = v; },
      writeHead(c, h) { this.statusCode = c; Object.assign(headers, Object.fromEntries(Object.entries(h || {}).map(([k, v]) => [k.toLowerCase(), v]))); },
      end(body) { resolve({ status: this.statusCode, headers, body: body ? JSON.parse(body) : null }); },
    };
    handler(req, res);
  });
}
const cookieValue = (setCookies, name) => (setCookies || []).map((c) => c.split(';')[0]).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);

test("the owner's dashboard sign-in is also the settings sign-in", async () => {
  const owner = visitor.createVisitorSession({ provider: 'plex', username: 'boss', owner: true });
  const r = await call(handleVisitorSession, `marquee_visitor=${owner}`);
  assert.equal(r.body.owner, true);
  const admin = cookieValue(r.headers['set-cookie'], 'marquee_session');
  assert.ok(admin, 'an admin session is issued');
  assert.ok(cookieValue(r.headers['set-cookie'], 'marquee_csrf'));
  assert.ok(isAuthenticated({ headers: { cookie: `marquee_session=${admin}` } }));

  // Already signed in to settings: nothing new is issued.
  const again = await call(handleVisitorSession, `marquee_visitor=${owner}; marquee_session=${admin}`);
  assert.equal(cookieValue(again.headers['set-cookie'], 'marquee_session'), undefined);

  // Signing out of the dashboard signs out of settings too.
  const out = await call(handleVisitorLogout, `marquee_visitor=${owner}; marquee_visitor_csrf=c; marquee_session=${admin}`, { csrf: 'c' });
  assert.equal(out.status, 200);
  assert.equal(cookieValue(out.headers['set-cookie'], 'marquee_session'), '');
  assert.equal(isAuthenticated({ headers: { cookie: `marquee_session=${admin}` } }), false);
});

test('a regular visitor gets no settings access', async () => {
  const member = visitor.createVisitorSession({ provider: 'plex', username: 'friend', owner: false });
  const r = await call(handleVisitorSession, `marquee_visitor=${member}`);
  assert.equal(r.body.owner, false);
  assert.equal(cookieValue(r.headers['set-cookie'], 'marquee_session'), undefined);
});
