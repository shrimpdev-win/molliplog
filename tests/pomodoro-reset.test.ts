import { expect, test } from 'vitest';
import { actionSound } from '../src/lib/soundEvents';
import { parseBackup } from '../src/lib/storage';
import { MIN } from '../src/lib/time';
import { initialData } from '../src/state/defaults';
import { reducer, toData } from '../src/state/reducer';
import { displayClock } from '../src/state/selectors';
import type { Phase, State } from '../src/state/types';

const origin = 1_000_000;
function fixture(phase: Phase = 'focus'): State {
  const data = initialData();
  const timer = data.timers.find(t => t.kind === 'pomodoro')!;
  Object.assign(timer, { phase, round: 2, elapsed: 30_000, sessionStart: origin,
    segments: [{ start: origin, end: origin + 30_000 }] });
  data.projects.find(p => p.id === timer.projectId)!.timerRules = {
    focusMin: 2, shortMin: 1, longMin: 3, longEvery: 3, autoStartBreak: true, autoStartFocus: true,
  };
  data.sessions = [{ id: 'retained', name: timer.name, projectId: timer.projectId, kind: 'pomodoro',
    start: origin - MIN, end: origin, duration: MIN, pomodoroCompleted: true }];
  return { ...data, activeId: timer.id, events: [] };
}

test('full reset saves only pending focus work and preserves records, settings and other timers', () => {
  const before = fixture();
  const timer = before.timers.find(t => t.id === before.activeId)!;
  Object.assign(timer, { running: true, startedAt: origin + 30_000, recordedMs: 10_000, phaseDuration: 25 * MIN });
  const action = { type: 'resetPomodoro', id: timer.id, now: origin + 45_000 } as const;
  const after = reducer(before, action);
  const reset = after.timers.find(t => t.id === timer.id)!;
  expect(reset).toMatchObject({ phase: 'focus', round: 0, running: false, elapsed: 0, recordedMs: 0,
    sessionStart: null, startedAt: null, segments: [], laps: [] });
  expect(reset.phaseDuration).toBeUndefined();
  expect(displayClock(reset, after.settings, action.now, after.projects)).toBe('02:00');
  expect(after.sessions[0]).toEqual(before.sessions[0]);
  expect(after.sessions[1]).toMatchObject({ start: origin + 10_000, end: origin + 45_000, duration: 35_000, pomodoroCompleted: false });
  expect(after.projects).toEqual(before.projects);
  expect(after.settings).toEqual(before.settings);
  expect(after.timers.filter(t => t.id !== timer.id)).toEqual(before.timers.filter(t => t.id !== timer.id));
  expect(actionSound(before, after, action)).toBe('reset');
  const restored = parseBackup(JSON.stringify(toData(after)));
  expect(restored.timers.find(t => t.id === timer.id)).toMatchObject({ phase: 'focus', round: 0, elapsed: 0 });
  expect(reducer(after, action).sessions).toEqual(after.sessions);
});

test.each(['short', 'long'] as const)('full reset from %s rest starts a fresh first focus without recording rest', phase => {
  const before = fixture(phase);
  const timer = before.timers.find(t => t.id === before.activeId)!;
  Object.assign(timer, { running: true, startedAt: origin + 30_000 });
  const after = reducer(before, { type: 'resetPomodoro', id: timer.id, now: origin + 40_000 });
  expect(after.timers.find(t => t.id === timer.id)).toMatchObject({ phase: 'focus', round: 0, running: false, elapsed: 0 });
  expect(after.sessions).toEqual(before.sessions);
});

test('a full reset at the deadline records completion exactly once and stops automatic transitions', () => {
  const before = fixture();
  const timer = before.timers.find(t => t.id === before.activeId)!;
  Object.assign(timer, { running: true, startedAt: origin, elapsed: 0, segments: [] });
  let after = reducer(before, { type: 'resetPomodoro', id: timer.id, now: origin + 2 * MIN + 100 });
  expect(after.sessions).toHaveLength(2);
  expect(after.sessions[1]).toMatchObject({ duration: 2 * MIN, pomodoroCompleted: true });
  after = reducer(after, { type: 'tick', now: origin + 10 * MIN });
  expect(after.timers.find(t => t.id === timer.id)).toMatchObject({ phase: 'focus', round: 0, running: false, elapsed: 0 });
  expect(after.sessions).toHaveLength(2);
});

test('full reset clears waiting state and records only observed activity', () => {
  const before = fixture();
  const timer = before.timers.find(t => t.id === before.activeId)!;
  before.projects.find(p => p.id === timer.projectId)!.idlePause = true;
  Object.assign(timer, { running: true, programGate: { since: origin + 30_000, active: false, reason: 'idle' } });
  const after = reducer(before, { type: 'resetPomodoro', id: timer.id, now: origin + 5 * MIN });
  expect(after.timers.find(t => t.id === timer.id)?.programGate).toBeUndefined();
  expect(after.sessions[1].duration).toBe(30_000);
});

test('full reset retains overtime focus and respects recording off', () => {
  for (const track of [true, false]) {
    const before = fixture();
    const timer = before.timers.find(t => t.id === before.activeId)!;
    Object.assign(timer, { track, flow: true, running: true, startedAt: origin, elapsed: 0, segments: [] });
    const after = reducer(before, { type: 'resetPomodoro', id: timer.id, now: origin + 3 * MIN });
    expect(after.sessions).toHaveLength(track ? 2 : 1);
    if (track) expect(after.sessions[1].duration).toBe(3 * MIN);
    expect(after.timers.find(t => t.id === timer.id)).toMatchObject({ phase: 'focus', round: 0, running: false, elapsed: 0, overtimeNotified: false });
  }
});

test('current-phase reset retains the round while full reset ignores other timer kinds', () => {
  const before = fixture('short');
  const after = reducer(before, { type: 'reset', id: before.activeId, now: origin + 30_000 });
  expect(after.timers.find(t => t.id === before.activeId)).toMatchObject({ phase: 'short', round: 2, elapsed: 0 });
  expect(reducer(before, { type: 'resetPomodoro', id: before.timers.find(t => t.kind === 'stopwatch')!.id, now: origin })).toBe(before);
});
