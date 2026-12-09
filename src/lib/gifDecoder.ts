import { tr } from '../i18n';
/**
 * A small GIF reader for WebViews without ImageDecoder. It reproduces what browsers show:
 * transparent background, disposal methods 0–3, interlacing and the 100ms rule for tiny delays.
 */
export interface GifFrameInfo {
  left: number; top: number; width: number; height: number;
  interlaced: boolean; palette: Uint8Array; transparent: number; disposal: number;
  /** Display time in ms, already normalised like browsers do. */
  delay: number;
  /** Offset of the LZW minimum code size byte. */
  data: number;
}
export interface GifInfo { width: number; height: number; frames: GifFrameInfo[] }

const MAX_FRAMES = 2000;
// Every frame is composited even when only some are kept; this bounds the work for one file.
const MAX_COMPOSITED_PIXELS = 160_000_000;
const broken = () => new Error(tr("GIF 파일을 끝까지 읽지 못했어요. 파일이 손상됐는지 확인해 주세요."));

/** Browsers show delays of 0 or 10ms for 100ms; GIF stores hundredths of a second. */
export const gifDelay = (hundredths: number) => hundredths <= 1 ? 100 : hundredths * 10;

export function readGif(bytes: Uint8Array): GifInfo {
  const at = (offset: number) => { if (offset >= bytes.length) throw broken(); return bytes[offset]; };
  const word = (offset: number) => at(offset) | at(offset + 1) << 8;
  const signature = String.fromCharCode(...bytes.subarray(0, 6));
  if (signature !== 'GIF87a' && signature !== 'GIF89a') throw new Error(tr("GIF 파일이 아니에요."));
  const width = word(6), height = word(8), flags = at(10);
  if (!width || !height) throw new Error(tr("GIF 크기를 읽지 못했어요."));
  let offset = 13;
  let globalPalette: Uint8Array | null = null;
  if (flags & 0x80) {
    const size = 3 * (2 << (flags & 7));
    if (offset + size > bytes.length) throw broken();
    globalPalette = bytes.subarray(offset, offset + size); offset += size;
  }
  const skipBlocks = () => { for (let size = at(offset++); size; size = at(offset++)) offset += size; };
  const frames: GifFrameInfo[] = [];
  let control = { transparent: -1, disposal: 0, delay: 100 };
  for (;;) {
    const block = at(offset++);
    if (block === 0x3b) break;
    if (block === 0x21) {
      const label = at(offset++);
      if (label === 0xf9 && at(offset) >= 4) {
        const packed = at(offset + 1);
        control = { disposal: packed >> 2 & 7, delay: gifDelay(word(offset + 2)), transparent: packed & 1 ? at(offset + 4) : -1 };
      }
      skipBlocks();
      continue;
    }
    if (block !== 0x2c) {
      // Some encoders leave padding after the last image; browsers stop at the first unknown byte.
      if (frames.length) break;
      throw broken();
    }
    const left = word(offset), top = word(offset + 2), frameWidth = word(offset + 4), frameHeight = word(offset + 6), packed = at(offset + 8);
    offset += 9;
    let palette = globalPalette;
    if (packed & 0x80) {
      const size = 3 * (2 << (packed & 7));
      if (offset + size > bytes.length) throw broken();
      palette = bytes.subarray(offset, offset + size); offset += size;
    }
    if (!palette) throw new Error(tr("GIF 색상표가 없어 그림을 읽지 못했어요."));
    const data = offset;
    offset += 1; skipBlocks();
    frames.push({ left, top, width: frameWidth, height: frameHeight, interlaced: Boolean(packed & 0x40), palette, data, ...control });
    if (frames.length > MAX_FRAMES) throw new Error(tr("GIF 프레임이 너무 많아요."));
    control = { transparent: -1, disposal: 0, delay: 100 };
  }
  if (!frames.length) throw new Error(tr("GIF 프레임을 읽지 못했어요."));
  return { width, height, frames };
}

