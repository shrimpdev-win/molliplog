import { expect, test, vi } from 'vitest';
import { createTimer, initialData, withProjectTimers } from '../src/state/defaults';
import { reducer, toData } from '../src/state/reducer';
import { statusText, workElapsed } from '../src/state/selectors';
import { sanitize, validateBackup } from '../src/lib/storage';
import { resetProgramObservation } from '../src/lib/focusProgram';
import { mergeMany } from '../src/lib/merge';
import { projectIdleTimeout } from '../src/lib/idleTracking';
import { MIN } from '../src/lib/time';
import type { Kind, State, WorkSegment } from '../src/state/types';
import type { ProgramActivity } from '../src/lib/programTracking';

const origin = 1_000_000;
test('legacy minutes become seconds without changing the waiting duration, including disabled settings', () => {
  for (const idlePause of [true, false]) {
    const data = initialData();
    data.projects[0] = { ...data.projects[0], idlePause, idleTimeoutMin: 5 };
    const restored = validateBackup(data);
    expect(restored.projects[0]).toMatchObject({ idlePause, idleTimeoutSec: 300 });
    expect(restored.projects[0].idleTimeoutMin).toBeUndefined();
    expect(projectIdleTimeout(restored.projects[0])).toBe(idlePause ? 300_000 : 0);
    expect(validateBackup(restored).projects).toEqual(restored.projects);
    data.projects[0].idleTimeoutSec = 7;
    expect(validateBackup(data).projects[0].idleTimeoutSec).toBe(7);
  }
});

test.each([1, 7, 59, 7200])('second timeout %s reaches the observer and excludes inactive gaps', seconds => {
  let state = fixture();
  state.projects[0].idleTimeoutSec = seconds;
  state = start(state);
  const timeoutMs = seconds * 1000;
  expect(projectIdleTimeout(state.projects[0])).toBe(timeoutMs);
  state = sample(state, origin + timeoutMs + 5000, false, [], { idle: [
    { timeoutMs, active: false, segments: [{ start: origin, end: origin + timeoutMs }] },
  ] });
  expect(workElapsed(state.timers[0], origin + timeoutMs + 10_000)).toBe(timeoutMs);
});

function fixture(kind: Kind = 'stopwatch'): State {
  const data = initialData();
  data.projects[0] = { ...data.projects[0], timerKind: kind, idlePause: true, idleTimeoutSec: 60 };
  const timer = createTimer(kind, '스탑워치', 'p-dev', MIN);
  return { ...data, timers: [timer], activeId: timer.id, events: [] };
}
const start = (state: State, now = origin) => reducer(state, { type: 'start', id: state.activeId, now });
const sample = (state: State, through: number, active: boolean, segments: WorkSegment[] = [], extra: Partial<ProgramActivity> = {}) =>
  reducer(state, { type: 'programActivity', activity: { through, executable: null, segments: [],
    idle: [{ timeoutMs: MIN, active, segments }], ...extra } });

test('idle pause preserves gaps, automatically resumes, and records only measured intervals', () => {
  let state = start(fixture());
  state = sample(state, origin + 2 * MIN, false, [{ start: origin, end: origin + MIN }]);
  expect(workElapsed(state.timers[0], origin + 3 * MIN)).toBe(MIN);
  expect(statusText(state.timers[0], origin)).toBe('입력 대기');
  expect(state.timers[0].running).toBe(true);
  state = sample(state, origin + 3 * MIN, true, [{ start: origin + 2 * MIN, end: origin + 3 * MIN }]);
  expect(state.timers[0].elapsed).toBe(2 * MIN);
  state = reducer(state, { type: 'reset', id: state.activeId, now: origin + 4 * MIN });
  expect(state.sessions[0]).toMatchObject({ duration: 2 * MIN, segments: [
    { start: origin, end: origin + MIN }, { start: origin + 2 * MIN, end: origin + 3 * MIN },
  ] });
});

