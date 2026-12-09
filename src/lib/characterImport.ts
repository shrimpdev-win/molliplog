import { tr } from '../i18n';
import {
  CHARACTER_LIMITS, motionName, newCharacterId, validateCharacterImage, validateCharacterPack,
  type CharacterImage, type CharacterPack,
} from '../state/character';
import type { CharacterAtlas } from './characterAtlas';
import { decodeGifFrames, readGif, type GifInfo } from './gifDecoder';

type ImageMime = 'image/png' | 'image/webp' | 'image/gif';
export interface CharacterImageOptions {
  /** Split into this many equal cells. Pixels left over on the right and bottom are not used. */
  columns?: number; rows?: number;
  /** Or cut cells of this size after a leading margin, with gaps between cells, like Tiled and Phaser. */
  cellWidth?: number; cellHeight?: number;
  marginX?: number; marginY?: number; spacingX?: number; spacingY?: number;
  pixelated?: boolean; trim?: boolean;
  /** The most frames an animation may keep. Longer ones keep evenly spaced frames and their total time. */
  maxFrames?: number;
}
export interface ImportedCharacterImage { image: CharacterImage; blob: Blob; warnings: string[] }
const text = (bytes: Uint8Array, start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length));
const MAX_SOURCE_FRAMES = 2000;

export function detectCharacterImageType(bytes: Uint8Array): ImageMime | null {
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) return 'image/png';
  if (bytes.length >= 6 && ['GIF87a', 'GIF89a'].includes(text(bytes, 0, 6))) return 'image/gif';
  if (bytes.length >= 12 && text(bytes, 0, 4) === 'RIFF' && text(bytes, 8, 4) === 'WEBP') return 'image/webp';
  return null;
}

function dimensions(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new Error(tr("그림 크기를 읽지 못했어요."));
  if (width > CHARACTER_LIMITS.maxSourceDimension || height > CHARACTER_LIMITS.maxSourceDimension) throw new Error(tr("그림의 가로와 세로는 각각 4096px 이하여야 해요."));
}

/** Inspect dimensions before allocating decoded pixels. Actual decoding still verifies the payload. */
function inspect(bytes: Uint8Array, mime: ImageMime): { width: number; height: number; animated: boolean } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0; let height = 0; let animated = false;
  if (mime === 'image/png' && bytes.length >= 24 && text(bytes, 12, 4) === 'IHDR') {
    width = view.getUint32(16); height = view.getUint32(20);
    for (let offset = 8; offset + 12 <= bytes.length;) {
      const length = view.getUint32(offset);
      if (offset + length + 12 > bytes.length) break;
      if (text(bytes, offset + 4, 4) === 'acTL') animated = true;
      offset += length + 12;
    }
  } else if (mime === 'image/gif' && bytes.length >= 13) {
    width = view.getUint16(6, true); height = view.getUint16(8, true); animated = true;
  } else if (mime === 'image/webp' && bytes.length >= 25) {
    const chunk = text(bytes, 12, 4);
    if (chunk === 'VP8X' && bytes.length >= 30) {
      width = 1 + bytes[24] + bytes[25] * 256 + bytes[26] * 65536;
      height = 1 + bytes[27] + bytes[28] * 256 + bytes[29] * 65536;
      animated = Boolean(bytes[20] & 2);
    } else if (chunk === 'VP8L' && bytes[20] === 0x2f) {
      const bits = view.getUint32(21, true);
      width = (bits & 0x3fff) + 1; height = ((bits >>> 14) & 0x3fff) + 1;
    } else if (chunk === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 1 && bytes[25] === 0x2a) {
      width = view.getUint16(26, true) & 0x3fff; height = view.getUint16(28, true) & 0x3fff;
    }
  }
  dimensions(width, height);
  return { width, height, animated };
}

/** The original picture's size from its header, for previewing how a sheet will be cut. */
export async function characterSourceSize(file: Blob): Promise<{ width: number; height: number }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = detectCharacterImageType(bytes);
  if (!mime) throw new Error(tr("PNG, WebP, GIF 그림만 넣을 수 있어요. SVG는 지원하지 않아요."));
  const { width, height } = inspect(bytes, mime);
  return { width, height };
}

