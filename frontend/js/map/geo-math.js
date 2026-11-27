// ════════════════════════════════════════════════════════════════════
// GEO MATH — shared pure geo/title helpers used by js/map/network.js and js/map/geo.js
// (same bare-global pattern as js/util/geo-utils.js's isPrivateIP — loaded before both files,
// called directly from within their own IIFEs without any namespacing).
// ════════════════════════════════════════════════════════════════════

function haversineMi(lat1, lon1, lat2, lon2) {
  const R = 3958.8, toR = Math.PI / 180;
  const dLat = (lat2 - lat1) * toR, dLon = (lon2 - lon1) * toR;
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*toR)*Math.cos(lat2*toR)*Math.sin(dLon/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
function compassBearing(lat1, lon1, lat2, lon2) {
  const toR = Math.PI / 180, dLon = (lon2 - lon1) * toR;
  const φ1 = lat1 * toR, φ2 = lat2 * toR;
  return Math.atan2(Math.sin(dLon)*Math.cos(φ2), Math.cos(φ1)*Math.sin(φ2) - Math.sin(φ1)*Math.cos(φ2)*Math.cos(dLon));
}
function niceRound(mi) {
  if (mi < 5)   return Math.round(mi);
  if (mi < 50)  return Math.round(mi / 5) * 5;
  if (mi < 200) return Math.round(mi / 10) * 10;
  if (mi < 500) return Math.round(mi / 25) * 25;
  return Math.round(mi / 50) * 50;
}

// "Show — S01E18 — Episode Title" → { show: "Show", sub: "S01E18 — Episode Title" },
// so TV entries can render the episode code/title as a smaller subheader instead of
// cramming everything into one line. Returns null for anything that doesn't match
// (movies, music, audiobooks, or a title that doesn't follow this shape).
function splitTvTitle(title) {
  const m = /^(.+?)\s+—\s+(S\d{1,3}E\d{1,4})\s+—\s+(.+)$/i.exec(title || "");
  return m ? { show: m[1], sub: `${m[2]} — ${m[3]}` } : null;
}