test('new input never resumes a manual pause and overlapping samples cannot double count', () => {
  let state = sample(start(fixture()), origin + MIN, true, [{ start: origin, end: origin + MIN }]);
  state = sample(state, origin + MIN + 10, true, [{ start: origin, end: origin + MIN + 10 }]);
  expect(state.timers[0].elapsed).toBe(MIN + 10);
  state = reducer(state, { type: 'pause', id: state.activeId, now: origin + 2 * MIN });
  const paused = state;
  state = sample(state, origin + 3 * MIN, true, [{ start: origin + 2 * MIN, end: origin + 3 * MIN }]);
  expect(state).toBe(paused);
  expect(state.timers[0].running).toBe(false);
});

test('repeated input-waiting observations leave state unchanged for autosave', () => {
  const waiting = sample(start(fixture()), origin + 2 * MIN, false, [{ start: origin, end: origin + MIN }]);
  for (let index = 1; index <= 60; index++) {
    expect(sample(waiting, origin + 2 * MIN + index * 250, false)).toBe(waiting);
  }
  expect(workElapsed(waiting.timers[0], origin + 10 * MIN)).toBe(MIN);
});

test('each project has its own timeout and disabled projects keep ordinary time', () => {
  let state = fixture();
  state.projects[1] = { ...state.projects[1], idlePause: true, idleTimeoutSec: 300 };
  state.timers.push(createTimer('stopwatch', '긴 대기', state.projects[1].id), createTimer('stopwatch', 'OFF', state.projects[2].id));
  for (const t of state.timers) state = reducer(state, { type: 'start', id: t.id, now: origin });
  state = sample(state, origin + 2 * MIN, false, [], { idle: [
    { timeoutMs: MIN, active: false, segments: [{ start: origin, end: origin + MIN }] },
    { timeoutMs: 5 * MIN, active: true, segments: [{ start: origin, end: origin + 2 * MIN }] },
  ] });
  expect(state.timers.map(t => workElapsed(t, origin + 3 * MIN))).toEqual([MIN, 2 * MIN, 3 * MIN]);
  expect(state.timers.map(t => t.programGate?.active)).toEqual([false, true, undefined]);
});

test('program and input restrictions intersect intervals and show the reason for waiting', () => {
  let state = fixture(); state.projects[0].focusPrograms = ['Code.exe'];
  state = sample(start(state), origin + 100, false, [{ start: origin + 20, end: origin + 80 }], {
    executable: 'Code.exe', segments: [{ start: origin, end: origin + 50, executable: 'Code.exe' },
      { start: origin + 50, end: origin + 100, executable: 'chrome.exe' }],
  });
  expect(state.timers[0].elapsed).toBe(30);
  expect(statusText(state.timers[0], origin)).toBe('입력 대기');
  state = sample(state, origin + 200, true, [{ start: origin + 100, end: origin + 200 }]);
  expect(state.timers[0].elapsed).toBe(30);
  expect(statusText(state.timers[0], origin)).toBe('프로그램 대기');
  state = sample(state, origin + 300, true, [{ start: origin + 200, end: origin + 300 }], {
    executable: 'code.exe', segments: [{ start: origin + 200, end: origin + 300, executable: 'Code.exe' }],
  });
  expect(state.timers[0].elapsed).toBe(130);
});

test('enabling, changing the timeout and disabling during a run preserve prior work', () => {
  let state = fixture(); state.projects[0].idlePause = false; state = start(state);
  state = reducer(state, { type: 'updateProject', id: 'p-dev', patch: { idlePause: true }, now: origin + 1000 });
  expect(state.timers[0].elapsed).toBe(1000);
  state = sample(state, origin + 2000, true, [{ start: origin, end: origin + 2000 }]);
  expect(state.timers[0].elapsed).toBe(2000);
  state = reducer(state, { type: 'updateProject', id: 'p-dev', patch: { idleTimeoutSec: 300 }, now: origin + 3000 });
  state = sample(state, origin + 4000, true, [{ start: origin + 2000, end: origin + 4000 }]);
  expect(state.timers[0].elapsed).toBe(2000); // old timeout samples are rejected
  state = reducer(state, { type: 'updateProject', id: 'p-dev', patch: { idlePause: false }, now: origin + 5000 });
  expect(workElapsed(state.timers[0], origin + 6000)).toBe(3000);
  expect(validateBackup(toData(state)).projects[0].idleTimeoutSec).toBe(300);
});