type Surface = HTMLCanvasElement | OffscreenCanvas;
type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
function surface(width: number, height: number): { canvas: Surface; context: Context } {
  let canvas: Surface;
  if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(width, height);
  else { canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height; }
  const context = canvas.getContext('2d', { willReadFrequently: true }) as Context | null;
  if (!context) throw new Error(tr("이 기기에서 그림을 처리하지 못했어요."));
  return { canvas, context };
}
async function png(canvas: Surface): Promise<Blob> {
  const blob = 'convertToBlob' in canvas ? await canvas.convertToBlob({ type: 'image/png' }) : await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((value) => value ? resolve(value) : reject(new Error(tr("그림을 PNG로 저장하지 못했어요."))), 'image/png');
  });
  if (!blob.size || blob.size > CHARACTER_LIMITS.maxTotalBytes) throw new Error(tr("변환한 그림이 30MB를 넘어요. 더 작은 그림을 넣어 주세요."));
  return blob;
}

interface Decoded { source: CanvasImageSource; width: number; height: number; close(): void }
async function still(blob: Blob): Promise<Decoded> {
  if (typeof createImageBitmap !== 'undefined') {
    try {
      const bitmap = await createImageBitmap(blob);
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch { /* Older WebViews may decode via an image element instead. */ }
  }
  if (typeof Image === 'undefined') throw new Error(tr("그림을 읽지 못했어요. 파일이 손상됐는지 확인해 주세요."));
  const url = URL.createObjectURL(blob);
  const image = new Image();
  try {
    await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error(tr("그림을 읽지 못했어요. 파일이 손상됐는지 확인해 주세요."))); image.src = url; });
    return { source: image, width: image.naturalWidth, height: image.naturalHeight, close: () => { image.src = ''; URL.revokeObjectURL(url); } };
  } catch (error) { URL.revokeObjectURL(url); throw error; }
}

interface Rect { x: number; y: number; width: number; height: number }
function opaqueBounds(pixels: Uint8ClampedArray, width: number, height: number): Rect | null {
  let left = width; let top = height; let right = -1; let bottom = -1;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    if (pixels[(y * width + x) * 4 + 3] === 0) continue;
    left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y);
  }
  return right < 0 ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}
function visible(pixels: Uint8ClampedArray, width: number, area: Rect): boolean {
  for (let y = area.y; y < area.y + area.height; y += 1) for (let x = area.x; x < area.x + area.width; x += 1) {
    if (pixels[(y * width + x) * 4 + 3] > 0) return true;
  }
  return false;
}
function scaled(width: number, height: number): { width: number; height: number } {
  const ratio = Math.min(1, CHARACTER_LIMITS.maxFrameDimension / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio)) };
}
/** A near-square grid that never exceeds 120 cells. */
function packedGrid(count: number): { columns: number; rows: number } {
  const near = Math.ceil(Math.sqrt(count));
  const columns = near * Math.ceil(count / near) <= CHARACTER_LIMITS.maxImageFrames ? near : 12;
  return { columns, rows: Math.ceil(count / columns) };
}

