import { expect, test } from 'vitest';
import { createTimer, DEFAULT_SETTINGS, initialData } from '../src/state/defaults';
import { MIN } from '../src/lib/time';
import { timerProof } from '../src/lib/timeProof';
import { validateBackup } from '../src/lib/storage';
import { reducer } from '../src/state/reducer';
import type { Session, State } from '../src/state/types';

const at = (hour: number, minute = 0, day = 7) => new Date(2026, 10, day, hour, minute).getTime();
const focus = () => ({ ...createTimer('pomodoro', '독서', 'p-study'), phaseDuration: 25 * MIN });
const session = (start: number, minutes: number, extra: Partial<Session> = {}): Session => ({
  id: `s-${start}`, name: '독서', kind: 'pomodoro', projectId: 'p-study', start, end: start + minutes * MIN,
  duration: minutes * MIN, ...extra,
});

test('proof measures current focus, excludes pauses, caps normal focus and keeps Flow overtime', () => {
  const timer = { ...focus(), elapsed: 5 * MIN, running: true, startedAt: at(10), sessionStart: at(9, 45) };
  expect(timerProof(timer, DEFAULT_SETTINGS, at(10, 1)).milliseconds).toBe(6 * MIN);
  expect(timerProof({ ...timer, running: false, startedAt: null }, DEFAULT_SETTINGS, at(11)).milliseconds).toBe(5 * MIN);
  expect(timerProof(timer, DEFAULT_SETTINGS, at(11)).milliseconds).toBe(25 * MIN);
  expect(timerProof({ ...timer, flow: true }, DEFAULT_SETTINGS, at(11)).milliseconds).toBe(65 * MIN);
});

test('today proof adds saved focus and current work for this project only', () => {
  const timer = { ...focus(), sessionStart: at(10), running: true, startedAt: at(10) };
  const records = [session(at(8), 25), session(at(9), 25), session(at(8, 0, 6), 100),
    session(at(8, 30), 10, { projectId: 'other' }), session(at(9, 30), 10, { kind: 'stopwatch' }),
    session(at(9, 40), 10, { kind: 'manual' }), session(at(11), 25)];
  expect(timerProof(timer, DEFAULT_SETTINGS, at(10, 5), [{ id: 'p-study', name: '오늘 독서', color: '#000000' }], records))
    .toEqual({ name: '오늘 독서', milliseconds: 55 * MIN, capturedAt: at(10, 5), scope: '오늘 집중 총합' });
});

test.each(['short', 'long'] as const)('a %s break preserves completed focus without adding rest time', phase => {
  const timer = { ...focus(), phase, elapsed: 3 * MIN, running: true, startedAt: at(10), sessionStart: at(9, 57) };
  const proof = timerProof(timer, DEFAULT_SETTINGS, at(10, 5), [], [session(at(9), 25)]);
  expect(proof.milliseconds).toBe(25 * MIN); expect(proof.name).toBe('독서'); expect(proof.scope).toBe('오늘 집중 총합');
});

test('the total survives focus completion, a break, a new round and reset', () => {
  let state: State = { ...initialData(), timers: [focus()], activeId: '', events: [] };
  const id = state.timers[0].id;
  const proof = (now: number) => timerProof(state.timers[0], state.settings, now, state.projects, state.sessions).milliseconds;
  state = reducer(state, { type: 'start', id, now: at(9) });
  expect(proof(at(9, 25))).toBe(25 * MIN);
  state = reducer(state, { type: 'tick', now: at(9, 25) });
  expect(state.timers[0].phase).toBe('short'); expect(proof(at(9, 28))).toBe(25 * MIN);
  state = reducer(state, { type: 'tick', now: at(9, 30) });
  state = reducer(state, { type: 'start', id, now: at(9, 30) });
  expect(proof(at(9, 37))).toBe(32 * MIN);
  state = reducer(state, { type: 'reset', id, now: at(9, 37) });
  expect(proof(at(9, 37))).toBe(32 * MIN);
});

