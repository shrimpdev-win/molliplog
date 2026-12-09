import { expect, test } from 'vitest';
import { initialData } from '../src/state/defaults';
import { aggregateCsv, segmentsCsv, sessionsCsv } from '../src/lib/csv';
import { EMPTY_QUERY, goalAt, previousBounds, queryBounds, querySessions, recordMetrics, unionDuration } from '../src/lib/query';
import { reducer } from '../src/state/reducer';
import type { Session, State } from '../src/state/types';
import { addDays, MIN } from '../src/lib/time';

const day = new Date(2026, 9, 30).getTime();
function session(id: string, start: number, end: number, extra: Partial<Session> = {}): Session {
  return { id, name: id, projectId: 'p-dev', kind: 'pomodoro', start, end, duration: end - start, segments: [{ start, end }], ...extra };
}
function state(sessions: Session[]): State { return { ...initialData(), sessions, events: [] }; }

test('overnight work is clipped identically for query, session CSV, segment CSV and aggregate CSV', () => {
  const s = session('night', day - 10 * MIN, day + 20 * MIN);
  const result = querySessions(state([s]), { ...EMPTY_QUERY, range: 'day' }, day);
  expect(result.total).toBe(20 * MIN);
  expect(result.scoped[0].segments).toEqual([{ start: day, end: day + 20 * MIN }]);
  expect(sessionsCsv(result.sessions, initialData().projects, result)).toContain('"1800000","1200000"');
  expect(segmentsCsv(result.sessions, result.from, result.to)).toContain('"1200000"');
  expect(aggregateCsv(result.sessions, initialData().projects, result.from, result.to)).toContain('"1200000","1","1","0"');
  expect(querySessions(state([s]), { ...EMPTY_QUERY, range: 'day', dateBasis: 'start' }, day).sessions).toEqual([]);
});

test('pause-only overlap is excluded and combined metadata filters apply consistently', () => {
  const s = session('needle', day - 30 * MIN, day + 50 * MIN, { duration: 20 * MIN, segments: [{ start: day - 30 * MIN, end: day - 20 * MIN }, { start: day + 40 * MIN, end: day + 50 * MIN }], taskId: 'task', tags: ['deep'], note: 'memo' });
  const q = { ...EMPTY_QUERY, query: 'memo', projects: ['p-dev'], tags: ['deep'], tasks: ['task'] };
  expect(querySessions(state([s]), q, day, { from: day, to: day + 30 * MIN }).sessions).toEqual([]);
  expect(querySessions(state([s]), q, day, { from: day, to: day + 60 * MIN }).total).toBe(10 * MIN);
  expect(querySessions(state([s]), { ...q, tags: ['other'] }, day).total).toBe(0);
});

test('counts use the end date once and partial focus never counts as completed focus', () => {
  const rows = [session('cross', day - 10 * MIN, day + MIN), session('partial', day + MIN, day + 2 * MIN, { pomodoroCompleted: false })];
  expect(recordMetrics(rows, addDays(day, -1), day)).toEqual({ sessions: 0, completed: 0, partial: 0 });
  expect(recordMetrics(rows, day, addDays(day, 1))).toEqual({ sessions: 2, completed: 1, partial: 1 });
});

test('ten 29-second records export exactly 290 seconds without rounding loss', () => {
  const rows = Array.from({ length: 10 }, (_, i) => session(String(i), day + i * MIN, day + i * MIN + 29000));
  const csv = sessionsCsv(rows, initialData().projects);
  const durationColumn = csv.split('\r\n')[0].split(',').indexOf('duration_ms');
  const sum = csv.split('\r\n').slice(1).reduce((total, line) => total + Number(line.split(',')[durationColumn].replaceAll('"', '')), 0);
  expect(sum).toBe(290000);
  expect(aggregateCsv(rows, initialData().projects, day, addDays(day, 1))).toContain('"290000"');
});

