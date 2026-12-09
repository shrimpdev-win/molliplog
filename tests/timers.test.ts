import { expect, test } from 'vitest';
import { parseBackup } from '../src/lib/storage';
import { MIN } from '../src/lib/time';
import { createTimer, initialData } from '../src/state/defaults';
import { reducer, toData, type Action } from '../src/state/reducer';
import { liveSessions, targetOf, workElapsed } from '../src/state/selectors';
import type { Kind, State } from '../src/state/types';

const origin = new Date('2026-10-26T09:00:00+09:00').getTime();

function fixture(kind: Kind = 'pomodoro'): State {
  const data = initialData();
  const timer = { ...createTimer(kind, '테스트', data.projects[0].id, MIN), id: 'timer', track: true };
  return { ...data, timers: [timer], activeId: timer.id, settings: { ...data.settings, focusMin: 1 }, events: [] };
}

function start(state: State, now = origin): State {
  return reducer(state, { type: 'start', id: 'timer', now });
}

test('countdown paused just after its deadline completes exactly once', () => {
  let state = start(fixture('countdown'));
  state = reducer(state, { type: 'pause', id: 'timer', now: origin + MIN + 100 });
  expect(state.sessions).toHaveLength(1);
  expect(state.sessions[0]).toMatchObject({ start: origin, end: origin + MIN, duration: MIN, segments: [{ start: origin, end: origin + MIN }] });
  expect(state.timers[0]).toMatchObject({ running: false, elapsed: 0 });
  expect(state.events).toHaveLength(1);
  state = reducer(state, { type: 'tick', now: origin + 2 * MIN });
  expect(state.sessions).toHaveLength(1);
  expect(state.events).toHaveLength(1);
});

test('zero clears a countdown without losing measured work or emitting a completion', () => {
  let state = start(fixture('countdown'));
  state = reducer(state, { type: 'setDuration', id: 'timer', ms: 0, now: origin + 20_000 });
  expect(state.timers[0]).toMatchObject({ duration: 0, running: false, elapsed: 0, sessionStart: null });
  expect(state.sessions).toHaveLength(1);
  expect(state.sessions[0].duration).toBe(20_000);
  expect(state.events).toHaveLength(0);
  state = { ...parseBackup(JSON.stringify(toData(state))), events: [] };
  for (let minute = 1; minute < 5; minute++) {
    state = reducer(state, { type: 'start', id: 'timer', now: origin + minute * MIN });
    state = reducer(state, { type: 'tick', now: origin + minute * MIN });
  }
  expect(state.timers[0]).toMatchObject({ duration: 0, running: false });
  expect(state.events).toHaveLength(0);
  expect(state.sessions).toHaveLength(1);
  for (const minutes of [1, 10, 30]) state = reducer(state, { type: 'addDuration', id: 'timer', ms: minutes * MIN, now: origin + 5 * MIN });
  expect(state.timers[0].duration).toBe(41 * MIN);
  state = start(state, origin + 5 * MIN);
  expect(state.timers[0].running).toBe(true);
});

test('zero also clears a paused countdown and respects recording off', () => {
  let state = fixture('countdown');
  state.timers[0].track = false;
  state = reducer(start(state), { type: 'pause', id: 'timer', now: origin + 20_000 });
  state = reducer(state, { type: 'setDuration', id: 'timer', ms: 0, now: origin + MIN });
  expect(state.timers[0]).toMatchObject({ duration: 0, running: false, elapsed: 0 });
  expect(state.sessions).toHaveLength(0);
});

test('pause immediately before the deadline preserves the remaining work', () => {
  let state = start(fixture('countdown'));
  state = reducer(state, { type: 'pause', id: 'timer', now: origin + MIN - 1 });
  state = reducer(state, { type: 'tick', now: origin + 10 * MIN });
  expect(state.sessions).toHaveLength(0);
  expect(workElapsed(state.timers[0], origin + 10 * MIN)).toBe(MIN - 1);
  state = start(state, origin + 10 * MIN);
  state = reducer(state, { type: 'tick', now: origin + 10 * MIN + 1 });
  expect(state.sessions[0].duration).toBe(MIN);
  expect(state.sessions[0].segments).toEqual([{ start: origin, end: origin + MIN - 1 }, { start: origin + 10 * MIN, end: origin + 10 * MIN + 1 }]);
});

