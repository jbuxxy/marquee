// ════════════════════════════════════════════════════════════════════
// GEO UTILS — shared IP-geolocation helpers used by map.js and heatmap.js
// ════════════════════════════════════════════════════════════════════

function isPrivateIP(ip) {
  if (!ip) return true;
  // Strip IPv4-mapped IPv6 (::ffff:1.2.3.4)
  const v4 = ip.replace(/^::ffff:/i, "");
  return /^(10\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(v4) || ip === "::1" || ip === "localhost";
}

// Batches requests in groups of 10 (the /api/geo endpoint's per-request cap) and merges the
// results, so every IP passed in gets resolved — not just the first 10.
async function geoLookup(ips) {
  const result = {};
  for (let i = 0; i < ips.length; i += 10) {
    const batch = ips.slice(i, i + 10);
    try {
      const res = await fetch(`${GEO_URL}?ip=${batch.join(",")}`, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) continue;
      const data = await res.json();
      if (Array.isArray(data)) data.forEach((loc, idx) => { if (batch[idx]) result[batch[idx]] = loc; });
    } catch {}
  }
  return result;
}
