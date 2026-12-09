import { expect, test } from 'vitest';
import { parseBackup } from '../src/lib/storage';
import { MIN } from '../src/lib/time';
import { createTimer, initialData } from '../src/state/defaults';
import { reducer, toData } from '../src/state/reducer';
import { displayClock, liveSessions, targetOf } from '../src/state/selectors';
import type { State } from '../src/state/types';

const origin = new Date('2026-10-27T09:00:00').getTime();
function fixture(): State {
  const data = initialData();
  const timer = { ...createTimer('pomodoro', '초과 집중', data.projects[0].id), id: 'timer', flow: true };
  return { ...data, timers: [timer], activeId: timer.id, settings: { ...data.settings, focusMin: 1 }, events: [] };
}
const start = (state: State, now = origin) => reducer(state, { type: 'start', id: 'timer', now });

test('flow reaches its deadline once and continues counting actual work', () => {
  let state = start(fixture());
  state = reducer(state, { type: 'tick', now: origin + MIN });
  expect(state.timers[0]).toMatchObject({ phase: 'focus', running: true, overtimeNotified: true });
  expect(state.sessions).toEqual([]);
  expect(state.events).toHaveLength(1);
  expect(displayClock(state.timers[0], state.settings, origin + MIN)).toBe('+00:00');
  expect(reducer(state, { type: 'tick', now: origin + 2 * MIN })).toBe(state);
  expect(displayClock(state.timers[0], state.settings, origin + 2 * MIN + 1000)).toBe('+01:01');
  expect(liveSessions(state, origin + 2 * MIN)[0].duration).toBe(2 * MIN);
});

test('finishing flow records overtime and automatically starts the configured break', () => {
  let state = start(fixture());
  state = reducer(state, { type: 'tick', now: origin + MIN });
  state = reducer(state, { type: 'skip', id: 'timer', now: origin + 3 * MIN });
  expect(state.sessions[0]).toMatchObject({ duration: 3 * MIN, pomodoroCompleted: true, segments: [{ start: origin, end: origin + 3 * MIN }] });
  expect(state.timers[0]).toMatchObject({ phase: 'short', running: true, round: 1, overtimeNotified: false });
  expect(state.events).toHaveLength(1);
});

test('pause at the flow deadline pauses immediately and resumed flow excludes the pause', () => {
  let state = start(fixture());
  state = reducer(state, { type: 'pause', id: 'timer', now: origin + MIN });
  expect(state.timers[0]).toMatchObject({ running: false, phase: 'focus', elapsed: MIN, overtimeNotified: true });
  state = start(state, origin + 10 * MIN);
  state = reducer(state, { type: 'skip', id: 'timer', now: origin + 11 * MIN });
  expect(state.sessions[0].duration).toBe(2 * MIN);
  expect(state.sessions[0].segments).toEqual([{ start: origin, end: origin + MIN }, { start: origin + 10 * MIN, end: origin + 11 * MIN }]);
  expect(state.events).toHaveLength(1);
});

test('selecting a break during flow preserves all work and the explicitly selected phase', () => {
  let state = start(fixture());
  state = reducer(state, { type: 'setPhase', id: 'timer', phase: 'long', now: origin + 2 * MIN });
  expect(state.sessions[0].duration).toBe(2 * MIN);
  expect(state.timers[0]).toMatchObject({ phase: 'long', running: false, round: 1 });
  expect(state.events).toHaveLength(1);
});

test('flow disabling cannot discard overtime from the current run', () => {
  let state = start(fixture());
  state = reducer(state, { type: 'updateTimer', id: 'timer', now: origin + 2 * MIN, patch: { flow: false } });
  expect(state.timers[0].flow).toBe(true);
  state = reducer(state, { type: 'skip', id: 'timer', now: origin + 3 * MIN });
  expect(state.sessions[0].duration).toBe(3 * MIN);
});

test('flow reset undo freezes work and does not repeat the overtime alert', () => {
  let state = start(fixture());
  const snapshot = state.timers[0];
  state = reducer(state, { type: 'reset', id: 'timer', now: origin + 2 * MIN });
  state = reducer(state, { type: 'restoreTimer', timer: snapshot, resetAt: origin + 2 * MIN, now: origin + 5 * MIN });
  expect(state.timers[0]).toMatchObject({ elapsed: 2 * MIN, running: false, overtimeNotified: true });
  state = start(state, origin + 6 * MIN);
  expect(state.events).toHaveLength(1);
  state = reducer(state, { type: 'skip', id: 'timer', now: origin + 7 * MIN });
  expect(state.sessions.map((s) => s.duration)).toEqual([2 * MIN, MIN]);
});

