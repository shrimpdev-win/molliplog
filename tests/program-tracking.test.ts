import { expect, test } from 'vitest';
import { initialData, createTimer } from '../src/state/defaults';
import { reducer, toData } from '../src/state/reducer';
import { liveSessions, statusText, workElapsed } from '../src/state/selectors';
import { parseBackup, sanitize, validateBackup } from '../src/lib/storage';
import { freezeBackup } from '../src/lib/backup';
import { mergeMany } from '../src/lib/merge';
import { projectPrograms, resetProgramObservation } from '../src/lib/focusProgram';
import type { Kind, State } from '../src/state/types';

const origin = 1_000_000;
function fixture(kind: Kind = 'stopwatch'): State {
  const data = initialData();
  data.projects.forEach(p => { p.timerKind = undefined; });
  data.projects[0].focusProgram = 'Code.exe';
  const timer = createTimer(kind, '개발', data.projects[0].id, 60_000);
  return { ...data, timers: [timer], activeId: timer.id, events: [] };
}
const start = (state: State, now = origin) => reducer(state, { type: 'start', id: state.activeId, now });
function sample(state: State, from: number, through: number, executable: string | null = 'code.EXE') {
  return reducer(state, { type: 'programActivity', activity: { through, executable,
    segments: executable ? [{ start: from, end: through, executable }] : [] } });
}

test('auto-start respects per-project monitoring, backup settings and timer boundaries', () => {
  const state = fixture();
  const launch = { type: 'start' as const, id: state.activeId, now: origin, launchedProgram: 'code.EXE' };
  expect(reducer(state, launch)).toBe(state);
  const enable = (s: State) => reducer(s, { type: 'updateProject', id: s.projects[0].id, patch: { autoStartOnProgramLaunch: true } });
  const enabled = enable(state);
  expect(reducer(enabled, { ...launch, launchedProgram: 'other.exe' })).toBe(enabled);
  const started = reducer(enabled, launch);
  expect(started.timers[0]).toMatchObject({ running: true, elapsed: 0, programGate: { active: false } });
  expect(reducer(started, launch)).toBe(started);
  const measured = sample(started, origin, origin + 2500);
  expect(measured.timers[0].elapsed).toBe(2500);
  const off = reducer(measured, { type: 'updateProject', id: state.projects[0].id, now: origin + 3000, patch: { programMonitoring: false } });
  expect(off.timers[0].programGate).toBeUndefined();
  const restored = parseBackup(JSON.stringify(toData(off)));
  expect(restored.projects[0]).toMatchObject({ focusProgram: 'Code.exe', programMonitoring: false, autoStartOnProgramLaunch: true });
  const paused = reducer({ ...restored, events: [] }, { type: 'pause', id: state.activeId, now: origin + 4000 });
  expect(reducer(paused, launch)).toBe(paused);
  const rest = enable(fixture('pomodoro'));
  rest.timers[0].phase = 'short';
  expect(reducer(rest, { ...launch, id: rest.activeId })).toBe(rest);
  const zero = enable(fixture('countdown'));
  zero.timers[0].duration = 0;
  expect(reducer(zero, { ...launch, id: zero.activeId })).toBe(zero);
});

test('repeated program-waiting observations leave state unchanged for autosave', () => {
  const active = sample(start(fixture()), origin, origin + 2000);
  const waiting = sample(active, origin + 2000, origin + 2250, null);
  for (let index = 1; index <= 60; index++) {
    expect(sample(waiting, origin + 2250, origin + 2250 + index * 250, null)).toBe(waiting);
  }
  expect(workElapsed(waiting.timers[0], origin + 60_000)).toBe(2000);
});

test('only matching foreground intervals count, including saved statistics and gaps', () => {
  let state = start(fixture());
  expect(state.timers[0]).toMatchObject({ running: true, startedAt: null, programGate: { active: false } });
  expect(statusText(state.timers[0], origin)).toBe('프로그램 대기');
  expect(workElapsed(state.timers[0], origin + 3600_000)).toBe(0);
  state = sample(state, origin, origin + 2000);
  state = sample(state, origin + 2000, origin + 5000, 'chrome.exe');
  expect(workElapsed(state.timers[0], origin + 10_000)).toBe(2000);
  state = sample(state, origin + 5000, origin + 7000);
  expect(liveSessions(state, origin + 8000)[0]).toMatchObject({ duration: 4000, segments: [
    { start: origin, end: origin + 2000 }, { start: origin + 5000, end: origin + 7000 },
  ] });
  state = reducer(state, { type: 'saveStopwatch', id: state.activeId, now: origin + 9000 });
  expect(state.sessions[0].duration).toBe(4000);
  expect(state.timers[0].programGate).toBeUndefined();
  expect(() => validateBackup(toData(state))).not.toThrow();
});

