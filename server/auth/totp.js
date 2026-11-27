const crypto = require('crypto');

// RFC 6238 TOTP (HMAC-SHA1, 30s steps, 6 digits) with Node's crypto only.
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = '', out = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i < bits.length; i += 5) out += ALPHABET[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return out;
}

function base32Decode(input) {
  const clean = String(input).toUpperCase().replace(/=+$/, '').replace(/[^A-Z2-7]/g, '');
  let bits = '';
  for (const c of clean) bits += ALPHABET.indexOf(c).toString(2).padStart(5, '0');
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

function generateSecret() {
  return base32Encode(crypto.randomBytes(20)); // 160 bits, the RFC 4226 recommendation
}

function totpAt(key, counter) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  const bin = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(bin % 1000000).padStart(6, '0');
}

// The 30s step a code matches (±1 step for clock drift), or -1. Callers use the step to
// refuse a code that was already used.
function matchTotpStep(secretBase32, code, now = Date.now()) {
  if (!/^\d{6}$/.test(code || '') || !secretBase32) return -1;
  const key = base32Decode(secretBase32);
  const step = Math.floor(now / 1000 / 30);
  for (const drift of [0, -1, 1]) {
    const candidate = totpAt(key, step + drift);
    if (crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(code))) return step + drift;
  }
  return -1;
}

function otpauthUri(secret, { issuer, account }) {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

module.exports = { base32Encode, base32Decode, generateSecret, totpAt, matchTotpStep, otpauthUri };
