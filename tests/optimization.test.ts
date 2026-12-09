import { expect, test } from 'vitest';
import { initialData } from '../src/state/defaults';
import { reducer } from '../src/state/reducer';
import { bucketize, overlapMs } from '../src/state/selectors';
import { goalAt, EMPTY_QUERY, querySessions } from '../src/lib/query';
import { addDays, MIN, startOfDay } from '../src/lib/time';
import type { State, Task } from '../src/state/types';

test('goal index preserves stable ordering, missing after values, and immutable history replacement', () => {
  const data = initialData(), day = startOfDay(Date.now());
  data.settings.dailyGoalMin = 90;
  data.history = [
    { id: 'later', at: day, action: 'settings', changes: [{ collection: 'settings', key: 'settings', before: { ...data.settings, dailyGoalMin: 40 }, after: { ...data.settings, dailyGoalMin: 90 } }] },
    { id: 'first', at: addDays(day, -2), action: 'settings', changes: [{ collection: 'settings', key: 'settings', before: { ...data.settings, dailyGoalMin: 30 }, after: { ...data.settings, dailyGoalMin: 40 } }] },
    { id: 'no-after', at: day + MIN, action: 'settings', changes: [{ collection: 'settings', key: 'settings', before: data.settings }] },
  ];
  expect(goalAt(data, addDays(day, -3))).toBe(30);
  expect(goalAt(data, addDays(day, -1))).toBe(40);
  expect(goalAt(data, day)).toBe(90);
  const updated = { ...data, settings: { ...data.settings, dailyGoalMin: 120 }, history: [...data.history, { id: 'new', at: day + 2 * MIN, action: 'settings', changes: [{ collection: 'settings' as const, key: 'settings', after: { ...data.settings, dailyGoalMin: 120 } }] }] };
  expect(goalAt(updated, day)).toBe(120);
  expect(goalAt(data, day)).toBe(90);
});

test('indexed buckets equal independent interval clipping including zero width and out-of-range records', () => {
  const data = initialData();
  const sessions = Array.from({ length: 250 }, (_, i) => {
    const start = (i * 173 % 2000) - 500, end = start + (i * 71 % 500);
    return { id: String(i), name: 'record', kind: 'manual' as const, projectId: data.projects[0].id, start, end, duration: (end - start) / 2 };
  });
  const edges = [-200, 0, 0, 100, 300, 700, 1000];
  const expected = edges.slice(1).map((end, i) => sessions.reduce((sum, s) => sum + overlapMs(s, edges[i], end), 0));
  expect(bucketize(sessions, edges)).toEqual(expected);
});

test('cached task totals and search update after a record edit and deletion', () => {
  const data = initialData(), now = Date.now();
  const task: Task = { id: 'task', name: 'plan', day: '2026-10-30', projectId: data.projects[0].id, done: false, targetMin: 10, targetPomodoros: 0 };
  let state: State = { ...data, tasks: [task], events: [], sessions: [{ id: 'session', name: 'first', taskId: task.id, kind: 'pomodoro', projectId: task.projectId, start: now - MIN, end: now, duration: MIN }] };
  expect(querySessions(state, { ...EMPTY_QUERY, query: 'first' }, now).sessions).toHaveLength(1);
  const original = state;
  state = reducer(state, { type: 'updateSession', id: 'session', patch: { name: 'second' } });
  expect(querySessions(state, { ...EMPTY_QUERY, query: 'first' }, now).sessions).toHaveLength(0);
  expect(querySessions(original, { ...EMPTY_QUERY, query: 'first' }, now).sessions).toHaveLength(1);
  state = reducer(state, { type: 'removeSession', id: 'session' });
});

test('same settings retain state and record edits retain only sync identifiers', () => {
  const state: State = { ...initialData(), events: [] };
  expect(reducer(state, { type: 'settings', patch: { theme: state.settings.theme } })).toBe(state);
  expect(reducer(state, { type: 'select', id: state.activeId })).toBe(state);
  const now = Date.now();
  state.sessions = Array.from({ length: 1000 }, (_, i) => ({ id: `s-${i}`, name: 'record', projectId: state.projects[0].id, kind: 'manual', start: now - MIN, end: now, duration: MIN }));
  const changed = reducer(state, { type: 'updateSession', id: 's-500', patch: { note: 'middle' } });
  expect(changed.history).toBe(state.history);
  expect(changed.versions?.['sessions:s-500']).toMatchObject({ deleted: false });
  expect(changed.sessions[499]).toBe(state.sessions[499]);
  const deleted = reducer(changed, { type: 'removeSession', id: 's-500' });
  expect(deleted.history).toBe(state.history);
  expect(deleted.versions?.['sessions:s-500']).toMatchObject({ deleted: true });
  expect(JSON.stringify(deleted.versions)).not.toContain('middle');
});
