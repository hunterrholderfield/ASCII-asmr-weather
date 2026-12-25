'use strict';

// Draws the app icon and writes it in every format the packages need.
// The icon is code, so there is no binary source: edit this file and run `npm run icons`.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const OUT = path.join(__dirname, '..', 'build');

const GLYPHS = {
  '|': ['.#.', '.#.', '.#.', '.#.', '.#.'],
  '/': ['..#', '..#', '.#.', '#..', '#..'],
  ':': ['...', '.#.', '...', '.#.', '...'],
  '!': ['.#.', '.#.', '.#.', '...', '.#.'],
  '1': ['.#.', '##.', '.#.', '.#.', '###'],
  '0': ['###', '#.#', '#.#', '#.#', '###'],
  '*': ['...', '#.#', '.#.', '#.#', '...'],
  '+': ['...', '.#.', '###', '.#.', '...'],
  v: ['...', '#.#', '#.#', '.#.', '...'],
};

// One entry per column: the glyphs from top to bottom, and the row of the last one.
const LARGE = { rows: 5, columns: [['0/:1', 3], ['|+0*v', 4], [':1/', 2], ['*!0|', 4]] };
const SMALL = { rows: 3, columns: [['|0', 1], ['1+v', 2], ['/', 0]] };

const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

function layoutCells({ rows, columns }) {
  const cells = [];
  columns.forEach(([text, last], col) => {
    [...text].forEach((char, i) => {
      const age = text.length - 1 - i; // 0 = the leading, brightest glyph
      const row = last - age;
      const color = age === 0 ? [226, 255, 238] : mix([92, 236, 164], [18, 74, 58], Math.min(1, (age - 1) / 2.6));
      cells.push({ glyph: GLYPHS[char], row, col, color, glow: age === 0 });
    });
  });
  return { rows, cols: columns.length, cells };
}

/** Color of the icon at x, y in 0..1, as [r, g, b, a]. */
function sample(x, y, inset, layout) {
  const size = 1 - inset * 2;
  const u = (x - inset) / size;
  const v = (y - inset) / size;
  const r = 0.225;
  const dx = Math.max(r - u, u - (1 - r), 0);
  const dy = Math.max(r - v, v - (1 - r), 0);
  if (u < 0 || v < 0 || u > 1 || v > 1 || Math.hypot(dx, dy) > r) return [0, 0, 0, 0];

  let color = mix([16, 32, 38], [4, 9, 12], v);
  const pad = 0.13;
  const cellW = (1 - pad * 2) / layout.cols;
  const cellH = (1 - pad * 2) / layout.rows;
  const px = Math.min(cellW / 3.9, cellH / 5.9); // one glyph pixel
  for (const { glyph, row, col, color: ink, glow } of layout.cells) {
    const cx = pad + (col + 0.5) * cellW;
    const cy = pad + (row + 0.5) * cellH;
    if (glow) {
      const d = Math.hypot(u - cx, v - cy) / (cellH * 1.1);
      if (d < 1) color = mix(color, [60, 220, 150], 0.3 * (1 - d) ** 2);
    }
    const gx = Math.floor((u - cx) / px + 1.5);
    const gy = Math.floor((v - cy) / px + 2.5);
    if (glyph[gy]?.[gx] === '#') return [...ink, 255];
  }
  return [...color, 255];
}

function render(size, inset) {
  const layout = layoutCells(size <= 48 ? SMALL : LARGE);
  const n = size >= 512 ? 3 : 8; // samples per side of a pixel
  const rgba = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sum = [0, 0, 0, 0];
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const c = sample((x + (i + 0.5) / n) / size, (y + (j + 0.5) / n) / size, inset, layout);
          for (let k = 0; k < 3; k++) sum[k] += (c[k] * c[3]) / 255;
          sum[3] += c[3];
        }
      }
      const alpha = sum[3] / 255;
      const at = (y * size + x) * 4;
      for (let k = 0; k < 3; k++) rgba[at + k] = alpha ? Math.round(sum[k] / alpha) : 0;
      rgba[at + 3] = Math.round(sum[3] / (n * n));
    }
  }
  return encodePng(size, rgba);
}

function encodePng(size, rgba) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rgba.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function encodeIco(images) {
  const head = Buffer.alloc(6 + images.length * 16);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + i * 16;
    head[at] = head[at + 1] = size % 256; // 0 means 256
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(png.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...images.map((image) => image.png)]);
}

function encodeIcns(entries) {
  const block = (type, data) => {
    const head = Buffer.alloc(8);
    head.write(type, 0, 'latin1');
    head.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([head, data]);
  };
  return block('icns', Buffer.concat(entries.map(([type, png]) => block(type, png))));
}

const iconsDir = path.join(OUT, 'icons');
fs.mkdirSync(iconsDir, { recursive: true });

const plain = new Map([16, 24, 32, 48, 64, 128, 256, 512].map((size) => [size, render(size, 0.02)]));
for (const [size, png] of plain) fs.writeFileSync(path.join(iconsDir, `${size}x${size}.png`), png);
fs.writeFileSync(
  path.join(OUT, 'icon.ico'),
  encodeIco([16, 24, 32, 48, 64, 128, 256].map((size) => ({ size, png: plain.get(size) })))
);

// macOS icons keep a margin around the rounded square.
const mac = new Map([32, 64, 128, 256, 512, 1024].map((size) => [size, render(size, 0.098)]));
fs.writeFileSync(
  path.join(OUT, 'icon.icns'),
  encodeIcns([
    ['ic11', mac.get(32)], // 16@2x
    ['ic12', mac.get(64)], // 32@2x
    ['ic07', mac.get(128)],
    ['ic13', mac.get(256)], // 128@2x
    ['ic08', mac.get(256)],
    ['ic14', mac.get(512)], // 256@2x
    ['ic09', mac.get(512)],
    ['ic10', mac.get(1024)], // 512@2x
  ])
);