export interface SheetLayout {
  columns: number; rows: number; cellWidth: number; cellHeight: number;
  marginX: number; marginY: number; spacingX: number; spacingY: number;
  /** Source pixels on the right and bottom that no cell covers. */
  unusedX: number; unusedY: number;
}
/** Where each cell of a sheet sits in the original picture. Margins and gaps apply only when cutting by cell size. */
export function sheetLayout(width: number, height: number, options: CharacterImageOptions = {}): SheetLayout {
  const bySize = options.cellWidth !== undefined || options.cellHeight !== undefined;
  const gap = (value: number | undefined) => {
    const amount = bySize ? value ?? 0 : 0;
    if (!Number.isInteger(amount) || amount < 0 || amount > CHARACTER_LIMITS.maxSourceDimension) throw new Error(tr("여백과 간격은 0 이상의 정수(px)로 적어 주세요."));
    return amount;
  };
  const marginX = gap(options.marginX), marginY = gap(options.marginY), spacingX = gap(options.spacingX), spacingY = gap(options.spacingY);
  let columns: number, rows: number, cellWidth: number, cellHeight: number;
  if (bySize) {
    cellWidth = options.cellWidth ?? width - marginX; cellHeight = options.cellHeight ?? height - marginY;
    if (![cellWidth, cellHeight].every((value) => Number.isInteger(value) && value >= 1)) throw new Error(tr("칸 크기는 1px 이상의 정수로 적어 주세요."));
    columns = Math.floor((width - marginX + spacingX) / (cellWidth + spacingX));
    rows = Math.floor((height - marginY + spacingY) / (cellHeight + spacingY));
    if (columns < 1 || rows < 1) throw new Error(tr("칸이 그림보다 커요. 칸 크기나 여백을 줄여 주세요."));
  } else {
    columns = options.columns ?? 1; rows = options.rows ?? 1;
    if (![columns, rows].every((value) => Number.isInteger(value) && value >= 1)) throw new Error(tr("격자의 열과 행은 1 이상의 정수로 적어 주세요."));
    cellWidth = Math.floor(width / columns); cellHeight = Math.floor(height / rows);
    if (cellWidth < 1 || cellHeight < 1) throw new Error(tr("칸이 1px보다 작아져요. 열이나 행 수를 줄여 주세요."));
  }
  if (columns * rows > CHARACTER_LIMITS.maxImageFrames) throw new Error(tr("{0}열 × {1}행 = {2}칸이에요. 그림 하나는 120칸까지 나눌 수 있어요. 칸을 크게 하거나 시트를 나눠 주세요.", columns, rows, columns * rows));
  return { columns, rows, cellWidth, cellHeight, marginX, marginY, spacingX, spacingY,
    unusedX: width - marginX - columns * cellWidth - (columns - 1) * spacingX,
    unusedY: height - marginY - rows * cellHeight - (rows - 1) * spacingY };
}
export const cellArea = (layout: SheetLayout, index: number): Rect => ({
  x: layout.marginX + index % layout.columns * (layout.cellWidth + layout.spacingX),
  y: layout.marginY + Math.floor(index / layout.columns) * (layout.cellHeight + layout.spacingY),
  width: layout.cellWidth, height: layout.cellHeight,
});

async function staticImage(blob: Blob, name: string, options: CharacterImageOptions, warnings: string[]): Promise<ImportedCharacterImage> {
  const decoded = await still(blob);
  try {
    dimensions(decoded.width, decoded.height);
    const layout = sheetLayout(decoded.width, decoded.height, options);
    const { columns, rows } = layout;
    const original = surface(decoded.width, decoded.height);
    original.context.drawImage(decoded.source, 0, 0);
    const pixels = original.context.getImageData(0, 0, decoded.width, decoded.height).data;
    let trimmed: Rect | null = null;
    if (columns * rows === 1 && options.cellWidth === undefined && options.cellHeight === undefined && options.trim !== false) {
      trimmed = opaqueBounds(pixels, decoded.width, decoded.height);
      if (!trimmed) throw new Error(tr("그림이 모두 투명해요. 보이는 그림을 넣어 주세요."));
    }
    const source = { width: trimmed?.width ?? layout.cellWidth, height: trimmed?.height ?? layout.cellHeight };
    const cell = scaled(source.width, source.height);
    const output = surface(cell.width * columns, cell.height * rows);
    output.context.imageSmoothingEnabled = !options.pixelated;
    // Scaling samples just past a cell's edge, so copy the cell alone first when it has to shrink.
    const scratch = cell.width !== source.width || cell.height !== source.height ? surface(source.width, source.height) : null;
    const cells: number[] = [];
    for (let index = 0; index < columns * rows; index += 1) {
      const area = trimmed ?? cellArea(layout, index);
      if (!visible(pixels, decoded.width, area)) continue;
      cells.push(index);
      const x = index % columns * cell.width, y = Math.floor(index / columns) * cell.height;
      if (scratch) {
        scratch.context.clearRect(0, 0, source.width, source.height);
        scratch.context.drawImage(original.canvas, area.x, area.y, area.width, area.height, 0, 0, area.width, area.height);
        output.context.drawImage(scratch.canvas, 0, 0, source.width, source.height, x, y, cell.width, cell.height);
      } else output.context.drawImage(original.canvas, area.x, area.y, area.width, area.height, x, y, cell.width, cell.height);
    }
    if (!cells.length) throw new Error(tr("그림이 모두 투명해요. 보이는 그림을 넣어 주세요."));
    const result = await png(output.canvas);
    return { image: validateCharacterImage({ id: newCharacterId(), mime: 'image/png', width: output.canvas.width, height: output.canvas.height, bytes: result.size, grid: { columns, rows }, cells, sourceName: name.slice(0, 255) }), blob: result, warnings };
  } finally { decoded.close(); }
}

