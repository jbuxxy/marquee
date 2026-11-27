const http = require('http');
const { parse } = require('url');
const { Router } = require('./router');
const { serveStatic } = require('./static');
const { handleHealth } = require('./routes/health');
const registerRoutes = require('./routes/register');
const { resolveAdminPasswordHash } = require('./auth/bootstrap');
const path = require('path');
const store = require('./lib/store');
const { configStore, CONFIG_DIR } = require('./config');
const { loadSessionsFromStore } = require('./auth/visitorSession');
const { startPush } = require('./lib/push');
const logger = require('./lib/logger');

const PORT = parseInt(process.env.PORT, 10) || 8080;

async function main() {
  // Database first (SQLite file in /config, or Postgres with DATABASE_URL): settings,
  // apps and sign-ins all live there. Awaited so the first request sees them.
  await store.initStore({ sqliteFile: path.join(CONFIG_DIR, 'marquee.db') });
  await configStore.attachStore(store);
  logger.log(`storage: ${store.storeKind()}`);
  await require('./lib/apps').loadApps();
  await loadSessionsFromStore();
  // Resolves (and, on a brand new instance, generates + logs) the admin
  // password before accepting any traffic, so it's visible in `docker logs`
  // immediately rather than only after someone tries to log in.
  await resolveAdminPasswordHash();


  const router = new Router();
  router.get('/healthz', handleHealth);
  registerRoutes(router);

  const server = http.createServer((req, res) => {
    try {
      const { pathname } = parse(req.url);
      const match = router.match(req.method, pathname);

      if (match) {
        Promise.resolve(match.handler(req, res, match.params)).catch((err) => {
          logger.error('request handler error:', err);
          if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
          if (!res.writableEnded) res.end(JSON.stringify({ error: 'internal error' }));
        });
        return;
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        serveStatic(req, res, pathname);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    } catch (err) {
      logger.error('unhandled server error:', err);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      if (!res.writableEnded) res.end(JSON.stringify({ error: 'internal error' }));
    }
  });

  server.listen(PORT, () => {
    logger.log(`listening on :${PORT}`);
    // Kick off the push connections once the server itself is listening —
    // getOrCreatePlexWebhookSecret() also needs to resolve before anyone
    // could load /admin and expect a real webhook URL to be there.
    startPush().catch((err) => logger.error('startPush failed:', err));
  });
}

main().catch((err) => {
  logger.error('fatal startup error:', err);
  process.exit(1);
});
