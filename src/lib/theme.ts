import { hexToRgb, luminance } from './util';

const WHITE = '#FFFFFF';
/** 밝은 테마의 글자색(코코아). 몰리 얼굴도 이 색이다 */
export const INK = '#3D2A26';
const HEX = /^#[0-9a-f]{6}$/i;

/** 테마별 기본 표면 · 바탕. 글자색 판정은 둘 다 통과해야 한다 */
const SURFACE = { light: WHITE, dark: '#2E2624' } as const;
const SURFACE_2 = { light: '#FFF9F5', dark: '#342B29' } as const;
const BACKGROUND = { light: '#FFF8F2', dark: '#221B19' } as const;
/** 아트워크 위 포털(대화상자 · 떠 있는 판) 전용 불투명 표면 */
const OVERLAY_SURFACE = { light: WHITE, dark: '#26201E' } as const;

function toHex(c: number[]): string {
  return '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase();
}

/** a 를 b 쪽으로 t 만큼 섞은 hex */
function blend(a: string, b: string, t: number): string {
  const x = hexToRgb(a);
  const y = hexToRgb(b);
  return toHex(x.map((v, i) => v + (y[i] - v) * t));
}

/** WCAG 대비율 */
export function contrast(a: string, b: string): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** base 를 toward 쪽으로 조금씩 옮겨서 against 와 대비가 min 이상인 색을 찾는다 */
function reach(base: string, toward: string, against: string, min: number): string {
  let out = base;
  for (let t = 0.05; contrast(out, against) < min && t <= 1.001; t += 0.05) out = blend(base, toward, t);
  return out;
}

const isHex = (value: string | undefined): value is string => HEX.test(value ?? '');

/** 글자색이 해당 테마의 표면과 바탕 중 더 불리한 쪽에서 갖는 대비 */
export function textContrastOnTheme(textColor: string, dark: boolean): number {
  if (!isHex(textColor)) return 1;
  const scheme = dark ? 'dark' : 'light';
  return Math.min(contrast(textColor, SURFACE[scheme]), contrast(textColor, BACKGROUND[scheme]));
}

/** 흰 바탕 흰 글자 · 검정 바탕 검정 글자처럼 읽을 수 없는 조합을 걸러낸다 */
export function isTextReadable(textColor: string, dark: boolean, min = 3): boolean {
  return isHex(textColor) && textContrastOnTheme(textColor, dark) >= min;
}

/** 글자색이 더 잘 보이는 테마 */
export function preferredThemeForText(textColor: string): 'dark' | 'light' {
  return textContrastOnTheme(textColor, true) > textContrastOnTheme(textColor, false) ? 'dark' : 'light';
}

/** 강조색과 겹치는 글자: 사용자 글자색이 충분히 대비되면 쓰고, 아니면 계산한 색을 지킨다 */
function onColor(textColor: string | undefined, fill: string, computed: string, min: number): string {
  return isHex(textColor) && contrast(textColor, fill) >= min ? textColor.toUpperCase() : computed;
}

/** 강조 글자는 accent 쪽 색을 유지하면서 표면 · 옅은 강조 바탕 모두에서 min 이상 */
function accentText(accent: string, dark: boolean, against: string[], min: number): string {
  const toward = dark ? WHITE : INK;
  let out = accent;
  for (let t = 0.05; against.some((color) => contrast(out, color) < min) && t <= 1.001; t += 0.05) out = blend(accent, toward, t);
  return out;
}

/** 포커스 링: 주변 표면 모두에서 3:1 이상 */
function focusColor(accent: string, dark: boolean, around: string[]): string {
  let focus = accent;
  for (let t = 0.05; around.some((color) => contrast(focus, color) < 3.1) && t <= 1.001; t += 0.05) {
    focus = blend(accent, dark ? WHITE : INK, t);
  }
  return focus;
}