/** Evenly spaced frame numbers, always starting with the first frame. */
export function sampleFrames(count: number, limit: number): number[] {
  const keep = Math.max(1, Math.min(count, Math.floor(limit)));
  return Array.from({ length: keep }, (_, index) => Math.floor(index * count / keep));
}
/** Each kept frame lasts until the next kept one, so the whole animation keeps its length. */
export function mergeDurations(durations: number[], keep: number[]): number[] {
  return keep.map((start, index) => {
    let total = 0;
    for (let frame = start; frame < (keep[index + 1] ?? durations.length); frame += 1) total += durations[frame];
    if (total > 3_600_000) throw new Error(tr("합친 프레임의 재생 시간이 1시간을 넘어요. 프레임 수를 늘리거나 원본의 재생 시간을 줄여 주세요."));
    return Math.max(1, Math.round(total));
  });
}
/** Browsers show frames of 10ms or less for 100ms; do the same so playback matches the original. */
const frameMs = (ms: number | null | undefined) => {
  if (ms !== null && ms !== undefined && ms > 3_600_000) throw new Error(tr("한 프레임의 재생 시간이 1시간을 넘어요. 원본의 프레임 시간을 줄여 주세요."));
  return ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 10 ? 100 : Math.round(ms);
};

interface Animation {
  width: number; height: number; count: number;
  /** Visits every frame in order, draws the kept ones and returns every frame's duration in ms. */
  play(keep: ReadonlySet<number>, draw: (source: CanvasImageSource, index: number) => void): Promise<number[]>;
  close(): void;
}

interface ImageDecoderInstance {
  tracks: { ready: Promise<void>; selectedTrack: { frameCount: number } | null };
  completed: Promise<void>;
  decode(options: { frameIndex: number; completeFramesOnly: true }): Promise<{ image: VideoFrame; complete: boolean }>;
  close(): void;
}
interface ImageDecoderConstructor {
  new(options: { data: Uint8Array; type: string; preferAnimation: boolean }): ImageDecoderInstance;
  isTypeSupported(type: string): Promise<boolean>;
}
function decoderClass(): ImageDecoderConstructor | undefined {
  return (globalThis as typeof globalThis & { ImageDecoder?: ImageDecoderConstructor }).ImageDecoder;
}

async function nativeAnimation(bytes: Uint8Array, mime: ImageMime): Promise<Animation | null> {
  const Decoder = decoderClass();
  if (!Decoder) return null;
  try { if (!(await Decoder.isTypeSupported(mime))) return null; } catch { return null; }
  const decoder = new Decoder({ data: bytes, type: mime, preferAnimation: true });
  try {
    await Promise.all([decoder.tracks.ready, decoder.completed]);
    const count = decoder.tracks.selectedTrack?.frameCount ?? 0;
    if (count < 1) throw new Error(tr("움직이는 그림의 프레임을 읽지 못했어요."));
    if (count > MAX_SOURCE_FRAMES) throw new Error(tr("프레임이 2000장을 넘는 그림은 넣을 수 없어요."));
    const first = (await decoder.decode({ frameIndex: 0, completeFramesOnly: true })).image;
    const width = first.displayWidth, height = first.displayHeight;
    first.close();
    dimensions(width, height);
    return {
      width, height, count,
      async play(keep, draw) {
        const durations: number[] = [];
        for (let index = 0; index < count; index += 1) {
          const frame = (await decoder.decode({ frameIndex: index, completeFramesOnly: true })).image;
          try {
            if (frame.displayWidth !== width || frame.displayHeight !== height) throw new Error(tr("움직이는 그림의 프레임 크기가 서로 달라요."));
            // VideoFrame.duration is microseconds.
            durations.push(frameMs(frame.duration === null ? null : frame.duration / 1000));
            if (keep.has(index)) draw(frame, index);
          } finally { frame.close(); }
        }
        return durations;
      },
      close: () => decoder.close(),
    };
  } catch (error) { decoder.close(); throw error; }
}