test('manual pause, reset, and resume reject old, duplicated or in-flight samples', () => {
  let state = sample(start(fixture()), origin - 1000, origin + 1000);
  state = sample(state, origin - 1000, origin + 1000);
  expect(state.timers[0].elapsed).toBe(1000);
  state = reducer(state, { type: 'pause', id: state.activeId, now: origin + 1500 });
  state = sample(state, origin + 1000, origin + 3000);
  expect(state.timers[0]).toMatchObject({ running: false, elapsed: 1000 });
  state = start(state, origin + 4000);
  state = sample(state, origin + 1000, origin + 5000);
  expect(state.timers[0].elapsed).toBe(2000);
  state = reducer(state, { type: 'discardTimer', id: state.activeId, now: origin + 6000 });
  state = sample(state, origin + 5000, origin + 7000);
  expect(state.timers[0]).toMatchObject({ running: false, elapsed: 0 });
});

test('clock rollback before gated resume preserves confirmed work and a readable backup', () => {
  let state = sample(start(fixture()), origin, origin + 2000);
  state = reducer(state, { type: 'pause', id: state.activeId, now: origin + 3000 });
  state = start(state, origin - 1000);
  expect(parseBackup(JSON.stringify(toData(state))).timers[0].programGate?.since).toBe(origin + 2000);
  state = sample(state, origin - 1000, origin + 4000);
  expect(state.timers[0].elapsed).toBe(4000);
});

test('projects are independent and unconfigured timers keep ordinary timing', () => {
  let state = fixture();
  state.projects[1].focusProgram = 'chrome.exe';
  state.timers.push(createTimer('stopwatch', '브라우저', state.projects[1].id), createTimer('stopwatch', '일반', state.projects[2].id));
  for (const timer of state.timers) state = reducer(state, { type: 'start', id: timer.id, now: origin });
  state = sample(state, origin, origin + 1000, 'chrome.exe');
  expect(state.timers.map(t => workElapsed(t, origin + 1000))).toEqual([0, 1000, 1000]);
});

test('changing or removing a project program preserves past work without counting waiting', () => {
  let state = sample(start(fixture()), origin, origin + 1000);
  state = reducer(state, { type: 'updateProject', id: state.projects[0].id, patch: { focusProgram: 'chrome.exe' }, now: origin + 2000 });
  state = sample(state, origin + 1000, origin + 3000, 'chrome.exe');
  expect(state.timers[0].elapsed).toBe(2000);
  state = reducer(state, { type: 'updateProject', id: state.projects[0].id, patch: { focusProgram: undefined }, now: origin + 4000 });
  expect(workElapsed(state.timers[0], origin + 5000)).toBe(3000);
  state = reducer(state, { type: 'updateProject', id: state.projects[0].id, patch: { focusProgram: 'Code.exe' }, now: origin + 5000 });
  expect(workElapsed(state.timers[0], origin + 9000)).toBe(3000);
  expect(() => validateBackup(toData(state))).not.toThrow();
});

test('moving a timer or deleting its project re-evaluates program restrictions', () => {
  let state = sample(start(fixture()), origin, origin + 1000);
  state = reducer(state, { type: 'updateTimer', id: state.activeId, patch: { projectId: state.projects[1].id }, now: origin + 2000 });
  expect(state.sessions[0].duration).toBe(1000);
  expect(workElapsed(state.timers[0], origin + 3000)).toBe(2000);
  state = reducer(state, { type: 'updateTimer', id: state.activeId, patch: { projectId: state.projects[0].id }, now: origin + 3000 });
  expect(state.timers[0].programGate?.active).toBe(false);
  state = reducer(state, { type: 'removeProject', id: state.projects[0].id, moveTo: state.projects[1].id, now: origin + 4000 });
  expect(workElapsed(state.timers[0], origin + 5000)).toBe(0);
  expect(state.sessions.reduce((sum, s) => sum + s.duration, 0)).toBe(2000);
  expect(() => validateBackup(toData(state))).not.toThrow();
});

