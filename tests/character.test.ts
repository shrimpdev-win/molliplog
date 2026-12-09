import { expect, test } from 'vitest';
import {
  CHARACTER_LIMITS, DEFAULT_FIT, EMPTY_LIBRARY, clipFor, frameAt, framePosition,
  suggestCharacterGrids, validateCharacterLibrary, validateCharacterPack, type CharacterPack,
} from '../src/state/character';

function pack(): CharacterPack {
  return { id: 'pet', name: '몰리 친구', createdAt: 1000, updatedAt: 1000,
    images: [{ id: 'sheet', mime: 'image/png', width: 128, height: 128, bytes: 100, grid: { columns: 2, rows: 2 }, cells: [0, 2, 3], durations: [100, 200, 300], sourceName: '친구.gif' }],
    states: { idle: { imageId: 'sheet', frames: [0, 2, 3], fps: 0, loop: true } }, fit: { ...DEFAULT_FIT } };
}

test('an unassigned mood uses idle while a supplied state retains its own clip', () => {
  const p = pack();
  p.states.cheer = { ...p.states.idle, frames: [3], loop: false };
  expect(clipFor(p, 'focus')).toBe(p.states.idle);
  expect(clipFor(p, 'cheer')).toBe(p.states.cheer);
});

test('sheet cell coordinates use CSS percentages and support one-row or one-column sheets', () => {
  const image = pack().images[0];
  expect(framePosition(image, 0)).toEqual({ x: 0, y: 0 });
  expect(framePosition(image, 2)).toEqual({ x: 0, y: 100 });
  expect(framePosition(image, 3)).toEqual({ x: 100, y: 100 });
  expect(framePosition({ ...image, grid: { columns: 3, rows: 1 } }, 1)).toEqual({ x: 50, y: 0 });
  expect(framePosition({ ...image, grid: { columns: 1, rows: 3 } }, 1)).toEqual({ x: 0, y: 50 });
});

test('GIF time lookup follows selected cell durations even when the clip reorders frames', () => {
  const p = pack(); const image = p.images[0]; const clip = p.states.idle;
  expect([0, 99, 100, 299, 300, 599, 600].map((time) => frameAt(clip, image, time))).toEqual([0, 0, 2, 2, 3, 3, 0]);
  const reordered = { ...clip, frames: [3, 0] };
  expect([299, 300, 399, 400].map((time) => frameAt(reordered, image, time))).toEqual([3, 0, 0, 3]);
});

test('explicit FPS overrides GIF timing and once-only clips hold the final actual cell', () => {
  const p = pack(); const image = p.images[0];
  const clip = { ...p.states.idle, fps: 10, loop: false };
  expect([0, 100, 200, 300, 1e9].map((time) => frameAt(clip, image, time))).toEqual([0, 2, 3, 3, 3]);
  expect(frameAt(clip, image, -5)).toBe(0);
  expect(frameAt(clip, image, NaN)).toBe(0);
  expect(frameAt({ ...clip, frames: [2] }, image, 1e9)).toBe(2);
});

test('untimed images with source timing mode use 8fps', () => {
  const p = pack(); delete p.images[0].durations;
  expect(frameAt(p.states.idle, p.images[0], 124)).toBe(0);
  expect(frameAt(p.states.idle, p.images[0], 125)).toBe(2);
});

test('fractional frame intervals do not shift a 30fps boundary by repeated subtraction', () => {
  const p = pack(); const clip = { ...p.states.idle, fps: 30 };
  expect(frameAt(clip, p.images[0], 100)).toBe(0);
  expect(frameAt(clip, p.images[0], 200)).toBe(0);
  expect(frameAt(clip, p.images[0], 300)).toBe(0);
});

test('grid suggestions only propose square, integral cells inside the frame limit', () => {
  expect(suggestCharacterGrids(96, 64)).toContainEqual({ columns: 3, rows: 2 });
  expect(suggestCharacterGrids(96, 64).every(({ columns, rows }) => 96 / columns === 64 / rows && columns * rows <= 120)).toBe(true);
});

