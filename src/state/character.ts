import { tr } from '../i18n';
import type { Mood } from './types';

/** A motion that came with the source file, such as an atlas tag. Frames are sheet cells. */
export interface CharacterMotion { name: string; frames: number[] }
export interface CharacterImage {
  id: string;
  mime: 'image/png' | 'image/webp';
  width: number;
  height: number;
  bytes: number;
  grid: { columns: number; rows: number };
  cells: number[];
  durations?: number[];
  motions?: CharacterMotion[];
  sourceName: string;
}
/** Per-state size and position, applied on top of the pack fit. */
export interface ClipAdjust { scale: number; offsetX: number; offsetY: number }
export interface CharacterClip {
  imageId: string;
  frames: number[];
  /** 0 preserves source frame durations, or uses 8fps for an untimed image. */
  fps: number;
  loop: boolean;
  adjust?: ClipAdjust;
}
export interface CharacterPack {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  images: CharacterImage[];
  states: { idle: CharacterClip } & Partial<Record<Exclude<Mood, 'idle'>, CharacterClip>>;
  fit: { scale: number; offsetX: number; offsetY: number; shadow: boolean; bounce: boolean; pixelated: boolean };
}
export interface CharacterLibrary { version: 1; activeId: string | null; packs: CharacterPack[] }

export const CHARACTER_LIMITS = Object.freeze({
  maxFileBytes: 8 * 1024 * 1024,
  maxSourceDimension: 4096,
  maxFrameDimension: 256,
  maxImageFrames: 120,
  maxPackFrames: 300,
  maxPacks: 64,
  maxTotalBytes: 30 * 1024 * 1024,
  maxLibraryBytes: 128 * 1024 * 1024,
  maxPackFileBytes: 42 * 1024 * 1024,
  maxMotions: 64,
  maxMotionName: 40,
});
export const DEFAULT_FIT: CharacterPack['fit'] = Object.freeze({ scale: 1, offsetX: 0, offsetY: 0, shadow: true, bounce: true, pixelated: false });
export const EMPTY_LIBRARY: CharacterLibrary = { version: 1, activeId: null, packs: [] };
export const CHARACTER_MOODS: readonly Mood[] = ['idle', 'focus', 'rest', 'paused', 'cheer', 'sleepy'];
export const CHARACTER_ID = /^[a-z0-9-]{1,40}$/;

export function newCharacterId(): string {
  return crypto.randomUUID();
}

type Obj = Record<string, unknown>;
const object = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const integer = (x: unknown, min: number, max: number): x is number => finite(x) && Number.isInteger(x) && x >= min && x <= max;
const id = (x: unknown): x is string => typeof x === 'string' && CHARACTER_ID.test(x);
function check(value: unknown, message = tr("캐릭터 팩 형식이 올바르지 않아요.")): asserts value {
  if (!value) throw new Error(message);
}

export function validateCharacterImage(value: unknown): CharacterImage {
  check(object(value) && id(value.id));
  check(value.mime === 'image/png' || value.mime === 'image/webp');
  check(integer(value.width, 1, CHARACTER_LIMITS.maxSourceDimension) && integer(value.height, 1, CHARACTER_LIMITS.maxSourceDimension));
  check(integer(value.bytes, 1, CHARACTER_LIMITS.maxTotalBytes), tr("그림 저장 크기는 30MB 이하여야 해요."));
  check(object(value.grid) && integer(value.grid.columns, 1, 120) && integer(value.grid.rows, 1, 120));
  const { columns, rows } = value.grid;
  check(columns * rows <= CHARACTER_LIMITS.maxImageFrames, tr("그림 하나에는 120장까지 넣을 수 있어요."));
  check(value.width % columns === 0 && value.height % rows === 0, tr("그림 크기가 격자로 정확히 나누어져야 해요."));
  check(Math.max(value.width / columns, value.height / rows) <= CHARACTER_LIMITS.maxFrameDimension, tr("저장된 한 프레임은 256px 이하여야 해요."));
  check(Array.isArray(value.cells) && value.cells.length > 0 && value.cells.length <= CHARACTER_LIMITS.maxImageFrames);
  check(value.cells.every((cell) => integer(cell, 0, columns * rows - 1)) && new Set(value.cells).size === value.cells.length);
  check(value.durations === undefined || (Array.isArray(value.durations) && value.durations.length === value.cells.length && value.durations.every((ms) => integer(ms, 1, 3_600_000))));
  check(typeof value.sourceName === 'string' && value.sourceName.length <= 255);
  const cells = value.cells as number[];
  check(value.motions === undefined || (Array.isArray(value.motions) && value.motions.length <= CHARACTER_LIMITS.maxMotions), tr("모션은 그림 하나에 64개까지 넣을 수 있어요."));
  const motions = (value.motions as unknown[] | undefined)?.map((motion) => {
    check(object(motion) && typeof motion.name === 'string' && motion.name.trim().length > 0 && motion.name.length <= CHARACTER_LIMITS.maxMotionName, tr("모션 이름은 1~40자여야 해요."));
    check(Array.isArray(motion.frames) && motion.frames.length > 0 && motion.frames.length <= CHARACTER_LIMITS.maxImageFrames, tr("모션 하나에는 1~120장을 넣을 수 있어요."));
    check(motion.frames.every((frame) => typeof frame === 'number' && cells.includes(frame)), tr("모션 칸이 그림의 사용 가능한 칸을 벗어났어요."));
    return { name: motion.name.trim(), frames: [...motion.frames as number[]] };
  });
  return { id: value.id, mime: value.mime, width: value.width, height: value.height, bytes: value.bytes,
    grid: { columns, rows }, cells: [...cells], sourceName: value.sourceName,
    ...(value.durations === undefined ? {} : { durations: [...value.durations as number[]] }),
    ...(motions === undefined ? {} : { motions }),
  };
}

