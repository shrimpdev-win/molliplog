import { afterEach, describe, expect, test, vi } from 'vitest';
import { initialData } from '../src/state/defaults';
import { reducer, toData } from '../src/state/reducer';
import { loadData, parseBackup, sanitize, saveData, STORAGE_KEY, validateBackup } from '../src/lib/storage';
import { MIN } from '../src/lib/time';
import type { Data, State } from '../src/state/types';

afterEach(() => vi.unstubAllGlobals());

test('mini scale persists through backups and old settings keep their default size', () => {
  const data = initialData();
  for (const miniScale of [50, 70, 100, 150, 200]) {
    data.settings.miniScale = miniScale;
    expect(parseBackup(JSON.stringify(data)).settings.miniScale).toBe(miniScale);
  }
  delete data.settings.miniScale;
  expect(parseBackup(JSON.stringify(data))).toEqual(data);
});

test.each([0, 49, 201, 250, 85.5, '80', null])('rejects invalid mini scale %j and safely limits recovered sizes', (miniScale) => {
  const data = initialData();
  Object.assign(data.settings, { miniScale });
  expect(() => validateBackup(data)).toThrow();
  const recovered = sanitize(data).settings.miniScale ?? 100;
  expect(recovered).toBeGreaterThanOrEqual(50);
  expect(recovered).toBeLessThanOrEqual(200);
});

test('mini layout survives backup round trips and invalid layouts are rejected', () => {
  const data = initialData();
  for (const miniLayout of ['classic', 'balanced', 'companion'] as const) {
    data.settings.miniLayout = miniLayout;
    expect(parseBackup(JSON.stringify(data)).settings.miniLayout).toBe(miniLayout);
  }
  Object.assign(data.settings, { miniLayout: 'unknown-layout' });
  expect(() => validateBackup(data)).toThrow();
  expect(sanitize(data).settings.miniLayout).toBeUndefined();
});

test('startup mode survives backups while old settings remain compatible', () => {
  const data = initialData();
  for (const startupMode of ['normal', 'mini'] as const) {
    data.settings.startupMode = startupMode;
    expect(parseBackup(JSON.stringify(data)).settings.startupMode).toBe(startupMode);
  }
  delete data.settings.startupMode;
  expect(parseBackup(JSON.stringify(data))).toEqual(data);
});

test.each(['unknown', true, null])('invalid startup mode %j is rejected in backups and discarded during recovery', (startupMode) => {
  const data = initialData();
  Object.assign(data.settings, { startupMode });
  expect(() => validateBackup(data)).toThrow();
  expect(sanitize(data).settings.startupMode).toBeUndefined();
});

function storage(raw: string | null = null) {
  const memory = new Map<string, string>(raw === null ? [] : [[STORAGE_KEY, raw]]);
  const api = { getItem: vi.fn((key: string) => memory.get(key) ?? null), setItem: vi.fn((key: string, value: string) => memory.set(key, value)) };
  vi.stubGlobal('localStorage', api);
  return { memory, api };
}

test('existing version 1 data round-trips without loss', () => {
  const data = initialData();
  data.timers[2].duration = 1441 * MIN;
  data.sessions.push({ id: 'legacy', name: '지난 작업', projectId: data.projects[0].id, kind: 'manual', start: 1000, end: 61_000, duration: MIN });
  expect(parseBackup(JSON.stringify(data))).toEqual(data);
});

describe('reject invalid backups before replacement', () => {
  test.each([null, [], {}, { version: 2 }, { version: 1 }])('invalid structure %j', (input) => {
    expect(() => validateBackup(input)).toThrow();
  });
  const mutations: [string, (data: Data) => void][] = [
    ['duplicate timer ID', (d) => { d.timers[1].id = d.timers[0].id; }],
    ['blank project ID', (d) => { d.projects[0].id = ''; }],
    ['dangling project', (d) => { d.timers[0].projectId = 'missing'; }],
    ['invalid active ID', (d) => { d.activeId = 'missing'; }],
    ['non-finite elapsed', (d) => { d.timers[0].elapsed = Infinity; }],
    ['invalid running date', (d) => { Object.assign(d.timers[0], { running: true, startedAt: Infinity, sessionStart: 0 }); }],
    ['out-of-range date', (d) => { d.timers[0].sessionStart = 9e15; }],
    ['unsorted laps', (d) => { d.timers[0].laps = [1000, 500]; }],
    ['inconsistent intervals', (d) => { d.timers[0].segments = [{ start: 1000, end: 2000 }]; }],
    ['invalid settings', (d) => { d.settings.focusMin = 0; }],
  ];
  test.each(mutations)('%s', (_, mutate) => {
    const data = initialData();
    mutate(data);
    expect(() => validateBackup(data)).toThrow();
    const before: State = { ...initialData(), events: [] };
    expect(reducer(before, { type: 'replace', data })).toBe(before);
  });
  test('rejects session duration beyond its range and overlapping segments', () => {
    const data = initialData();
    const session = { id: 's', name: '작업', projectId: data.projects[0].id, kind: 'manual' as const, start: 1000, end: 5000, duration: 5000 };
    data.sessions = [session];
    expect(() => validateBackup(data)).toThrow();
    data.sessions = [{ ...session, duration: 4000, segments: [{ start: 1000, end: 3500 }, { start: 3000, end: 4500 }] }];
    expect(() => validateBackup(data)).toThrow();
  });
  test('JSON exponent overflow cannot enter the app', () => {
    const json = JSON.stringify(initialData()).replace('"elapsed":0', '"elapsed":1e309');
    expect(() => parseBackup(json)).toThrow();
  });
});