test.each(['pause', 'skip', 'start'] as const)('%s at a pomodoro deadline does not operate on the following phase', (type) => {
  const state = reducer(start(fixture()), { type, id: 'timer', now: origin + MIN });
  expect(state.sessions).toHaveLength(1);
  expect(state.events).toHaveLength(1);
  expect(state.timers[0]).toMatchObject({ phase: 'short', running: true, round: 1, startedAt: origin + MIN });
});

test('a late skip cannot record work past the target or skip two phases', () => {
  let state = reducer(start(fixture()), { type: 'skip', id: 'timer', now: origin + 5 * MIN });
  expect(state.sessions[0].duration).toBe(MIN);
  expect(state.timers[0]).toMatchObject({ phase: 'short', round: 1, running: false });
  state = reducer(state, { type: 'tick', now: origin + 6 * MIN });
  expect(state.sessions).toHaveLength(1);
});

test('a partial focus skip records short actual work and leaves the next phase paused', () => {
  const state = reducer(start(fixture()), { type: 'skip', id: 'timer', now: origin + 15_000 });
  expect(state.sessions[0].duration).toBe(15_000);
  expect(state.timers[0]).toMatchObject({ phase: 'short', running: false, round: 0 });
  expect(state.events).toHaveLength(0);
});

test('late restoration completes one phase without inventing unattended sessions', () => {
  const saved = toData(start(fixture()));
  const restored: State = { ...parseBackup(JSON.stringify(saved)), events: [] };
  const state = reducer(restored, { type: 'tick', now: origin + 24 * 60 * MIN });
  expect(state.sessions).toHaveLength(1);
  expect(state.sessions[0]).toMatchObject({ end: origin + MIN, duration: MIN });
  expect(state.timers[0]).toMatchObject({ phase: 'short', running: false });
});

test('running and paused pomodoro lengths stay fixed until the next phase', () => {
  let state = start(fixture());
  state = reducer(state, { type: 'settings', patch: { focusMin: 10, shortMin: 2 } });
  expect(targetOf(state.timers[0], state.settings)).toBe(MIN);
  state = reducer(state, { type: 'pause', id: 'timer', now: origin + 30_000 });
  state = reducer(state, { type: 'settings', patch: { focusMin: 20 } });
  state = start(state, origin + 2 * MIN);
  state = reducer(state, { type: 'tick', now: origin + 2 * MIN + 30_000 });
  expect(state.sessions[0].duration).toBe(MIN);
  expect(targetOf(state.timers[0], state.settings)).toBe(2 * MIN);
  state = reducer(state, { type: 'tick', now: origin + 4 * MIN + 30_000 });
  expect(state.timers[0].phase).toBe('focus');
  expect(targetOf(state.timers[0], state.settings)).toBe(20 * MIN);
});

test('legacy active pomodoro captures its old setting before settings change', () => {
  let state = fixture();
  state.timers[0] = { ...state.timers[0], running: true, startedAt: origin, sessionStart: origin };
  state = reducer(state, { type: 'settings', patch: { focusMin: 10 } });
  expect(targetOf(state.timers[0], state.settings)).toBe(MIN);
  state = reducer(state, { type: 'tick', now: origin + MIN });
  expect(state.sessions[0].duration).toBe(MIN);
});

test('stopwatch save excludes pauses and uses the last active end, not the save time', () => {
  let state = start(fixture('stopwatch'));
  state = reducer(state, { type: 'pause', id: 'timer', now: origin + MIN });
  state = start(state, origin + 10 * MIN);
  state = reducer(state, { type: 'pause', id: 'timer', now: origin + 12 * MIN });
  state = reducer(state, { type: 'saveStopwatch', id: 'timer', now: origin + 60 * MIN });
  expect(state.sessions[0]).toMatchObject({ start: origin, end: origin + 12 * MIN, duration: 3 * MIN });
  expect(state.sessions[0].segments).toEqual([{ start: origin, end: origin + MIN }, { start: origin + 10 * MIN, end: origin + 12 * MIN }]);
  expect(state.timers[0]).toMatchObject({ elapsed: 0, segments: [], running: false, laps: [] });
});