function validateAdjust(value: unknown): ClipAdjust {
  check(object(value), tr("상태별 크기·위치 보정 형식이 올바르지 않아요."));
  const { scale, offsetX, offsetY } = value;
  check(finite(scale) && scale >= 0.5 && scale <= 1.5 && finite(offsetX) && Math.abs(offsetX) <= 60 && finite(offsetY) && Math.abs(offsetY) <= 60,
    tr("상태별 크기는 50~150%, 위치는 -60~60 사이여야 해요."));
  return { scale, offsetX, offsetY };
}

export function validateCharacterPack(value: unknown): CharacterPack {
  check(object(value) && id(value.id));
  check(typeof value.name === 'string' && value.name.trim().length > 0 && value.name.length <= 60, tr("캐릭터 이름은 1~60자로 입력해 주세요."));
  check(integer(value.createdAt, 0, 8.64e15) && integer(value.updatedAt, value.createdAt, 8.64e15));
  check(Array.isArray(value.images) && value.images.length > 0 && value.images.length <= CHARACTER_LIMITS.maxPackFrames);
  const images = value.images.map(validateCharacterImage);
  check(new Set(images.map((image) => image.id)).size === images.length, tr("그림 ID가 겹쳐요."));
  check(images.reduce((sum, image) => sum + image.cells.length, 0) <= CHARACTER_LIMITS.maxPackFrames, tr("캐릭터 하나에는 300장까지 넣을 수 있어요."));
  check(images.reduce((sum, image) => sum + image.bytes, 0) <= CHARACTER_LIMITS.maxTotalBytes, tr("캐릭터 저장 공간은 30MB까지 쓸 수 있어요."));
  check(object(value.states) && value.states.idle !== undefined, tr("대기 그림을 지정해 주세요."));
  const states: Partial<Record<Mood, CharacterClip>> = {};
  for (const [mood, clip] of Object.entries(value.states)) {
    check(CHARACTER_MOODS.includes(mood as Mood) && object(clip));
    const image = images.find((item) => item.id === clip.imageId);
    check(image, tr("상태에 연결된 그림을 찾지 못했어요."));
    check(Array.isArray(clip.frames) && clip.frames.length > 0 && clip.frames.length <= CHARACTER_LIMITS.maxImageFrames, tr("한 상태에는 1~120장을 넣을 수 있어요."));
    check(clip.frames.every((frame) => typeof frame === 'number' && image.cells.includes(frame)), tr("상태 프레임이 그림의 사용 가능한 칸을 벗어났어요."));
    check(finite(clip.fps) && (clip.fps === 0 || (clip.fps >= 1 && clip.fps <= 30)) && typeof clip.loop === 'boolean');
    states[mood as Mood] = { imageId: image.id, frames: [...clip.frames], fps: clip.fps, loop: clip.loop,
      ...(clip.adjust === undefined ? {} : { adjust: validateAdjust(clip.adjust) }) };
  }
  check(object(value.fit));
  const fit = value.fit;
  check(finite(fit.scale) && fit.scale >= 0.5 && fit.scale <= 1.5);
  check(finite(fit.offsetX) && Math.abs(fit.offsetX) <= 60 && finite(fit.offsetY) && Math.abs(fit.offsetY) <= 60);
  check(typeof fit.shadow === 'boolean' && typeof fit.bounce === 'boolean' && typeof fit.pixelated === 'boolean');
  return { id: value.id, name: value.name.trim(), createdAt: value.createdAt, updatedAt: value.updatedAt,
    images, states: states as CharacterPack['states'],
    fit: { scale: fit.scale, offsetX: fit.offsetX, offsetY: fit.offsetY, shadow: fit.shadow, bounce: fit.bounce, pixelated: fit.pixelated },
  };
}

