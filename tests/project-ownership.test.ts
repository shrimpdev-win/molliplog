import { expect, test } from 'vitest';
import { createTimer, initialData, withProjectTimers } from '../src/state/defaults';
import { reducer, toData } from '../src/state/reducer';
import { validateBackup } from '../src/lib/storage';
import { workElapsed } from '../src/state/selectors';
import type { State } from '../src/state/types';

test('each default project owns an independent timer and selection never moves work', () => {
  let state: State = { ...initialData(), events: [] };
  expect(state.projects.map(p => p.name).sort()).toEqual(['뽀모도로', '스탑워치', '타이머'].sort());
  const watch = state.timers.find(t => t.kind === 'stopwatch')!;
  state = reducer(state, { type: 'selectProject', id: watch.projectId });
  state = reducer(state, { type: 'start', id: watch.id, now: 1000 });
  state = reducer(state, { type: 'selectProject', id: 'p-plan' });
  expect(state.activeId).toBe(state.timers[0].id);
  expect(workElapsed(state.timers.find(t => t.id === watch.id)!, 61_000)).toBe(60_000);
  expect(state.timers.find(t => t.id === watch.id)?.projectId).toBe('p-dev');
  expect(state.sessions).toEqual([]);
  state = reducer(state, { type: 'selectProject', id: 'p-dev' });
  expect(state.activeId).toBe(watch.id);
});

test('project creation and renaming maintain exactly one timer with its mode', () => {
  let state: State = { ...initialData(), events: [] };
  state = reducer(state, { type: 'addProject', project: { id: 'custom', name: '집필', color: '#123456', timerKind: 'countdown', countdownMin: 7 } });
  const timer = state.timers.find(t => t.projectId === 'custom')!;
  expect(timer).toMatchObject({ name: '집필', kind: 'countdown', duration: 420_000 });
  state = reducer(state, { type: 'selectProject', id: 'custom' });
  state = reducer(state, { type: 'updateProject', id: 'custom', patch: { name: '원고' } });
  expect(state.timers.filter(t => t.projectId === 'custom')).toHaveLength(1);
  expect(state.timers.find(t => t.id === timer.id)?.name).toBe('원고');
});

test('migration retains old clocks and records, splits shared projects, and is repeatable', () => {
  const data = initialData();
  data.projects[0].name = '개발';
  const extra = { ...createTimer('stopwatch', '별도 측정', 'p-dev'), elapsed: 1234, segments: [{ start: 1000, end: 2234 }], sessionStart: 1000, taskId: 'old-task' };
  data.timers.push(extra);
  data.projects.push({ id: 'new-project', name: '개인 프로젝트', color: '#123456' });
  data.sessions.push({ id: 'saved', name: '원본', kind: 'manual', projectId: 'p-dev', start: 0, end: 1000, duration: 1000 });
  const migrated = withProjectTimers(data);
  expect(migrated.timers).toHaveLength(migrated.projects.length);
  expect(new Set(migrated.timers.map(t => t.projectId)).size).toBe(migrated.projects.length);
  expect(migrated.timers.find(t => t.id === extra.id)).toMatchObject({ elapsed: 1234, segments: extra.segments, taskId: undefined });
  expect(migrated.sessions).toEqual(data.sessions);
  expect(withProjectTimers(migrated)).toEqual(migrated);
  expect(() => validateBackup(migrated)).not.toThrow();
});

test('removing a project moves pending work once and never alters the destination clock', () => {
  let state: State = { ...initialData(), events: [] };
  const source = state.timers[1], destination = state.timers[0];
  state = reducer(state, { type: 'start', id: source.id, now: 1000 });
  state = reducer(state, { type: 'removeProject', id: source.projectId, moveTo: destination.projectId, now: 31_000 });
  expect(state.timers.find(t => t.id === destination.id)).toEqual(destination);
  expect(state.sessions.map(s => [s.projectId, s.duration])).toEqual([[destination.projectId, 30_000]]);
  expect(state.timers.some(t => t.id === source.id)).toBe(false);
  expect(() => validateBackup(toData(state))).not.toThrow();
});

test('renaming a project with a running timer splits pending work under the previous name', () => {
  let state: State = { ...initialData(), events: [] };
  const watch = state.timers.find(t => t.kind === 'stopwatch')!;
  const project = state.projects.find(p => p.id === watch.projectId)!;
  state = reducer(state, { type: 'start', id: watch.id, now: 1000 });
  state = reducer(state, { type: 'updateProject', id: project.id, patch: { name: '새 스탑워치' }, now: 31_000 });
  expect(state.sessions).toHaveLength(1);
  expect(state.sessions[0]).toMatchObject({ name: project.name, projectId: project.id, duration: 30_000 });
  expect(state.timers.find(t => t.id === watch.id)).toMatchObject({ name: '새 스탑워치', running: true, recordedMs: 30_000 });
  expect(() => validateBackup(toData(state))).not.toThrow();
});

test('removing the last owned project with deleteData clears laps on the fallback timer', () => {
  let state: State = { ...initialData(), events: [] };
  const watch = state.timers.find(t => t.kind === 'stopwatch')!;
  state = { ...state, timers: [{ ...watch, laps: [1000, 2000] }], activeId: watch.id };
  state = reducer(state, { type: 'removeProject', id: watch.projectId, deleteData: true });
  expect(state.timers).toHaveLength(1);
  expect(state.timers[0].laps).toEqual([]);
  expect(() => validateBackup(toData(state))).not.toThrow();
});