/** Decodes one frame's LZW stream into palette indices. Returns how many pixels it produced. */
function decodeIndices(bytes: Uint8Array, frame: GifFrameInfo, output: Uint8Array): number {
  let offset = frame.data;
  const minimum = bytes[offset++];
  if (minimum === undefined || minimum < 1 || minimum > 8) throw broken();
  const clear = 1 << minimum, end = clear + 1;
  let next = end + 1, size = minimum + 1, mask = (1 << size) - 1;
  // Entry = previous code << 8 | last byte; walking it backwards spells the string.
  const table = new Int32Array(4096);
  let block = bytes[offset++] ?? 0, buffer = 0, bits = 0, written = 0, previous = -1;
  for (;;) {
    while (bits < 16 && block) {
      if (offset >= bytes.length) { block = 0; break; }
      buffer |= bytes[offset++] << bits; bits += 8;
      block = block === 1 ? bytes[offset++] ?? 0 : block - 1;
    }
    if (bits < size) break;
    const code = buffer & mask;
    buffer >>>= size; bits -= size;
    if (code === clear) { next = end + 1; size = minimum + 1; mask = (1 << size) - 1; previous = -1; continue; }
    if (code === end) break;
    // A code the table cannot know yet means the stream is damaged; keep what was decoded.
    if ((previous === -1 && code >= clear) || code > next) break;
    const known = code < next;
    const start = known ? code : previous;
    let length = 0;
    for (let chase = start; chase > clear; chase = table[chase] >> 8) length += 1;
    let chase = start;
    while (chase > clear) chase = table[chase] >> 8;
    const first = chase;
    const total = length + 1 + (known ? 0 : 1);
    if (written + total > output.length) {
      // Extra data past the frame is ignored, as browsers do.
      const room = output.length - written;
      const scratch = new Uint8Array(total);
      spell(table, start, length, first, known, scratch, 0);
      output.set(scratch.subarray(0, room), written);
      return output.length;
    }
    spell(table, start, length, first, known, output, written);
    written += total;
    if (previous !== -1 && next < 4096) {
      table[next++] = previous << 8 | first;
      if (next > mask && size < 12) { size += 1; mask = mask << 1 | 1; }
    }
    previous = code;
  }
  return written;
}
function spell(table: Int32Array, start: number, length: number, first: number, known: boolean, output: Uint8Array, at: number) {
  output[at] = first;
  let position = at + length;
  let chase = start;
  for (let step = 0; step < length; step += 1) { output[position--] = table[chase] & 0xff; chase = table[chase] >> 8; }
  if (!known) output[at + length + 1] = first;
}

function rowOrder(height: number, interlaced: boolean): number[] {
  if (!interlaced) return Array.from({ length: height }, (_, row) => row);
  const rows: number[] = [];
  for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]]) for (let row = start; row < height; row += step) rows.push(row);
  return rows;
}

/**
 * Composites every frame in order and passes the full RGBA canvas to visit.
 * The buffer is reused, so visit must copy or draw it before returning.
 */
export function decodeGifFrames(bytes: Uint8Array, info: GifInfo, visit: (rgba: Uint8ClampedArray<ArrayBuffer>, index: number) => void): void {
  const { width, height } = info;
  const canvas = new Uint8ClampedArray(width * height * 4);
  let saved: Uint8ClampedArray | null = null;
  let work = 0;
  info.frames.forEach((frame, index) => {
    const previous = info.frames[index - 1];
    if (previous?.disposal === 2) clearRect(canvas, width, height, previous);
    else if (previous?.disposal === 3 && saved) canvas.set(saved);
    saved = frame.disposal === 3 ? canvas.slice() : null;
    work += frame.width * frame.height + width * height;
    if (work > MAX_COMPOSITED_PIXELS) throw new Error(tr("움직이는 GIF가 너무 커요. 크기나 프레임 수를 줄여 주세요."));
    const indices = new Uint8Array(frame.width * frame.height);
    const produced = decodeIndices(bytes, frame, indices);
    const rows = rowOrder(frame.height, frame.interlaced);
    const colors = frame.palette.length / 3;
    for (let stream = 0; stream < frame.height; stream += 1) {
      const base = stream * frame.width, y = frame.top + rows[stream];
      if (base >= produced) break;
      if (y >= height) continue;
      // Missing pixels of a truncated frame stay as they were, like a partially loaded image.
      const limit = Math.min(frame.width, produced - base, width - frame.left);
      for (let column = 0; column < limit; column += 1) {
        const color = indices[base + column];
        if (color === frame.transparent || color >= colors) continue;
        const target = (y * width + frame.left + column) * 4;
        canvas[target] = frame.palette[color * 3]; canvas[target + 1] = frame.palette[color * 3 + 1];
        canvas[target + 2] = frame.palette[color * 3 + 2]; canvas[target + 3] = 255;
      }
    }
    visit(canvas, index);
  });
}
function clearRect(canvas: Uint8ClampedArray, width: number, height: number, frame: GifFrameInfo) {
  for (let y = frame.top; y < Math.min(height, frame.top + frame.height); y += 1) {
    canvas.fill(0, (y * width + frame.left) * 4, (y * width + Math.min(width, frame.left + frame.width)) * 4);
  }
}
