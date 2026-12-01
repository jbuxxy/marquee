const logger = require('./logger');

// Stale-while-revalidate cache with in-flight de-duplication, shared by the
// recommendation pipelines. An upstream failure that comes back as an ordinary empty
// result must not be cached for the full TTL (an hour of empty recommendations).
//
//   const recs = swrCache({ ttl, compute, isValid, failTtl });
//   const value = await recs.get(key);
//
// - Fresh (age < ttl): returned immediately.
// - Stale or missing: one compute() runs per key no matter how many callers wait.
// - compute() throwing, or returning something isValid() rejects, keeps the previous
//   good value (if any) and retries after failTtl instead of a full ttl.
function swrCache({ ttl, compute, isValid = () => true, failTtl = 5 * 60 * 1000, maxEntries = 500, label = 'cache' }) {
  const entries = new Map(); // key -> { value, expiresAt }
  const inFlight = new Map(); // key -> Promise

  async function refresh(key) {
    const prev = entries.get(key);
    let value, ok = false;
    try { value = await compute(key); ok = isValid(value); } catch (err) { logger.warn(`${label} refresh failed (${key}):`, err.message); }
    const keep = ok ? value : (prev ? prev.value : value);
    if (entries.size >= maxEntries && !entries.has(key)) entries.delete(entries.keys().next().value);
    entries.set(key, { value: keep, expiresAt: Date.now() + (ok ? ttl : failTtl) });
    return keep;
  }

  return {
    async get(key = '_') {
      const hit = entries.get(key);
      if (hit && hit.expiresAt > Date.now()) return hit.value;
      let p = inFlight.get(key);
      if (!p) {
        p = refresh(key).finally(() => inFlight.delete(key));
        inFlight.set(key, p);
      }
      return p;
    },
    peek(key = '_') { return entries.get(key)?.value; },
    clear() { entries.clear(); },
  };
}

module.exports = { swrCache };
