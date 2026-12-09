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
  const type = Buffer.from(name); const length = Buffer.alloc(4); length.writeUInt32BE(bytes.length);
  const checksum = Buffer.alloc(4); checksum.writeUInt32BE(crc32(Buffer.concat([type, bytes])));
  return Buffer.concat([length, type, bytes, checksum]);
}
function png(name, width, height, color) {
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  const pixels = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    pixels.set(color(x, y), y * (width * 4 + 1) + 1 + x * 4);
  }
  writeFileSync(new URL(name, import.meta.url), Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]));
}
png('character-still.png', 24, 24, (x, y) => x >= 4 && x < 20 && y >= 4 && y < 20 ? [220, 80, 60, 255] : [0, 0, 0, 0]);
png('character-grid.png', 24, 8, (x) => x < 8 ? [220, 80, 60, 255] : x >= 16 ? [60, 100, 220, 255] : [0, 0, 0, 0]);
png('character-empty.png', 8, 8, () => [0, 0, 0, 0]);
png('character-oversized.png', 4097, 1, () => [0, 0, 0, 255]);
const gif = [
  ...Buffer.from('GIF89a'), 1, 0, 1, 0, 0x80, 0, 0, 220, 80, 60, 60, 100, 220,
  0x21, 0xff, 11, ...Buffer.from('NETSCAPE2.0'), 3, 1, 0, 0, 0,
  0x21, 0xf9, 4, 0, 10, 0, 0, 0,
  0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 0x01, 0,
  0x21, 0xf9, 4, 0, 20, 0, 0, 0,
  0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x4c, 0x01, 0,
  0x3b,
];
writeFileSync(new URL('character-animated.gif', import.meta.url), new Uint8Array(gif));
