import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { detectCharacterImageType, exportCharacterPack, importCharacterImage, importCharacterPack, mergeDurations } from '../src/lib/characterImport';
import { CHARACTER_LIMITS, DEFAULT_FIT, type CharacterPack } from '../src/state/character';
import { encodeGif } from './fixtures/gif-encoder';

const fixture = (name: string) => new File([readFileSync(new URL(`fixtures/${name}`, import.meta.url))], name);
const opaque = (width: number, height: number) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 3; index < data.length; index += 4) data[index] = 255;
  return data;
};
type Raster = { width: number; height: number; pixels: Uint8ClampedArray };
const canvases: FakeCanvas[] = [];
class FakeCanvas implements Raster {
  pixels: Uint8ClampedArray;
  context: {
    imageSmoothingEnabled: boolean;
    getImageData: () => { data: Uint8ClampedArray };
    drawImage: (input: Raster, ...args: number[]) => void;
    putImageData: (input: { data: Uint8ClampedArray }, x: number, y: number) => void;
    clearRect: (x: number, y: number, width: number, height: number) => void;
  };
  constructor(public width: number, public height: number) {
    this.pixels = new Uint8ClampedArray(width * height * 4);
    this.context = { imageSmoothingEnabled: true, getImageData: () => ({ data: this.pixels }),
      putImageData: (input, x, y) => { this.pixels.set(input.data, (y * width + x) * 4); },
      clearRect: (x, y, clearWidth, clearHeight) => {
        for (let row = y; row < y + clearHeight; row += 1) this.pixels.fill(0, (row * width + x) * 4, (row * width + x + clearWidth) * 4);
      },
      drawImage: (input, ...args) => {
      const [sx, sy, sw, sh, dx, dy, dw, dh] = args.length === 8 ? args : [0, 0, input.width, input.height, args[0], args[1], args[2] ?? input.width, args[3] ?? input.height];
      for (let y = 0; y < dh; y += 1) for (let x = 0; x < dw; x += 1) {
        const source = ((sy + Math.floor(y * sh / dh)) * input.width + sx + Math.floor(x * sw / dw)) * 4;
        this.pixels.set(input.pixels.subarray(source, source + 4), ((dy + y) * width + dx + x) * 4);
      }
    } };
    canvases.push(this);
  }
  getContext() { return this.context; }
  async convertToBlob() {
    // A small header is sufficient for the mocked decoder; real codecs have a Chromium fixture check.
    const bytes = new Uint8Array(24); bytes.set([137, 80, 78, 71, 13, 10, 26, 10]); bytes.set([73, 72, 68, 82], 12);
    const view = new DataView(bytes.buffer); view.setUint32(16, this.width); view.setUint32(20, this.height);
    return new Blob([bytes], { type: 'image/png' });
  }
}
let bitmapClose = vi.fn();
let raster: Raster | undefined;
beforeEach(() => {
  canvases.length = 0; raster = undefined; bitmapClose = vi.fn();
  vi.stubGlobal('OffscreenCanvas', FakeCanvas);
  vi.stubGlobal('ImageData', class { constructor(public data: Uint8ClampedArray, public width: number, public height: number) {} });
  vi.stubGlobal('ImageDecoder', undefined);
  vi.stubGlobal('createImageBitmap', vi.fn(async (blob: Blob) => {
    const bytes = new Uint8Array(await blob.arrayBuffer()); const view = new DataView(bytes.buffer);
    const gif = detectCharacterImageType(bytes) === 'image/gif';
    const width = gif ? view.getUint16(6, true) : view.getUint32(16); const height = gif ? view.getUint16(8, true) : view.getUint32(20);
    return { ...(raster ?? { width, height, pixels: opaque(width, height) }), close: bitmapClose };
  }));
});
afterEach(() => vi.unstubAllGlobals());

test('magic bytes determine type, and SVG or a misleading extension cannot bypass format checks', async () => {
  expect(detectCharacterImageType(new Uint8Array(await fixture('character-still.png').arrayBuffer()))).toBe('image/png');
  expect(detectCharacterImageType(new Uint8Array(await fixture('character-animated.gif').arrayBuffer()))).toBe('image/gif');
  const png = fixture('character-still.png');
  expect((await importCharacterImage(new File([png], 'renamed.svg', { type: 'image/svg+xml' }))).image.mime).toBe('image/png');
  await expect(importCharacterImage(new File(['<svg/>'], 'not-really.png', { type: 'image/png' }))).rejects.toThrow('SVG');
});