export function validateCharacterLibrary(value: unknown): CharacterLibrary {
  check(object(value) && value.version === 1 && Array.isArray(value.packs));
  check(value.packs.length <= CHARACTER_LIMITS.maxPacks, tr("캐릭터는 {0}개까지 보관할 수 있어요.", CHARACTER_LIMITS.maxPacks));
  const packs = value.packs.map(validateCharacterPack);
  check(new Set(packs.map((pack) => pack.id)).size === packs.length, tr("캐릭터 ID가 겹쳐요."));
  const images = packs.flatMap((pack) => pack.images);
  check(new Set(images.map((image) => image.id)).size === images.length, tr("그림 ID가 겹쳐요."));
  check(images.reduce((sum, image) => sum + image.bytes, 0) <= CHARACTER_LIMITS.maxLibraryBytes, tr("캐릭터 보관함은 128MB까지 쓸 수 있어요."));
  check(value.activeId === null || packs.some((pack) => pack.id === value.activeId), tr("선택한 캐릭터를 찾지 못했어요."));
  return { version: 1, activeId: value.activeId as string | null, packs };
}

export function clipFor(pack: CharacterPack, mood: Mood): CharacterClip {
  return pack.states[mood] ?? pack.states.idle;
}

const frameDuration = (clip: CharacterClip, image: CharacterImage, cell: number) =>
  clip.fps > 0 || !image.durations ? 1000 / (clip.fps || 8) : image.durations[image.cells.indexOf(cell)] ?? 125;

/** Returns the actual sheet cell number, not the position in the clip's frame list. */
export function frameAt(clip: CharacterClip, image: CharacterImage, elapsed: number): number {
  return frameTiming(clip, image, elapsed).cell;
}

/** A clip's schedule worked out once, so playback only looks up where it is. */
export interface ClipTimeline {
  cells: number[];
  /** When each frame starts, in ms from the start of a pass. */
  starts: number[];
  total: number;
  /** Set when frames are evenly spaced; null when each frame keeps its own time. */
  fps: number | null;
  loop: boolean;
}
export function clipTimeline(clip: CharacterClip, image: CharacterImage): ClipTimeline {
  const cells = clip.frames.length ? [...clip.frames] : [image.cells[0] ?? 0];
  const starts: number[] = [];
  let total = 0;
  for (const cell of cells) { starts.push(total); total += frameDuration(clip, image, cell); }
  return { cells, starts, total, fps: clip.fps > 0 || !image.durations ? clip.fps || 8 : null, loop: clip.loop };
}

/** The cell to draw now and the milliseconds until it changes; null when it never changes again. */
export function timelineFrame(timeline: ClipTimeline, elapsed: number): { cell: number; next: number | null } {
  const { cells, starts, total, fps, loop } = timeline;
  const last = cells.length - 1;
  if (last <= 0) return { cell: cells[0], next: null };
  const timePassed = Math.max(0, Number.isFinite(elapsed) ? elapsed : 0);
  if (fps !== null) {
    // Index from the absolute time so 30fps boundaries never drift by repeated subtraction.
    const index = Math.floor(timePassed * fps / 1000);
    if (!loop && index >= last) return { cell: cells[last], next: null };
    return { cell: cells[index % cells.length], next: Math.max(1, Math.ceil((index + 1) * 1000 / fps - timePassed)) };
  }
  if (!loop && timePassed >= starts[last]) return { cell: cells[last], next: null };
  const time = timePassed % total;
  let low = 0, high = last;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle] <= time) low = middle; else high = middle - 1;
  }
  return { cell: cells[low], next: Math.max(1, Math.ceil((low === last ? total : starts[low + 1]) - time)) };
}