test('pack validation clones every nested field and library data stays independent of record data', () => {
  const input = pack(); const validated = validateCharacterPack(input);
  expect(validated).toEqual(input);
  validated.images[0].cells.push(1);
  validated.states.idle.frames.reverse();
  validated.fit.scale = 1.5;
  expect(input.images[0].cells).toEqual([0, 2, 3]);
  expect(input.states.idle.frames).toEqual([0, 2, 3]);
  expect(input.fit.scale).toBe(1);
  expect(validateCharacterLibrary(EMPTY_LIBRARY)).toEqual({ version: 1, activeId: null, packs: [] });
});

test.each([
  ['path ID', (p: CharacterPack) => { p.images[0].id = '../bad'; }],
  ['duplicate cells', (p: CharacterPack) => { p.images[0].cells = [0, 0]; }],
  ['blank cells', (p: CharacterPack) => { p.images[0].cells = []; }],
  ['missing frame', (p: CharacterPack) => { p.states.idle.frames = [1]; }],
  ['missing image', (p: CharacterPack) => { p.states.idle.imageId = 'missing'; }],
  ['timing length', (p: CharacterPack) => { p.images[0].durations = [100]; }],
  ['zero delay', (p: CharacterPack) => { p.images[0].durations![0] = 0; }],
  ['nonintegral grid', (p: CharacterPack) => { p.images[0].grid.columns = 3; }],
  ['too large frame', (p: CharacterPack) => { p.images[0].width = 1024; }],
  ['too many grid cells', (p: CharacterPack) => { p.images[0].grid = { columns: 11, rows: 11 }; }],
  ['unknown mood', (p: CharacterPack) => { Object.assign(p.states, { surprise: p.states.idle }); }],
  ['invalid FPS', (p: CharacterPack) => { p.states.idle.fps = 31; }],
  ['unbounded scale', (p: CharacterPack) => { p.fit.scale = 10; }],
  ['unbounded offset', (p: CharacterPack) => { p.fit.offsetY = 61; }],
  ['bad timestamp', (p: CharacterPack) => { p.updatedAt = 0; }],
] as const)('pack validation rejects %s', (_, mutate) => {
  const p = pack(); mutate(p);
  expect(() => validateCharacterPack(p)).toThrow();
});

test('library keeps more than twelve packs and enforces selection, IDs, count, and storage limits', () => {
  const p = pack();
  expect(() => validateCharacterLibrary({ version: 1, activeId: 'missing', packs: [p] })).toThrow();
  expect(() => validateCharacterLibrary({ version: 1, activeId: null, packs: [p, p] })).toThrow();
  const distinct = Array.from({ length: CHARACTER_LIMITS.maxPacks + 1 }, (_, index) => {
    const value = pack(); value.id = `pet-${index}`; value.images[0].id = `sheet-${index}`; value.states.idle.imageId = value.images[0].id; return value;
  });
  expect(validateCharacterLibrary({ version: 1, activeId: p.id, packs: [p, ...distinct.slice(0, 19)] }).packs).toHaveLength(20);
  expect(() => validateCharacterLibrary({ version: 1, activeId: null, packs: distinct })).toThrow(`${CHARACTER_LIMITS.maxPacks}개`);
  distinct.splice(Math.floor(CHARACTER_LIMITS.maxLibraryBytes / CHARACTER_LIMITS.maxTotalBytes) + 1);
  distinct.forEach((value) => { value.images[0].bytes = CHARACTER_LIMITS.maxTotalBytes; });
  expect(() => validateCharacterLibrary({ version: 1, activeId: null, packs: distinct })).toThrow('128MB');
});

test('pack rejects over 300 frames even across separately valid sheets', () => {
  const p = pack();
  p.images = Array.from({ length: 3 }, (_, index) => ({ id: `sheet-${index}`, mime: 'image/png' as const, width: 120, height: 1, bytes: 100,
    grid: { columns: 120, rows: 1 }, cells: Array.from({ length: 120 }, (_, cell) => cell), sourceName: '' }));
  p.states.idle = { imageId: 'sheet-0', frames: [0], loop: true, fps: 8 };
  expect(() => validateCharacterPack(p)).toThrow('300장');
});

test('JSON-like non-string enum objects are rejected without invoking coercion', () => {
  const p = pack(); Object.assign(p.images[0], { mime: { toString: 1 } });
  expect(() => validateCharacterPack(p)).toThrow();
  expect(() => validateCharacterLibrary({ version: 2, activeId: null, packs: [] })).toThrow();
});