test('pomodoro breaks run normally, automatic focus waits for the program', () => {
  let state = fixture('pomodoro');
  state.settings = { ...state.settings, focusMin: 1, shortMin: 1, autoStartBreak: true, autoStartFocus: true };
  state = start(state);
  state = reducer(state, { type: 'tick', now: origin + 120_000 });
  expect(state.timers[0].phase).toBe('focus');
  state = sample(state, origin, origin + 60_000);
  expect(state.timers[0]).toMatchObject({ phase: 'short', running: true, startedAt: origin + 60_000 });
  expect(state.timers[0].programGate).toBeUndefined();
  state = reducer(state, { type: 'tick', now: origin + 120_000 });
  expect(state.timers[0]).toMatchObject({ phase: 'focus', running: true, startedAt: null, programGate: { active: false } });
  expect(state.sessions[0].duration).toBe(60_000);
  expect(() => validateBackup(toData(state))).not.toThrow();
});

test('countdown completion and flow overtime depend on active time only', () => {
  let countdown = start(fixture('countdown'));
  countdown = sample(countdown, origin, origin + 30_000);
  countdown = sample(countdown, origin + 30_000, origin + 120_000, null);
  expect(countdown.timers[0].running).toBe(true);
  countdown = sample(countdown, origin + 120_000, origin + 160_000);
  expect(countdown.timers[0].running).toBe(false);
  expect(countdown.events).toHaveLength(1);
  let flow = fixture('pomodoro'); flow.settings.focusMin = 1; flow.timers[0].flow = true;
  flow = sample(start(flow), origin, origin + 70_000);
  expect(flow.timers[0]).toMatchObject({ running: true, elapsed: 70_000, overtimeNotified: true });
  expect(flow.events).toHaveLength(1);
  flow = sample(flow, origin + 70_000, origin + 80_000);
  expect(flow.events).toHaveLength(1);
});

test('restart and export never extrapolate unobserved time; program choice survives backup', () => {
  const state = sample(start(fixture()), origin, origin + 1000);
  const restored = parseBackup(JSON.stringify(toData(state)));
  expect(restored.projects[0].focusProgram).toBe('Code.exe');
  expect(workElapsed(restored.timers[0], origin + 86_400_000)).toBe(1000);
  const backup = freezeBackup(restored, origin + 86_400_000);
  expect(backup.timers[0]).toMatchObject({ elapsed: 1000, running: false });
  expect(backup.timers[0].programGate).toBeUndefined();
  expect(() => validateBackup(backup)).not.toThrow();
  const reopened = resetProgramObservation(restored, origin + 5000);
  const observed = sample({ ...reopened, events: [] }, origin + 1000, origin + 6000);
  expect(observed.timers[0].elapsed).toBe(2000);
});

test('invalid programs and invalid gated intervals fail validation', () => {
  const state = fixture();
  state.projects[0].focusProgram = 'C:\\Code.exe';
  expect(() => validateBackup(toData(state))).toThrow();
  expect(sanitize(toData(state)).projects[0].focusProgram).toBeUndefined();
  const active = sample(start(fixture()), origin, origin + 1000);
  active.timers[0].programGate!.since = origin + 500;
  expect(() => validateBackup(toData(active))).toThrow();
});

test('project sync can remove a restriction while retaining locally measured time', () => {
  const local = sample(start(fixture()), origin, origin + 1000);
  const remote = reducer(local, { type: 'updateProject', id: local.projects[0].id, patch: { focusProgram: undefined }, now: origin + 2000 });
  const merged = mergeMany(toData(local), [{ id: 'remote', data: toData(remote) }]);
  expect(merged.unresolved).toBe(0);
  expect(merged.data.projects[0].focusProgram).toBeUndefined();
  expect(merged.data.timers[0].programGate).toBeUndefined();
  expect(merged.data.timers[0].elapsed).toBe(1000);
});