test('countdowns finish on active time; pomodoro breaks keep running and focus is gated again', () => {
  let countdown = sample(start(fixture('countdown')), origin + 2 * MIN, false, [{ start: origin, end: origin + MIN / 2 }]);
  expect(countdown.timers[0].running).toBe(true);
  countdown = sample(countdown, origin + 3 * MIN, true, [{ start: origin + 2 * MIN, end: origin + 3 * MIN }]);
  expect(countdown.timers[0].running).toBe(false);
  let focus = fixture('pomodoro');
  focus.settings = { ...focus.settings, focusMin: 1, shortMin: 1, autoStartBreak: true, autoStartFocus: true };
  focus = sample(start(focus), origin + MIN, false, [{ start: origin, end: origin + MIN }]);
  expect(focus.timers[0]).toMatchObject({ phase: 'short', running: true, startedAt: origin + MIN });
  expect(focus.timers[0].programGate).toBeUndefined();
  focus = reducer(focus, { type: 'tick', now: origin + 2 * MIN });
  expect(focus.timers[0]).toMatchObject({ phase: 'focus', programGate: { active: false, reason: 'idle' } });
});

test('backup, reload and absent native observations preserve elapsed time without counting offline time', () => {
  let state = sample(start(fixture()), origin + MIN, true, [{ start: origin, end: origin + MIN }]);
  const loaded = resetProgramObservation(validateBackup(toData(state)), origin + 10 * MIN);
  expect(loaded.projects[0]).toMatchObject({ idlePause: true, idleTimeoutSec: 60 });
  state = { ...loaded, events: [] };
  state = reducer(state, { type: 'programActivity', activity: { through: origin + 11 * MIN, executable: null, segments: [] } });
  expect(state.timers[0].elapsed).toBe(MIN);
  expect(state.timers[0].programGate?.active).toBe(false);
  expect(() => validateBackup(toData(state))).not.toThrow();
});

test.each([0, -1, 7201, 1.5, '5', null])('invalid idle timeout %s is rejected at restore and reducer boundaries', value => {
  const state = fixture();
  const invalid = { ...toData(state), projects: state.projects.map(p => ({ ...p, idleTimeoutSec: value })) };
  expect(() => validateBackup(invalid)).toThrow();
  expect(sanitize(invalid).projects[0].idleTimeoutSec).toBeUndefined();
  expect(reducer(state, { type: 'updateProject', id: 'p-dev', patch: { idleTimeoutSec: value as number } })).toBe(state);
});

test('sync applies idle restrictions to a running timer and retains measured work', () => {
  vi.spyOn(Date, 'now').mockReturnValue(origin + 1000);
  try {
    let local = fixture(); local.projects[0].idlePause = false; local = start(local);
    const remote = reducer({ ...toData(local), timers: local.timers.map(t => ({ ...t, running: false, startedAt: null })), events: [] },
      { type: 'updateProject', id: 'p-dev', patch: { idlePause: true, idleTimeoutSec: 300 }, now: origin + 1000 });
    const merged = mergeMany(toData(local), [{ id: 'remote', data: toData(remote) }]).data;
    expect(merged.projects[0]).toMatchObject({ idlePause: true, idleTimeoutSec: 300 });
    expect(merged.timers[0]).toMatchObject({ running: true, elapsed: 1000, startedAt: null, programGate: { active: false } });
  } finally { vi.restoreAllMocks(); }
});

test('default title migration preserves custom names, past records and timing state', () => {
  const data = toData(fixture());
  data.projects[0].name = '작업체크'; data.timers[0].name = '작업체크';
  data.sessions = [{ id: 'old', name: '작업체크', projectId: 'p-dev', kind: 'stopwatch', start: origin, end: origin + MIN, duration: MIN }];
  const next = withProjectTimers(data);
  expect(next.projects[0].name).toBe('스탑워치');
  expect(next.timers[0]).toMatchObject({ ...data.timers[0], name: '스탑워치' });
  expect(next.sessions).toBe(data.sessions);
  data.timers[0].name = '사용자 타이머';
  expect(withProjectTimers(data).timers[0].name).toBe('사용자 타이머');
  data.projects[0].name = '나의 작업';
  expect(withProjectTimers(data).projects[0].name).toBe('나의 작업');
});
