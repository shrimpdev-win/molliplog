import { afterEach, expect, test, vi } from 'vitest';
import { indexedDB } from 'fake-indexeddb';
import {
  SOUND_LIMITS,
  clampDurationDisplay,
  cueFor,
  emptySoundLibrary,
  isValidCueRange,
  libraryBytes,
  validateSoundLibrary,
  validateSoundPack,
  type SoundClip,
  type SoundPack,
} from '../src/state/sound-pack';
import { SoundRepository } from '../src/lib/soundStore';
import { createSoundPlayer } from '../src/lib/soundPlayer';
import { importSoundFile, importSoundPack, safeSoundExportName } from '../src/lib/soundImport';
import { actionSound } from '../src/lib/soundEvents';
import { initialData } from '../src/state/defaults';
import { reducer } from '../src/state/reducer';
import type { State } from '../src/state/types';

const pack = (): SoundPack => ({ id: 'pack-a', name: '목소리', clips: [{ id: 'clip-a', name: '인사', mime: 'audio/wav', bytes: 3, duration: 2, data: 'AAAA' }], cues: { start: { clipId: 'clip-a', start: 0.2, end: 1.2, volume: 0.5 } } });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

test('sound packs reject missing audio, invalid trim, repeated ids and malformed data', () => {
  const valid = pack(); expect(validateSoundPack(valid)).toEqual(valid);
  for (const bad of [
    { ...valid, cues: { start: { ...valid.cues.start, end: 0.1 } } },
    { ...valid, cues: { start: { ...valid.cues.start, end: 3 } } },
    { ...valid, cues: { start: { ...valid.cues.start, clipId: 'missing' } } },
    { ...valid, clips: [...valid.clips, ...valid.clips] },
    { ...valid, clips: [{ ...valid.clips[0], data: 'AA==' }] },
    { ...valid, clips: [{ ...valid.clips[0], duration: Infinity }] },
    { ...valid, clips: [{ ...valid.clips[0], id: 'builtin' }] },
  ]) expect(() => validateSoundPack(bad)).toThrow();
  expect(() => validateSoundLibrary({ ...emptySoundLibrary(), activeId: 'missing' })).toThrow();
});

test('unassigned completions retain the built-in chime and explicit silence and volume zero mute it', () => {
  const library = { ...emptySoundLibrary(), activeId: 'pack-a', packs: [pack()] };
  expect(cueFor(library, 'focusComplete')?.cue.clipId).toBe('builtin');
  expect(cueFor(library, 'start')?.clip?.id).toBe('clip-a');
  expect(cueFor(library, 'lap')).toBeNull();
  expect(cueFor({ ...library, enabled: false }, 'focusComplete')).toBeNull();
  expect(cueFor({ ...library, volume: 0 }, 'start')).toBeNull();
  library.packs[0].cues.focusComplete = { clipId: 'silent', start: 0, end: 0, volume: 1 };
  expect(cueFor(library, 'focusComplete')).toBeNull();
});

test('sound storage survives reopen and rejects stale writers without losing the saved pack', async () => {
  vi.stubGlobal('indexedDB', indexedDB);
  const name = `sounds-${crypto.randomUUID()}`;
  const first = await SoundRepository.open(name), second = await SoundRepository.open(name);
  const data = await first.load(); await second.load();
  const saved = await first.save({ ...data, packs: [pack()], activeId: 'pack-a' });
  await expect(second.save({ ...data, volume: 0 })).rejects.toThrow('다른 창');
  first.close(); second.close();
  const reopened = await SoundRepository.open(name);
  expect(await reopened.load()).toEqual(saved);
  reopened.close();
});

test('corrupt sound storage is preserved and cannot be overwritten after a failed read', async () => {
  vi.stubGlobal('indexedDB', indexedDB);
  const name = `sounds-${crypto.randomUUID()}`;
  const repo = await SoundRepository.open(name); await repo.load();
  const db = await new Promise<IDBDatabase>(resolve => { const r = indexedDB.open(name); r.onsuccess = () => resolve(r.result); });
  await new Promise<void>(resolve => { const tx = db.transaction('library', 'readwrite'); tx.objectStore('library').put({ broken: true }, 'current'); tx.oncomplete = () => resolve(); });
  await expect(repo.load()).rejects.toThrow();
  await expect(repo.save(emptySoundLibrary())).rejects.toThrow('먼저');
  const raw = await new Promise<unknown>(resolve => { const r = db.transaction('library').objectStore('library').get('current'); r.onsuccess = () => resolve(r.result); });
  expect(raw).toEqual({ broken: true }); repo.close(); db.close();
});