function builtInGif(bytes: Uint8Array, info: GifInfo): Animation {
  return {
    width: info.width, height: info.height, count: info.frames.length,
    async play(keep, draw) {
      const frame = surface(info.width, info.height);
      decodeGifFrames(bytes, info, (rgba, index) => {
        if (!keep.has(index)) return;
        frame.context.putImageData(new ImageData(rgba, info.width, info.height), 0, 0);
        draw(frame.canvas, index);
      });
      return info.frames.map((item) => item.delay);
    },
    close() { /* Nothing native to release. */ },
  };
}

async function animationImage(animation: Animation, name: string, options: CharacterImageOptions): Promise<ImportedCharacterImage> {
  const keep = sampleFrames(animation.count, Math.min(CHARACTER_LIMITS.maxImageFrames, options.maxFrames ?? CHARACTER_LIMITS.maxImageFrames));
  const { columns, rows } = packedGrid(keep.length);
  const cell = scaled(animation.width, animation.height);
  const output = surface(cell.width * columns, cell.height * rows);
  output.context.imageSmoothingEnabled = !options.pixelated;
  const position = new Map(keep.map((frame, index) => [frame, index]));
  const all = await animation.play(new Set(keep), (source, frame) => {
    const index = position.get(frame)!;
    output.context.drawImage(source, index % columns * cell.width, Math.floor(index / columns) * cell.height, cell.width, cell.height);
  });
  const blob = await png(output.canvas);
  const warnings = keep.length < animation.count ? [tr("프레임 {0}장 중 {1}장을 고르게 골라 넣었어요. 전체 재생 시간은 그대로예요.", animation.count, keep.length)] : [];
  return { image: validateCharacterImage({ id: newCharacterId(), mime: 'image/png', width: output.canvas.width, height: output.canvas.height, bytes: blob.size,
    grid: { columns, rows }, cells: keep.map((_, index) => index), durations: mergeDurations(all, keep), sourceName: name.slice(0, 255) }), blob, warnings };
}

async function readFile(file: File): Promise<{ bytes: Uint8Array; mime: ImageMime; header: ReturnType<typeof inspect> }> {
  if (!file.size || file.size > CHARACTER_LIMITS.maxFileBytes) throw new Error(tr("8MB 이하 그림만 넣을 수 있어요."));
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = detectCharacterImageType(bytes);
  if (!mime) throw new Error(tr("PNG, WebP, GIF 그림만 넣을 수 있어요. SVG는 지원하지 않아요."));
  return { bytes, mime, header: inspect(bytes, mime) };
}

export async function importCharacterImage(file: File, options: CharacterImageOptions = {}): Promise<ImportedCharacterImage> {
  const { bytes, mime, header } = await readFile(file);
  const blob = new Blob([new Uint8Array(bytes)], { type: mime });
  if (!header.animated) return staticImage(blob, file.name, options, []);
  let gif: GifInfo | null = null, gifError: unknown = null;
  if (mime === 'image/gif') {
    try { gif = readGif(bytes); } catch (error) { gifError = error; }
    // A one-frame GIF is a still picture and may be a sheet to cut.
    if (gif?.frames.length === 1) return staticImage(blob, file.name, options, []);
  }
  const animation = await nativeAnimation(bytes, mime) ?? (gif ? builtInGif(bytes, gif) : null);
  if (!animation) {
    if (gifError) throw gifError;
    return staticImage(blob, file.name, options, [tr("이 기기에서는 움직이는 PNG·WebP를 읽지 못해 첫 장만 넣었어요. GIF나 스프라이트 시트로 바꾸면 움직임까지 넣을 수 있어요.")]);
  }
  try {
    if (animation.count === 1) return await staticImage(blob, file.name, options, []);
    return await animationImage(animation, file.name, options);
  } finally { animation.close(); }
}

