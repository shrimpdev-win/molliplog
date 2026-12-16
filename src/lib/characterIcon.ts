import { tr } from '../i18n';
import { PIXEL_ICON_COLORS, PIXEL_SIZE, pixelRuns } from '../components/PixelMolly';
import { DEFAULT_BUILTIN_CHARACTER, type BuiltinCharacterId } from '../state/builtinCharacter';
import { clipFor, type CharacterImage, type CharacterPack } from '../state/character';
import type { Mood } from '../state/types';

export const CHARACTER_ICON_SIZE = 64;
export type CharacterIcon = number[] | null;

const INK_TOMATO_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120">
  <defs><clipPath id="b"><path d="M60 36 C41 36, 22 49, 21 71 C20 91, 35 101, 60 101 C85 101, 100 91, 99 71 C98 49, 79 36, 60 36 Z"/></clipPath></defs>
  <ellipse cx="46" cy="102" rx="7.5" ry="5" fill="#D45A50" stroke="#3D2A26" stroke-width="3.2"/>
  <ellipse cx="74" cy="102" rx="7.5" ry="5" fill="#D45A50" stroke="#3D2A26" stroke-width="3.2"/>
  <path d="M23 73 C14 78, 15 88, 22 88 C26 88, 28 84, 28 80" fill="#F1756B" stroke="#3D2A26" stroke-width="3.4" stroke-linecap="round"/>
  <path d="M96 69 C106 64, 109 55, 103 52 C98 50, 93 56, 92 63" fill="#F1756B" stroke="#3D2A26" stroke-width="3.4" stroke-linecap="round"/>
  <path d="M60 36 C41 36, 22 49, 21 71 C20 91, 35 101, 60 101 C85 101, 100 91, 99 71 C98 49, 79 36, 60 36 Z" fill="#F1756B"/>
  <g clip-path="url(#b)"><path d="M12 86 Q60 99 108 86 L108 110 L12 110 Z" fill="#D45A50" opacity="0.34"/></g>
  <path d="M60 36 C41 36, 22 49, 21 71 C20 91, 35 101, 60 101 C85 101, 100 91, 99 71 C98 49, 79 36, 60 36 Z" fill="none" stroke="#3D2A26" stroke-width="3.8"/>
  <path d="M60 38 C51 35, 43 38, 41 43 C48 44, 55 42, 60 40 Z" fill="#4BA864" stroke="#3D2A26" stroke-width="2.8" stroke-linejoin="round"/>
  <path d="M60 38 C69 35, 77 38, 79 43 C72 44, 65 42, 60 40 Z" fill="#4BA864" stroke="#3D2A26" stroke-width="2.8" stroke-linejoin="round"/>
  <path d="M60 37 Q60 25 65 18" stroke="#3D2A26" stroke-width="3.4" stroke-linecap="round" fill="none"/>
  <path d="M64 21 C71 12, 82 13, 83 20 C79 26, 69 27, 64 21 Z" fill="#64C47E" stroke="#3D2A26" stroke-width="2.8" stroke-linejoin="round"/>
  <path d="M60 25 C54 18, 44 19, 43 25 C47 30, 56 30, 60 25 Z" fill="#7AD391" stroke="#3D2A26" stroke-width="2.8" stroke-linejoin="round"/>
  <ellipse cx="36" cy="74" rx="6.5" ry="3.8" fill="#FF9898" opacity="0.65"/>
  <ellipse cx="84" cy="74" rx="6.5" ry="3.8" fill="#FF9898" opacity="0.65"/>
  <ellipse cx="47" cy="67" rx="3.8" ry="4.5" fill="#3D2A26"/>
  <ellipse cx="73" cy="67" rx="3.8" ry="4.5" fill="#3D2A26"/>
  <circle cx="48.1" cy="65.3" r="1.2" fill="#FFFFFF"/>
  <circle cx="74.1" cy="65.3" r="1.2" fill="#FFFFFF"/>
  <path d="M54.5 73.5 Q57.2 77 60 74.2 Q62.8 77 65.5 73.5" stroke="#3D2A26" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