test('a record ending at midnight stays inspectable on its count date without adding work', () => {
  const row = session('midnight', day - MIN, day);
  const result = querySessions(state([row]), { ...EMPTY_QUERY, range: 'day' }, day);
  expect(result.sessions.map((s) => s.id)).toEqual(['midnight']);
  expect(result.total).toBe(0);
  expect(result.union).toBe(0);
  expect(result.metrics).toEqual({ sessions: 1, completed: 1, partial: 0 });
  expect(sessionsCsv(result.sessions, initialData().projects, result)).toContain('"60000","0"');
  expect(aggregateCsv(result.sessions, initialData().projects, result.from, result.to)).toContain('"0","1","1","0"');
  expect(segmentsCsv(result.sessions, result.from, result.to).split('\r\n')).toHaveLength(1);
  const yesterday = querySessions(state([row]), { ...EMPTY_QUERY, range: 'day' }, addDays(day, -1));
  expect(yesterday.total).toBe(MIN);
  expect(yesterday.metrics.sessions).toBe(0);
});

test('union counts simultaneous measured intervals once and previous month uses calendar boundaries', () => {
  expect(unionDuration([session('a', day, day + 20 * MIN), session('b', day + 10 * MIN, day + 30 * MIN)])).toBe(30 * MIN);
  const from = new Date(2026, 2, 1).getTime();
  expect(previousBounds({ ...EMPTY_QUERY, range: 'month' }, from, new Date(2026, 3, 1).getTime())).toEqual({ from: new Date(2026, 1, 1).getTime(), to: from });
});

test('full-period queries retain exact measured durations and leave source records untouched', () => {
  const rows = [session('a', day, day + 10 * MIN, { duration: MIN }), session('b', day + 5 * MIN, day + 15 * MIN)];
  const original = JSON.stringify(rows);
  const result = querySessions(state(rows), { ...EMPTY_QUERY, range: 'day' }, day);
  expect(result.total).toBe(20 * MIN);
  expect(result.scoped.map(row => row.duration)).toEqual([10 * MIN, 10 * MIN]);
  expect(result.union).toBe(15 * MIN);
  expect(result.metrics).toEqual({ sessions: 2, completed: 2, partial: 0 });
  expect(JSON.stringify(rows)).toBe(original);
});

test('deferred analysis remains scoped to its query after a newer report is created', () => {
  const rows = [session('before', day - 10 * MIN, day), session('after', day, day + 20 * MIN, { pomodoroCompleted: false })];
  const data = state(rows);
  const first = querySessions(data, { ...EMPTY_QUERY, range: 'day' }, day);
  const previous = querySessions(data, { ...EMPTY_QUERY, range: 'day' }, addDays(day, -1));
  expect(previous.total).toBe(10 * MIN);
  expect(previous.metrics.sessions).toBe(0);
  expect(first.total).toBe(20 * MIN);
  expect(first.union).toBe(20 * MIN);
  expect(first.metrics).toEqual({ sessions: 2, completed: 1, partial: 1 });
  expect(first.union).toBe(20 * MIN);
});

test('changing the daily goal uses the current target without recording setting history', () => {
  const s = state([]);
  s.settings.dailyGoalMin = 60;
  const changed = reducer(s, { type: 'settings', patch: { dailyGoalMin: 120 } });
  const at = Date.now();
  expect(changed.history).toBe(s.history);
  expect(goalAt(changed, addDays(at, -1))).toBe(120);
  expect(goalAt(changed, at)).toBe(120);
});

test('queryBounds falls back to finite bounds when anchor or custom dates are invalid', () => {
  const invalidDay = queryBounds({ ...EMPTY_QUERY, range: 'day', anchor: 'not-a-date' }, [], day);
  expect(invalidDay).toEqual({ from: day, to: addDays(day, 1) });
  const invalidCustom = queryBounds({ ...EMPTY_QUERY, range: 'custom', from: '2026-02-31', to: 'invalid' }, [], day);
  expect(invalidCustom).toEqual({ from: day, to: addDays(day, 1) });
});
