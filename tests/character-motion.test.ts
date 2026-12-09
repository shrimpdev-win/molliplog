import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import {
  DEFAULT_FIT, autoAssign, celebrationMs, clipDuration, clipTimeline, frameAt, frameTiming, makeClip, moodForName, motionsOf, pingPongFrames,
  rangeFrames, reverseFrames, rowFrames, suggestStates, timelineFrame, toggleFrame, validateCharacterImage, validateCharacterPack,
  type CharacterImage, type CharacterPack,
} from '../src/state/character';
import { groupCharacterFiles, parseCharacterAtlas } from '../src/lib/characterAtlas';
import { mergeDurations, sampleFrames, sheetLayout } from '../src/lib/characterImport';

// A 4 × 3 sheet drawn one motion per row; the last row has only two frames.
function sheet(): CharacterImage {
  return { id: 'rows', mime: 'image/png', width: 128, height: 96, bytes: 100, grid: { columns: 4, rows: 3 },
    cells: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], sourceName: 'hero.png' };
}
function gif(id = 'gif', sourceName = 'wave.gif'): CharacterImage {
  return { id, mime: 'image/png', width: 64, height: 32, bytes: 50, grid: { columns: 2, rows: 1 }, cells: [0, 1], durations: [300, 500], sourceName };
}
function pack(images: CharacterImage[] = [sheet()]): CharacterPack {
  return { id: 'pet', name: '친구', createdAt: 1, updatedAt: 1, images, states: { idle: makeClip(images[0]) }, fit: { ...DEFAULT_FIT } };
}

