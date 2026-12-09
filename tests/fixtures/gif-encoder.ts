// A plain GIF writer for tests and fixtures, independent of the app's reader.
export type Rgb = [number, number, number];
export interface GifFrameSpec {
  left?: number; top?: number; width: number; height: number;
  /** Palette indices in natural row order. */
  indices: number[];
  /** Hundredths of a second, as stored in the file. */
  delay?: number;
  disposal?: number;
  transparent?: number;
  interlaced?: boolean;
  palette?: Rgb[];
  /** Keep writing 12-bit codes when the table is full instead of sending a clear code. */
  deferClear?: boolean;
}

function paletteBits(colors: number): number {
  let bits = 1;
  while (1 << bits < colors) bits += 1;
  return bits;
}
function paletteBytes(palette: Rgb[], bits: number): number[] {
  const bytes: number[] = [];
  for (let index = 0; index < 1 << bits; index += 1) bytes.push(...(palette[index] ?? [0, 0, 0]));
  return bytes;
}
function lzw(indices: number[], minimum: number, deferClear = false): number[] {
  const clear = 1 << minimum, end = clear + 1;
  let size = minimum + 1, next = end + 1, buffer = 0, bits = 0;
  let table = new Map<number, number>();
  const out: number[] = [];
  const emit = (code: number) => {
    buffer |= code << bits; bits += size;
    while (bits >= 8) { out.push(buffer & 0xff); buffer >>>= 8; bits -= 8; }
  };
  emit(clear);
  let prefix = indices[0];
  for (let index = 1; index < indices.length; index += 1) {
    const value = indices[index], key = prefix << 12 | value;
    const known = table.get(key);
    if (known !== undefined) { prefix = known; continue; }
    emit(prefix);
    if (next < 4096) { if (next >= 1 << size) size += 1; table.set(key, next++); }
    else if (!deferClear) { emit(clear); next = end + 1; size = minimum + 1; table = new Map(); }
    prefix = value;
  }
  emit(prefix);
  // The reader adds one more entry after the last code, which may widen the end code.
  if (next >= 1 << size && size < 12) size += 1;
  emit(end);
  if (bits > 0) out.push(buffer & 0xff);
  return out;
}
function interlace(indices: number[], width: number, height: number): number[] {
  const rows: number[] = [];
  for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]]) for (let row = start; row < height; row += step) rows.push(row);
  return rows.flatMap((row) => indices.slice(row * width, row * width + width));
}
const word = (value: number) => [value & 0xff, value >> 8 & 0xff];

export function encodeGif(width: number, height: number, palette: Rgb[], frames: GifFrameSpec[], loop = true): Uint8Array {
  const globalBits = paletteBits(palette.length);
  const bytes: number[] = [...'GIF89a'].map((character) => character.charCodeAt(0));
  bytes.push(...word(width), ...word(height), 0x80 | 0x70 | globalBits - 1, 0, 0, ...paletteBytes(palette, globalBits));
  if (loop) bytes.push(0x21, 0xff, 11, ...[...'NETSCAPE2.0'].map((character) => character.charCodeAt(0)), 3, 1, 0, 0, 0);
  for (const frame of frames) {
    const transparent = frame.transparent ?? -1;
    bytes.push(0x21, 0xf9, 4, (frame.disposal ?? 0) << 2 | (transparent >= 0 ? 1 : 0), ...word(frame.delay ?? 10), Math.max(0, transparent), 0);
    const local = frame.palette;
    const bits = paletteBits(local?.length ?? palette.length);
    bytes.push(0x2c, ...word(frame.left ?? 0), ...word(frame.top ?? 0), ...word(frame.width), ...word(frame.height),
      (local ? 0x80 | bits - 1 : 0) | (frame.interlaced ? 0x40 : 0));
    if (local) bytes.push(...paletteBytes(local, bits));
    const minimum = Math.max(2, bits);
    const stream = lzw(frame.interlaced ? interlace(frame.indices, frame.width, frame.height) : frame.indices, minimum, frame.deferClear);
    bytes.push(minimum);
    for (let offset = 0; offset < stream.length; offset += 255) {
      const block = stream.slice(offset, offset + 255);
      bytes.push(block.length, ...block);
    }
    bytes.push(0);
  }
  bytes.push(0x3b);
  return new Uint8Array(bytes);
}