test('stopwatch save cannot save other timer kinds and respects track=false', () => {
  const focus = start(fixture());
  expect(reducer(focus, { type: 'saveStopwatch', id: 'timer', now: origin + 10_000 })).toBe(focus);
  const stopwatch = fixture('stopwatch');
  stopwatch.timers[0].track = false;
  const saved = reducer(start(stopwatch), { type: 'saveStopwatch', id: 'timer', now: origin + MIN });
  expect(saved.sessions).toHaveLength(0);
  expect(saved.timers[0].elapsed).toBe(0);
});

test('old paused stopwatch accumulated time survives resuming and saving', () => {
  let state = fixture('stopwatch');
  state.timers[0] = { ...state.timers[0], elapsed: 2 * MIN, sessionStart: origin };
  state = start(state, origin + 10 * MIN);
  state = reducer(state, { type: 'saveStopwatch', id: 'timer', now: origin + 11 * MIN });
  expect(state.sessions[0].duration).toBe(3 * MIN);
  expect(state.sessions[0].segments).toEqual([{ start: origin, end: origin + 2 * MIN }, { start: origin + 10 * MIN, end: origin + 11 * MIN }]);
});

test('countdown editing cannot shorten existing active or paused work', () => {
  let state = fixture('countdown');
  state.timers[0].duration = 10 * MIN;
  state = start(state);
  state = reducer(state, { type: 'updateTimer', id: 'timer', now: origin + 3 * MIN, patch: { duration: MIN, name: '새 이름' } });
  expect(state.timers[0]).toMatchObject({ duration: 10 * MIN, name: '새 이름' });
  state = reducer(state, { type: 'pause', id: 'timer', now: origin + 3 * MIN });
  state = reducer(state, { type: 'updateTimer', id: 'timer', now: origin + 4 * MIN, patch: { duration: MIN } });
  expect(state.timers[0].duration).toBe(10 * MIN);
  state = reducer(state, { type: 'addDuration', id: 'timer', ms: MIN, now: origin + 4 * MIN });
  expect(state.timers[0].duration).toBe(11 * MIN);
  expect(state.timers[0].elapsed).toBe(3 * MIN);
});

test.each(['reset', 'setPhase', 'updateTimer', 'removeTimer'] as const)('%s preserves a session that just completed before the command', (type) => {
  let state = fixture();
  state.timers.push({ ...createTimer('stopwatch', '다른 타이머', state.projects[0].id), id: 'other' });
  state = start(state);
  const action: Action = type === 'setPhase' ? { type, id: 'timer', now: origin + MIN, phase: 'long' }
    : type === 'updateTimer' ? { type, id: 'timer', now: origin + MIN, patch: { name: '변경' } }
    : { type, id: 'timer', now: origin + MIN };
  state = reducer(state, action);
  expect(state.sessions).toHaveLength(1);
  expect(state.sessions[0]).toMatchObject({ name: '테스트', duration: MIN });
  expect(state.events).toHaveLength(1);
});

test('work segment metadata and phase length survive a JSON round trip', () => {
  let state = start(fixture());
  state = reducer(state, { type: 'pause', id: 'timer', now: origin + 10_000 });
  const restored = parseBackup(JSON.stringify(toData(state)));
  expect(restored.timers[0]).toEqual(state.timers[0]);
  expect(liveSessions({ ...restored, events: [] }, origin + MIN)[0].duration).toBe(10_000);
});

test('invalid backup replacement preserves all current data', () => {
  const state = start(fixture());
  expect(reducer(state, { type: 'replace', data: {} })).toBe(state);
  expect(reducer(state, { type: 'replace', data: { ...toData(state), version: 99 } })).toBe(state);
});

