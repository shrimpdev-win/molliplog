import { tr, localized } from '../i18n';
export const SOUND_EVENTS = localized([
  ['start', '타이머 시작'], ['resume', '다시 시작'], ['pause', '일시정지'],
  ['reset', '초기화'], ['lap', '랩 기록'], ['save', '스톱워치 저장'],
  ['phaseChange', '단계 바꾸기'], ['focusComplete', '집중 완료'],
  ['breakComplete', '휴식 완료'], ['countdownComplete', '타이머 완료'],
  ['focusLoop', '집중 중 반복'],
] as const);
export type SoundEvent = typeof SOUND_EVENTS[number][0];
export const COMPLETION_SOUNDS: SoundEvent[] = ['focusComplete', 'breakComplete', 'countdownComplete'];
export const SOUND_LIMITS = { clips: 30, packs: 20, clipBytes: 10 * 1024 * 1024, libraryBytes: 60 * 1024 * 1024, seconds: 300 };
export const SOUND_MIMES = ['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/mp4', 'audio/flac', 'audio/webm'] as const;
export interface SoundClip { id: string; name: string; mime: string; bytes: number; duration: number; data: string }
export interface SoundCue { clipId: string; start: number; end: number; volume: number }
export interface SoundPack { id: string; name: string; clips: SoundClip[]; cues: Partial<Record<SoundEvent, SoundCue>> }
export interface SoundLibrary { version: 1; revision: number; activeId: string | null; enabled: boolean; volume: number; packs: SoundPack[] }
export const emptySoundLibrary = (): SoundLibrary => ({ version: 1, revision: 0, activeId: null, enabled: true, volume: 0.7, packs: [] });
export const soundId = () => crypto.randomUUID();

export function packBytes(pack: Pick<SoundPack, 'clips'>): number {
  return pack.clips.reduce((sum, clip) => sum + clip.bytes, 0);
}

export function libraryBytes(library: Pick<SoundLibrary, 'packs'>, excludePackId?: string): number {
  return library.packs.reduce((sum, pack) => pack.id === excludePackId ? sum : sum + packBytes(pack), 0);
}

/** Floor to 3 decimal places so displayed end time never rounds past the real clip duration. */
export function clampDurationDisplay(duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  return Math.min(duration, Math.floor(duration * 1000 + 1e-9) / 1000);
}

export function isValidCueRange(cue: Pick<SoundCue, 'start' | 'end'>, clip: Pick<SoundClip, 'duration'>): boolean {
  return Number.isFinite(cue.start) && Number.isFinite(cue.end)
    && cue.start >= 0 && cue.end <= clip.duration
    && cue.end - cue.start >= 0.01;
}

function fail(message?: string): never {
  throw new Error(message ?? tr("사운드팩 정보가 올바르지 않아요. 파일과 재생 구간을 확인해 주세요."));
}
const object = (v: unknown): Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : fail();
const id = (v: unknown): string => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(v) ? v : fail();
const number = (v: unknown, min: number, max: number): number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : fail();
function rangeError(): never {
  return fail(tr("재생 구간이 올바르지 않아요. 시작과 끝 위치를 확인해 주세요."));
}

function validatePackName(v: unknown): string {
  if (typeof v !== 'string' || v.trim().length === 0) return fail(tr("사운드팩 이름을 입력해 주세요."));
  if (v.length > 60) return fail(tr("사운드팩 이름은 {0}자 이하여야 해요.", 60));
  return v.trim();
}

function validateClipName(v: unknown): string {
  if (typeof v !== 'string' || v.trim().length === 0) return fail(tr("소리 이름을 입력해 주세요."));
  if (v.length > 80) return fail(tr("소리 이름은 {0}자 이하여야 해요.", 80));
  return v.trim();
}

