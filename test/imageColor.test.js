const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const { svgColor, pngColor } = require('../server/lib/imageColor');

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (const b of buf) { c = (crc ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
// 8x8 RGBA: mostly a green mark on a transparent/black background, with filter types mixed.
function png() {
  const w = 8, h = 8, rows = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 4);
    row[0] = 0;
    for (let x = 0; x < w; x++) {
      const px = x < 5 ? [55, 202, 114, 255] : x === 5 ? [0, 0, 0, 255] : [255, 255, 255, 0];
      px.forEach((v, i) => { row[1 + x * 4 + i] = v; });
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

test('logo color: SVG fills and PNG pixels, ignoring grays and transparency', () => {
  assert.equal(svgColor('<svg><path fill="#00a4dc"/><path fill="#fff"/><path style="fill:#000"/><path fill="#00a4dc"/></svg>'), '#00a4dc');
  assert.equal(svgColor('<svg><path fill="#222"/></svg>'), null, 'only grays: no color');
  assert.equal(pngColor(png()), '#37ca72');
  assert.equal(pngColor(Buffer.from('not a png')), null);
});
