// A real two-frame APNG: an opaque red pixel for 100ms, then blue for 200ms.
// Kept separate so regenerating this fixture cannot rewrite existing character assets.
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
function control(sequence, numerator) {
  const bytes = Buffer.alloc(26);
  bytes.writeUInt32BE(sequence); bytes.writeUInt32BE(1, 4); bytes.writeUInt32BE(1, 8);
  bytes.writeUInt16BE(numerator, 20); bytes.writeUInt16BE(10, 22);
  return chunk('fcTL', bytes);
}
const header = Buffer.alloc(13); header.writeUInt32BE(1); header.writeUInt32BE(1, 4); header[8] = 8; header[9] = 6;
const animation = Buffer.alloc(8); animation.writeUInt32BE(2);
const sequence = Buffer.alloc(4); sequence.writeUInt32BE(2);
const output = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('acTL', animation),
  control(0, 1), chunk('IDAT', deflateSync(Buffer.from([0, 220, 80, 60, 255]))),
  control(1, 2), chunk('fdAT', Buffer.concat([sequence, deflateSync(Buffer.from([0, 60, 100, 220, 255]))])),
  chunk('IEND', Buffer.alloc(0)),
]);
writeFileSync(new URL('character-animated.png', import.meta.url), output);