test('source dimensions and input bytes are limited before decoding', async () => {
  await expect(importCharacterImage(fixture('character-oversized.png'))).rejects.toThrow('4096');
  await expect(importCharacterImage(new File([new Uint8Array(CHARACTER_LIMITS.maxFileBytes + 1)], 'too-big.png'))).rejects.toThrow('8MB');
  expect(createImageBitmap).not.toHaveBeenCalled();
});

test('transparent borders are cropped by default, with an opt-out', async () => {
  const pixels = new Uint8ClampedArray(24 * 24 * 4);
  for (let y = 4; y < 20; y += 1) for (let x = 4; x < 20; x += 1) pixels[(y * 24 + x) * 4 + 3] = 255;
  raster = { width: 24, height: 24, pixels };
  expect((await importCharacterImage(fixture('character-still.png'))).image.width).toBe(16);
  expect((await importCharacterImage(fixture('character-still.png'), { trim: false })).image.width).toBe(24);
  expect(bitmapClose).toHaveBeenCalledTimes(2);
});

test('grid preserves blank cell indices and pixelated mode uses nearest-neighbor scaling', async () => {
  const pixels = opaque(24, 8);
  for (let y = 0; y < 8; y += 1) for (let x = 8; x < 16; x += 1) pixels[(y * 24 + x) * 4 + 3] = 0;
  raster = { width: 24, height: 8, pixels };
  const result = await importCharacterImage(fixture('character-grid.png'), { columns: 3, rows: 1, pixelated: true });
  expect(result.image.cells).toEqual([0, 2]);
  expect(result.image.grid).toEqual({ columns: 3, rows: 1 });
  expect(canvases.at(-1)!.context.imageSmoothingEnabled).toBe(false);
});

test('large frames shrink proportionally to a 256px long edge', async () => {
  raster = { width: 1024, height: 512, pixels: opaque(1024, 512) };
  const result = await importCharacterImage(fixture('character-still.png'), { trim: false });
  expect(result.image.width).toBe(256);
  expect(result.image.height).toBe(128);
});

test('invalid grids and all-transparent images reject without retaining bitmap resources', async () => {
  // A non-divisible width is now valid: the remaining edge pixels are intentionally unused.
  // More columns than source pixels still produces invalid, sub-pixel cells.
  await expect(importCharacterImage(fixture('character-grid.png'), { columns: 25 })).rejects.toThrow('1px');
  expect(bitmapClose).toHaveBeenCalledOnce();
  raster = { width: 8, height: 8, pixels: new Uint8ClampedArray(8 * 8 * 4) };
  await expect(importCharacterImage(fixture('character-empty.png'))).rejects.toThrow('투명');
  expect(bitmapClose).toHaveBeenCalledTimes(2);
});

test('a non-divisible sheet width keeps complete cells and releases the original bitmap', async () => {
  const result = await importCharacterImage(fixture('character-grid.png'), { columns: 5 });
  expect(result.image).toMatchObject({ width: 20, height: 8, grid: { columns: 5, rows: 1 }, cells: [0, 1, 2, 3, 4] });
  expect(bitmapClose).toHaveBeenCalledOnce();
});

function gifDecoder(count: number, failedIndex = -1, duration?: (index: number) => number) {
  const frameClose = vi.fn(); const decoderClose = vi.fn();
  const decode = vi.fn(async ({ frameIndex }: { frameIndex: number }) => {
    if (frameIndex === failedIndex) throw new Error('decode failed');
    return { complete: true, image: { width: 1, height: 1, displayWidth: 1, displayHeight: 1,
      duration: duration ? duration(frameIndex) : frameIndex === 0 ? 125_000 : 250_000, pixels: opaque(1, 1), close: frameClose } };
  });
  class Decoder {
    static async isTypeSupported() { return true; }
    tracks = { ready: Promise.resolve(), selectedTrack: { frameCount: count } };
    completed = Promise.resolve();
    decode = decode;
    close = decoderClose;
  }
  vi.stubGlobal('ImageDecoder', Decoder);
  return { decode, frameClose, decoderClose };
}

test('a one-frame GIF is a still picture that can be cut like any sheet', async () => {
  const bytes = encodeGif(4, 2, [[220, 80, 60], [60, 100, 220]], [{ width: 4, height: 2, indices: [0, 0, 1, 1, 0, 0, 1, 1] }]);
  const result = await importCharacterImage(new File([new Uint8Array(bytes)], 'sheet.gif'), { columns: 2, rows: 1 });
  expect(result.image).toMatchObject({ mime: 'image/png', grid: { columns: 2, rows: 1 }, cells: [0, 1], sourceName: 'sheet.gif' });
  expect(result.image.durations).toBeUndefined();
  expect(result.warnings).toEqual([]);
});