test('malformed local data is retained and saving starts blocked', () => {
  const { memory, api } = storage('{broken');
  const result = loadData();
  expect(result.error).not.toBeNull();
  expect(result.raw).toBe('{broken');
  expect(memory.get(STORAGE_KEY)).toBe('{broken');
  expect(api.setItem).not.toHaveBeenCalled();
});

test('storage security errors and quota failures are explicit and retryable', () => {
  const { api } = storage();
  api.getItem.mockImplementation(() => { throw new Error('SecurityError'); });
  expect(loadData().error).not.toBeNull();
  api.setItem.mockImplementationOnce(() => { throw new Error('QuotaExceededError'); });
  expect(saveData(initialData())).not.toBeNull();
  expect(saveData(initialData())).toBeNull();
});

test('recovery sanitizer repairs IDs, finite values and fallback project references', () => {
  const data = initialData();
  data.projects = [{ id: 'custom', name: '사용자 프로젝트', color: '#123456' }];
  data.timers = [];
  const recovered = sanitize(data);
  expect(recovered.timers.every((t) => t.projectId === 'custom')).toBe(true);
  data.timers = initialData().timers;
  data.timers[1].id = data.timers[0].id;
  data.timers[0].elapsed = Infinity;
  data.timers[0].laps = [NaN, -1, 10, 5, Infinity];
  const repaired = sanitize(data);
  expect(new Set(repaired.timers.map((t) => t.id)).size).toBe(3);
  expect(repaired.timers[0].elapsed).toBe(0);
  expect(repaired.timers[0].laps).toEqual([10]);
  expect(sanitize(repaired)).toEqual(repaired);
});

test('paused, running and saved interval data survive JSON and strict validation', () => {
  let state: State = { ...initialData(), events: [] };
  const id = state.timers.find((t) => t.kind === 'stopwatch')!.id;
  state = reducer(state, { type: 'start', id, now: 1_000_000 });
  state = reducer(state, { type: 'pause', id, now: 1_060_000 });
  expect(parseBackup(JSON.stringify(toData(state)))).toEqual(toData(state));
  state = reducer(state, { type: 'start', id, now: 2_000_000 });
  expect(parseBackup(JSON.stringify(toData(state)))).toEqual(toData(state));
  state = reducer(state, { type: 'saveStopwatch', id, now: 2_060_000 });
  expect(parseBackup(JSON.stringify(toData(state)))).toEqual(toData(state));
  expect(state.sessions[0].duration).toBe(2 * MIN);
});

test('recovery normalization always produces a valid backup at timer boundaries', () => {
  const cases = [
    { running: false, elapsed: 60_000, sessionStart: null },
    { running: true, elapsed: 60_000, startedAt: 10_000, sessionStart: 20_000 },
    { running: true, startedAt: 20_000, sessionStart: 10_000, segments: [{ start: 0, end: 15_000 }, { start: 18_000, end: 25_000 }] },
    { running: false, sessionStart: null, segments: [{ start: 0, end: 2000 }] },
    { round: Number.MAX_VALUE, elapsed: -1, sessionStart: Infinity, laps: [Infinity] },
  ];
  for (const patch of cases) {
    const data = initialData();
    Object.assign(data.timers[0], patch);
    const recovered = sanitize(data);
    expect(() => validateBackup(recovered)).not.toThrow();
    expect(sanitize(recovered)).toEqual(recovered);
  }
});

test('recovery enum fields never coerce JSON objects or arrays into strings', () => {
  for (const invalid of [{ toString: 1 }, { toString: null, valueOf: 2 }, ['pomodoro']]) {
    const data = initialData();
    Object.assign(data.timers[0], { kind: invalid });
    Object.assign(data.timers[1], { phase: invalid });
    Object.assign(data.settings, { theme: invalid, focusSound: invalid });
    data.sessions = [{ id: 's', name: '', projectId: data.projects[0].id, kind: 'manual', start: 0, end: MIN, duration: MIN }];
    Object.assign(data.sessions[0], { kind: invalid });
    const recovered = sanitize(JSON.parse(JSON.stringify(data)));
    expect(recovered.timers).toHaveLength(2);
    expect(recovered.timers[0].phase).toBe('focus');
    expect(recovered.sessions[0].kind).toBe('manual');
    expect(() => validateBackup(recovered)).not.toThrow();
  }
});

