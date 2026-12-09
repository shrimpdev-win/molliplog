import { tr } from '../i18n';
import { clipFor, type CharacterImage, type CharacterPack } from '../state/character';
import type { Mood } from '../state/types';

export const CHARACTER_ICON_SIZE = 64;
export type CharacterIcon = number[] | null;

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