test('GIF decoding keeps source timing, closes every frame immediately, and fits 120 frames', async () => {
  const decoder = gifDecoder(120);
  const result = await importCharacterImage(fixture('character-animated.gif'));
  expect(result.image.cells).toHaveLength(120);
  expect(result.image.grid.columns * result.image.grid.rows).toBe(120);
  expect(result.image.durations?.slice(0, 2)).toEqual([125, 250]);
  expect(decoder.decode.mock.calls[0][0]).toMatchObject({ frameIndex: 0, completeFramesOnly: true });
  // The first probe establishes the decoded dimensions; the playback visit decodes all 120 frames.
  expect(decoder.decode).toHaveBeenCalledTimes(121);
  expect(decoder.frameClose).toHaveBeenCalledTimes(121);
  expect(decoder.decoderClose).toHaveBeenCalledOnce();
});

test('GIF source overflow is rejected before frame decode and failures still release decoder resources', async () => {
  const oversized = gifDecoder(2001);
  await expect(importCharacterImage(fixture('character-animated.gif'))).rejects.toThrow('2000');
  expect(oversized.decode).not.toHaveBeenCalled();
  expect(oversized.decoderClose).toHaveBeenCalledOnce();
  const broken = gifDecoder(3, 1);
  await expect(importCharacterImage(fixture('character-animated.gif'))).rejects.toThrow('decode failed');
  expect(broken.frameClose).toHaveBeenCalledTimes(2);
  expect(broken.decoderClose).toHaveBeenCalledOnce();
});

test('GIF at the 2000-source-frame boundary samples 120 frames while preserving the total duration', async () => {
  const decoder = gifDecoder(2000);
  const result = await importCharacterImage(fixture('character-animated.gif'));
  expect(result.image.cells).toEqual(Array.from({ length: 120 }, (_, index) => index));
  expect(result.image.durations).toHaveLength(120);
  expect(result.image.durations?.reduce((sum, duration) => sum + duration, 0)).toBe(125 + 1999 * 250);
  expect(result.warnings).toEqual([expect.stringContaining('2000장 중 120장')]);
  expect(decoder.decode).toHaveBeenCalledTimes(2001);
  expect(decoder.frameClose).toHaveBeenCalledTimes(2001);
  expect(decoder.decoderClose).toHaveBeenCalledOnce();
});

test('sampling accepts exactly one hour per kept frame and rejects longer intervals without truncating', async () => {
  expect(mergeDurations([1_800_000, 1_800_000], [0])).toEqual([3_600_000]);
  expect(() => mergeDurations([1_800_000, 1_800_001], [0])).toThrow('프레임 수를 늘리거나');
  const exact = gifDecoder(4, -1, () => 1_800_000_000);
  const result = await importCharacterImage(fixture('character-animated.gif'), { maxFrames: 2 });
  expect(result.image.durations).toEqual([3_600_000, 3_600_000]);
  expect(exact.frameClose).toHaveBeenCalledTimes(5);
  expect(exact.decoderClose).toHaveBeenCalledOnce();
  const tooLong = gifDecoder(20, -1, () => 655_350_000);
  await expect(importCharacterImage(fixture('character-animated.gif'), { maxFrames: 2 })).rejects.toThrow('프레임 수를 늘리거나');
  expect(tooLong.frameClose).toHaveBeenCalledTimes(21);
  expect(tooLong.decoderClose).toHaveBeenCalledOnce();
});

test('software GIF sampling also rejects intervals longer than an hour and accepts a larger frame budget', async () => {
  const bytes = encodeGif(1, 1, [[220, 80, 60], [60, 100, 220]], Array.from({ length: 20 }, (_, index) => ({ width: 1, height: 1, indices: [index % 2], delay: 65_535 })));
  const file = new File([new Uint8Array(bytes)], 'long.gif');
  await expect(importCharacterImage(file, { maxFrames: 2 })).rejects.toThrow('프레임 수를 늘리거나');
  const result = await importCharacterImage(file, { maxFrames: 4 });
  expect(result.image.durations).toEqual([3_276_750, 3_276_750, 3_276_750, 3_276_750]);
  expect(result.image.durations?.reduce((sum, duration) => sum + duration, 0)).toBe(13_107_000);
});