test('multiple programs count either foreground app once and ignore other windows', () => {
  let state = fixture();
  state.projects[0].focusPrograms = ['Code.exe', 'Photoshop.exe'];
  state = start(state);
  state = reducer(state, { type: 'programActivity', activity: {
    through: origin + 7000, executable: 'PHOTOSHOP.EXE', segments: [
      { start: origin, end: origin + 2000, executable: 'code.exe' },
      { start: origin + 1000, end: origin + 3000, executable: 'Photoshop.exe' },
      { start: origin + 3000, end: origin + 5000, executable: 'chrome.exe' },
      { start: origin + 5000, end: origin + 7000, executable: 'Photoshop.exe' },
    ],
  } });
  expect(state.timers[0]).toMatchObject({ elapsed: 5000, programGate: { active: true }, segments: [
    { start: origin, end: origin + 3000 }, { start: origin + 5000, end: origin + 7000 },
  ] });
  state = sample(state, origin, origin + 7000, 'Photoshop.exe');
  expect(state.timers[0].elapsed).toBe(5000);
  state = reducer(state, { type: 'pause', id: state.activeId, now: origin + 8000 });
  state = sample(state, origin + 8000, origin + 9000, 'Photoshop.exe');
  expect(state.timers[0]).toMatchObject({ elapsed: 5000, running: false });
  expect(() => validateBackup(toData(state))).not.toThrow();
});

test('editing program lists preserves work, excludes earlier samples, and clearing resumes ordinary timing', () => {
  let state = sample(start(fixture()), origin, origin + 1000);
  state = reducer(state, { type: 'updateProject', id: state.projects[0].id, now: origin + 2000,
    patch: { focusPrograms: ['Code.exe', 'chrome.exe', 'CODE.EXE'] } });
  expect(state.projects[0].focusPrograms).toEqual(['Code.exe', 'chrome.exe']);
  expect(state.projects[0].focusProgram).toBeUndefined();
  state = sample(state, origin + 1000, origin + 3000, 'chrome.exe');
  expect(state.timers[0].elapsed).toBe(2000);
  const observed = state.timers[0];
  state = reducer(state, { type: 'updateProject', id: state.projects[0].id, now: origin + 4000,
    patch: { focusPrograms: ['CHROME.EXE', 'code.exe'] } });
  expect(state.timers[0]).toBe(observed);
  state = reducer(state, { type: 'updateProject', id: state.projects[0].id, now: origin + 5000,
    patch: { focusPrograms: ['Code.exe'] } });
  state = sample(state, origin + 4000, origin + 6000, 'chrome.exe');
  expect(state.timers[0]).toMatchObject({ elapsed: 2000, programGate: { active: false } });
  state = reducer(state, { type: 'updateProject', id: state.projects[0].id, now: origin + 7000,
    patch: { focusPrograms: [] } });
  expect(state.timers[0].programGate).toBeUndefined();
  expect(workElapsed(state.timers[0], origin + 8000)).toBe(3000);
});

test('list backup, reload and recovery preserve restrictions and support legacy single settings', () => {
  const legacy = fixture();
  expect(projectPrograms(parseBackup(JSON.stringify(toData(legacy))).projects[0])).toEqual(['Code.exe']);
  let state = reducer(legacy, { type: 'updateProject', id: legacy.projects[0].id, patch: { focusPrograms: ['Code.exe', 'chrome.exe'] }, now: origin });
  state = sample(start(state), origin, origin + 1000, 'chrome.exe');
  const restored = parseBackup(JSON.stringify(toData(state)));
  expect(restored.projects[0].focusPrograms).toEqual(['Code.exe', 'chrome.exe']);
  expect(freezeBackup(restored, origin + 90_000).timers[0]).toMatchObject({ elapsed: 1000, running: false });
  const reopened = resetProgramObservation(restored, origin + 5000);
  expect(sample({ ...reopened, events: [] }, origin + 1000, origin + 6000, 'chrome.exe').timers[0].elapsed).toBe(2000);
  expect(projectPrograms({ focusProgram: 'Code.exe', focusPrograms: [] })).toEqual([]);
  const invalid = { ...legacy.projects[0], focusPrograms: ['Code.exe', 'CODE.EXE', 'C:\\bad.exe', null] };
  expect(() => validateBackup({ ...toData(legacy), projects: [invalid] })).toThrow();
  expect(sanitize({ ...toData(legacy), projects: [invalid] }).projects[0].focusPrograms).toEqual(['Code.exe']);
  expect(reducer(legacy, { type: 'updateProject', id: legacy.projects[0].id, patch: { focusPrograms: ['C:\\bad.exe'] } })).toBe(legacy);
});