function fakeAudio() {
  const sources: Array<{ buffer: unknown; loop: boolean; loopStart: number; loopEnd: number; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn>; onended?: () => void }> = [];
  const gain = { gain: { value: 0 }, connect: vi.fn().mockReturnThis(), disconnect: vi.fn() };
  const context = { state: 'running', destination: {}, resume: vi.fn(async () => { context.state = 'running'; }), suspend: vi.fn(async () => { context.state = 'suspended'; }), close: vi.fn(async () => { context.state = 'closed'; }),
    decodeAudioData: vi.fn(async () => ({ duration: 2 })), createGain: () => gain,
    createBufferSource: () => { const s = { buffer: null, loop: false, loopStart: 0, loopEnd: 0, start: vi.fn(), stop: vi.fn(), disconnect: vi.fn(), connect: () => gain }; sources.push(s); return s; } };
  return { context, sources, gain, player: createSoundPlayer(() => context as unknown as AudioContext) };
}
test('playback applies trim and volume, loops only on request, and stops the old voice', async () => {
  const { player, sources, gain } = fakeAudio(), p = pack();
  expect(await player.play(p.clips[0], p.cues.start!, 0.6)).toBe(true);
  expect(sources[0].start).toHaveBeenCalledWith(0, 0.2, 1);
  expect(gain.gain.value).toBeCloseTo(0.3);
  await player.play(p.clips[0], p.cues.start!, 1, true);
  expect(sources[0].stop).toHaveBeenCalledOnce();
  expect(sources[1].loop).toBe(true); expect(sources[1].loopEnd).toBe(1.2);
  expect(sources[1].start).toHaveBeenCalledWith(0, 0.2);
  player.stop(); expect(sources[1].stop).toHaveBeenCalledOnce(); await player.dispose();
});
test('stopping during decode prevents delayed playback', async () => {
  const { player, sources, context } = fakeAudio();
  let finish!: (v: { duration: number }) => void;
  context.decodeAudioData.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const p = pack(), pending = player.play(p.clips[0], p.cues.start!, 1);
  player.stop(); finish({ duration: 2 });
  expect(await pending).toBe(false); expect(sources).toHaveLength(0); await player.dispose();
});
test('timer sounds follow successful actions, with completion taking priority over an expired pause', () => {
  let before: State = { ...initialData(), events: [] }; const id = before.timers[0].id;
  for (const [type, now, sound] of [['start', 1000, 'start'], ['pause', 2000, 'pause'], ['start', 3000, 'resume']] as const) {
    const action = { type, id, now }, next = reducer(before, action); expect(actionSound(before, next, action)).toBe(sound); before = next;
  }
  const action = { type: 'pause' as const, id, now: 2_000_000 }, next = reducer(before, action);
  expect(next.events[0].sound).toBe('focusComplete'); expect(actionSound(before, next, action)).toBeNull();
  expect(actionSound(before, next, { type: 'tick', now: 2_000_000 })).toBeNull();
});

test('sound player recreates a closed AudioContext on next playback', async () => {
  const first = fakeAudio();
  const second = fakeAudio();
  const factory = vi.fn<() => AudioContext>()
    .mockReturnValueOnce(first.context as unknown as AudioContext)
    .mockReturnValueOnce(second.context as unknown as AudioContext);
  const player = createSoundPlayer(factory);
  const p = pack();
  expect(await player.play(p.clips[0], p.cues.start!, 0.8)).toBe(true);
  first.context.state = 'closed';
  expect(await player.play(p.clips[0], p.cues.start!, 0.8)).toBe(true);
  expect(factory).toHaveBeenCalledTimes(2);
  expect(second.sources).toHaveLength(1);
  await player.dispose();
});

function clipOfSize(id: string, bytes: number, duration = 2): SoundClip {
  const groups = Math.ceil(bytes / 3), rem = bytes % 3;
  const data = rem === 0 ? 'AAAA'.repeat(groups) : `${'AAAA'.repeat(groups - 1)}${rem === 1 ? 'AA==' : 'AAA='}`;
  return { id, name: `소리-${id}`, mime: 'audio/wav', bytes, duration, data };
}