test('native animated PNG accepts a one-hour source frame and rejects a longer frame while closing resources', async () => {
  const exact = gifDecoder(2, -1, () => 3_600_000_000);
  expect((await importCharacterImage(fixture('character-animated.png'))).image.durations).toEqual([3_600_000, 3_600_000]);
  expect(exact.frameClose).toHaveBeenCalledTimes(3);
  expect(exact.decoderClose).toHaveBeenCalledOnce();
  const tooLong = gifDecoder(2, -1, () => 3_600_001_000);
  await expect(importCharacterImage(fixture('character-animated.png'))).rejects.toThrow('원본의 프레임 시간을 줄여');
  expect(tooLong.frameClose).toHaveBeenCalledTimes(2);
  expect(tooLong.decoderClose).toHaveBeenCalledOnce();
});

test('GIF without ImageDecoder preserves both software-decoded colors and frame durations', async () => {
  const result = await importCharacterImage(fixture('character-animated.gif'));
  expect(result.image.cells).toEqual([0, 1]);
  expect(result.image.durations).toEqual([100, 200]);
  expect(result.image).toMatchObject({ width: 2, height: 1, grid: { columns: 2, rows: 1 } });
  const output = canvases.find((canvas) => canvas.width === 2 && canvas.height === 1)!;
  expect(Array.from(output.pixels)).toEqual([220, 80, 60, 255, 60, 100, 220, 255]);
  expect(result.warnings).toEqual([]);
  expect(createImageBitmap).not.toHaveBeenCalled();
});

test('animated PNG without ImageDecoder imports one still frame and explains the limitation', async () => {
  raster = { width: 1, height: 1, pixels: new Uint8ClampedArray([220, 80, 60, 255]) };
  const result = await importCharacterImage(fixture('character-animated.png'));
  expect(result.image.cells).toEqual([0]);
  expect(result.image.durations).toBeUndefined();
  expect(result.warnings).toEqual([expect.stringContaining('첫 장')]);
  expect(Array.from(canvases.at(-1)!.pixels)).toEqual([220, 80, 60, 255]);
  expect(bitmapClose).toHaveBeenCalledOnce();
});

async function exportedPack() {
  const imported = await importCharacterImage(fixture('character-still.png'));
  const pack: CharacterPack = { id: 'original', name: '이름 🍅', createdAt: 1, updatedAt: 2, images: [imported.image],
    states: { idle: { imageId: imported.image.id, frames: [0], fps: 8, loop: true }, cheer: { imageId: imported.image.id, frames: [0], fps: 8, loop: false } }, fit: { ...DEFAULT_FIT, offsetX: 5 } };
  return { pack, imageBlob: imported.blob, blob: await exportCharacterPack(pack, async () => imported.blob) };
}

test('pack roundtrip regenerates immutable IDs while preserving metadata and state references', async () => {
  const original = await exportedPack();
  const result = await importCharacterPack(original.blob);
  expect(result.pack.id).not.toBe(original.pack.id);
  expect(result.pack.images[0].id).not.toBe(original.pack.images[0].id);
  expect(result.pack.name).toBe(original.pack.name);
  expect(result.pack.fit).toEqual(original.pack.fit);
  expect(result.pack.states.cheer?.imageId).toBe(result.pack.images[0].id);
  expect(result.pack.states.cheer?.loop).toBe(false);
  expect(result.blobs.get(result.pack.images[0].id)?.type).toBe('image/png');
  expect(original.pack.id).toBe('original');
});

test('malformed or mismatched pack assets fail validation before anything can be saved', async () => {
  await expect(importCharacterPack(new Blob(['{broken']))).rejects.toThrow('JSON');
  await expect(importCharacterPack(new Blob(['{"format":"molliplog-character-v2"}']))).rejects.toThrow('형식');
  const original = await exportedPack();
  const data = JSON.parse(await original.blob.text());
  data.pack.images[0].bytes += 1;
  await expect(importCharacterPack(new Blob([JSON.stringify(data)]))).rejects.toThrow('크기 정보');
  data.pack.images[0].bytes -= 1;
  data.images[data.pack.images[0].id] = 'data:image/png;base64,PHN2Zy8+';
  await expect(importCharacterPack(new Blob([JSON.stringify(data)]))).rejects.toThrow('실제 파일');
  await expect(exportCharacterPack(original.pack, async () => new Blob(['broken']))).rejects.toThrow('크기 정보');
});
