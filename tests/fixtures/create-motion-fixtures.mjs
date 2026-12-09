// Sheets made the way artists export them: one motion per row, a sheet with margins and gaps,
// and an Aseprite atlas with tags, durations and a trimmed, rotated frame.
// Kept separate so regenerating these cannot rewrite the older character fixtures.
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(name, bytes) {
  const type = Buffer.from(name), length = Buffer.alloc(4), checksum = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  checksum.writeUInt32BE(crc32(Buffer.concat([type, bytes])));
  return Buffer.concat([length, type, bytes, checksum]);
}
function png(name, width, height, color) {
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  const pixels = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) pixels.set(color(x, y), y * (width * 4 + 1) + 1 + x * 4);
  writeFileSync(new URL(name, import.meta.url), Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]));
}
const CLEAR = [0, 0, 0, 0];

// 3 × 3 cells of 8px: red, green and blue rows getting darker to the right; the last cell is blank.
const rowColor = (row, column) => [[220, 60, 60], [60, 200, 60], [60, 60, 220]][row].map((value) => value - column * 25).concat(255);
png('character-rows.png', 24, 24, (x, y) => {
  const row = Math.floor(y / 8), column = Math.floor(x / 8);
  if (row === 2 && column === 2) return CLEAR;
  return x % 8 >= 1 && x % 8 < 7 && y % 8 >= 1 && y % 8 < 7 ? rowColor(row, column) : CLEAR;
});

// 3 × 2 cells of 8px after a 2px margin with 2px gaps; magenta guide lines and 3 unused pixels on the right.
const spacedColor = (row, column) => (row === 0 ? [240, 120 + column * 40, 40] : [40, 140 + column * 40, 170]).concat(255);
png('character-spaced.png', 33, 20, (x, y) => {
  const column = Math.floor((x - 2) / 10), row = Math.floor((y - 2) / 10);
  const inside = x >= 2 && y >= 2 && column < 3 && row < 2 && (x - 2) % 10 < 8 && (y - 2) % 10 < 8;
  return inside ? spacedColor(row, column) : [255, 0, 255, 255];
});

// Seven 8px frames packed with 1px gaps. Frame 6 keeps only its lower half (trimmed) and is stored
// turned 90° clockwise: yellow on the left half of the sprite, purple on the right.
const solid = [[220, 60, 60], [160, 40, 40], [60, 200, 60], [40, 150, 40], [20, 100, 20], [60, 60, 220]];
const places = [[0, 0], [9, 0], [18, 0], [27, 0], [0, 9], [9, 9]];
png('character-atlas.png', 35, 17, (x, y) => {
  const index = places.findIndex(([left, top]) => x >= left && x < left + 8 && y >= top && y < top + 8);
  if (index >= 0) return [...solid[index], 255];
  if (x >= 18 && x < 22 && y >= 9 && y < 17) return y < 13 ? [230, 200, 40, 255] : [150, 60, 200, 255];
  return CLEAR;
});
const durations = [100, 100, 150, 150, 150, 200, 200];
const frames = Object.fromEntries(durations.map((duration, index) => [`hero ${index}.aseprite`, index < 6
  ? { frame: { x: places[index][0], y: places[index][1], w: 8, h: 8 }, rotated: false, trimmed: false, spriteSourceSize: { x: 0, y: 0, w: 8, h: 8 }, sourceSize: { w: 8, h: 8 }, duration }
  : { frame: { x: 18, y: 9, w: 8, h: 4 }, rotated: true, trimmed: true, spriteSourceSize: { x: 0, y: 4, w: 8, h: 4 }, sourceSize: { w: 8, h: 8 }, duration }]));
writeFileSync(new URL('character-atlas.json', import.meta.url), JSON.stringify({
  frames,
  meta: { app: 'https://www.aseprite.org/', version: '1.3.7', image: 'character-atlas.png', format: 'RGBA8888', size: { w: 35, h: 17 }, scale: '1',
    frameTags: [{ name: 'idle', from: 0, to: 1, direction: 'forward' }, { name: 'walk', from: 2, to: 4, direction: 'pingpong' }, { name: 'done', from: 5, to: 6, direction: 'forward' }] },
}, null, 1) + '\n');