/** Draws every atlas frame upright and untrimmed into an even grid, keeping the atlas motions. */
export async function importCharacterAtlas(file: File, atlas: CharacterAtlas, options: Pick<CharacterImageOptions, 'pixelated' | 'maxFrames'> = {}): Promise<ImportedCharacterImage> {
  const { bytes, mime } = await readFile(file);
  const limit = Math.min(CHARACTER_LIMITS.maxImageFrames, options.maxFrames ?? CHARACTER_LIMITS.maxImageFrames);
  if (atlas.frames.length > limit) {
    throw new Error(limit < CHARACTER_LIMITS.maxImageFrames
      ? tr("아틀라스 프레임이 {0}장인데 이 캐릭터에 남은 자리는 {1}장이에요.", atlas.frames.length, limit)
      : tr("아틀라스 프레임이 {0}장이에요. 그림 하나에는 120장까지 넣을 수 있으니 모션별로 나눠 내보내 주세요.", atlas.frames.length));
  }
  const decoded = await still(new Blob([new Uint8Array(bytes)], { type: mime }));
  try {
    dimensions(decoded.width, decoded.height);
    for (const frame of atlas.frames) {
      const width = frame.rotated ? frame.height : frame.width, height = frame.rotated ? frame.width : frame.height;
      if (frame.x + width > decoded.width || frame.y + height > decoded.height) throw new Error(tr("'{0}' 프레임이 그림 밖을 가리켜요. JSON과 그림이 짝이 맞는지 확인해 주세요.", frame.name));
    }
    const sourceWidth = Math.max(...atlas.frames.map((frame) => frame.sourceWidth));
    const sourceHeight = Math.max(...atlas.frames.map((frame) => frame.sourceHeight));
    dimensions(sourceWidth, sourceHeight);
    const cell = scaled(sourceWidth, sourceHeight);
    const { columns, rows } = packedGrid(atlas.frames.length);
    const output = surface(cell.width * columns, cell.height * rows);
    output.context.imageSmoothingEnabled = !options.pixelated;
    const scratch = surface(sourceWidth, sourceHeight);
    atlas.frames.forEach((frame, index) => {
      const context = scratch.context;
      context.clearRect(0, 0, sourceWidth, sourceHeight);
      // Smaller frames stand centred on the same floor line as the largest one.
      const x = Math.floor((sourceWidth - frame.sourceWidth) / 2) + frame.offsetX, y = sourceHeight - frame.sourceHeight + frame.offsetY;
      if (frame.rotated) {
        // Stored turned clockwise: the region is height × width; turn it back counter-clockwise.
        context.save(); context.translate(x, y + frame.height); context.rotate(-Math.PI / 2);
        context.drawImage(decoded.source, frame.x, frame.y, frame.height, frame.width, 0, 0, frame.height, frame.width);
        context.restore();
      } else context.drawImage(decoded.source, frame.x, frame.y, frame.width, frame.height, x, y, frame.width, frame.height);
      output.context.drawImage(scratch.canvas, 0, 0, sourceWidth, sourceHeight, index % columns * cell.width, Math.floor(index / columns) * cell.height, cell.width, cell.height);
    });
    const blob = await png(output.canvas);
    const cells = atlas.frames.map((_, index) => index);
    // The packed grid's rows mean nothing in an atlas, so an untagged one is a single motion.
    const motions = atlas.motions.length ? atlas.motions : [{ name: motionName(file.name), frames: cells }];
    return { image: validateCharacterImage({ id: newCharacterId(), mime: 'image/png', width: output.canvas.width, height: output.canvas.height, bytes: blob.size,
      grid: { columns, rows }, cells, sourceName: file.name.slice(0, 255), ...(atlas.durations ? { durations: atlas.durations } : {}), motions }), blob, warnings: atlas.warnings };
  } finally { decoded.close(); }
}