test('a sheet offers one motion per row plus every cell, in sheet numbers', () => {
  const motions = motionsOf(sheet());
  expect(motions.map(({ name, frames, source }) => [name, frames, source])).toEqual([
    ['hero 1행', [0, 1, 2, 3], 'row'], ['hero 2행', [4, 5, 6, 7], 'row'], ['hero 3행', [8, 9], 'row'],
    ['hero 전체', [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 'all'],
  ]);
  // Hidden cells drop out of their row; a row that becomes empty disappears.
  const sparse = { ...sheet(), cells: [0, 2, 9] };
  expect(motionsOf(sparse).map((motion) => motion.frames)).toEqual([[0, 2], [9], [0, 2, 9]]);
  // A GIF is one animation, so it is offered whole under its file name.
  expect(motionsOf(gif())).toEqual([{ name: 'wave', frames: [0, 1], source: 'all' }]);
  // The first offered motion becomes the default clip instead of all ten frames.
  expect(makeClip(sheet()).frames).toEqual([0, 1, 2, 3]);
  expect(makeClip(gif(), 'cheer')).toEqual({ imageId: 'gif', frames: [0, 1], fps: 0, loop: false });
});

test('named motions from an atlas come first and duplicates of them are not repeated', () => {
  const image: CharacterImage = { ...sheet(), motions: [{ name: 'run', frames: [4, 5, 6, 7] }, { name: 'hit', frames: [9, 8] }] };
  expect(motionsOf(image).map((motion) => motion.name)).toEqual(['run', 'hit', 'hero 전체']);
});

test('frame tools work on real cell numbers and keep a custom order', () => {
  const image = { ...sheet(), cells: [0, 1, 2, 3, 5, 6, 8] };
  expect(rowFrames(image, 1)).toEqual([5, 6]);
  expect(rangeFrames(image, 6, 1)).toEqual([1, 2, 3, 5, 6]);
  expect(toggleFrame([1, 3], 2)).toEqual([1, 2, 3]);
  expect(toggleFrame([1, 2, 3], 2)).toEqual([1, 3]);
  expect(toggleFrame([3, 1], 2)).toEqual([3, 1, 2]);
  expect(reverseFrames([1, 2, 3])).toEqual([3, 2, 1]);
  expect(pingPongFrames([0, 1, 2, 3])).toEqual([0, 1, 2, 3, 2, 1]);
  expect(pingPongFrames([4, 5])).toEqual([4, 5]);
});

test.each([
  ['Idle_01', 'idle'], ['hero-stand', 'idle'], ['기본 대기', 'idle'],
  ['WalkCycle', 'focus'], ['typing', 'focus'], ['run', 'focus'], ['집중모드', 'focus'], ['공부하기', 'focus'],
  ['sit_down', 'rest'], ['coffee-break', 'rest'], ['휴식', 'rest'],
  ['think', 'paused'], ['일시정지', 'paused'], ['wait', 'paused'],
  ['victory_dance', 'cheer'], ['jump', 'cheer'], ['HappyJump', 'cheer'], ['완료 축하', 'cheer'],
  ['sleep', 'sleepy'], ['zzz', 'sleepy'], ['졸려', 'sleepy'], ['빈화면', 'sleepy'],
] as const)('%s suggests the %s state', (name, mood) => {
  expect(moodForName(name)).toBe(mood);
});

test('names without a clear meaning, or with only look-alike words, suggest nothing', () => {
  for (const name of ['hero', 'sprite 3', 'ready', 'window', 'team', 'basic', 'frame_01', '']) expect(moodForName(name)).toBeNull();
  // The earliest meaningful word wins, so "idle then jump" is still the idle motion.
  expect(moodForName('idle_jump')).toBe('idle');
});

test('auto assignment fills suggested states, skips locked ones and reports what changed', () => {
  const image: CharacterImage = { ...sheet(), motions: [{ name: 'idle', frames: [0, 1] }, { name: 'walk', frames: [4, 5, 6] }, { name: 'victory', frames: [8, 9] }] };
  const p = pack([image]);
  p.states.idle = { imageId: 'rows', frames: image.cells, fps: 8, loop: true };
  expect(Object.keys(suggestStates(p))).toEqual(['idle', 'focus', 'cheer']);
  const { pack: assigned, assigned: changes } = autoAssign(p, new Set(['focus']));
  expect(changes).toEqual([{ mood: 'idle', motion: 'idle' }, { mood: 'cheer', motion: 'victory' }]);
  expect(assigned.states.idle.frames).toEqual([0, 1]);
  expect(assigned.states.focus).toBeUndefined();
  expect(assigned.states.cheer).toEqual({ imageId: 'rows', frames: [8, 9], fps: 8, loop: false });
  // Running it again changes nothing and returns the same pack.
  const again = autoAssign(assigned);
  expect(again.assigned).toEqual([{ mood: 'focus', motion: 'walk' }]);
  expect(autoAssign(again.pack).pack).toBe(again.pack);
  // File names count too: separate GIFs named after their states connect themselves.
  const files = pack([gif('a', 'cat_typing.gif'), gif('b', 'cat_idle.gif'), gif('c', 'cat_nap.gif')]);
  const connected = autoAssign(files);
  expect(connected.assigned.map(({ mood }) => mood)).toEqual(['focus', 'idle', 'sleepy']);
  expect([connected.pack.states.idle.imageId, connected.pack.states.focus?.imageId, connected.pack.states.sleepy?.imageId]).toEqual(['b', 'a', 'c']);
});

test('timing reports the next frame change so playback can sleep between frames', () => {
  const image = gif();
  const clip = { imageId: 'gif', frames: [0, 1], fps: 0, loop: true };
  expect(frameTiming(clip, image, 0)).toEqual({ cell: 0, next: 300 });
  expect(frameTiming(clip, image, 299.5)).toEqual({ cell: 0, next: 1 });
  expect(frameTiming(clip, image, 300)).toEqual({ cell: 1, next: 500 });
  expect(frameTiming(clip, image, 1300)).toEqual({ cell: 1, next: 300 });
  expect(frameTiming({ ...clip, loop: false }, image, 300)).toEqual({ cell: 1, next: null });
  expect(frameTiming({ ...clip, fps: 4 }, image, 100)).toEqual({ cell: 0, next: 150 });
  expect(frameTiming({ ...clip, frames: [1] }, image, 50)).toEqual({ cell: 1, next: null });
  // Pingpong clips repeat cells; timing follows the list, not the sheet.
  const bounce = { imageId: 'rows', frames: pingPongFrames([0, 1, 2]), fps: 10, loop: true };
  expect([0, 100, 200, 300, 400].map((time) => frameAt(bounce, sheet(), time))).toEqual([0, 1, 2, 1, 0]);
  // The schedule is worked out once; every lookup after that agrees with it.
  const long = { ...gif(), cells: [0, 1, 2, 3, 4], durations: [100, 40, 60, 300, 500], grid: { columns: 5, rows: 1 } };
  const timeline = clipTimeline({ imageId: 'gif', frames: [4, 0, 3, 1], fps: 0, loop: true }, long);
  expect(timeline).toEqual({ cells: [4, 0, 3, 1], starts: [0, 500, 600, 900], total: 940, fps: null, loop: true });
  expect([0, 499, 500, 899, 900, 939, 940, 1440].map((time) => timelineFrame(timeline, time))).toEqual([
    { cell: 4, next: 500 }, { cell: 4, next: 1 }, { cell: 0, next: 100 }, { cell: 3, next: 1 },
    { cell: 1, next: 40 }, { cell: 1, next: 1 }, { cell: 4, next: 500 }, { cell: 0, next: 100 },
  ]);
});

test('the completion mood lasts as long as a play-once clip, within sensible bounds', () => {
  const p = pack([gif()]);
  expect(clipDuration(p.states.idle, p.images[0])).toBe(800);
  expect(celebrationMs(null)).toBe(4000);
  expect(celebrationMs(p)).toBe(4000);
  p.states.cheer = { ...p.states.idle, loop: false };
  expect(celebrationMs(p)).toBe(2500);
  p.states.cheer = { imageId: 'gif', frames: Array.from({ length: 30 }, (_, index) => index % 2), fps: 0, loop: false };
  expect(celebrationMs(p)).toBe(12_000);
  p.states.cheer = { imageId: 'gif', frames: [0, 1, 0, 1, 0, 1], fps: 0, loop: false };
  expect(celebrationMs(p)).toBe(2400 + 700);
});

test('motions and per-state adjustments are validated and copied in a fixed key order', () => {
  const p = pack([{ ...sheet(), motions: [{ name: '  walk  ', frames: [4, 5] }] }]);
  p.states.focus = { imageId: 'rows', frames: [4, 5], fps: 8, loop: true, adjust: { scale: 1.2, offsetX: -4, offsetY: 6 } };
  const checked = validateCharacterPack(p);
  expect(checked.images[0].motions).toEqual([{ name: 'walk', frames: [4, 5] }]);
  expect(checked.states.focus?.adjust).toEqual({ scale: 1.2, offsetX: -4, offsetY: 6 });
  // Saving compares JSON text, so validating twice must give the identical string.
  const shuffled = JSON.parse(JSON.stringify(checked)) as CharacterPack;
  shuffled.states.focus = { adjust: shuffled.states.focus!.adjust, loop: true, fps: 8, frames: [4, 5], imageId: 'rows' };
  expect(JSON.stringify(validateCharacterPack(shuffled))).toBe(JSON.stringify(checked));
  expect(() => validateCharacterImage({ ...sheet(), motions: [{ name: 'gone', frames: [11] }] })).toThrow('모션 칸');
  expect(() => validateCharacterImage({ ...sheet(), motions: [{ name: ' ', frames: [1] }] })).toThrow('모션 이름');
  expect(() => validateCharacterImage({ ...sheet(), motions: Array.from({ length: 65 }, () => ({ name: 'a', frames: [1] })) })).toThrow('64개');
  for (const adjust of [{ scale: 2, offsetX: 0, offsetY: 0 }, { scale: 1, offsetX: 61, offsetY: 0 }, { scale: 1, offsetX: 0 }]) {
    expect(() => validateCharacterPack({ ...p, states: { ...p.states, focus: { ...p.states.focus!, adjust } } })).toThrow('상태별');
  }
});

test('long animations keep evenly spaced frames and their total running time', () => {
  const durations = Array.from({ length: 300 }, () => 20);
  const keep = sampleFrames(300, 120);
  expect(keep).toHaveLength(120);
  expect(keep.slice(0, 5)).toEqual([0, 2, 5, 7, 10]);
  const merged = mergeDurations(durations, keep);
  expect(merged.reduce((sum, ms) => sum + ms, 0)).toBe(6000);
  expect(sampleFrames(5, 120)).toEqual([0, 1, 2, 3, 4]);
  expect(mergeDurations([100, 200, 300], [0, 2])).toEqual([300, 300]);
  expect(sampleFrames(10, 0)).toEqual([0]);
});

test('sheets cut by count ignore leftover pixels and sheets cut by size honour margins and gaps', () => {
  expect(sheetLayout(100, 30, { columns: 3, rows: 1 })).toMatchObject({ cellWidth: 33, cellHeight: 30, unusedX: 1, unusedY: 0 });
  // 4px border, 2px gutters, 16px cells: (70 - 4 + 2) / 18 = 3 columns, (40 - 4 + 2) / 18 = 2 rows.
  expect(sheetLayout(70, 40, { cellWidth: 16, cellHeight: 16, marginX: 4, marginY: 4, spacingX: 2, spacingY: 2 }))
    .toEqual({ columns: 3, rows: 2, cellWidth: 16, cellHeight: 16, marginX: 4, marginY: 4, spacingX: 2, spacingY: 2, unusedX: 14, unusedY: 2 });
  // The PRD's case: 2px border, 2px gutters, 30px cells, with 3px and 2px left over.
  expect(sheetLayout(99, 66, { cellWidth: 30, cellHeight: 30, marginX: 2, marginY: 2, spacingX: 2, spacingY: 2 }))
    .toEqual({ columns: 3, rows: 2, cellWidth: 30, cellHeight: 30, marginX: 2, marginY: 2, spacingX: 2, spacingY: 2, unusedX: 3, unusedY: 2 });
  // Margins only make sense with a cell size.
  expect(sheetLayout(64, 32, { columns: 2, rows: 1, marginX: 8 })).toMatchObject({ marginX: 0, cellWidth: 32 });
  expect(() => sheetLayout(32, 32, { cellWidth: 40 })).toThrow('칸이 그림보다');
  expect(() => sheetLayout(1024, 1024, { cellWidth: 16, cellHeight: 16 })).toThrow('120칸');
  expect(() => sheetLayout(64, 64, { columns: 0 })).toThrow('1 이상');
});

const aseprite = {
  frames: {
    'hero 0.aseprite': { frame: { x: 0, y: 0, w: 16, h: 16 }, rotated: false, trimmed: false, spriteSourceSize: { x: 0, y: 0, w: 16, h: 16 }, sourceSize: { w: 16, h: 16 }, duration: 100 },
    'hero 1.aseprite': { frame: { x: 16, y: 0, w: 16, h: 16 }, rotated: false, trimmed: false, spriteSourceSize: { x: 0, y: 0, w: 16, h: 16 }, sourceSize: { w: 16, h: 16 }, duration: 150 },
    'hero 2.aseprite': { frame: { x: 32, y: 0, w: 16, h: 16 }, rotated: false, trimmed: false, spriteSourceSize: { x: 0, y: 0, w: 16, h: 16 }, sourceSize: { w: 16, h: 16 }, duration: 100 },
    'hero 3.aseprite': { frame: { x: 48, y: 0, w: 16, h: 16 }, rotated: false, trimmed: false, spriteSourceSize: { x: 0, y: 0, w: 16, h: 16 }, sourceSize: { w: 16, h: 16 }, duration: 100 },
  },
  meta: { app: 'https://www.aseprite.org/', image: 'hero.png', size: { w: 64, h: 16 }, frameTags: [
    { name: 'Idle', from: 0, to: 1, direction: 'forward' }, { name: 'Walk', from: 1, to: 3, direction: 'pingpong' }, { name: 'Back', from: 2, to: 3, direction: 'reverse' },
  ] },
};

test('Aseprite JSON keeps frame order, per-frame time and every tag direction', () => {
  const atlas = parseCharacterAtlas(JSON.stringify(aseprite));
  expect(atlas.frames.map((frame) => frame.x)).toEqual([0, 16, 32, 48]);
  expect(atlas.durations).toEqual([100, 150, 100, 100]);
  expect(atlas.image).toBe('hero.png');
  expect(atlas.motions).toEqual([{ name: 'Idle', frames: [0, 1] }, { name: 'Walk', frames: [1, 2, 3, 2] }, { name: 'Back', frames: [3, 2] }]);
  // Same data as an array; a frame with zero time makes timing unreliable, so it is dropped.
  const array = { frames: Object.entries(aseprite.frames).map(([filename, frame], index) => ({ filename, ...frame, duration: index === 2 ? 0 : frame.duration })), meta: aseprite.meta };
  const parsed = parseCharacterAtlas(JSON.stringify(array));
  expect(parsed.frames.map((frame) => frame.name)).toEqual(Object.keys(aseprite.frames));
  expect(parsed.durations).toBeUndefined();
  expect(atlas.warnings).toEqual([]);
  expect(parsed.warnings).toEqual([expect.stringContaining('초당 프레임을 정해 주세요')]);
  // Seconds instead of milliseconds are refused the same way.
  const seconds = { ...aseprite, frames: Object.fromEntries(Object.entries(aseprite.frames).map(([name, frame]) => [name, { ...frame, duration: 0.1 }])) };
  const inSeconds = parseCharacterAtlas(JSON.stringify(seconds));
  expect(inSeconds.durations).toBeUndefined();
  expect(inSeconds.warnings).toEqual([expect.stringContaining('10ms')]);
});

test('a ping-pong tag too long to fit plays one way instead of losing its end, and says so', () => {
  const frames = Array.from({ length: 100 }, (_, index) => ({ filename: `run ${index}`, frame: { x: index * 4, y: 0, w: 4, h: 4 }, duration: 100 }));
  const atlas = parseCharacterAtlas(JSON.stringify({ frames, meta: { frameTags: [
    { name: 'run', from: 0, to: 99, direction: 'pingpong' }, { name: 'back', from: 0, to: 99, direction: 'pingpong_reverse' }, { name: 'blink', from: 0, to: 2, direction: 'pingpong' },
  ] } }));
  expect(atlas.motions.map((motion) => [motion.name, motion.frames.length, motion.frames[0], motion.frames.at(-1)]))
    .toEqual([['run', 100, 0, 99], ['back', 100, 99, 0], ['blink', 4, 0, 1]]);
  expect(atlas.warnings).toEqual([expect.stringContaining("'run' 태그는 왕복하면 120장을 넘어서"), expect.stringContaining("'back' 태그는")]);
  // A hand-written animation list longer than 120 keeps its first 120 and warns.
  const long = parseCharacterAtlas(JSON.stringify({ frames: frames.slice(0, 2), animations: { blink: Array.from({ length: 130 }, (_, index) => `run ${index % 2}`) } }));
  expect(long.motions[0].frames).toHaveLength(120);
  expect(long.warnings).toEqual([expect.stringContaining("'blink' 모션이 120장을 넘어")]);
});

test('the committed Aseprite fixture links idle, walk and done by their tag names', () => {
  const atlas = parseCharacterAtlas(readFileSync(resolve('tests/fixtures/character-atlas.json'), 'utf8'));
  expect(atlas.durations).toEqual([100, 100, 150, 150, 150, 200, 200]);
  expect(atlas.frames[6]).toMatchObject({ x: 18, y: 9, width: 8, height: 4, rotated: true, offsetX: 0, offsetY: 4, sourceWidth: 8, sourceHeight: 8 });
  const image: CharacterImage = { id: 'atlas', mime: 'image/png', width: 24, height: 24, bytes: 1, grid: { columns: 3, rows: 3 },
    cells: [0, 1, 2, 3, 4, 5, 6], durations: atlas.durations, motions: atlas.motions, sourceName: 'character-atlas.png' };
  const { pack: linked, assigned } = autoAssign(pack([image]));
  expect(assigned).toEqual([{ mood: 'focus', motion: 'walk' }, { mood: 'cheer', motion: 'done' }]);
  expect(linked.states).toEqual({
    idle: { imageId: 'atlas', frames: [0, 1], fps: 0, loop: true },
    focus: { imageId: 'atlas', frames: [2, 3, 4, 3], fps: 0, loop: true },
    cheer: { imageId: 'atlas', frames: [5, 6], fps: 0, loop: false },
  });
});

test('TexturePacker trimmed and rotated frames remember where they belong', () => {
  const atlas = parseCharacterAtlas(JSON.stringify({ frames: [
    { filename: 'run_01.png', frame: { x: 2, y: 2, w: 10, h: 20 }, rotated: true, trimmed: true, spriteSourceSize: { x: 3, y: 1, w: 10, h: 20 }, sourceSize: { w: 16, h: 24 } },
    { filename: 'run_02.png', frame: { x: 24, y: 2, w: 12, h: 22 }, rotated: false, trimmed: true, spriteSourceSize: { x: 2, y: 2, w: 12, h: 22 }, sourceSize: { w: 16, h: 24 } },
    { filename: 'jump_01.png', frame: { x: 40, y: 2, w: 16, h: 24 }, rotated: false, trimmed: false, spriteSourceSize: { x: 0, y: 0, w: 16, h: 24 }, sourceSize: { w: 16, h: 24 } },
  ], meta: { image: 'sheet.png' } }));
  expect(atlas.frames[0]).toEqual({ name: 'run_01.png', x: 2, y: 2, width: 10, height: 20, rotated: true, offsetX: 3, offsetY: 1, sourceWidth: 16, sourceHeight: 24 });
  // No tags: runs of frames sharing a name stem become motions.
  expect(atlas.motions).toEqual([{ name: 'run', frames: [0, 1] }, { name: 'jump', frames: [2] }]);
  expect(() => parseCharacterAtlas(JSON.stringify({ frames: [{ frame: { x: 0, y: 0, w: 4, h: 4 }, trimmed: true }] }))).toThrow('잘라낸 위치');
});

test('PixiJS animations, Phaser anims, single-texture Phaser atlases and plain rectangles are read', () => {
  const frames = { a0: { frame: { x: 0, y: 0, w: 8, h: 8 } }, a1: { frame: { x: 8, y: 0, w: 8, h: 8 } }, b0: { frame: { x: 16, y: 0, w: 8, h: 8 } } };
  expect(parseCharacterAtlas(JSON.stringify({ frames, animations: { blink: ['a1', 'a0', 'missing'], nap: ['b0'] } })).motions)
    .toEqual([{ name: 'blink', frames: [1, 0] }, { name: 'nap', frames: [2] }]);
  expect(parseCharacterAtlas(JSON.stringify({ frames, anims: [{ key: 'walk', frames: [{ key: 'atlas', frame: 'b0' }, { key: 'atlas', frame: 'a0' }] }] })).motions)
    .toEqual([{ name: 'walk', frames: [2, 0] }]);
  expect(parseCharacterAtlas(JSON.stringify({ textures: [{ image: 'hero.png', frames: [{ filename: 'x', frame: { x: 0, y: 0, w: 4, h: 4 } }] }] })).frames).toHaveLength(1);
  expect(parseCharacterAtlas(JSON.stringify([{ x: 0, y: 0, width: 5, height: 6 }, { x: 5, y: 0, w: 5, h: 6 }])).frames.map((frame) => [frame.width, frame.height])).toEqual([[5, 6], [5, 6]]);
});

test.each([
  ['broken JSON', '{', 'JSON'],
  ['a character pack', JSON.stringify({ format: 'molliplog-character-v1', pack: {} }), '캐릭터 팩'],
  ['no frames', JSON.stringify({ meta: {} }), 'frames'],
  ['bad rectangle', JSON.stringify({ frames: [{ frame: { x: -1, y: 0, w: 4, h: 4 } }] }), '좌표'],
  ['a tag past the end', JSON.stringify({ frames: [{ frame: { x: 0, y: 0, w: 4, h: 4 } }], meta: { frameTags: [{ name: 'x', from: 0, to: 3 }] } }), '태그'],
  ['two textures', JSON.stringify({ textures: [{ frames: [] }, { frames: [] }] }), '여러 장'],
] as const)('atlas parsing explains %s', (_, text, message) => {
  expect(() => parseCharacterAtlas(text)).toThrow(message);
});

test('dropped files pair atlases by name, by meta.image or as the only pair, and set packs aside', async () => {
  const json = (name: string, value: unknown) => new File([JSON.stringify(value)], name, { type: 'application/json' });
  const picture = (name: string) => new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' });
  const byName = await groupCharacterFiles([picture('hero.png'), picture('cat.png'), json('hero.json', aseprite)]);
  expect(byName.groups.map((group) => [group.image.name, group.atlasName])).toEqual([['hero.png', 'hero.json'], ['cat.png', undefined]]);
  const byMeta = await groupCharacterFiles([picture('other.png'), picture('hero.png'), json('export.json', aseprite)]);
  expect(byMeta.groups.find((group) => group.atlas)?.image.name).toBe('hero.png');
  const only = await groupCharacterFiles([picture('pic.webp'), json('data.json', { frames: [{ x: 0, y: 0, w: 4, h: 4 }] })]);
  expect(only.groups[0].atlasName).toBe('data.json');
  const lonely = await groupCharacterFiles([picture('a.png'), picture('b.png'), json('c.json', { frames: [{ x: 0, y: 0, w: 4, h: 4 }] })]);
  expect(lonely.errors).toEqual(['c.json: 짝이 되는 그림 파일을 함께 골라 주세요.']);
  const packs = await groupCharacterFiles([json('friend.molli-character.json', { format: 'molliplog-character-v1', pack: {}, images: {} })]);
  expect(packs.packs.map((file) => file.name)).toEqual(['friend.molli-character.json']);
  expect(packs.groups).toEqual([]);
});
