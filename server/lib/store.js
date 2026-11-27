const fs = require('fs');
const path = require('path');

// STORAGE — settings, apps (every dashboard card) and sign-in sessions.
//
// SQLite by default: Node's built-in node:sqlite, one file next to the rest of the config,
// no setup and no dependencies. Postgres when DATABASE_URL is set (DATABASE_URL_FILE for a
// Docker secret), through the `pg` driver. One small async API over both, written once:
// SQL uses `?` placeholders, rewritten to $1, $2… for Postgres.
//
// Values are JSON text in both databases, so the schema is identical and portable.

const MIGRATIONS = [
  // 1: initial schema
  [
    `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS apps (id TEXT PRIMARY KEY, position INTEGER NOT NULL, data TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, kind TEXT NOT NULL, data TEXT NOT NULL, expires_at BIGINT NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS sessions_kind_expires ON sessions (kind, expires_at)`,
  ],
];

function databaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  if (process.env.DATABASE_URL_FILE) {
    try { return fs.readFileSync(process.env.DATABASE_URL_FILE, 'utf8').trim(); } catch { /* fall through */ }
  }
  return '';
}

function sqliteDriver(file) {
  const { DatabaseSync } = require('node:sqlite');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  return {
    kind: 'sqlite',
    async all(sql, params = []) { return db.prepare(sql).all(...params); },
    async run(sql, params = []) { db.prepare(sql).run(...params); },
    async tx(fn) {
      db.exec('BEGIN');
      try { await fn(this); db.exec('COMMIT'); } catch (err) { db.exec('ROLLBACK'); throw err; }
    },
    async close() { db.close(); },
  };
}

function pgDriver(url) {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: url, max: 5, idleTimeoutMillis: 30000 });
  pool.on('error', (err) => require('./logger').warn('postgres pool error:', err.message));
  const toPg = (sql) => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`); };
  const make = (client) => ({
    kind: 'postgres',
    async all(sql, params = []) { return (await client.query(toPg(sql), params)).rows; },
    async run(sql, params = []) { await client.query(toPg(sql), params); },
  });
  const api = make(pool);
  api.tx = async (fn) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await fn(make(client));
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  };
  api.close = () => pool.end();
  return api;
}

let driver = null;

async function initStore({ sqliteFile }) {
  if (driver) return driver;
  const url = databaseUrl();
  driver = url ? pgDriver(url) : sqliteDriver(sqliteFile);
  await driver.run(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  const row = (await driver.all(`SELECT value FROM meta WHERE key = ?`, ['schema_version']))[0];
  let version = row ? parseInt(row.value, 10) : 0;
  for (; version < MIGRATIONS.length; version++) {
    await driver.tx(async (t) => {
      for (const sql of MIGRATIONS[version]) await t.run(sql);
      await t.run(`INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, ['schema_version', String(version + 1)]);
    });
  }
  return driver;
}

function db() {
  if (!driver) throw new Error('store not initialized');
  return driver;
}

// ── meta: small named JSON values (e.g. the settings document) ──
async function getMeta(key) {
  const row = (await db().all(`SELECT value FROM meta WHERE key = ?`, [key]))[0];
  return row ? JSON.parse(row.value) : undefined;
}
async function setMeta(key, value) {
  await db().run(`INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, [key, JSON.stringify(value)]);
}

// ── apps: the dashboard's cards, in display order ──
async function listApps() {
  return (await db().all(`SELECT data FROM apps ORDER BY position, id`)).map((r) => JSON.parse(r.data));
}
async function replaceApps(apps) {
  await db().tx(async (t) => {
    await t.run(`DELETE FROM apps`);
    for (let i = 0; i < apps.length; i++) await t.run(`INSERT INTO apps (id, position, data) VALUES (?, ?, ?)`, [apps[i].id, i, JSON.stringify(apps[i])]);
  });
}

// ── sessions: visitor sign-ins, kept across restarts ──
async function putSession(id, kind, data, expiresAt) {
  await db().run(
    `INSERT INTO sessions (id, kind, data, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data, expires_at = excluded.expires_at`,
    [id, kind, JSON.stringify(data), expiresAt],
  );
}
async function deleteSession(id) { await db().run(`DELETE FROM sessions WHERE id = ?`, [id]); }
async function loadSessions(kind) {
  const now = Date.now();
  await db().run(`DELETE FROM sessions WHERE expires_at < ?`, [now]);
  return (await db().all(`SELECT id, data FROM sessions WHERE kind = ? AND expires_at >= ?`, [kind, now]))
    .map((r) => ({ id: r.id, data: JSON.parse(r.data) }));
}

module.exports = { initStore, getMeta, setMeta, listApps, replaceApps, putSession, deleteSession, loadSessions, storeKind: () => driver?.kind };
