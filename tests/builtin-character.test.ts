import { afterEach, describe, expect, it } from 'vitest';
import messages from '../src/i18n/messages.json' with { type: 'json' };
import {
  BUILTIN_CHARACTER_KEY, BUILTIN_CHARACTERS, DEFAULT_BUILTIN_CHARACTER,
  isBuiltinCharacterId, readBuiltinCharacter, writeBuiltinCharacter,
} from '../src/state/builtinCharacter';
import { CHARACTER_MOODS } from '../src/state/character';
import { PIXEL_FRAME_COUNT, PIXEL_SIZE, buildPixelFrame, pixelRuns } from '../src/components/PixelMolly';

function installMemoryStorage() {
  const map = new Map<string, string>();
  const storage = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
    clear: () => { map.clear(); },
  };
  Object.defineProperty(globalThis, 'window', { value: { localStorage: storage }, configurable: true });
  return map;
}

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
});

describe('builtin character selection', () => {
  it('defaults to cream cat Molly and persists alternate built-in choices safely', () => {
    const store = installMemoryStorage();
    expect(DEFAULT_BUILTIN_CHARACTER).toBe('cat');
    expect(readBuiltinCharacter()).toBe('cat');

    writeBuiltinCharacter('pixel');
    expect(store.get(BUILTIN_CHARACTER_KEY)).toBe('pixel');
    expect(readBuiltinCharacter()).toBe('pixel');

    writeBuiltinCharacter('tomato');
    expect(readBuiltinCharacter()).toBe('tomato');

    writeBuiltinCharacter('cat');
    expect(store.has(BUILTIN_CHARACTER_KEY)).toBe(false);
    expect(readBuiltinCharacter()).toBe('cat');

    store.set(BUILTIN_CHARACTER_KEY, 'unknown-id');
    expect(readBuiltinCharacter()).toBe('cat');
    expect(isBuiltinCharacterId('pixel')).toBe(true);
    expect(isBuiltinCharacterId('other')).toBe(false);
  });

  it('registers all three built-in characters with complete translations', () => {
    expect(BUILTIN_CHARACTERS.map((item) => item.id)).toEqual(['cat', 'tomato', 'pixel']);
    const table = messages as Record<string, { en?: string; ja?: string; zh?: string }>;
    for (const item of BUILTIN_CHARACTERS) {
      expect(table[item.label]?.en).toBeTruthy();
      expect(table[item.label]?.ja).toBeTruthy();
      expect(table[item.label]?.zh).toBeTruthy();
    }
  });
});

describe('pixel Molly 24x24 sprite frames', () => {
  it('produces valid 24x24 grids and exact RLE runs for all 6 moods x 4 frames', () => {
    for (const mood of CHARACTER_MOODS) {
      for (let frame = 0; frame < PIXEL_FRAME_COUNT; frame += 1) {
        const grid = buildPixelFrame(mood, frame);
        expect(grid).toHaveLength(PIXEL_SIZE);
        for (const row of grid) expect(row).toHaveLength(PIXEL_SIZE);

        const runs = pixelRuns(mood, frame);
        expect(runs.length).toBeGreaterThan(20);

        const reconstructed = Array.from({ length: PIXEL_SIZE }, () => Array<string | null>(PIXEL_SIZE).fill(null));
        for (const run of runs) {
          expect(run.x).toBeGreaterThanOrEqual(0);
          expect(run.x + run.w).toBeLessThanOrEqual(PIXEL_SIZE);
          expect(run.y).toBeGreaterThanOrEqual(0);
          expect(run.y).toBeLessThan(PIXEL_SIZE);
          for (let dx = 0; dx < run.w; dx += 1) {
            expect(reconstructed[run.y][run.x + dx]).toBeNull();
            reconstructed[run.y][run.x + dx] = run.color;
          }
        }
        expect(reconstructed).toEqual(grid);
      }
      // Out-of-range frame numbers wrap safely.
      expect(pixelRuns(mood, -1)).toEqual(pixelRuns(mood, PIXEL_FRAME_COUNT - 1));
      expect(pixelRuns(mood, PIXEL_FRAME_COUNT + 1)).toEqual(pixelRuns(mood, 1));
    }
  });
});
