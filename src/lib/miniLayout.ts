import { localized } from '../i18n';
import type { MiniLayout } from '../state/types';

export const MINI_SCALE_MIN = 50;
export const MINI_SCALE_MAX = 200;
export const MINI_SCALE_DEFAULT = 100;

/** Saved percentages scale the whole mini window; 100 is the design size. */
export function normalizeMiniScale(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(MINI_SCALE_MAX, Math.max(MINI_SCALE_MIN, Math.round(value))) : MINI_SCALE_DEFAULT;
}

/** Largest percentage that still fits comfortably (90%) on the current screen. */
export function miniScaleCap(layout: MiniLayout, available: { width: number; height: number }): number {
  const { width, height } = MINI_LAYOUTS[layout];
  const fit = Math.floor(Math.min(available.width * .9 / width, available.height * .9 / height) * 100);
  return Math.min(MINI_SCALE_MAX, Math.max(MINI_SCALE_DEFAULT, fit));
}

export function miniWindowSize(layout: MiniLayout, percent?: number) {
  const scale = normalizeMiniScale(percent) / 100;
  return { width: MINI_LAYOUTS[layout].width * scale, height: MINI_LAYOUTS[layout].height * scale };
}

/** Bars follow horizontal movement; the character card follows its diagonal. */
export function miniScaleAfterDrag(layout: MiniLayout, percent: number, dx: number, dy: number): number {
  const { width, height } = MINI_LAYOUTS[layout];
  if (layout === 'classic' || layout === 'balanced') return normalizeMiniScale(percent + 100 * dx / width);
  return normalizeMiniScale(percent + 100 * (dx * width + dy * height) / (width * width + height * height));
}

export const MINI_LAYOUTS: Record<MiniLayout, { label: string; description: string; width: number; height: number }> = localized({
  classic: { label: '슬림 바', description: '작업 이름과 시간을 한 줄로 간결하게', width: 280, height: 72 },
  balanced: { label: '가로 카드', description: '캐릭터와 타이머를 나란히 간결하게', width: 348, height: 112 },
  companion: { label: '캐릭터 카드', description: '큰 캐릭터와 함께 집중하는 작은 카드', width: 320, height: 176 },
});
