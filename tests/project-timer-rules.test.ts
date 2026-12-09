import { expect, test } from 'vitest';
import { parseBackup, sanitize, validateBackup } from '../src/lib/storage';
import { freezeBackup } from '../src/lib/backup';
import { mergeMany } from '../src/lib/merge';
import { MIN } from '../src/lib/time';
import { createTimer, initialData } from '../src/state/defaults';
import { reducer, toData } from '../src/state/reducer';
import { displayClock, settingsForProject, targetOf } from '../src/state/selectors';
import type { ProjectTimerRules, State } from '../src/state/types';

const rules: ProjectTimerRules = { focusMin: 1, shortMin: 2, longMin: 3, longEvery: 1, autoStartBreak: false, autoStartFocus: true };
const origin = 1_000_000;
function fixture(): State {
  const data = initialData();
  data.projects.forEach(p => { p.timerKind = undefined; });
  const timers = [createTimer('pomodoro', '개발 집중', 'p-dev'), createTimer('pomodoro', '디자인 집중', 'p-plan')];
  return { ...data, timers, activeId: timers[0].id, events: [] };
}

test('project durations and automatic transition rules stay independent', () => {
  let state = reducer(fixture(), { type: 'updateProject', id: 'p-dev', patch: { timerRules: rules } });
  expect(displayClock(state.timers[0], state.settings, origin, state.projects)).toBe('01:00');
  expect(displayClock(state.timers[1], state.settings, origin, state.projects)).toBe('25:00');
  for (const timer of state.timers) state = reducer(state, { type: 'start', id: timer.id, now: origin });
  state = reducer(state, { type: 'tick', now: origin + MIN });
  expect(state.timers[0]).toMatchObject({ phase: 'long', running: false, round: 1 });
  expect(state.timers[1]).toMatchObject({ phase: 'focus', running: true, round: 0 });
  expect(targetOf(state.timers[0], state.settings, state.projects)).toBe(3 * MIN);
  state = reducer(state, { type: 'start', id: state.timers[0].id, now: origin + MIN });
  state = reducer(state, { type: 'tick', now: origin + 4 * MIN });
  expect(state.timers[0]).toMatchObject({ phase: 'focus', running: true, phaseDuration: MIN });
  expect(state.settings).toMatchObject({ focusMin: 25, autoStartBreak: true, autoStartFocus: false });
});

test('editing project rules preserves a legacy active phase and uses new rules next', () => {
  let state = fixture();
  state.timers[0] = { ...state.timers[0], running: true, startedAt: origin, sessionStart: origin };
  state = reducer(state, { type: 'updateProject', id: 'p-dev', patch: { timerRules: rules } });
  expect(state.timers[0].phaseDuration).toBe(25 * MIN);
  state = reducer(state, { type: 'pause', id: state.timers[0].id, now: origin + MIN });
  state = reducer(state, { type: 'updateProject', id: 'p-dev', patch: { timerRules: { ...rules, longMin: 7 } } });
  state = reducer(state, { type: 'start', id: state.timers[0].id, now: origin + 2 * MIN });
  state = reducer(state, { type: 'tick', now: origin + 26 * MIN });
  expect(state.sessions[0].duration).toBe(25 * MIN);
  expect(targetOf(state.timers[0], state.settings, state.projects)).toBe(7 * MIN);
});

test('changing a timer project switches defaults while its custom time table remains explicit', () => {
  let state = reducer(fixture(), { type: 'updateProject', id: 'p-dev', patch: { timerRules: rules } });
  const id = state.timers[0].id;
  state = reducer(state, { type: 'updateTimer', id, patch: { projectId: 'p-plan' } });
  expect(targetOf(state.timers[0], state.settings, state.projects)).toBe(25 * MIN);
  state = reducer(state, { type: 'updateTimer', id, patch: { projectId: 'p-dev', pomodoro: { focusMin: 12, shortMin: 4, longMin: 8, longEvery: 2 } } });
  expect(targetOf(state.timers[0], state.settings, state.projects)).toBe(12 * MIN);
});

test('project rules survive backups and merge with the project on another device', () => {
  const original = fixture();
  const edited = reducer(original, { type: 'updateProject', id: 'p-dev', patch: { timerRules: rules } });
  const restored = parseBackup(JSON.stringify(toData(edited)));
  expect(restored.projects.find(project => project.id === 'p-dev')?.timerRules).toEqual(rules);
  const merged = mergeMany(toData(original), [{ id: 'remote', data: restored }]);
  expect(merged.unresolved).toBe(0);
  expect(merged.data.projects.find(project => project.id === 'p-dev')?.timerRules).toEqual(rules);
});

test('invalid project rules are rejected on import and removed during recovery', () => {
  const data = initialData();
  data.projects[0].timerRules = { ...rules, focusMin: 0 };
  expect(() => validateBackup(data)).toThrow();
  expect(sanitize(data).projects[0].timerRules).toBeUndefined();
});

test('moving a removed project saves pending work and retains the destination timer', () => {
  let state = reducer(fixture(), { type: 'updateProject', id: 'p-dev', patch: { timerRules: rules } });
  state.timers[0] = { ...state.timers[0], running: true, startedAt: origin, sessionStart: origin };
  const destination = state.timers[1];
  state = reducer(state, { type: 'removeProject', id: 'p-dev', moveTo: 'p-plan', now: origin + 30_000 });
  expect(state.timers).toEqual([destination]);
  expect(state.sessions[0]).toMatchObject({ projectId: 'p-plan', duration: 30_000 });
  expect(validateBackup(toData(state)).timers).toEqual([destination]);
});

test('legacy projects retain saved defaults and task estimates use their project', () => {
  let state = fixture();
  state.settings.focusMin = 50;
  expect(settingsForProject(state.settings, 'p-plan', state.projects).focusMin).toBe(50);
  state = reducer(state, { type: 'updateProject', id: 'p-dev', patch: { timerRules: rules } });
  state.timers[0] = { ...state.timers[0], running: true, startedAt: origin, sessionStart: origin };
  expect(freezeBackup(toData(state), origin + 5 * MIN).timers[0].elapsed).toBe(MIN);
});