test('undo after the original project is deleted restores the record into an existing project', () => {
  let state = reducer(start(fixture('stopwatch')), { type: 'saveStopwatch', id: 'timer', now: origin + MIN });
  const removed = state.sessions[0];
  state = reducer(state, { type: 'removeSession', id: removed.id });
  state = reducer(state, { type: 'removeProject', id: removed.projectId });
  state = reducer(state, { type: 'addSession', session: removed });
  expect(state.sessions[0]).toEqual({ ...removed, projectId: state.projects[0].id });
  expect(parseBackup(JSON.stringify(toData(state))).sessions).toEqual(state.sessions);
  expect(reducer(state, { type: 'addSession', session: removed })).toBe(state);
});

test('clock rollback before any accumulated work cannot resume before the original session start', () => {
  let state = start(fixture('stopwatch'), origin + 10_000);
  state = reducer(state, { type: 'pause', id: 'timer', now: origin + 9_000 });
  state = start(state, origin + 9_000);
  expect(state.timers[0]).toMatchObject({ sessionStart: origin + 10_000, startedAt: origin + 10_000, elapsed: 0 });
  expect(parseBackup(JSON.stringify(toData(state))).timers[0]).toEqual(state.timers[0]);
  state = reducer(state, { type: 'saveStopwatch', id: 'timer', now: origin + 12_000 });
  expect(state.sessions[0]).toMatchObject({ duration: 2_000, segments: [{ start: origin + 10_000, end: origin + 12_000 }] });
});

test('clock rollback after accumulated work keeps resumed intervals nonoverlapping', () => {
  let state = start(fixture('stopwatch'));
  state = reducer(state, { type: 'pause', id: 'timer', now: origin + MIN });
  state = start(state, origin + 30_000);
  expect(state.timers[0].startedAt).toBe(origin + MIN);
  expect(workElapsed(state.timers[0], origin + 45_000)).toBe(MIN);
  state = reducer(state, { type: 'pause', id: 'timer', now: origin + 90_000 });
  state = start(state, origin + 75_000);
  expect(state.timers[0].startedAt).toBe(origin + 90_000);
  state = reducer(state, { type: 'saveStopwatch', id: 'timer', now: origin + 2 * MIN });
  expect(state.sessions[0].duration).toBe(2 * MIN);
  expect(state.sessions[0].segments).toEqual([
    { start: origin, end: origin + MIN },
    { start: origin + MIN, end: origin + 90_000 },
    { start: origin + 90_000, end: origin + 2 * MIN },
  ]);
  expect(parseBackup(JSON.stringify(toData(state))).sessions[0]).toEqual(state.sessions[0]);
});

test('duration presets cannot discard running or paused work even through direct actions', () => {
  let state = start(fixture('countdown'));
  expect(reducer(state, { type: 'setDuration', id: 'timer', ms: 5 * MIN, now: origin + 20_000 })).toBe(state);
  state = reducer(state, { type: 'pause', id: 'timer', now: origin + 30_000 });
  expect(reducer(state, { type: 'setDuration', id: 'timer', ms: 5 * MIN, now: origin + 40_000 })).toBe(state);
  state = start(state, origin + MIN);
  state = reducer(state, { type: 'setDuration', id: 'timer', ms: 5 * MIN, now: origin + MIN + 30_000 });
  expect(state.sessions[0].duration).toBe(MIN);
  expect(state.timers[0]).toMatchObject({ duration: MIN, elapsed: 0, running: false });
  state = reducer(state, { type: 'setDuration', id: 'timer', ms: 5 * MIN, now: origin + 2 * MIN });
  expect(state.timers[0].duration).toBe(5 * MIN);
});

test('clock rollback cannot append an earlier lap and invalidate the next load', () => {
  let state = start(fixture('stopwatch'));
  state = reducer(state, { type: 'lap', id: 'timer', now: origin + MIN });
  state = reducer(state, { type: 'lap', id: 'timer', now: origin + 30_000 });
  expect(state.timers[0].laps).toEqual([MIN]);
  state = reducer(state, { type: 'lap', id: 'timer', now: origin + 90_000 });
  expect(state.timers[0].laps).toEqual([MIN, 90_000]);
  expect(parseBackup(JSON.stringify(toData(state))).timers[0].laps).toEqual([MIN, 90_000]);
});