const PACK_FORMAT = 'molliplog-character-v1';
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
function decodeDataUrl(value: unknown): Blob {
  if (typeof value !== 'string') throw new Error(tr("팩의 그림 데이터가 없어요."));
  const match = /^data:(image\/(?:png|webp));base64,([A-Za-z0-9+/]*={0,2})$/.exec(value);
  if (!match || !match[2] || match[2].length % 4 !== 0 || match[2].length > Math.ceil(CHARACTER_LIMITS.maxTotalBytes / 3) * 4) throw new Error(tr("팩의 그림 데이터 형식이 올바르지 않아요."));
  let binary: string;
  try { binary = atob(match[2]); } catch { throw new Error(tr("팩의 그림 데이터를 읽지 못했어요.")); }
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  if (detectCharacterImageType(bytes) !== match[1]) throw new Error(tr("팩의 그림 형식과 실제 파일이 달라요."));
  return new Blob([bytes], { type: match[1] });
}
async function checkedImage(blob: Blob, image: CharacterImage): Promise<Decoded> {
  if (blob.size !== image.bytes) throw new Error(tr("팩의 그림 크기 정보가 실제 파일과 달라요."));
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (detectCharacterImageType(bytes) !== image.mime) throw new Error(tr("팩의 그림 형식과 실제 파일이 달라요."));
  const header = inspect(bytes, image.mime);
  if (header.width !== image.width || header.height !== image.height || header.animated) throw new Error(tr("팩의 그림 크기 또는 프레임 정보가 올바르지 않아요."));
  const decoded = await still(blob);
  if (decoded.width !== image.width || decoded.height !== image.height) { decoded.close(); throw new Error(tr("팩의 그림 크기가 실제 그림과 달라요.")); }
  return decoded;
}

export async function importCharacterPack(file: Blob): Promise<{ pack: CharacterPack; blobs: Map<string, Blob> }> {
  if (!file.size || file.size > CHARACTER_LIMITS.maxPackFileBytes) throw new Error(tr("캐릭터 팩 파일이 너무 커요. 42MB 이하 파일을 넣어 주세요."));
  let data: unknown;
  try { data = JSON.parse(await file.text()); } catch { throw new Error(tr("캐릭터 팩 JSON 파일을 읽지 못했어요.")); }
  if (!record(data) || data.format !== PACK_FORMAT || !record(data.images)) throw new Error(tr("지원하는 캐릭터 팩 형식이 아니에요."));
  const original = validateCharacterPack(data.pack);
  if (Object.keys(data.images).length !== original.images.length) throw new Error(tr("팩의 그림 목록이 맞지 않아요."));
  const mapping = new Map<string, string>(); const blobs = new Map<string, Blob>(); const images: CharacterImage[] = [];
  for (const image of original.images) {
    const blob = decodeDataUrl(data.images[image.id]);
    const decoded = await checkedImage(blob, image);
    let output: Blob;
    try {
      const target = surface(image.width, image.height);
      target.context.drawImage(decoded.source, 0, 0);
      output = await png(target.canvas);
    } finally { decoded.close(); }
    const newId = newCharacterId();
    mapping.set(image.id, newId); blobs.set(newId, output);
    images.push({ ...image, id: newId, mime: 'image/png', bytes: output.size });
  }
  const states = Object.fromEntries(Object.entries(original.states).map(([mood, clip]) => [mood, { ...clip, imageId: mapping.get(clip.imageId)! }]));
  const pack = validateCharacterPack({ ...original, id: newCharacterId(), images, states });
  return { pack, blobs };
}

async function dataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 0x8000) chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)));
  return `data:${blob.type};base64,${btoa(chunks.join(''))}`;
}

export async function exportCharacterPack(value: CharacterPack, readImage: (id: string) => Promise<Blob>): Promise<Blob> {
  const pack = validateCharacterPack(value);
  const images: Record<string, string> = {};
  for (const image of pack.images) {
    const blob = await readImage(image.id);
    const decoded = await checkedImage(blob, image);
    decoded.close();
    images[image.id] = await dataUrl(new Blob([blob], { type: image.mime }));
  }
  const blob = new Blob([JSON.stringify({ format: PACK_FORMAT, pack, images })], { type: 'application/json' });
  if (blob.size > CHARACTER_LIMITS.maxPackFileBytes) throw new Error(tr("내보낼 캐릭터 팩이 너무 커요."));
  return blob;
}