</svg>`;

/** Render an OS icon for built-in alternate characters; returns null for the default app icon. */
export async function renderBuiltinCharacterIcon(builtinId: BuiltinCharacterId, size = CHARACTER_ICON_SIZE): Promise<CharacterIcon> {
  if (builtinId === DEFAULT_BUILTIN_CHARACTER) return null;
  const icon = document.createElement('canvas');
  icon.width = icon.height = size;
  const ctx = icon.getContext('2d');
  if (!ctx) throw new Error(tr("캐릭터 아이콘을 그리지 못했어요."));
  if (builtinId === 'pixel') {
    const scale = Math.max(1, Math.floor((size * 60 / 64) / PIXEL_SIZE));
    const offset = Math.floor((size - PIXEL_SIZE * scale) / 2);
    for (const run of pixelRuns('idle', 0)) {
      if (run.color === 'H') continue;
      ctx.fillStyle = PIXEL_ICON_COLORS[run.color];
      ctx.fillRect(offset + run.x * scale, offset + run.y * scale, run.w * scale, scale);
    }
    return Array.from(ctx.getImageData(0, 0, size, size).data);
  }
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(INK_TOMATO_ICON_SVG)}`;
  await image.decode();
  const pad = Math.round(size * 0.04);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, pad, pad, size - pad * 2, size - pad * 2);
  return Array.from(ctx.getImageData(0, 0, size, size).data);
}

/** A static idle pose, tightly fitted so transparent sheet margins do not shrink the OS icon. */
export async function renderCharacterIcon(pack: CharacterPack | undefined, imageUrl: (image: CharacterImage) => Promise<string>, options: { size?: number; mood?: Mood } = {}): Promise<CharacterIcon> {
  if (!pack) return null;
  const size = options.size ?? CHARACTER_ICON_SIZE;
  const clip = clipFor(pack, options.mood ?? 'idle');
  const metadata = pack.images.find(image => image.id === clip.imageId);
  if (!metadata) throw new Error(tr("대기 모션 그림을 찾지 못했어요."));
  const image = new Image();
  image.src = await imageUrl(metadata);
  await image.decode();
  const width = metadata.width / metadata.grid.columns, height = metadata.height / metadata.grid.rows;
  const frame = document.createElement('canvas');
  frame.width = width; frame.height = height;
  const ctx = frame.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error(tr("캐릭터 아이콘을 그리지 못했어요."));
  for (const cell of clip.frames) {
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(image, cell % metadata.grid.columns * width, Math.floor(cell / metadata.grid.columns) * height, width, height, 0, 0, width, height);
    const pixels = ctx.getImageData(0, 0, width, height).data;
    let left = width, top = height, right = -1, bottom = -1;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (pixels[(y * width + x) * 4 + 3] === 0) continue;
      left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y);
    }
    // Some animations begin with a transparent frame. Use the first visible idle frame.
    if (right < left) continue;
    const icon = document.createElement('canvas');
    icon.width = icon.height = size;
    const output = icon.getContext('2d');
    if (!output) throw new Error(tr("캐릭터 아이콘을 그리지 못했어요."));
    output.imageSmoothingEnabled = !pack.fit.pixelated;
    output.imageSmoothingQuality = 'high';
    const w = right - left + 1, h = bottom - top + 1;
    const scale = (size * 60 / 64) / Math.max(w, h);
    output.drawImage(frame, left, top, w, h, (size - w * scale) / 2, (size - h * scale) / 2, w * scale, h * scale);
    return Array.from(output.getImageData(0, 0, size, size).data);
  }
  throw new Error(tr("대기 모션에 보이는 그림이 없어요."));
}

/** Decode in parallel; serialize native writes and discard obsolete selections. */
export function createCharacterIconUpdater(apply: (icon: CharacterIcon) => Promise<unknown>) {
  let revision = 0;
  let queue = Promise.resolve();
  return (render: () => Promise<CharacterIcon>, report: (error: string | null) => void) => {
    const current = ++revision;
    const done = (async () => {
      let icon: CharacterIcon = null, error: string | null = null;
      try { icon = await render(); }
      catch { error = tr("캐릭터 그림을 읽지 못해 작업표시줄·트레이에 기본 아이콘을 표시해요."); }
      if (current !== revision) return;
      queue = queue.then(async () => {
        if (current !== revision) return;
        try { await apply(icon); }
        catch { error = tr("작업표시줄·트레이 아이콘을 바꾸지 못했어요. 캐릭터를 다시 불러와 주세요."); }
        if (current === revision) report(error);
      });
      await queue;
    })();
    return { done, cancel: () => { if (current === revision) revision++; } };
  };
}