test('adding time cannot shrink a legacy countdown longer than the current creation limit', () => {
  let state = fixture('countdown');
  state.timers[0].duration = 1441 * MIN;
  state = start(state);
  state = reducer(state, { type: 'addDuration', id: 'timer', ms: MIN, now: origin + MIN });
  expect(state.timers[0]).toMatchObject({ duration: 1441 * MIN, running: true, startedAt: origin });
  expect(state.sessions).toHaveLength(0);
});

test.each([0, 30_000])('an early skip (%i ms) after a long break goes to short break instead of looping', (worked) => {
  let state = fixture();
  state.timers[0].round = 3;
  state = start(state);
  state = reducer(state, { type: 'tick', now: origin + MIN });
  expect(state.timers[0]).toMatchObject({ round: 4, phase: 'long' });
  const focusAt = origin + 16 * MIN;
  state = reducer(state, { type: 'tick', now: focusAt });
  expect(state.timers[0]).toMatchObject({ round: 4, phase: 'focus', running: false });
  if (worked > 0) state = start(state, focusAt);
  state = reducer(state, { type: 'skip', id: 'timer', now: focusAt + worked });
  expect(state.timers[0]).toMatchObject({ round: 4, phase: 'short', running: false });
});

test('reset at focus expiry preserves the automatically started break', () => {
  const state = reducer(start(fixture()), { type: 'reset', id: 'timer', now: origin + MIN });
  expect(state.timers[0]).toMatchObject({ phase: 'short', running: true, startedAt: origin + MIN });
  expect(state.sessions).toHaveLength(1);
  expect(state.events).toHaveLength(1);
});

test('adding time at countdown expiry does not change the next run duration', () => {
  const state = reducer(start(fixture('countdown')), { type: 'addDuration', id: 'timer', ms: MIN, now: origin + MIN });
  expect(state.timers[0]).toMatchObject({ duration: MIN, running: false, elapsed: 0 });
  expect(state.sessions).toHaveLength(1);
});

test.each(['short', 'long'] as const)('phase choice %s at focus expiry preserves completion and honors the selection', (phase) => {
  const state = reducer(start(fixture()), { type: 'setPhase', id: 'timer', phase, now: origin + MIN });
  expect(state.timers[0]).toMatchObject({ phase, running: phase === 'short', round: 1 });
  expect(state.sessions).toHaveLength(1);
  expect(state.events).toHaveLength(1);
});

test('session metadata editing preserves source kind, pauses, and unchanged time values', () => {
  let state = start(fixture('stopwatch'));
  state = reducer(state, { type: 'pause', id: 'timer', now: origin + 10_000 });
  state = start(state, origin + MIN);
  state = reducer(state, { type: 'saveStopwatch', id: 'timer', now: origin + MIN + 20_000 });
  const original = state.sessions[0];
  state = reducer(state, { type: 'updateSession', id: original.id, patch: {
    name: '수정한 이름', projectId: state.projects[1].id, start: original.start, duration: original.duration,
  } });
  expect(state.sessions[0]).toMatchObject({ name: '수정한 이름', projectId: state.projects[1].id, kind: 'stopwatch', end: original.end });
  expect(state.sessions[0].segments).toBe(original.segments);
  expect(parseBackup(JSON.stringify(toData(state))).sessions[0]).toEqual(state.sessions[0]);
});

