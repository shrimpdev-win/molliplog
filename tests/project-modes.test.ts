import { expect, test } from 'vitest';
import { MIN } from '../src/lib/time';
import { mergeMany } from '../src/lib/merge';
import { parseBackup, sanitize, validateBackup } from '../src/lib/storage';
import { createTimer, initialData, withCuteDefaults } from '../src/state/defaults';
import { reducer, toData } from '../src/state/reducer';
import type { State } from '../src/state/types';

const at = 1_000_000;
const fixture = (): State => ({ ...initialData(), events: [] });

test('changing a project mode records only measured work, resets its timers, and leaves others alone', () => {
  let state = fixture();
  const id = state.timers[1].id;
  state = reducer(state, { type: 'start', id, now: at });
  state = reducer(state, { type: 'pause', id, now: at + MIN });
  state = reducer(state, { type: 'start', id, now: at + 3 * MIN });
  const other = state.timers[0];
  state = reducer(state, { type: 'updateProject', id: 'p-dev', patch: { timerKind: 'countdown', countdownMin: 40 }, now: at + 4 * MIN });
  expect(state.timers[1]).toMatchObject({ kind: 'countdown', duration: 40 * MIN, name: '스탑워치', running: false, elapsed: 0, laps: [] });
  expect(state.timers[0]).toBe(other);
  expect(state.sessions).toHaveLength(1);
  expect(state.sessions[0]).toMatchObject({ kind: 'stopwatch', name: '스탑워치', projectId: 'p-dev', duration: 2 * MIN });
  expect(state.sessions[0].segments).toHaveLength(2);
  expect(() => validateBackup(toData(state))).not.toThrow();
});

test('new timers and moves inherit project mode without duplicating old work', () => {
  let state = reducer(fixture(), { type: 'updateProject', id: 'p-etc', patch: { timerKind: 'countdown', countdownMin: 30 }, now: at });
  const id = state.timers[1].id;
  state = reducer(state, { type: 'start', id, now: at });
  state = reducer(state, { type: 'updateTimer', id, patch: { projectId: 'p-etc' }, now: at + MIN });
  expect(state.sessions).toHaveLength(1);
  expect(state.sessions[0]).toMatchObject({ projectId: 'p-dev', kind: 'stopwatch', duration: MIN });
  expect(state.timers[1]).toMatchObject({ projectId: 'p-etc', kind: 'countdown', duration: 30 * MIN, running: false });
  state = reducer(state, { type: 'addTimer', timer: createTimer('pomodoro', '사용자 이름', 'p-etc') });
  expect(state.timers.at(-1)).toMatchObject({ kind: 'countdown', duration: 30 * MIN, name: '사용자 이름' });
});

test('changing countdown length commits pending time once and zero cannot start', () => {
  let state = fixture();
  const id = state.timers[2].id;
  state.timers[2].track = true;
  state = reducer(state, { type: 'start', id, now: at });
  state = reducer(state, { type: 'updateProject', id: 'p-etc', patch: { timerKind: 'countdown', countdownMin: 0 }, now: at + 20_000 });
  state = reducer(state, { type: 'start', id, now: at + 25_000 });
  state = reducer(state, { type: 'tick', now: at + MIN });
  expect(state.timers[2]).toMatchObject({ duration: 0, running: false, elapsed: 0 });
  expect(state.sessions.map(s => s.duration)).toEqual([20_000]);
  expect(state.events).toHaveLength(0);
});

test.each(['pomodoro', 'stopwatch'] as const)('zero-minute countdown settings survive a round trip through %s mode', kind => {
  let state = reducer(fixture(), { type: 'updateProject', id: 'p-etc', patch: { countdownMin: 0 }, now: at });
  state = reducer(state, { type: 'updateProject', id: 'p-etc', patch: { timerKind: kind }, now: at });
  const restored = parseBackup(JSON.stringify(toData(state)));
  expect(restored.timers[2]).toMatchObject({ kind, duration: 0 });
  state = reducer({ ...restored, events: [] }, { type: 'updateProject', id: 'p-etc', patch: { timerKind: 'countdown' }, now: at });
  expect(state.timers[2]).toMatchObject({ kind: 'countdown', duration: 0 });
});

test('mode changes preserve confirmed program time and manual pause', () => {
  let state = reducer(fixture(), { type: 'updateProject', id: 'p-dev', patch: { focusProgram: 'Code.exe' }, now: at });
  const id = state.timers[1].id;
  state = reducer(state, { type: 'start', id, now: at });
  state.timers[1] = { ...state.timers[1], elapsed: 1000, segments: [{ start: at, end: at + 1000 }] };
  state = reducer(state, { type: 'updateProject', id: 'p-dev', patch: { timerKind: 'pomodoro' }, now: at + MIN });
  expect(state.sessions.map(s => s.duration)).toEqual([1000]);
  expect(state.timers[1]).toMatchObject({ running: false, elapsed: 0, programGate: undefined });
  state = reducer(state, { type: 'start', id, now: at + MIN });
  expect(state.timers[1]).toMatchObject({ running: true, startedAt: null, programGate: { active: false } });
});

test('project modes survive backup and remote changes settle local work', () => {
  const local = fixture();
  const id = local.timers[1].id;
  const remote = reducer(local, { type: 'updateProject', id: 'p-dev', patch: { timerKind: 'countdown', countdownMin: 8, flow: true }, now: at });
  const backup = parseBackup(JSON.stringify(toData(remote)));
  expect(backup.projects[0]).toMatchObject({ timerKind: 'countdown', countdownMin: 8, flow: true });
  local.timers[1] = { ...local.timers[1], elapsed: MIN, sessionStart: at, segments: [{ start: at, end: at + MIN }] };
  const merged = mergeMany(toData(local), [{ id: 'remote', data: backup }]);
  expect(merged.data.timers.find(t => t.id === id)).toMatchObject({ kind: 'countdown', duration: 8 * MIN, elapsed: 0 });
  expect(merged.data.sessions.map(s => s.duration)).toEqual([MIN]);
  expect(() => validateBackup(merged.data)).not.toThrow();
});

test('invalid modes are rejected and recovery drops invalid settings', () => {
  const data = initialData();
  Object.assign(data.projects[0], { timerKind: 'invalid', countdownMin: -1, flow: 'yes' });
  expect(() => validateBackup(data)).toThrow();
  const recovered = sanitize(data).projects[0];
  expect(recovered.timerKind).toBeUndefined();
  expect(recovered.countdownMin).toBeUndefined();
  expect(recovered.flow).toBeUndefined();
});

test('old default countdown names migrate without changing custom names or saved records', () => {
  const data = initialData();
  data.timers[2].name = '15분 타이머'; data.timers[2].duration = 40 * MIN;
  data.timers.push(createTimer('countdown', '회의 준비', 'p-etc'));
  const migrated = withCuteDefaults(data);
  expect(migrated.timers[2].name).toBe('타이머');
  expect(migrated.timers[3].name).toBe('회의 준비');
  expect(migrated.sessions).toBe(data.sessions);
});
