const { isAuthenticated } = require('../auth/requireAuth');
const { verifyCsrf } = require('../auth/csrf');
const { readJsonBody, sendJson } = require('../lib/http');
const apps = require('../lib/apps');

// Admin API for Apps (every dashboard card). Storage and rules live in server/lib/apps.js.

// Visible apps, in order: what the dashboard renders. (Name kept from when these were
// "custom links".)
function getCustomLinks() {
  return apps.visibleApps().map(apps.publicApp);
}

async function handleGetCustomLinks(req, res) {
  if (!isAuthenticated(req)) return sendJson(res, 401, { error: 'authentication required' });
  const { status } = require('../lib/activity');
  sendJson(res, 200, {
    links: apps.getApps().map((a) => { const p = apps.publicApp(a); return p.activity ? { ...p, activity: { ...p.activity, status: status(a.id) } } : p; }),
    builtins: apps.BUILTINS,
  });
}

async function handleSaveCustomLinks(req, res) {
  if (!isAuthenticated(req)) return sendJson(res, 401, { error: 'authentication required' });
  if (!verifyCsrf(req)) return sendJson(res, 403, { error: 'csrf token missing or invalid' });
  let body;
  try {
    body = await readJsonBody(req, 200_000);
  } catch {
    return sendJson(res, 400, { error: 'invalid request body' });
  }
  if (!Array.isArray(body.links)) return sendJson(res, 400, { error: 'links must be an array' });
  const saved = await apps.saveApps(body.links);
  sendJson(res, 200, { ok: true, links: saved.map(apps.publicApp) });
}

module.exports = { handleGetCustomLinks, handleSaveCustomLinks, getCustomLinks, sanitizeLink: apps.sanitizeApp };