test.each(['start', 'duration'] as const)('editing session %s preserves segments or explicitly rebuilds duration', (field) => {
  let state = start(fixture('stopwatch'));
  state = reducer(state, { type: 'pause', id: 'timer', now: origin + 10_000 });
  state = start(state, origin + MIN);
  state = reducer(state, { type: 'saveStopwatch', id: 'timer', now: origin + MIN + 20_000 });
  const original = state.sessions[0];
  const patch = field === 'start' ? { start: origin + 2 * MIN } : { duration: 2 * MIN };
  state = reducer(state, { type: 'updateSession', id: original.id, patch, rebuild: field === 'duration' });
  const edited = state.sessions[0];
  expect(edited.kind).toBe('stopwatch');
  if (field === 'start') {
    expect(edited.end).toBe(original.end + 2 * MIN);
    expect(edited.segments).toEqual(original.segments!.map((s) => ({ start: s.start + 2 * MIN, end: s.end + 2 * MIN })));
  } else {
    expect(edited.end).toBe(edited.start + edited.duration);
    expect(edited.segments).toEqual([{ start: edited.start, end: edited.end }]);
  }
  expect(parseBackup(JSON.stringify(toData(state))).sessions[0]).toEqual(edited);
});

test('session editing rejects invalid time and remaps a removed project', () => {
  let state = reducer(start(fixture('stopwatch')), { type: 'saveStopwatch', id: 'timer', now: origin + MIN });
  const original = state.sessions[0];
  expect(reducer(state, { type: 'updateSession', id: original.id, patch: { duration: Infinity } })).toBe(state);
  expect(reducer(state, { type: 'updateSession', id: original.id, patch: { start: NaN } })).toBe(state);
  state = reducer(state, { type: 'updateSession', id: original.id, patch: { projectId: 'removed-project' } });
  expect(state.sessions[0].projectId).toBe(state.projects[0].id);
});

test('reset undo restores a paused snapshot without counting the wait before undo', () => {
  let state = start(fixture('stopwatch'));
  state = reducer(state, { type: 'lap', id: 'timer', now: origin + MIN });
  const snapshot = state.timers[0];
  state = reducer(state, { type: 'reset', id: 'timer', now: origin + 2 * MIN });
  state = reducer(state, { type: 'restoreTimer', timer: snapshot, resetAt: origin + 2 * MIN, now: origin + 10 * MIN });
  expect(state.timers[0]).toMatchObject({ running: false, elapsed: 2 * MIN, laps: [MIN], segments: [{ start: origin, end: origin + 2 * MIN }] });
  expect(parseBackup(JSON.stringify(toData(state))).timers[0]).toEqual(state.timers[0]);
  expect(reducer(state, { type: 'restoreTimer', timer: snapshot, resetAt: origin + 2 * MIN, now: origin + 11 * MIN })).toBe(state);
});

test('reset undo cannot restore already completed countdown work', () => {
  let state = start(fixture('countdown'));
  const snapshot = state.timers[0];
  state = reducer(state, { type: 'reset', id: 'timer', now: origin + MIN });
  expect(state.sessions).toHaveLength(1);
  expect(reducer(state, { type: 'restoreTimer', timer: snapshot, resetAt: origin + MIN, now: origin + 2 * MIN })).toBe(state);
});

test('reset undo cannot overwrite a new run or recreate a deleted timer', () => {
  let state = start(fixture('stopwatch'));
  const snapshot = state.timers[0];
  state = reducer(state, { type: 'reset', id: 'timer', now: origin + MIN });
  state = start(state, origin + 2 * MIN);
  expect(reducer(state, { type: 'restoreTimer', timer: snapshot, resetAt: origin + MIN, now: origin + 3 * MIN })).toBe(state);
  state = reducer(state, { type: 'addTimer', timer: { ...createTimer('stopwatch', '다른 타이머', state.projects[0].id), id: 'other' } });
  state = reducer(state, { type: 'removeTimer', id: 'timer', now: origin + 3 * MIN });
  expect(reducer(state, { type: 'restoreTimer', timer: snapshot, resetAt: origin + MIN, now: origin + 4 * MIN })).toBe(state);
});

test('reset undo after project deletion keeps references valid', () => {
  let state = start(fixture('stopwatch'));
  const snapshot = state.timers[0];
  state = reducer(state, { type: 'reset', id: 'timer', now: origin + MIN });
  state = reducer(state, { type: 'removeProject', id: snapshot.projectId });
  state = reducer(state, { type: 'restoreTimer', timer: snapshot, resetAt: origin + MIN, now: origin + 2 * MIN });
  expect(state.timers[0]).toMatchObject({ projectId: state.projects[0].id, elapsed: 0, running: false });
  expect(state.timers.some(t => t.id === snapshot.id)).toBe(false);
  expect(state.sessions.reduce((sum, s) => sum + s.duration, 0)).toBe(MIN);
  expect(parseBackup(JSON.stringify(toData(state))).timers[0]).toEqual(state.timers[0]);
});

