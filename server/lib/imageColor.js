const zlib = require('zlib');

// THE COLOR OF A LOGO — so an app left on "auto" color gets its own: its card, its
// waveform strand, its stream badge and its map dots all wear the color pulled from its
// icon. No image libraries: SVG colors are read from the markup, PNG pixels are decoded
// here (8-bit, non-interlaced: what app icons are), anything else gives null.
//
// The pick is the most common *colorful* tone (grays, near-black and near-white are
// background or outline, not identity), lifted if it's too dark to read on a dark page.

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

function hslToRgb(h, s, l) {
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)].map((v) => Math.round(v * 255));
}

const hex = ([r, g, b]) => '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');

// Weighted color samples ([r, g, b, weight]) → '#rrggbb' or null.
function pick(samples) {
  const buckets = new Map();
  for (const [r, g, b, w] of samples) {
    const [h, s, l] = rgbToHsl(r, g, b);
    if (s < 0.25 || l < 0.12 || l > 0.92) continue; // gray / black / white
    const key = `${Math.round(h / 15)}|${Math.round(l * 4)}`;
    const e = buckets.get(key) || { w: 0, r: 0, g: 0, b: 0 };
    const weight = w * (0.5 + s); // more saturated tones count for more
    e.w += weight; e.r += r * weight; e.g += g * weight; e.b += b * weight;
    buckets.set(key, e);
  }
  let best = null;
  for (const e of buckets.values()) if (!best || e.w > best.w) best = e;
  if (!best) return null;
  const rgb = [best.r / best.w, best.g / best.w, best.b / best.w].map(Math.round);
  // Readable on the dark themes: lift very dark picks.
  const [h, s, l] = rgbToHsl(...rgb);
  return hex(l < 0.42 ? hslToRgb(h, s, 0.42 + (0.42 - l) * 0.3) : rgb);
}

// ── SVG: fill/stroke/stop-color values, weighted by how often they appear ──
const NAMED = { red: [255, 0, 0], orange: [255, 165, 0], gold: [255, 215, 0], yellow: [255, 255, 0], green: [0, 128, 0], lime: [0, 255, 0], teal: [0, 128, 128], blue: [0, 0, 255], purple: [128, 0, 128], magenta: [255, 0, 255], crimson: [220, 20, 60], tomato: [255, 99, 71] };
function parseCssColor(v) {
  v = v.trim().toLowerCase();
  let m;
  if ((m = /^#([0-9a-f]{6})$/.exec(v))) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  if ((m = /^#([0-9a-f]{3})$/.exec(v))) return [...m[1]].map((c) => parseInt(c + c, 16));
  if ((m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(v))) return [+m[1], +m[2], +m[3]].map((n) => Math.min(255, n));
  return NAMED[v] || null;
}
function svgColor(text) {
  const samples = [];
  const re = /(?:fill|stroke|stop-color)\s*[:=]\s*["']?\s*(#[0-9a-f]{3,6}\b|rgba?\([^)]*\)|[a-z]+)/gi;
  for (const m of String(text).slice(0, 300000).matchAll(re)) {
    const c = parseCssColor(m[1]);
    if (c) samples.push([...c, 1]);
  }
  return pick(samples);
}

// ── PNG: decode IDAT, unfilter, sample opaque pixels ─────────────────────
function pngColor(buf) {
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  let pos = 8, width = 0, height = 0, depth = 0, ctype = 0, interlace = 0, palette = null, trns = null;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString('latin1', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; interlace = data[12]; }
    else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  if (!channels || interlace || !(depth === 8 || depth === 16) || (ctype === 3 && depth !== 8)) return null;
  if (!width || !height || width * height > 4096 * 4096) return null;
  let raw;
  try { raw = zlib.inflateSync(Buffer.concat(idat)); } catch { return null; }
  const bpp = channels * (depth / 8), stride = width * bpp;
  if (raw.length < (stride + 1) * height) return null;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, row = y * stride, prev = row - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[row + x - bpp] : 0, b = y ? out[prev + x] : 0, c = x >= bpp && y ? out[prev + x - bpp] : 0;
      let v = raw[src + x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[row + x] = v & 255;
    }
  }
  const samples = [];
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 6000))); // ~6000 samples
  const byte = depth / 8; // 16-bit: the high byte is enough
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = y * stride + x * bpp;
      let r, g, b, alpha = 255;
      if (ctype === 3) {
        const k = out[i]; if (!palette || k * 3 + 2 >= palette.length) continue;
        r = palette[k * 3]; g = palette[k * 3 + 1]; b = palette[k * 3 + 2];
        if (trns && k < trns.length) alpha = trns[k];
      } else if (ctype === 2 || ctype === 6) {
        r = out[i]; g = out[i + byte]; b = out[i + 2 * byte];
        if (ctype === 6) alpha = out[i + 3 * byte];
      } else continue; // grayscale has no color to find
      if (alpha < 128) continue;
      samples.push([r, g, b, 1]);
    }
  }
  return pick(samples);
}

// '#rrggbb' or null, for an image as fetched ({ type, buf }).
function imageColor(img) {
  if (!img?.buf) return null;
  try {
    if (/svg/.test(img.type)) return svgColor(img.buf.toString('utf8'));
    if (img.type === 'image/png' || img.buf.readUInt32BE(0) === 0x89504e47) return pngColor(img.buf);
  } catch { /* unreadable: no color */ }
  return null;
}

module.exports = { imageColor, svgColor, pngColor };
