import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { decodeGifFrames, gifDelay, readGif } from '../src/lib/gifDecoder';
import { encodeGif, type Rgb } from './fixtures/gif-encoder';

const RED: Rgb = [220, 80, 60], BLUE: Rgb = [60, 100, 220], GREEN: Rgb = [80, 200, 90], WHITE: Rgb = [255, 255, 255];
function frames(bytes: Uint8Array): Uint8ClampedArray[] {
  const result: Uint8ClampedArray[] = [];
  decodeGifFrames(bytes, readGif(bytes), (rgba) => result.push(rgba.slice()));
  return result;
}
const pixel = (rgba: Uint8ClampedArray, width: number, x: number, y: number) => Array.from(rgba.subarray((y * width + x) * 4, (y * width + x) * 4 + 4));

test('the existing two-frame fixture keeps both frames and their own delays', () => {
  const bytes = new Uint8Array(readFileSync('tests/fixtures/character-animated.gif'));
  const info = readGif(bytes);
  expect(info).toMatchObject({ width: 1, height: 1 });
  expect(info.frames.map((frame) => frame.delay)).toEqual([100, 200]);
  expect(frames(bytes).map((rgba) => Array.from(rgba))).toEqual([[...RED, 255], [...BLUE, 255]]);
});

test.each([false, true])('long LZW streams grow to 12-bit codes and survive a full table (deferred clear: %s)', (deferClear) => {
  const width = 150, height = 100;
  const palette: Rgb[] = Array.from({ length: 64 }, (_, index) => [index * 4, 255 - index * 3, index * 2]);
  let seed = 7;
  // Runs and noise exercise both repeated strings (KwKwK) and more than 4096 table entries.
  const indices = Array.from({ length: width * height }, (_, index) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return index % 211 < 40 ? 3 : seed % 64;
  });
  const [decoded] = frames(encodeGif(width, height, palette, [{ width, height, indices, deferClear }]));
  expect(Array.from(decoded)).toEqual(indices.flatMap((color) => [...palette[color], 255]));
});

test('transparency, partial rectangles and disposal 1, 2 and 3 composite like a browser', () => {
  const palette: Rgb[] = [WHITE, RED, BLUE, GREEN];
  const bytes = encodeGif(4, 2, palette, [
    { width: 4, height: 2, indices: [1, 1, 1, 1, 1, 1, 1, 1], disposal: 1, delay: 5 },
    // Covers the left half; index 0 is transparent so the red behind it stays visible.
    { left: 0, top: 0, width: 2, height: 2, indices: [2, 0, 2, 0], transparent: 0, disposal: 2, delay: 0 },
    // The previous rectangle was cleared to transparent before this one is drawn.
    { left: 2, top: 0, width: 2, height: 1, indices: [3, 3], disposal: 3, delay: 1 },
    // Restoring the previous canvas removes the green row again.
    { left: 3, top: 1, width: 1, height: 1, indices: [2], delay: 12 },
  ]);
  const info = readGif(bytes);
  expect(info.frames.map((frame) => frame.delay)).toEqual([50, 100, 100, 120]);
  const [first, second, third, fourth] = frames(bytes);
  expect(pixel(first, 4, 0, 0)).toEqual([...RED, 255]);
  expect([pixel(second, 4, 0, 0), pixel(second, 4, 1, 0), pixel(second, 4, 3, 1)]).toEqual([[...BLUE, 255], [...RED, 255], [...RED, 255]]);
  expect([pixel(third, 4, 0, 0), pixel(third, 4, 1, 1), pixel(third, 4, 2, 0), pixel(third, 4, 3, 1)]).toEqual([[0, 0, 0, 0], [0, 0, 0, 0], [...GREEN, 255], [...RED, 255]]);
  expect([pixel(fourth, 4, 2, 0), pixel(fourth, 4, 3, 1), pixel(fourth, 4, 0, 0)]).toEqual([[...RED, 255], [...BLUE, 255], [0, 0, 0, 0]]);
});

test('interlaced rows and local color tables land on the right lines', () => {
  const width = 3, height = 11;
  const indices = Array.from({ length: width * height }, (_, index) => Math.floor(index / width) % 4);
  const local: Rgb[] = [[10, 0, 0], [20, 0, 0], [30, 0, 0], [40, 0, 0]];
  const [decoded] = frames(encodeGif(width, height, [WHITE, RED], [{ width, height, indices, interlaced: true, palette: local }]));
  for (let row = 0; row < height; row += 1) expect(pixel(decoded, width, 1, row)).toEqual([...local[row % 4], 255]);
});

test('tiny delays follow the browser 100ms rule and broken files fail clearly', () => {
  expect([0, 1, 2, 7, 100].map(gifDelay)).toEqual([100, 100, 20, 70, 1000]);
  const bytes = encodeGif(2, 2, [RED, BLUE], [{ width: 2, height: 2, indices: [0, 1, 1, 0] }]);
  expect(() => readGif(bytes.subarray(0, 20))).toThrow('GIF');
  expect(() => readGif(new TextEncoder().encode('<svg></svg>'))).toThrow('GIF');
});

test('a truncated image stream keeps the decoded part and leaves the rest untouched', () => {
  const width = 8, height = 8;
  const bytes = encodeGif(width, height, [RED, BLUE], [{ width, height, indices: Array.from({ length: 64 }, (_, index) => index % 2) }], false);
  const start = readGif(bytes).frames[0].data;
  // Keep only the first two bytes of image data: clear, 0, 1, "0 1" and the 4-bit "0 1 0".
  const cut = new Uint8Array([...bytes.subarray(0, start + 1), 2, bytes[start + 2], bytes[start + 3], 0, 0x3b]);
  const [decoded] = frames(cut);
  expect(Array.from({ length: 8 }, (_, x) => pixel(decoded, width, x, 0)[2])).toEqual([60, 220, 60, 220, 60, 220, 60, 0]);
  expect(pixel(decoded, width, 7, 7)).toEqual([0, 0, 0, 0]);
});

test.each([0, 9, 10, 11])('invalid LZW minimum code size %s throws cleanly instead of looping', (minimum) => {
  const bytes = encodeGif(2, 2, [RED, BLUE], [{ width: 2, height: 2, indices: [0, 1, 1, 0] }]);
  const info = readGif(bytes);
  const mutated = bytes.slice();
  mutated[info.frames[0].data] = minimum;
  expect(() => decodeGifFrames(mutated, readGif(mutated), () => {})).toThrow('GIF');
});