/** 아트워크 명도에 맞춘 포털 표면용 강조 토큰. 테마와 아트워크 명도가 달라도 대화상자가 읽히게 한다 */
function overlayVars(accent: string, dark: boolean, textColor: string | undefined): Record<string, string> {
  const scheme = dark ? 'dark' : 'light';
  const prefix = `--ov-${scheme}-`;
  const surface = OVERLAY_SURFACE[scheme];
  const soft = blend(accent, surface, dark ? 0.72 : 0.78);
  const softer = blend(accent, surface, dark ? 0.84 : 0.89);
  const out: Record<string, string> = {
    [`${prefix}accent-soft`]: soft,
    [`${prefix}accent-softer`]: softer,
    [`${prefix}accent-text`]: accentText(accent, dark, [soft, softer, surface], 4.6),
    [`${prefix}focus`]: focusColor(accent, dark, [surface, soft, softer]),
  };
  if (isHex(textColor) && contrast(textColor, surface) >= 3) out[`${prefix}ink`] = textColor.toUpperCase();
  return out;
}

/**
 * 강조색 하나로 바탕 · 테두리 · 버튼 · 몰리 색을 정한다.
 * 글자로 쓰는 색은 바탕과 4.5:1 이상, 큰 버튼 글자(24px)는 3:1 이상이 되게 맞춘다.
 * 사용자 글자색은 현재 테마에서 3:1 이상일 때만 본문에 쓰고(백지 · 먹지 방지),
 * 강조 버튼 위 글자와 강조 글자는 늘 계산한 대비를 지킨다.
 */
export function themeVars(accent: string, dark: boolean, textColor?: string): Record<string, string> {
  const scheme = dark ? 'dark' : 'light';
  const surface = SURFACE[scheme];
  const soft = blend(accent, surface, dark ? 0.72 : 0.78);
  const softer = blend(accent, surface, dark ? 0.84 : 0.89);
  const background = blend(BACKGROUND[scheme], accent, 0.05);
  const text = accentText(accent, dark, [soft, softer, surface], 4.6);
  // 큰 시작 버튼은 강조색 그대로. 흰 글자가 3:1 이 안 되는 밝은 색이면 진한 글자를 쓴다
  const onAccentBase = contrast(accent, WHITE) >= 3 ? WHITE : INK;
  // 작은 글자가 올라가는 버튼은 4.5:1 이 되도록 강조색을 조금 진하게(또는 밝게)
  const strong = onAccentBase === WHITE ? reach(accent, INK, WHITE, 4.6) : reach(accent, WHITE, INK, 4.6);
  // 포커스는 사용자가 고른 강조색과 별개로 주변 표면에서도 보여야 한다.
  const focus = focusColor(accent, dark, [surface, SURFACE_2[scheme], background, soft, softer]);
  const rawHeat3 = blend(accent, surface, 0.32);
  const onHeat3Base = contrast(rawHeat3, WHITE) >= contrast(rawHeat3, INK) ? WHITE : INK;
  const heat3 = contrast(rawHeat3, onHeat3Base) >= 4.6
    ? rawHeat3
    : reach(rawHeat3, onHeat3Base === WHITE ? INK : WHITE, onHeat3Base, 4.6);
  const readable = isHex(textColor)
    && Math.min(contrast(textColor, surface), contrast(textColor, background), contrast(textColor, SURFACE_2[scheme])) >= 3;
  const userText = readable ? textColor!.toUpperCase() : '';
  return {
    '--accent': accent,
    '--focus': focus,
    '--accent-soft': soft,
    '--accent-softer': softer,
    '--accent-text': text,
    '--accent-strong': strong,
    '--accent-edge': blend(accent, dark ? '#000000' : INK, dark ? 0.45 : 0.32),
    '--accent-stripe': blend(accent, surface, 0.32),
    '--on-accent': onColor(userText || undefined, accent, onAccentBase, 3),
    '--on-strong': onColor(userText || undefined, strong, onAccentBase, 4.5),
    '--mascot': blend(accent, WHITE, 0.1),
    '--bg': background,
    '--line': dark ? blend('#43362F', accent, 0.08) : blend('#F2E6DD', accent, 0.1),
    '--edge': dark ? '#171211' : blend('#EAD8CC', accent, 0.12),
    '--track': softer,
    '--heat1': blend(accent, surface, 0.82),
    '--heat2': blend(accent, surface, 0.6),
    '--heat3': heat3,
    '--on-heat3': onColor(userText || undefined, heat3, onHeat3Base, 4.5),
    '--heat4': strong,
    ...overlayVars(accent, false, textColor),
    ...overlayVars(accent, true, textColor),
    ...(userText ? Object.fromEntries([
      '--user-text', '--ink', '--ink-2', '--sub', '--muted', '--sky-text', '--butter-text',
    ].map(name => [name, userText])) : {}),
  };
}
