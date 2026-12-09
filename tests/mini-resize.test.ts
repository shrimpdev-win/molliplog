import { expect, test } from 'vitest';
import { MINI_LAYOUTS, miniScaleAfterDrag, miniScaleCap, miniWindowSize, normalizeMiniScale } from '../src/lib/miniLayout';

test.each(['classic', 'balanced'] as const)('%s responds only to horizontal movement and scales both dimensions equally', layout => {
  const { width, height } = MINI_LAYOUTS[layout];
  expect(miniScaleAfterDrag(layout, 85, 0, -500)).toBe(85);
  expect(miniScaleAfterDrag(layout, 85, 0, 500)).toBe(85);
  expect(miniScaleAfterDrag(layout, 100, -width * .2, 100)).toBe(80);
  expect(miniScaleAfterDrag(layout, 100, -width * .2, -100)).toBe(80);
  const size = miniWindowSize(layout, 80);
  expect(size.width / size.height).toBeCloseTo(width / height);
  expect(miniScaleAfterDrag(layout, 80, -10000, 0)).toBe(50);
  expect(miniScaleAfterDrag(layout, 80, 10000, 0)).toBe(200);
});

test('the character card retains diagonal resizing', () => {
  expect(miniScaleAfterDrag('companion', 100, -64, -35.2)).toBe(80);
  expect(miniScaleAfterDrag('companion', 85, 0, -100)).toBeLessThan(85);
});

test('the mini window can grow up to twice its design size but never past the screen', () => {
  expect(normalizeMiniScale(150)).toBe(150);
  expect(normalizeMiniScale(10)).toBe(50);
  expect(normalizeMiniScale(500)).toBe(200);
  expect(miniWindowSize('companion', 200)).toEqual({ width: 640, height: 352 });
  expect(miniScaleCap('companion', { width: 1920, height: 1040 })).toBe(200);
  expect(miniScaleCap('companion', { width: 400, height: 300 })).toBe(112);
  expect(miniScaleCap('classic', { width: 400, height: 300 })).toBe(128);
});