export function validateSoundPack(value: unknown): SoundPack {
  const p = object(value);
  const packId = id(p.id);
  const packName = validatePackName(p.name);
  if (!Array.isArray(p.clips)) return fail();
  if (!p.clips.length) fail(tr("사운드팩에는 소리를 1개 이상 넣어 주세요."));
  if (p.clips.length > SOUND_LIMITS.clips) fail(tr("팩 하나에는 소리 30개까지 넣을 수 있어요."));
  const ids = new Set<string>();
  const clips = p.clips.map(entry => {
    const c = object(entry), clipId = id(c.id);
    if (ids.has(clipId) || ['default', 'builtin', 'silent'].includes(clipId)) return fail();
    ids.add(clipId);
    if (typeof c.bytes !== 'number' || !Number.isFinite(c.bytes) || !Number.isInteger(c.bytes) || c.bytes < 1) return fail();
    if (c.bytes > SOUND_LIMITS.clipBytes) fail(tr("소리 하나는 10MB 이하여야 해요."));
    const bytes = c.bytes;
    if (typeof c.mime !== 'string' || !(SOUND_MIMES as readonly string[]).includes(c.mime)
      || typeof c.data !== 'string' || c.data.length !== Math.ceil(bytes / 3) * 4
      || !/^[A-Za-z0-9+/]*={0,2}$/.test(c.data)
      || c.data.length * 3 / 4 - (c.data.endsWith('==') ? 2 : c.data.endsWith('=') ? 1 : 0) !== bytes) return fail();
    if (typeof c.duration !== 'number' || !Number.isFinite(c.duration)) return fail();
    if (c.duration < 0.01 || c.duration > SOUND_LIMITS.seconds) fail(tr("소리는 0.01초 이상, 5분 이하여야 해요."));
    return { id: clipId, name: validateClipName(c.name), mime: c.mime, bytes, duration: c.duration, data: c.data };
  });
  if (packBytes({ clips }) > SOUND_LIMITS.libraryBytes) fail(tr("사운드 전체 크기는 60MB 이하여야 해요."));
  const raw = object(p.cues), cues: SoundPack['cues'] = {};
  for (const [key, entry] of Object.entries(raw)) {
    if (!SOUND_EVENTS.some(([event]) => event === key)) return fail();
    const cue = object(entry), clipId = id(cue.clipId);
    const clip = clips.find(c => c.id === clipId);
    if (!clip && clipId !== 'silent' && clipId !== 'builtin') return fail();
    if (key === 'focusLoop' && clipId === 'builtin') return fail();
    const maxEnd = clip?.duration ?? 0;
    if (typeof cue.start !== 'number' || !Number.isFinite(cue.start) || typeof cue.end !== 'number' || !Number.isFinite(cue.end)) return rangeError();
    if (cue.start < 0 || cue.start > maxEnd || cue.end < 0 || cue.end > maxEnd) return rangeError();
    if (clip && cue.end - cue.start < 0.01) return rangeError();
    cues[key as SoundEvent] = { clipId, start: cue.start, end: cue.end, volume: number(cue.volume, 0, 1) };
  }
  return { id: packId, name: packName, clips, cues };
}

export function validateSoundLibrary(value: unknown): SoundLibrary {
  const v = object(value);
  if (v.version !== 1 || typeof v.enabled !== 'boolean' || !Array.isArray(v.packs)) return fail();
  if (v.packs.length > SOUND_LIMITS.packs) fail(tr("사운드팩은 최대 {0}개까지 저장할 수 있어요.", SOUND_LIMITS.packs));
  const packs = v.packs.map(validateSoundPack);
  if (new Set(packs.map(p => p.id)).size !== packs.length) return fail();
  if (libraryBytes({ packs }) > SOUND_LIMITS.libraryBytes) fail(tr("사운드 전체 크기는 60MB 이하여야 해요."));
  if (v.activeId !== null && !packs.some(p => p.id === v.activeId)) return fail();
  const revision = number(v.revision, 0, Number.MAX_SAFE_INTEGER);
  if (!Number.isSafeInteger(revision)) return fail();
  return { version: 1, revision, activeId: v.activeId as string | null, enabled: v.enabled, volume: number(v.volume, 0, 1), packs };
}

export function cueFor(library: SoundLibrary, event: SoundEvent): { cue: SoundCue; clip?: SoundClip } | null {
  if (!library.enabled || library.volume === 0) return null;
  const pack = library.packs.find(p => p.id === library.activeId);
  const cue = pack?.cues[event] ?? (COMPLETION_SOUNDS.includes(event) ? { clipId: 'builtin', start: 0, end: 0, volume: 1 } : undefined);
  if (!cue || cue.clipId === 'silent' || cue.volume === 0) return null;
  return { cue, clip: pack?.clips.find(c => c.id === cue.clipId) };
}
