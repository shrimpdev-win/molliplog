import { expect, test } from 'vitest';
import { parseBackup } from '../src/lib/storage';
import { HOUR, MIN } from '../src/lib/time';
import { createTimer, initialData } from '../src/state/defaults';
import { reducer, toData } from '../src/state/reducer';
import { bucketize, liveSessions, overlapMs, totalIn } from '../src/state/selectors';
import type { Session, State } from '../src/state/types';

const midnight = new Date('2026-10-27T00:00:00+09:00').getTime();

function stopwatch(): State {
  const data = initialData();
  const timer = { ...createTimer('stopwatch', '자정 작업', data.projects[0].id), id: 'timer' };
  return { ...data, timers: [timer], activeId: timer.id, events: [] };
}

test('yesterday paused work never migrates into today while waiting or saving', () => {
  let state = reducer(stopwatch(), { type: 'start', id: 'timer', now: midnight - HOUR });
  state = reducer(state, { type: 'pause', id: 'timer', now: midnight });
  for (const now of [midnight + HOUR, midnight + 12 * HOUR, midnight + 48 * HOUR]) {
    const live = liveSessions(state, now);
    expect(totalIn(live, midnight - 24 * HOUR, midnight)).toBe(HOUR);
    expect(totalIn(live, midnight, midnight + 24 * HOUR)).toBe(0);
    expect(live[0].end).toBe(midnight);
  }
  state = reducer(state, { type: 'saveStopwatch', id: 'timer', now: midnight + 12 * HOUR });
  expect(totalIn(state.sessions, midnight, midnight + 24 * HOUR)).toBe(0);
  expect(totalIn(state.sessions, midnight - 24 * HOUR, midnight)).toBe(HOUR);
});

test('midnight and hour buckets contain only the actual work intervals', () => {
  let state = reducer(stopwatch(), { type: 'start', id: 'timer', now: midnight - 30 * MIN });
  state = reducer(state, { type: 'pause', id: 'timer', now: midnight - 10 * MIN });
  state = reducer(state, { type: 'start', id: 'timer', now: midnight + 20 * MIN });
  const now = midnight + 50 * MIN;
  const live = liveSessions(state, now);
  expect(bucketize(live, [midnight - HOUR, midnight, midnight + HOUR])).toEqual([20 * MIN, 30 * MIN]);
  expect(totalIn(live, midnight - 10 * MIN, midnight + 20 * MIN)).toBe(0);
  state = reducer(state, { type: 'saveStopwatch', id: 'timer', now });
  const restored = parseBackup(JSON.stringify(toData(state)));
  expect(bucketize(restored.sessions, [midnight - HOUR, midnight, midnight + HOUR])).toEqual([20 * MIN, 30 * MIN]);
});

test('live bounded timers never report work after the deadline', () => {
  const state = stopwatch();
  state.timers[0] = { ...state.timers[0], kind: 'countdown', duration: MIN };
  const running = reducer(state, { type: 'start', id: 'timer', now: midnight });
  const live = liveSessions(running, midnight + 24 * HOUR);
  expect(live[0]).toMatchObject({ start: midnight, end: midnight + MIN, duration: MIN });
  expect(totalIn(live, midnight + MIN, midnight + HOUR)).toBe(0);
});

test('a continuous interval is split exactly at range boundaries', () => {
  const session: Session = {
    id: 's', name: '작업', projectId: 'p', kind: 'manual',
    start: midnight - 15 * MIN, end: midnight + 45 * MIN, duration: HOUR,
    segments: [{ start: midnight - 15 * MIN, end: midnight + 45 * MIN }],
  };
  expect(bucketize([session], [midnight - HOUR, midnight, midnight + HOUR])).toEqual([15 * MIN, 45 * MIN]);
  expect(overlapMs(session, midnight + HOUR, midnight)).toBe(0);
});

test('existing version 1 sessions without work intervals retain proportional attribution', () => {
  const session: Session = {
    id: 'legacy', name: '과거 기록', projectId: 'p', kind: 'stopwatch',
    start: midnight - HOUR, end: midnight + HOUR, duration: HOUR,
  };
  expect(bucketize([session], [midnight - HOUR, midnight, midnight + HOUR])).toEqual([30 * MIN, 30 * MIN]);
});

test('untracked timers and pomodoro breaks do not become live work records', () => {
  const state = stopwatch();
  state.timers[0] = { ...state.timers[0], elapsed: MIN, sessionStart: midnight, track: false };
  expect(liveSessions(state, midnight + MIN)).toEqual([]);
  state.timers[0] = { ...state.timers[0], kind: 'pomodoro', phase: 'short', track: true };
  expect(liveSessions(state, midnight + MIN)).toEqual([]);
});