test('500 fixed-seed malformed JSON inputs recover to valid, stable, round-trippable data', () => {
  let seed = 0x04b0_2026;
  const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 0x1_0000_0000; };
  const pick = <T,>(values: readonly T[]): T => values[Math.floor(random() * values.length)];
  const invalid = [null, {}, { toString: 1 }, ['focus'], '', false, true, -1, 0, 1, 8.64e15, -8.64e15, 9e15, -9e15, Number.MAX_VALUE] as const;
  const boundaries = [-9e15, -8.64e15, -1, 0, 1, 1000, 60_000, 8.64e15, 9e15];
  const segments = () => Array.from({ length: Math.floor(random() * 5) }, () => ({ start: pick(boundaries), end: pick(boundaries) }));
  for (let index = 0; index < 500; index += 1) {
    const data = initialData();
    const timer = data.timers[0];
    Object.assign(timer, {
      kind: pick(['pomodoro', 'stopwatch', 'countdown', ...invalid]), phase: pick(['focus', 'short', 'long', ...invalid]),
      elapsed: pick(invalid), duration: pick(invalid), round: pick(invalid), running: pick([true, false]),
      startedAt: pick(boundaries), sessionStart: pick([null, ...boundaries]),
      segments: random() < 0.75 ? segments() : undefined, laps: [pick(invalid), pick(invalid)],
      phaseDuration: pick(invalid), pomodoro: pick(invalid), flow: pick(invalid), overtimeNotified: pick(invalid),
    });
    data.sessions = [{ id: 's', name: '', projectId: data.projects[0].id, kind: 'manual', start: pick(boundaries), end: pick(boundaries), duration: pick(boundaries) }];
    Object.assign(data.sessions[0], { kind: pick(['manual', ...invalid]), segments: random() < 0.75 ? segments() : undefined, tags: [pick(invalid)], laps: [pick(invalid)] });
    Object.assign(data.settings, { theme: pick(['light', 'dark', ...invalid]), focusSound: pick(['rain', ...invalid]), focusMin: pick(invalid), focusVolume: pick(invalid) });
    const recovered = sanitize(JSON.parse(JSON.stringify(data)));
    expect(() => validateBackup(recovered), `seed case ${index}`).not.toThrow();
    expect(sanitize(recovered), `stable case ${index}`).toEqual(recovered);
    expect(parseBackup(JSON.stringify(recovered)), `round-trip case ${index}`).toEqual(recovered);
  }
});

test('whitelists timer pomodoro fields, bounds history entries, and handles missing localStorage', () => {
  const data = initialData();
  Object.assign(data.timers[0], {
    pomodoro: { focusMin: 25, shortMin: 5, longMin: 15, longEvery: 4, extra: 'drop-me' },
  });
  const validated = validateBackup(data);
  expect(validated.timers[0].pomodoro).toEqual({ focusMin: 25, shortMin: 5, longMin: 15, longEvery: 4 });
  expect('extra' in (validated.timers[0].pomodoro as unknown as Record<string, unknown>)).toBe(false);

  const malformed = initialData() as unknown as Record<string, unknown>;
  malformed.history = [
    { id: 'ok', at: 1000, action: 'settings', changes: [{ collection: 'settings', key: 'settings', after: { theme: 'dark' } }] },
    { id: '', at: 'bad', action: 123, changes: null },
    { id: 'ok', at: 2000, action: 'dup', changes: [] },
  ];
  const recovered = sanitize(malformed);
  expect(recovered.history).toHaveLength(1);
  expect(() => validateBackup(recovered)).not.toThrow();

  vi.stubGlobal('localStorage', undefined);
  const loaded = loadData();
  expect(loaded.error).toBeNull();
  expect(loaded.raw).toBeNull();
});

test('normalize preserves ignoreGate direct-running timers on program-gated projects across save/load round trips', () => {
  const data = initialData();
  data.projects[0].focusPrograms = ['Code.exe'];
  const started = reducer({ ...data, events: [] }, {
    type: 'start',
    id: data.timers[0].id,
    now: 2_000_000,
    ignoreGate: true,
  });
  const saved = toData(started);
  for (const candidate of [saved, validateBackup(saved), sanitize(saved), parseBackup(JSON.stringify(saved))]) {
    expect(candidate.timers[0]).toMatchObject({ running: true, startedAt: 2_000_000 });
    expect(candidate.timers[0].programGate).toBeUndefined();
  }
});