test('remote list additions and removals apply to active timers without losing confirmed work', () => {
  const local = sample(start(fixture()), origin, origin + 1000);
  const remote = reducer(local, { type: 'updateProject', id: local.projects[0].id,
    patch: { focusPrograms: ['Code.exe', 'chrome.exe'] }, now: origin + 2000 });
  const merged = mergeMany(toData(local), [{ id: 'remote', data: toData(remote) }]);
  expect(merged.unresolved).toBe(0);
  expect(merged.data.projects[0].focusPrograms).toEqual(['Code.exe', 'chrome.exe']);
  expect(merged.data.timers[0]).toMatchObject({ elapsed: 1000, running: true, programGate: { active: false } });
  const cleared = reducer({ ...merged.data, events: [] }, { type: 'updateProject', id: local.projects[0].id,
    patch: { focusPrograms: [] }, now: Date.now() });
  const removed = mergeMany(merged.data, [{ id: 'remote', data: toData(cleared) }]);
  expect(removed.unresolved).toBe(0);
  expect(removed.data.projects[0].focusPrograms).toEqual([]);
  expect(removed.data.timers[0]).toMatchObject({ elapsed: 1000, running: true, programGate: undefined });
});

test('multiple programs keep pomodoro breaks unrestricted and allow the second app in the next focus', () => {
  let state = fixture('pomodoro');
  state.projects[0].focusPrograms = ['Code.exe', 'Photoshop.exe'];
  state.settings = { ...state.settings, focusMin: 1, shortMin: 1, autoStartBreak: true, autoStartFocus: true };
  state = sample(start(state), origin, origin + 60_000, 'Photoshop.exe');
  expect(state.timers[0]).toMatchObject({ phase: 'short', running: true, programGate: undefined });
  state = reducer(state, { type: 'tick', now: origin + 120_000 });
  expect(state.timers[0]).toMatchObject({ phase: 'focus', programGate: { active: false } });
  state = sample(state, origin + 120_000, origin + 125_000, 'Photoshop.exe');
  expect(state.timers[0]).toMatchObject({ elapsed: 5000, programGate: { active: true } });
});

test('rebaseClock commits confirmed gated work and rebases programGate safely', () => {
  let state = sample(start(fixture(), origin), origin, origin + 20_000);
  state = reducer(state, { type: 'rebaseClock', now: origin + 5_000 });
  expect(state.sessions).toHaveLength(1);
  expect(state.sessions[0]).toMatchObject({ duration: 20_000, segments: [{ start: origin, end: origin + 20_000 }] });
  expect(state.timers[0]).toMatchObject({
    running: true,
    startedAt: null,
    sessionStart: origin + 5_000,
    elapsed: 0,
    segments: [],
    programGate: { since: origin + 5_000, active: true },
  });
  expect(state.timers[0].recordedMs).toBeUndefined();
  expect(() => validateBackup(toData(state))).not.toThrow();
});

test('start with ignoreGate bypasses program gate for stopped and running timers without mutating project config', () => {
  const base = fixture();
  // Stopped timer started with ignoreGate runs directly without programGate.
  const direct = reducer(base, { type: 'start', id: base.activeId, now: origin, ignoreGate: true });
  expect(direct.timers[0]).toMatchObject({ running: true, startedAt: origin, programGate: undefined });
  expect(direct.projects[0].focusProgram).toBe('Code.exe');
  expect(() => validateBackup(toData(direct))).not.toThrow();

  // Running gated timer switched with ignoreGate preserves confirmed work and resumes ordinary timing.
  let waiting = sample(start(base, origin), origin, origin + 3_000);
  waiting = reducer(waiting, { type: 'start', id: waiting.activeId, now: origin + 5_000, ignoreGate: true });
  expect(waiting.timers[0]).toMatchObject({
    running: true,
    startedAt: origin + 5_000,
    programGate: undefined,
    elapsed: 3_000,
  });
  expect(workElapsed(waiting.timers[0], origin + 8_000)).toBe(6_000);
  expect(waiting.projects[0].focusProgram).toBe('Code.exe');
  expect(() => validateBackup(toData(waiting))).not.toThrow();
});