test('work saved mid-phase is not counted twice', () => {
  let state: State = { ...initialData(), timers: [focus()], activeId: '', events: [] };
  const id = state.timers[0].id;
  state = reducer(state, { type: 'start', id, now: at(9) });
  state = reducer(state, { type: 'updateTimer', id, patch: { name: '새 독서 이름' }, now: at(9, 10) });
  expect(state.sessions).toHaveLength(1);
  expect(timerProof(state.timers[0], state.settings, at(9, 16), [], state.sessions).milliseconds).toBe(16 * MIN);
});

test('midnight clips both saved and pending segments and excludes pause gaps', () => {
  const timer = { ...focus(), elapsed: 10 * MIN, sessionStart: at(23, 55, 6), segments: [{ start: at(23, 55, 6), end: at(0, 5) }] };
  const saved = session(at(23, 45, 6), 10, { end: at(0, 10), segments: [
    { start: at(23, 45, 6), end: at(23, 50, 6) }, { start: at(0, 5), end: at(0, 10) },
  ] });
  expect(timerProof(timer, DEFAULT_SETTINGS, at(0, 20), [], [saved]).milliseconds).toBe(10 * MIN);
  const legacy = session(at(23, 45, 6), 20, { end: at(0, 15) });
  expect(timerProof(focus(), DEFAULT_SETTINGS, at(0, 20), [], [legacy]).milliseconds).toBe(10 * MIN);
});

test('program waiting uses measured segments and missing records are never inferred from round counts', () => {
  const timer = { ...focus(), round: 8, track: false, running: true, elapsed: 3 * MIN, sessionStart: at(9),
    programGate: { since: at(10), active: false }, segments: [{ start: at(9), end: at(9, 1) }, { start: at(9, 10), end: at(9, 12) }] };
  expect(timerProof(timer, DEFAULT_SETTINGS, at(11)).milliseconds).toBe(3 * MIN);
});

test.each(['stopwatch', 'countdown'] as const)('%s still captures the current elapsed time', kind => {
  const timer = { ...createTimer(kind, '현재 작업', 'p-study', 20 * MIN), elapsed: 3 * MIN, running: true, startedAt: at(10) };
  const proof = timerProof(timer, DEFAULT_SETTINGS, at(10, 1), [], [session(at(9), 25)]);
  expect(proof).toEqual({ name: '현재 작업', milliseconds: 4 * MIN, capturedAt: at(10, 1) });
});

test('lap export uses a snapshot of recorded stopwatch laps only when enabled', () => {
  const timer = createTimer('stopwatch', '작업', 'p-dev');
  const projects = [{ id: 'p-dev', name: '작업', color: '#112233', captureStopwatchLaps: true }];
  expect(timerProof(timer, DEFAULT_SETTINGS, at(10), projects).laps).toBeUndefined();
  timer.laps = [MIN, 3 * MIN];
  expect(timerProof(timer, DEFAULT_SETTINGS, at(10)).laps).toBeUndefined();
  expect(timerProof({ ...timer, projectId: 'other' }, DEFAULT_SETTINGS, at(10), projects).laps).toBeUndefined();
  expect(timerProof({ ...timer, kind: 'countdown' }, DEFAULT_SETTINGS, at(10), projects).laps).toBeUndefined();
  expect(timerProof({ ...timer, kind: 'pomodoro' }, DEFAULT_SETTINGS, at(10), projects).laps).toBeUndefined();
  const proof = timerProof(timer, DEFAULT_SETTINGS, at(10), projects);
  timer.laps.push(4 * MIN);
  expect(proof.laps).toEqual([MIN, 3 * MIN]);
});

test('the 0.2.39 opt-in migrates onto existing stopwatch projects only and respects explicit choices', () => {
  const old = initialData();
  const legacy = { ...old, settings: { ...old.settings, captureStopwatchLaps: true } };
  const stopwatch = legacy.projects.find(p => p.id === 'p-dev')!;
  delete stopwatch.timerKind;
  const migrated = validateBackup(legacy);
  expect(migrated.settings).not.toHaveProperty('captureStopwatchLaps');
  expect(migrated.projects.filter(p => p.captureStopwatchLaps).map(p => p.id)).toEqual(['p-dev']);
  expect(validateBackup(migrated)).toEqual(migrated);
  stopwatch.captureStopwatchLaps = false;
  expect(validateBackup(legacy).projects.find(p => p.id === 'p-dev')?.captureStopwatchLaps).toBe(false);
});