export function frameTiming(clip: CharacterClip, image: CharacterImage, elapsed: number): { cell: number; next: number | null } {
  return timelineFrame(clipTimeline(clip, image), elapsed);
}

/** Milliseconds for one full pass of the clip. */
export function clipDuration(clip: CharacterClip, image: CharacterImage): number {
  return clipTimeline(clip, image).total;
}

/** How long the main timer shows the completion mood: a play-once clip finishes, a loop shows for a moment. */
export function celebrationMs(pack?: CharacterPack | null): number {
  const clip = pack ? clipFor(pack, 'cheer') : undefined;
  const image = clip && pack?.images.find((item) => item.id === clip.imageId);
  if (!clip || !image || clip.loop || clip.frames.length <= 1) return 4000;
  return Math.min(12_000, Math.max(2500, clipDuration(clip, image) + 700));
}

/** Percent coordinates for CSS background-position with columns*100% rows*100%. */
export function framePosition(image: CharacterImage, cell: number): { x: number; y: number } {
  const { columns, rows } = image.grid;
  return { x: columns === 1 ? 0 : (cell % columns) * 100 / (columns - 1), y: rows === 1 ? 0 : Math.floor(cell / columns) * 100 / (rows - 1) };
}

export function suggestCharacterGrids(width: number, height: number): { columns: number; rows: number }[] {
  const results: { columns: number; rows: number }[] = [];
  for (let columns = 1; columns <= 120; columns += 1) {
    if (width % columns) continue;
    for (let rows = 1; rows * columns <= 120; rows += 1) {
      if (height % rows === 0 && width / columns === height / rows) results.push({ columns, rows });
    }
  }
  return results.sort((a, b) => a.columns * a.rows - b.columns * b.rows);
}

export interface Motion { name: string; frames: number[]; source: 'named' | 'row' | 'all' }
export const motionName = (fileName: string) => fileName.replace(/\.[^.\\/]{1,8}$/, '').trim().slice(0, CHARACTER_LIMITS.maxMotionName - 4) || tr("그림");
const ascending = (frames: number[]) => [...frames].sort((a, b) => a - b);
/** A sheet whose rows were drawn as separate motions, not frames packed from an animation or atlas. */
export const isAuthoredSheet = (image: CharacterImage) => !image.durations && !image.motions?.length && image.grid.columns > 1 && image.grid.rows > 1;

export function rowFrames(image: CharacterImage, row: number): number[] {
  return ascending(image.cells.filter((cell) => Math.floor(cell / image.grid.columns) === row));
}
/** Usable cells whose sheet numbers lie between first and last (0-based, either order). */
export function rangeFrames(image: CharacterImage, first: number, last: number): number[] {
  const from = Math.min(first, last), to = Math.max(first, last);
  return ascending(image.cells.filter((cell) => cell >= from && cell <= to));
}
/** Adds or removes a cell. A forward list stays sorted; a custom order keeps its order and appends. */
export function toggleFrame(frames: number[], cell: number): number[] {
  if (frames.includes(cell)) return frames.filter((frame) => frame !== cell);
  const sorted = frames.every((frame, index) => index === 0 || frames[index - 1] < frame);
  return sorted ? ascending([...frames, cell]) : [...frames, cell];
}
export const reverseFrames = (frames: number[]) => [...frames].reverse();
/** Plays forward then back without repeating either end: 0 1 2 3 → 0 1 2 3 2 1. */
export const pingPongFrames = (frames: number[]) => frames.length > 2 ? [...frames, ...frames.slice(1, -1).reverse()] : [...frames];

/** Motions offered for one image: named motions first, then each sheet row, then every usable cell. */
export function motionsOf(image: CharacterImage): Motion[] {
  const result: Motion[] = [];
  const seen = new Set<string>();
  const add = (name: string, frames: number[], source: Motion['source']) => {
    const key = frames.join(',');
    if (!frames.length || seen.has(key)) return;
    seen.add(key); result.push({ name, frames, source });
  };
  for (const motion of image.motions ?? []) add(motion.name, motion.frames.filter((frame) => image.cells.includes(frame)), 'named');
  const base = motionName(image.sourceName);
  if (isAuthoredSheet(image)) for (let row = 0; row < image.grid.rows; row += 1) add(tr("{0} {1}행", base, row + 1), rowFrames(image, row), 'row');
  add(result.length ? tr("{0} 전체", base) : base, [...image.cells], 'all');
  return result;
}

