import { expect, test } from 'vitest';
import { initialData, createTimer } from '../src/state/defaults';
import { reducer, toData, type Action } from '../src/state/reducer';
import { liveSessions, workElapsed } from '../src/state/selectors';
import { parseBackup } from '../src/lib/storage';
import { MIN } from '../src/lib/time';
import type { Kind, State } from '../src/state/types';

const now = new Date(2026, 9, 30, 9).getTime();
function fixture(kind: Kind = 'pomodoro') {
  const data = initialData();
  data.projects.forEach(p => { p.timerKind = undefined; });
  const timer = { ...createTimer(kind, '개발', data.projects[0].id), id: 't', track: true, duration: 25 * MIN };
  return reducer({ ...data, timers: [timer, { ...createTimer('pomodoro', '예비', data.projects[0].id), id: 'other' }], activeId: 't', events: [] }, { type: 'start', id: 't', now });
}
const roundTrip = (s: State) => ({ ...parseBackup(JSON.stringify(toData(s))), events: [] });

test.each(['reset', 'setPhase', 'removeTimer'] as const)('%s retains unfinished tracked work including pause gaps', (type) => {
  let s = fixture();
  s = reducer(s, { type: 'pause', id: 't', now: now + 3 * MIN });
  s = reducer(s, { type: 'start', id: 't', now: now + 8 * MIN });
  s = reducer(s, { type, id: 't', phase: 'short', now: now + 10 * MIN } as Action);
  expect(s.sessions[0]).toMatchObject({ duration: 5 * MIN, pomodoroCompleted: false, segments: [{ start: now, end: now + 3 * MIN }, { start: now + 8 * MIN, end: now + 10 * MIN }] });
  expect(roundTrip(s).sessions).toEqual(s.sessions);
});

test.each(['pomodoro', 'stopwatch', 'countdown'] as const)('%s splits attribution while preserving clock, gaps, and total', (kind) => {
  let s = fixture(kind);
  const p1 = s.projects[0].id, p2 = s.projects[1].id;
  s = reducer(s, { type: 'updateTimer', id: 't', now: now + 10 * MIN, patch: { name: '디자인', projectId: p2 } });
  expect(s.sessions[0]).toMatchObject({ projectId: p1, name: '개발', duration: 10 * MIN });
  s = roundTrip(s);
  expect(workElapsed(s.timers[0], now + 20 * MIN)).toBe(20 * MIN);
  expect(liveSessions(s, now + 20 * MIN)[0]).toMatchObject({ projectId: p2, name: '디자인', duration: 10 * MIN, start: now + 10 * MIN });
  s = reducer(s, { type: 'reset', id: 't', now: now + 20 * MIN });
  expect(s.sessions.map((r) => r.duration)).toEqual([10 * MIN, 10 * MIN]);
  expect(liveSessions(s, now + 20 * MIN)).toEqual([]);
});

test('recording toggles exclude only the off interval without resetting countdown', () => {
  let s = fixture('countdown');
  s = reducer(s, { type: 'updateTimer', id: 't', now: now + 5 * MIN, patch: { track: false } });
  s = reducer(s, { type: 'updateTimer', id: 't', now: now + 10 * MIN, patch: { track: true } });
  s = reducer(roundTrip(s), { type: 'tick', now: now + 30 * MIN });
  expect(s.sessions.map((r) => r.duration)).toEqual([5 * MIN, 15 * MIN]);
  expect(s.sessions.at(-1)?.end).toBe(now + 25 * MIN);
});

test('split pomodoro produces one completion and preserves the total duration', () => {
  let s = fixture();
  s.tasks = [{ id: 'task', name: '개발', projectId: s.projects[0].id, day: '2026-10-30', targetMin: 25, targetPomodoros: 1, done: false }];
  s.timers[0].taskId = 'task';
  s = reducer(s, { type: 'updateTimer', id: 't', now: now + 10 * MIN, patch: { name: '개발 2' } });
  s = reducer(s, { type: 'tick', now: now + 25 * MIN });
  expect(s.sessions.map((r) => r.pomodoroCompleted)).toEqual([false, true]);
  expect(s.sessions.reduce((sum, row) => sum + row.duration, 0)).toBe(25 * MIN);
});

test('explicit discard clears pending time without saving history or records', () => {
  let s = fixture('stopwatch');
  s = reducer(s, { type: 'discardTimer', id: 't', now: now + 10 * MIN });
  expect(s.sessions).toEqual([]);
  s = roundTrip(s);
  expect(s.history ?? []).toEqual([]);
  expect(s.timers[0]).toMatchObject({ elapsed: 0, running: false });
  s = reducer(s, { type: 'saveStopwatch', id: 't', now: now + 1440 * MIN });
  expect(s.sessions).toEqual([]);
});

test('time shifts preserve intervals and duration rebuild requires consent without history copies', () => {
  let s = fixture();
  s.sessions = [{ id: 's', name: '원본', projectId: s.projects[0].id, kind: 'pomodoro', start: now, end: now + 30 * MIN, duration: 25 * MIN, segments: [{ start: now, end: now + 10 * MIN }, { start: now + 15 * MIN, end: now + 30 * MIN }], laps: [5 * MIN], pomodoroCompleted: true }];
  s = reducer(s, { type: 'updateSession', id: 's', patch: { start: now + 60 * MIN } });
  expect(s.sessions[0]).toMatchObject({ end: now + 90 * MIN, laps: [5 * MIN], pomodoroCompleted: true, segments: [{ start: now + 60 * MIN, end: now + 70 * MIN }, { start: now + 75 * MIN, end: now + 90 * MIN }] });
  expect(reducer(s, { type: 'updateSession', id: 's', patch: { duration: 5 * MIN } })).toBe(s);
  s = reducer(s, { type: 'updateSession', id: 's', rebuild: true, patch: { duration: 5 * MIN } });
  s = roundTrip(s);
  expect(s.sessions[0]).toMatchObject({ duration: 5 * MIN, segments: [{ start: now + 60 * MIN, end: now + 65 * MIN }] });
  expect(s.history ?? []).toEqual([]);
});