test('validation reports specific causes including combined 60MB library limits across packs', () => {
  const valid = pack();
  expect(() => validateSoundPack({ ...valid, name: '   ' })).toThrow('사운드팩 이름');
  expect(() => validateSoundPack({ ...valid, clips: [] })).toThrow('1개 이상');
  expect(() => validateSoundPack({ ...valid, clips: Array.from({ length: SOUND_LIMITS.clips + 1 }, (_, i) => ({ ...valid.clips[0], id: `clip-${i}` })) })).toThrow('30개');
  expect(() => validateSoundPack({ ...valid, clips: [{ ...valid.clips[0], bytes: SOUND_LIMITS.clipBytes + 1 }] })).toThrow('10MB');
  expect(() => validateSoundPack({ ...valid, cues: { start: { ...valid.cues.start!, end: 10 } } })).toThrow('재생 구간');
  expect(() => validateSoundLibrary({ ...emptySoundLibrary(), packs: Array.from({ length: SOUND_LIMITS.packs + 1 }, (_, i) => ({ ...valid, id: `p-${i}` })) })).toThrow('최대 20개');

  const fiveMb = 5 * 1024 * 1024;
  const packA: SoundPack = { id: 'big-a', name: '팩A', clips: Array.from({ length: 7 }, (_, i) => clipOfSize(`a-${i}`, fiveMb)), cues: {} };
  const packB: SoundPack = { id: 'big-b', name: '팩B', clips: Array.from({ length: 6 }, (_, i) => clipOfSize(`b-${i}`, fiveMb)), cues: {} };
  expect(libraryBytes({ packs: [packA, packB] })).toBe(13 * fiveMb);
  expect(libraryBytes({ packs: [packA, packB] }, 'big-a')).toBe(6 * fiveMb);
  expect(() => validateSoundLibrary({ ...emptySoundLibrary(), packs: [packA, packB] })).toThrow('60MB');

  expect(clampDurationDisplay(2.345678)).toBe(2.345);
  expect(isValidCueRange({ start: 0, end: clampDurationDisplay(2.345678) }, { duration: 2.345678 })).toBe(true);
  expect(isValidCueRange({ start: 0, end: 2.346 }, { duration: 2.345678 })).toBe(false);
});

test('unlock 3s idle suspend does not cut off a play decoding during unlock resume', async () => {
  vi.useFakeTimers();
  const { player, context } = fakeAudio();
  context.state = 'suspended';
  let finishResume!: () => void;
  let finishDecode!: (v: { duration: number }) => void;
  context.resume.mockImplementation(() => new Promise<void>(resolve => { finishResume = () => { context.state = 'running'; resolve(); }; }));
  context.decodeAudioData.mockImplementation(() => new Promise(resolve => { finishDecode = resolve; }));

  player.unlock();
  const pending = player.play(pack().clips[0], pack().cues.start!, 0.7, true);
  finishResume();
  await Promise.resolve();
  await Promise.resolve();
  await vi.advanceTimersByTimeAsync(3500);
  expect(context.suspend).not.toHaveBeenCalled();

  finishDecode({ duration: 2 });
  expect(await pending).toBe(true);
  await vi.advanceTimersByTimeAsync(3500);
  expect(context.suspend).not.toHaveBeenCalled();
  await player.dispose();
});