export function makeClip(image: CharacterImage, mood: Mood = 'idle', frames: number[] = motionsOf(image)[0]?.frames ?? image.cells): CharacterClip {
  return { imageId: image.id, frames: [...frames], fps: image.durations ? 0 : 8, loop: mood !== 'cheer' };
}

// English terms of four or more letters also match longer words (walk → walking); shorter ones and
// terms ending in $ match whole words only. Korean terms match anywhere inside a word.
const MOOD_WORDS: readonly [Mood, readonly string[], readonly string[]][] = [
  ['cheer', ['cheer', 'done', 'complete', 'finish', 'win', 'wins', 'winner', 'victory', 'celebrat', 'success', 'happy', 'joy', 'jump', 'clap', 'danc', 'yay', 'hooray'], ['완료', '축하', '성공', '기쁨', '점프', '만세', '환호']],
  ['sleepy', ['sleep', 'empty', 'nap', 'naps', 'napping', 'tired', 'yawn', 'zzz', 'snooze', 'drowsy'], ['빈화면', '잠자', '졸려', '졸음', '수면', '낮잠', '피곤']],
  ['paused', ['pause', 'stop', 'wait', 'think', 'question', 'confus', 'hold', 'freeze'], ['멈춤', '멈추', '정지', '일시', '고민', '생각']],
  ['rest', ['rest', 'break', 'relax', 'sit', 'sits', 'sitting', 'tea', 'coffee', 'chill', 'lounge', 'snack', 'eat', 'eats', 'eating', 'drink'], ['휴식', '쉬기', '쉬는', '쉼', '앉', '커피', '간식']],
  ['focus', ['focus', 'work', 'type', 'typing', 'write', 'writing', 'read$', 'reading', 'study', 'walk', 'run', 'runs', 'running', 'busy', 'code', 'coding', 'craft'], ['집중', '작업', '공부', '일하', '걷', '달리', '코딩', '타이핑', '독서']],
  ['idle', ['idle', 'stand', 'default', 'base', 'normal', 'breath', 'neutral'], ['대기', '기본', '서있', '숨쉬']],
];
function words(name: string): string[] {
  return name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z가-힣]+|(?<=[a-z])(?=[가-힣])|(?<=[가-힣])(?=[a-z])/).filter(Boolean);
}
/** The state a motion name suggests, by its earliest recognisable word. */
export function moodForName(name: string): Mood | null {
  for (const word of words(name)) {
    const korean = /[가-힣]/.test(word);
    for (const [mood, english, hangul] of MOOD_WORDS) {
      if (korean ? hangul.some((term) => word.includes(term)) : english.some((term) => term.endsWith('$') ? word === term.slice(0, -1) : word === term || (term.length >= 4 && word.startsWith(term)))) return mood;
    }
  }
  return null;
}

/** For each state, the first motion whose name suggests it. */
export function suggestStates(pack: Pick<CharacterPack, 'images'>): Partial<Record<Mood, { image: CharacterImage; motion: Motion }>> {
  const result: Partial<Record<Mood, { image: CharacterImage; motion: Motion }>> = {};
  for (const image of pack.images) for (const motion of motionsOf(image)) {
    const mood = moodForName(motion.name);
    if (mood && !result[mood]) result[mood] = { image, motion };
  }
  return result;
}

/** Connects suggested motions to every state that is not locked; returns what changed. */
export function autoAssign(pack: CharacterPack, locked: ReadonlySet<Mood> = new Set()): { pack: CharacterPack; assigned: { mood: Mood; motion: string }[] } {
  const states = { ...pack.states };
  const assigned: { mood: Mood; motion: string }[] = [];
  for (const [mood, found] of Object.entries(suggestStates(pack)) as [Mood, { image: CharacterImage; motion: Motion }][]) {
    if (locked.has(mood)) continue;
    const current = states[mood];
    if (current?.imageId === found.image.id && current.frames.join(',') === found.motion.frames.join(',')) continue;
    states[mood] = makeClip(found.image, mood, found.motion.frames);
    assigned.push({ mood, motion: found.motion.name });
  }
  return { pack: assigned.length ? { ...pack, states } : pack, assigned };
}
