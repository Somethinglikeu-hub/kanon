/* PNG ikon üretici — bağımlılık yok, node ile çalışır.
   Kullanım: node tools/make-icons.js   (icon-192.png ve icon-512.png yazar) */
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

const INK = [0x0D, 0x0A, 0x13], SURFACE = [0x19, 0x13, 0x27],
      LINE = [0x2C, 0x23, 0x40], GOLD = [0xD9, 0xA4, 0x41], MUTED = [0x87, 0x7D, 0x9B];

function draw(size) {
  const px = new Uint8Array(size * size * 4);
  const S = size / 512;                       // 512'lik tasarımdan ölçek
  const set = (x, y, c, a = 1) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (y * size + x) * 4;
    for (let k = 0; k < 3; k++) px[i + k] = Math.round(px[i + k] * (1 - a) + c[k] * a);
    px[i + 3] = 255;
  };
  const cover = (d) => Math.max(0, Math.min(1, 0.5 - d));   // kaba kenar yumuşatma

  const roundRect = (x0, y0, w, h, r, c) => {
    for (let y = Math.floor(y0); y < y0 + h; y++) {
      for (let x = Math.floor(x0); x < x0 + w; x++) {
        const dx = Math.max(x0 + r - x, x - (x0 + w - r), 0);
        const dy = Math.max(y0 + r - y, y - (y0 + h - r), 0);
        const d = Math.hypot(dx, dy) - r;
        const a = dx || dy ? cover(d) : 1;
        if (a > 0) set(x, y, c, a);
      }
    }
  };
  const ring = (cx, cy, rad, w, c) => {
    for (let y = Math.floor(cy - rad - w); y <= cy + rad + w; y++) {
      for (let x = Math.floor(cx - rad - w); x <= cx + rad + w; x++) {
        const a = cover(Math.abs(Math.hypot(x - cx, y - cy) - rad) - w / 2);
        if (a > 0) set(x, y, c, a);
      }
    }
  };
  const disc = (cx, cy, rad, c) => {
    for (let y = Math.floor(cy - rad - 1); y <= cy + rad + 1; y++) {
      for (let x = Math.floor(cx - rad - 1); x <= cx + rad + 1; x++) {
        const a = cover(Math.hypot(x - cx, y - cy) - rad);
        if (a > 0) set(x, y, c, a);
      }
    }
  };

  roundRect(0, 0, size, size, 96 * S, INK);
  roundRect(96 * S, 86 * S, 320 * S, 340 * S, 14 * S, SURFACE);
  roundRect(253 * S, 86 * S, 6 * S, 340 * S, 0, LINE);
  for (const [y, len] of [[158, 92], [196, 92], [234, 68]]) {
    roundRect(132 * S, (y - 4) * S, len * S, 9 * S, 4 * S, MUTED);
    roundRect(288 * S, (y - 4) * S, len * S, 9 * S, 4 * S, MUTED);
  }
  ring(256 * S, 322 * S, 54 * S, 12 * S, GOLD);
  disc(256 * S, 322 * S, 16 * S, GOLD);
  return px;
}

function png(size, px) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    Buffer.from(px.buffer, y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

let TABLE = null;
function crc32(buf) {
  if (!TABLE) {
    TABLE = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      TABLE[n] = c;
    }
  }
  let c = -1;
  for (const b of buf) c = TABLE[(c ^ b) & 0xFF] ^ (c >>> 8);
  return c ^ -1;
}

const out = path.join(__dirname, '..');
for (const size of [192, 512]) {
  fs.writeFileSync(path.join(out, `icon-${size}.png`), png(size, draw(size)));
  console.log(`icon-${size}.png yazıldı`);
}