test('rapid preview switching marks superseded play cancelled while decode failure marks failed', async () => {
  const { player, context } = fakeAudio();
  let finishA!: (v: { duration: number }) => void;
  let finishB!: (v: { duration: number }) => void;
  context.decodeAudioData
    .mockImplementationOnce(() => new Promise(resolve => { finishA = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { finishB = resolve; }))
    .mockRejectedValueOnce(new Error('corrupt'));
  const [cA, cB, cC] = [clipOfSize('a', 3), clipOfSize('b', 6), clipOfSize('c', 9)];
  const pA = player.play(cA, { clipId: 'a', start: 0, end: 1, volume: 1 }, 0.8);
  const pB = player.play(cB, { clipId: 'b', start: 0, end: 1, volume: 1 }, 0.8);
  finishA({ duration: 2 });
  expect(await pA).toBe(false);
  expect(player.lastOutcome).toBe('cancelled');
  finishB({ duration: 2 });
  expect(await pB).toBe(true);
  expect(player.lastOutcome).toBe('played');

  expect(await player.play(cC, { clipId: 'c', start: 0, end: 1, volume: 1 }, 0.8)).toBe(false);
  expect(player.lastOutcome).toBe('failed');
  await player.dispose();
});

test('sound player keeps 10-clip LRU cache, updates volume live, guards NaN, and ramps fades', async () => {
  const sources: unknown[] = [];
  const param = { value: 0, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), cancelScheduledValues: vi.fn(), setTargetAtTime: vi.fn() };
  const gain = { gain: param, connect: vi.fn().mockReturnThis(), disconnect: vi.fn() };
  const context = {
    state: 'running', currentTime: 5, destination: {},
    resume: vi.fn(async () => {}), suspend: vi.fn(async () => {}), close: vi.fn(async () => {}),
    decodeAudioData: vi.fn(async () => ({ duration: 2 })), createGain: () => gain,
    createBufferSource: () => { const s = { buffer: null, loop: false, loopStart: 0, loopEnd: 0, start: vi.fn(), stop: vi.fn(), disconnect: vi.fn(), connect: () => gain }; sources.push(s); return s; },
  };
  const player = createSoundPlayer(() => context as unknown as AudioContext);
  const clips = Array.from({ length: 11 }, (_, i) => clipOfSize(`lru-${i}`, 3 + i * 3));
  for (let i = 0; i < 10; i++) expect(await player.play(clips[i], { clipId: clips[i].id, start: 0, end: 1, volume: 1 }, 0.8)).toBe(true);
  expect(context.decodeAudioData).toHaveBeenCalledTimes(10);
  expect(await player.play(clips[0], { clipId: clips[0].id, start: 0, end: 1, volume: 1 }, 0.8)).toBe(true);
  expect(context.decodeAudioData).toHaveBeenCalledTimes(10);
  expect(await player.play(clips[10], { clipId: clips[10].id, start: 0, end: 1, volume: 1 }, 0.8)).toBe(true);
  expect(context.decodeAudioData).toHaveBeenCalledTimes(11);
  expect(await player.play(clips[0], { clipId: clips[0].id, start: 0, end: 1, volume: 1 }, 0.8)).toBe(true);
  expect(context.decodeAudioData).toHaveBeenCalledTimes(11);
  expect(await player.play(clips[1], { clipId: clips[1].id, start: 0, end: 1, volume: 1 }, 0.8)).toBe(true);
  expect(context.decodeAudioData).toHaveBeenCalledTimes(12);

  expect(param.setValueAtTime).toHaveBeenCalled();
  expect(param.linearRampToValueAtTime).toHaveBeenCalled();
  const countBefore = sources.length;
  player.setVolume(0.4);
  expect(sources).toHaveLength(countBefore);
  expect(param.setTargetAtTime).toHaveBeenLastCalledWith(0.4, 5, 0.015);
  player.setVolume(Number.NaN);
  expect(param.setTargetAtTime).toHaveBeenLastCalledWith(0, 5, 0.015);
  expect(await player.play(clips[0], { clipId: clips[0].id, start: 0, end: 1, volume: Number.NaN }, Number.NaN)).toBe(true);
  expect(param.linearRampToValueAtTime).toHaveBeenCalledWith(0, expect.any(Number));
  await player.dispose();
});

test('soundImport validates filenames, prefers OfflineAudioContext, clamps 0.25s drift, and sanitizes export names', async () => {
  const decodeAudioData = vi.fn(async () => ({ duration: 1.85 } as AudioBuffer));
  vi.stubGlobal('OfflineAudioContext', class { decodeAudioData = decodeAudioData; });

  await expect(importSoundFile(new File([new Uint8Array([1, 2, 3])], 'wav'))).rejects.toThrow('MP3, WAV');
  const trimmed = await importSoundFile(new File([new Uint8Array([1, 2, 3])], '   .wav'));
  expect(trimmed.name).toBe('새 소리');
  expect(decodeAudioData).toHaveBeenCalledOnce();

  const payload = {
    format: 'molliplog-sound-pack', version: 1,
    pack: { id: 'old', name: '드리프트', clips: [{ id: 'c1', name: '클립', mime: 'audio/wav', bytes: 3, duration: 2.0, data: 'AAAA' }], cues: { start: { clipId: 'c1', start: 0.2, end: 2.0, volume: 1 } } },
  };
  const imported = await importSoundPack(new File([JSON.stringify(payload)], 'p.json'));
  expect(imported.clips[0].duration).toBe(1.85);
  expect(imported.cues.start?.end).toBe(1.85);

  payload.pack.clips[0].duration = 2.5;
  await expect(importSoundPack(new File([JSON.stringify(payload)], 'bad.json'))).rejects.toThrow('길이 정보');

  expect(safeSoundExportName('나의 목소리')).toBe('나의 목소리.molli-sound.json');
  expect(safeSoundExportName('CON')).toBe('sound-CON.molli-sound.json');
  expect(safeSoundExportName('nul...')).toBe('sound-nul.molli-sound.json');
});
