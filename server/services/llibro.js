const { testUpstream } = require('../lib/httpProxy');

// Llibro (audiobook requests, https://github.com/jbuxxy/llibro) — read server-to-server
// only, by the audiobook recommendations (recommendationsAudiobooks.js); never proxied
// to the browser the way plex.js/jellyfin.js are, so this module has no `routes` of its
// own. It registers in services/registry.js so the admin "Test connection" button works:
// ?check=1 asks Llibro only whether the API key is right.
function test(cfg) {
  return testUpstream(`${cfg.url}/api/recommendations?check=1`, { headers: { 'X-Api-Key': cfg.apiKey } });
}

module.exports = { test };