test('per-timer preset is used while the current phase length stays fixed through edits', () => {
  let state = fixture();
  state.timers[0].flow = false;
  state.timers[0].pomodoro = { focusMin: 2, shortMin: 3, longMin: 4, longEvery: 2 };
  state = start(state);
  expect(targetOf(state.timers[0], state.settings)).toBe(2 * MIN);
  state = reducer(state, { type: 'updateTimer', id: 'timer', now: origin + MIN, patch: { pomodoro: { focusMin: 5, shortMin: 6, longMin: 7, longEvery: 2 } } });
  expect(targetOf(state.timers[0], state.settings)).toBe(2 * MIN);
  state = reducer(state, { type: 'tick', now: origin + 2 * MIN });
  expect(targetOf(state.timers[0], state.settings)).toBe(6 * MIN);
  expect(state.sessions[0].duration).toBe(2 * MIN);
});

test('per-timer long break cadence overrides global settings', () => {
  let state = fixture();
  state.timers[0] = { ...state.timers[0], flow: false, round: 1, pomodoro: { focusMin: 1, shortMin: 2, longMin: 3, longEvery: 2 } };
  state = reducer(start(state), { type: 'tick', now: origin + MIN });
  expect(state.timers[0]).toMatchObject({ phase: 'long', phaseDuration: 3 * MIN, round: 2 });
});

test('stopwatch laps are preserved in its saved session and metadata edits', () => {
  const data = initialData();
  let state: State = { ...data, timers: [{ ...createTimer('stopwatch', '랩 작업', data.projects[0].id), id: 'timer' }], activeId: 'timer', events: [] };
  state = start(state);
  state = reducer(state, { type: 'lap', id: 'timer', now: origin + 10_000 });
  state = reducer(state, { type: 'lap', id: 'timer', now: origin + 20_000 });
  state = reducer(state, { type: 'saveStopwatch', id: 'timer', now: origin + 30_000 });
  const original = state.sessions[0];
  expect(original.laps).toEqual([10_000, 20_000]);
  state = reducer(state, { type: 'updateSession', id: original.id, patch: { note: '회고', tags: ['#개발', '개발', ' 집중 '] } });
  expect(state.sessions[0]).toMatchObject({ note: '회고', tags: ['개발', '집중'], laps: [10_000, 20_000] });
  expect(state.sessions[0].segments).toBe(original.segments);
  state = reducer(state, { type: 'updateSession', id: original.id, rebuild: true, patch: { duration: 15_000 } });
  expect(state.sessions[0].laps).toEqual([]);
});

test('flow preset and its already-delivered notification survive a backup round trip', () => {
  let state = fixture();
  state.timers[0].pomodoro = { focusMin: 1, shortMin: 2, longMin: 3, longEvery: 2 };
  state = reducer(start(state), { type: 'tick', now: origin + 2 * MIN });
  const restored: State = { ...parseBackup(JSON.stringify(toData(state))), events: [] };
  expect(restored.timers[0]).toEqual(state.timers[0]);
  const ticked = reducer(restored, { type: 'tick', now: origin + 3 * MIN });
  expect(ticked.events).toEqual([]);
  expect(displayClock(ticked.timers[0], ticked.settings, origin + 3 * MIN)).toBe('+02:00');
});

test('invalid presets and malformed lap edits cannot create an unloadable state', () => {
  let state = fixture();
  expect(reducer(state, { type: 'updateTimer', id: 'timer', now: origin, patch: { pomodoro: { focusMin: 0, shortMin: 5, longMin: 15, longEvery: 4 } } })).toBe(state);
  state.timers[0] = { ...state.timers[0], kind: 'stopwatch' };
  state = reducer(start(state), { type: 'saveStopwatch', id: 'timer', now: origin + 30_000 });
  state = reducer(state, { type: 'updateSession', id: state.sessions[0].id, patch: { laps: [10_000, 5_000, 7_000, Infinity, 20_000] } });
  expect(state.sessions[0].laps).toEqual([10_000, 20_000]);
  expect(parseBackup(JSON.stringify(toData(state))).sessions[0].laps).toEqual([10_000, 20_000]);
});