test('reset undo preserves the original session start across a clock rollback', () => {
  let state = start(fixture('stopwatch'), origin + 10_000);
  const snapshot = state.timers[0];
  state = reducer(state, { type: 'reset', id: 'timer', now: origin + 9_000 });
  state = reducer(state, { type: 'restoreTimer', timer: snapshot, resetAt: origin + 9_000, now: origin + 9_500 });
  state = start(state, origin + 9_500);
  expect(state.timers[0]).toMatchObject({ sessionStart: origin + 10_000, startedAt: origin + 10_000, elapsed: 0 });
  expect(parseBackup(JSON.stringify(toData(state))).timers[0]).toEqual(state.timers[0]);
});

test('rebaseClock commits pending work before rebasing a running timer after >5s rollback', () => {
  let state = start(fixture('stopwatch'), origin);
  state = reducer(state, { type: 'pause', id: 'timer', now: origin + 30_000 });
  state = start(state, origin + 40_000);
  // Small (<5s) jitter does not rebase.
  const minor = reducer(state, { type: 'rebaseClock', now: origin + 37_000 });
  expect(minor).toBe(state);
  // Large (>5s) rollback commits prior pending work and rebases timer cleanly.
  const rebased = reducer(state, { type: 'rebaseClock', now: origin + 10_000 });
  expect(rebased.sessions).toHaveLength(1);
  expect(rebased.sessions[0]).toMatchObject({ duration: 30_000, segments: [{ start: origin, end: origin + 30_000 }] });
  expect(rebased.timers[0]).toMatchObject({
    running: true,
    sessionStart: origin + 10_000,
    startedAt: origin + 10_000,
    elapsed: 0,
    segments: [],
    laps: [],
  });
  expect(rebased.timers[0].recordedMs).toBeUndefined();
  expect(parseBackup(JSON.stringify(toData(rebased))).timers[0]).toEqual(rebased.timers[0]);
});

test('rebaseClock commits an active 20-minute open interval using previousNow before 1-hour rollback', () => {
  const running = start(fixture('stopwatch'), origin);
  const previousNow = origin + 20 * MIN;
  const rolledBack = origin - 40 * MIN;
  const rebased = reducer(running, { type: 'rebaseClock', now: rolledBack, previousNow });
  expect(rebased.sessions).toHaveLength(1);
  expect(rebased.sessions[0]).toMatchObject({
    start: origin,
    end: previousNow,
    duration: 20 * MIN,
    segments: [{ start: origin, end: previousNow }],
  });
  expect(rebased.timers[0]).toMatchObject({
    running: true,
    sessionStart: rolledBack,
    startedAt: rolledBack,
    elapsed: 0,
    segments: [],
  });
  expect(parseBackup(JSON.stringify(toData(rebased)))).toEqual(toData(rebased));
});

test('lap rejects 0ms, duplicate ms, and caps at 1000 laps', () => {
  let state = start(fixture('stopwatch'), origin);
  // 0ms lap is blocked.
  expect(reducer(state, { type: 'lap', id: 'timer', now: origin })).toBe(state);
  state = reducer(state, { type: 'lap', id: 'timer', now: origin + 1_000 });
  expect(state.timers[0].laps).toEqual([1_000]);
  // Duplicate same-ms lap is blocked.
  expect(reducer(state, { type: 'lap', id: 'timer', now: origin + 1_000 })).toBe(state);
  // Cap at 1,000 laps.
  const fullLaps = Array.from({ length: 1_000 }, (_, i) => (i + 1) * 1_000);
  const full: State = { ...state, timers: [{ ...state.timers[0], laps: fullLaps }] };
  expect(reducer(full, { type: 'lap', id: 'timer', now: origin + 2_000_000 })).toBe(full);
});
