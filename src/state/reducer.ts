import { tr } from '../i18n';
import { validateBackup } from '../lib/storage';
import { MIN } from '../lib/time';
import { uid } from '../lib/util';
import { valueFingerprint } from '../lib/valueFingerprint';
import { includesProgram, normalizePrograms, resetProgramObservation, samePrograms, validProgram, validPrograms } from '../lib/focusProgram';
import type { ProgramActivity } from '../lib/programTracking';
import { createTimer, KINDS } from './defaults';
import { focusProgramsFor, idleTimeoutFor, isFlowFocus, pendingSegments, PHASE_LABEL, segmentDuration, settingsForProject, targetOf, timerPhaseMs, workElapsed, workSegments } from './selectors';
import { intersectActivity, validIdleMinutes, validIdleSeconds } from '../lib/idleTracking';
import type { AppEvent, Data, Phase, Project, Session, Settings, State, Timer, WorkSegment } from './types';

export type Action =
  | { type: 'tick'; now: number }
  | { type: 'rebaseClock'; now: number; previousNow?: number }
  | { type: 'programActivity'; activity: ProgramActivity }
  | { type: 'start'; id: string; now: number; launchedProgram?: string; ignoreGate?: boolean }
  | { type: 'pause'; id: string; now: number }
  | { type: 'reset'; id: string; now?: number }
  | { type: 'resetPomodoro'; id: string; now: number }
  | { type: 'discardTimer'; id: string; now: number }
  | { type: 'restoreTimer'; timer: Timer; resetAt: number; now: number }
  | { type: 'skip'; id: string; now: number }
  | { type: 'setPhase'; id: string; phase: Phase; now?: number }
  | { type: 'lap'; id: string; now: number }
  | { type: 'saveStopwatch'; id: string; now: number }
  | { type: 'setDuration'; id: string; ms: number; now?: number }
  | { type: 'addDuration'; id: string; ms: number; now?: number }
  | { type: 'addTimer'; timer: Timer }
  | { type: 'updateTimer'; id: string; patch: Partial<Pick<Timer, 'name' | 'projectId' | 'duration' | 'track' | 'pomodoro' | 'flow'>>; now?: number }
  | { type: 'removeTimer'; id: string; now?: number }
  | { type: 'select'; id: string }
  | { type: 'selectProject'; id: string }
  | { type: 'addSession'; session: Session }
  | { type: 'updateSession'; id: string; rebuild?: boolean; patch: Partial<Pick<Session, 'name' | 'projectId' | 'start' | 'duration' | 'note' | 'tags' | 'laps'>> }
  | { type: 'removeSession'; id: string }
  | { type: 'settings'; patch: Partial<Settings> }
  | { type: 'addProject'; project: Project }
  | { type: 'updateProject'; id: string; patch: Partial<Omit<Project, 'id'>>; now?: number }
  | { type: 'removeProject'; id: string; moveTo?: string; deleteData?: boolean; now?: number }
  | { type: 'clearEvents' }
  | { type: 'replace'; data: unknown };

function mapTimer(state: State, id: string, fn: (t: Timer) => Timer): State {
  let changed = false;
  const timers = state.timers.map(t => {
    const next = t.id === id ? fn(t) : t;
    changed ||= next !== t;
    return next;
  });
  return changed ? { ...state, timers } : state;
}

function startTimer(t: Timer, s: Settings, now: number, projects: Project[] = [], ignoreGate = false): Timer {
  if (t.running || (t.kind === 'countdown' && t.duration === 0)) return t;
  const segments = workSegments(t, now);
  const idleTimeout = idleTimeoutFor(t, projects);
  const gated = !ignoreGate && (focusProgramsFor(t, projects).length > 0 || idleTimeout > 0);
  const resumeAt = Math.max(now, t.sessionStart ?? now, segments.at(-1)?.end ?? now);
  return {
    ...t,
    running: true,
    startedAt: gated ? null : resumeAt,
    programGate: gated ? { since: resumeAt, active: false, ...(idleTimeout ? { reason: 'idle' as const } : {}) } : undefined,
    sessionStart: t.sessionStart ?? segments[0]?.start ?? now,
    segments,
    phaseDuration: t.kind === 'pomodoro' ? t.phaseDuration ?? timerPhaseMs(t, s, t.phase, projects) : undefined,
  };
}

function pauseTimer(t: Timer, s: Settings, now: number, projects: Project[] = []): Timer {
  if (!t.running) return t;
  const segments = workSegments(t, now);
  return {
    ...t,
    running: false,
    programGate: undefined,
    startedAt: null,
    elapsed: segmentDuration(segments),
    segments,
    phaseDuration: t.kind === 'pomodoro' ? t.phaseDuration ?? timerPhaseMs(t, s, t.phase, projects) : undefined,
  };
}

function cleared(t: Timer): Timer {
  return { ...t, running: false, programGate: undefined, startedAt: null, elapsed: 0, recordedMs: 0, sessionStart: null, segments: [], phaseDuration: undefined, overtimeNotified: false };
}

function makeSession(t: Timer, segments: WorkSegment[]): Session {
  const duration = segmentDuration(segments);
  return {
    id: uid(), name: t.name, projectId: t.projectId, kind: t.kind,
    start: segments[0].start,
    end: segments[segments.length - 1].end,
    duration,
    segments,
    ...(t.taskId ? { taskId: t.taskId } : {}),
    ...(t.kind === 'stopwatch' ? { laps: t.laps.map((lap) => lap - (t.recordedMs ?? 0)).filter((lap) => lap > 0 && lap <= duration) } : {}),
  };
}

function recordPending(state: State, t: Timer, now: number): State {
  if (!t.track || (t.kind === 'pomodoro' && t.phase !== 'focus')) return state;
  const segments = pendingSegments(t, now, isFlowFocus(t) ? Infinity : targetOf(t, state.settings, state.projects) ?? Infinity);
  if (!segments.length) return state;
  const session = makeSession(t, segments);
  if (t.kind === 'pomodoro') session.pomodoroCompleted = false;
  return { ...state, sessions: [...state.sessions, session] };
}

function splitTimer(state: State, t: Timer, now: number): State {
  const paused = pauseTimer(t, state.settings, now, state.projects);
  const split = { ...paused, recordedMs: paused.elapsed };
  return mapTimer(recordPending(state, t, now), t.id, () => t.running ? startTimer(split, state.settings, now, state.projects) : split);
}

/** Commit work under its original mode before applying a project's new mode. */
function configureProjectTimer(state: State, id: string, project: Project, now: number): State {
  let timer = state.timers.find(t => t.id === id);
  if (!timer) return state;
  const kind = project.timerKind ?? timer.kind;
  const duration = project.countdownMin === undefined ? timer.duration : project.countdownMin * MIN;
  const flow = project.flow ?? timer.flow;
  const reset = kind !== timer.kind || (kind === 'countdown' && duration !== timer.duration)
    || (kind === 'pomodoro' && Boolean(flow) !== Boolean(timer.flow));
  let next = state;
  if (reset) {
    next = settleTimer(next, id, now);
    timer = next.timers.find(t => t.id === id)!;
    next = recordPending(next, timer, now);
    timer = { ...cleared(timer), kind, phase: 'focus', round: 0, laps: [] };
  }
  return mapTimer(next, id, () => ({ ...timer!, duration, flow,
    phaseDuration: timer!.kind === 'pomodoro' && (timer!.running || timer!.elapsed > 0)
      ? timer!.phaseDuration ?? timerPhaseMs(timer!, state.settings, timer!.phase, state.projects) : timer!.phaseDuration,
    ...(project.timerKind ? { pomodoro: undefined } : {}),
  }));
}

function event(title: string, body: string, extra: Partial<Pick<AppEvent, 'timerId' | 'celebrate' | 'at' | 'sound'>> = {}): AppEvent {
  return { id: uid(), title, body, ...extra };
}

/** 뽀모도로를 다음 단계로 넘긴다. completed 가 false 면 건너뛰기 */
function advancePomodoro(state: State, t: Timer, now: number, completed: boolean): State {
  const s = settingsForProject(state.settings, t.projectId, state.projects);
  const total = targetOf(t, s)!;
  const full = workSegments(t, now, isFlowFocus(t) ? Infinity : total);
  const segments = pendingSegments(t, now, isFlowFocus(t) ? Infinity : total);
  const worked = segmentDuration(full);
  // 실제로 끝난 순간. 앱이 꺼져 있다가 다시 켜져도 기록 시각이 맞도록 계산한다
  const endAt = full[full.length - 1]?.end ?? now;

  let sessions = state.sessions;
  let round = t.round;
  const roundAdvanced = t.phase === 'focus' && worked >= total;
  if (t.phase === 'focus') {
    if (t.track && segments.length) {
      sessions = [...sessions, { ...makeSession(t, segments), pomodoroCompleted: worked >= total }];
    }
    if (roundAdvanced) round += 1;
  }

  const next: Phase = t.phase === 'focus' ? (roundAdvanced && round % (t.pomodoro?.longEvery ?? s.longEvery) === 0 ? 'long' : 'short') : 'focus';
  // 끝난 지 오래됐으면(자리를 비웠으면) 다음 단계를 저절로 시작하지 않는다
  const fresh = now >= endAt && now - endAt < 60_000;
  const auto = (completed || (isFlowFocus(t) && worked >= total)) && fresh && (next === 'focus' ? s.autoStartFocus : s.autoStartBreak);
  const nextTimer: Timer = {
    ...cleared(t),
    phase: next,
    round,
  };

  let events = state.events;
  if (completed) {
    events = [
      ...events,
      t.phase === 'focus'
        ? event(tr("집중 끝"), tr("{0} · {1} {2}분{3}", t.name, PHASE_LABEL[next], Math.round(timerPhaseMs(t, s, next) / MIN), auto ? tr(" 시작") : ''), { timerId: t.id, celebrate: true, at: endAt, sound: 'focusComplete' })
        : event(tr("휴식 끝"), tr("{0} · 다시 집중할 시간이에요", t.name), { timerId: t.id, at: endAt, sound: 'breakComplete' }),
    ];
  }
  return mapTimer({ ...state, sessions, events }, t.id, () => auto ? startTimer(nextTimer, s, now, state.projects) : nextTimer);
}

function finishCountdown(state: State, t: Timer, now: number): State {
  const segments = pendingSegments(t, now, t.duration);
  const sessions = t.track && segments.length
    ? [...state.sessions, makeSession(t, segments)]
    : state.sessions;
  const endAt = workSegments(t, now, t.duration).at(-1)?.end ?? now;
  const events = [...state.events, event(tr("타이머 끝"), tr("{0} · {1}분이 지났어요", t.name, Math.round(t.duration / MIN)), { timerId: t.id, celebrate: true, at: endAt, sound: 'countdownComplete' })];
  return mapTimer({ ...state, sessions, events }, t.id, cleared);
}

/** 조작 직전에도 만료를 확정한다. 새 단계에 같은 pause/skip을 다시 적용하지 않는다. */
function settleTimer(state: State, id: string, now: number): State {
  const timer = state.timers.find((t) => t.id === id);
  if (!timer) return state;
  if (timer.kind === 'countdown' && timer.duration === 0) return state;
  const target = targetOf(timer, state.settings, state.projects);
  if (target === null || workElapsed(timer, now) < target) return state;
  if (isFlowFocus(timer)) {
    if (timer.overtimeNotified) return state;
    const reachedAt = workSegments(timer, now, target).at(-1)?.end ?? now;
    return mapTimer({ ...state, events: [...state.events, event(tr("집중 목표 달성"), tr("{0} · 초과 집중을 이어가요. 준비되면 휴식을 시작하세요.", timer.name), { timerId: timer.id, celebrate: true, at: reachedAt, sound: 'focusComplete' })] }, timer.id, (t) => ({ ...t, overtimeNotified: true }));
  }
  return timer.kind === 'pomodoro'
    ? advancePomodoro(state, timer, now, true)
    : finishCountdown(state, timer, now);
}

function validMonitorSettings(project: Partial<Project>): boolean {
  return (project.programMonitoring === undefined || typeof project.programMonitoring === 'boolean')
    && (project.autoStartOnProgramLaunch === undefined || typeof project.autoStartOnProgramLaunch === 'boolean');
}

function reduce(state: State, action: Action): State {
  switch (action.type) {
    case 'programActivity': {
      const { through, executable, segments: samples } = action.activity;
      if (!Number.isFinite(through)) return state;
      let next = state;
      for (const timer of state.timers) {
        const programs = focusProgramsFor(timer, state.projects);
        const idleTimeout = idleTimeoutFor(timer, state.projects);
        if (!timer.running || !timer.programGate || (!programs.length && !idleTimeout) || through <= timer.programGate.since) continue;
        const idle = action.activity.idle?.find(item => item.timeoutMs === idleTimeout);
        const programIntervals = samples.filter(sample => includesProgram(programs, sample.executable));
        const eligible = idleTimeout ? (programs.length ? intersectActivity(programIntervals, idle?.segments ?? []) : idle?.segments ?? []) : programIntervals;
        const segments = [...timer.segments ?? []];
        let cursor = Math.max(timer.programGate.since, timer.sessionStart ?? through, segments.at(-1)?.end ?? -Infinity);
        for (const sample of eligible) {
          if (!Number.isFinite(sample.start) || !Number.isFinite(sample.end)) continue;
          const start = Math.max(cursor, sample.start), end = Math.min(through, sample.end);
          if (end <= start) continue;
          const last = segments.at(-1);
          if (last?.end === start) segments[segments.length - 1] = { start: last.start, end };
          else segments.push({ start, end });
          cursor = end;
        }
        const elapsed = segmentDuration(segments);
        const idleActive = !idleTimeout || idle?.active === true;
        const active = idleActive && (!programs.length || includesProgram(programs, executable));
        const reason = !idleActive ? 'idle' as const : undefined;
        if (elapsed === timer.elapsed && active === timer.programGate.active && reason === timer.programGate.reason) continue;
        next = mapTimer(next, timer.id, t => ({ ...t, segments, elapsed, programGate: { since: through, active, ...(reason ? { reason } : {}) } }));
        next = settleTimer(next, timer.id, through);
      }
      return next;
    }
    case 'rebaseClock': {
      if (!Number.isFinite(action.now) || Math.abs(action.now) > 8.64e15) return state;
      const previousNow = typeof action.previousNow === 'number'
        && Number.isFinite(action.previousNow)
        && Math.abs(action.previousNow) <= 8.64e15
        ? action.previousNow
        : undefined;
      let next = state;
      let changed = false;
      const timers = state.timers.map((t) => {
        if (!t.running) return t;
        const anchor = t.programGate ? t.programGate.since : t.startedAt;
        if (anchor === null || !Number.isFinite(anchor) || action.now >= anchor - 5_000) return t;
        const commitAt = Math.max(anchor, previousNow ?? anchor);
        const segments = pendingSegments(t, commitAt, isFlowFocus(t) ? Infinity : targetOf(t, next.settings, next.projects) ?? Infinity);
        const worked = segmentDuration(segments);
        if (worked > 0 && t.track && !(t.kind === 'pomodoro' && t.phase !== 'focus')) {
          const session = makeSession(t, segments);
          if (t.kind === 'pomodoro') session.pomodoroCompleted = false;
          next = { ...next, sessions: [...next.sessions, session] };
        }
        changed = true;
        return {
          ...t,
          sessionStart: action.now,
          segments: [],
          elapsed: 0,
          recordedMs: undefined,
          laps: [],
          overtimeNotified: false,
          startedAt: t.programGate ? null : action.now,
          programGate: t.programGate ? { ...t.programGate, since: action.now } : undefined,
        };
      });
      return changed ? { ...next, timers } : state;
    }
    case 'tick': {
      let next = state;
      for (const t of state.timers) {
        if (t.kind === 'stopwatch' || (!t.running && t.elapsed === 0)) continue;
        next = settleTimer(next, t.id, action.now);
      }
      return next;
    }
    case 'start': {
      if (action.launchedProgram !== undefined) {
        const timer = state.timers.find(t => t.id === action.id);
        const project = state.projects.find(p => p.id === timer?.projectId);
        if (!timer || timer.running || !project?.autoStartOnProgramLaunch
          || !includesProgram(focusProgramsFor(timer, state.projects), action.launchedProgram)) return state;
      }
      const settled = settleTimer(state, action.id, action.now);
      if (settled !== state && !isFlowFocus(settled.timers.find((t) => t.id === action.id)!)) return settled;
      return mapTimer(settled, action.id, (t) => {
        if (action.ignoreGate && t.running && t.programGate) {
          const segments = workSegments(t, action.now);
          const resumeAt = Math.max(action.now, t.sessionStart ?? action.now, segments.at(-1)?.end ?? action.now);
          return {
            ...t,
            startedAt: resumeAt,
            programGate: undefined,
            segments,
          };
        }
        return startTimer(t, settled.settings, action.now, settled.projects, action.ignoreGate);
      });
    }
    case 'pause': {
      const settled = settleTimer(state, action.id, action.now);
      if (settled !== state && !isFlowFocus(settled.timers.find((t) => t.id === action.id)!)) return settled;
      return mapTimer(settled, action.id, (t) => pauseTimer(t, settled.settings, action.now, settled.projects));
    }
    case 'reset': {
      const now = action.now ?? Date.now();
      let settled = settleTimer(state, action.id, now);
      if (settled !== state && !isFlowFocus(settled.timers.find((t) => t.id === action.id)!)) return settled;
      const t = settled.timers.find((t) => t.id === action.id);
      if (t) settled = recordPending(settled, t, now);
      return mapTimer(settled, action.id, (t) => ({ ...cleared(t), laps: [] }));
    }
    case 'resetPomodoro': {
      const original = state.timers.find(t => t.id === action.id);
      if (!original || original.kind !== 'pomodoro') return state;
      // Settle completed work first, then stop even an automatically started next phase.
      let settled = settleTimer(state, action.id, action.now);
      const timer = settled.timers.find(t => t.id === action.id)!;
      settled = recordPending(settled, timer, action.now);
      return mapTimer(settled, action.id, t => ({ ...cleared(t), phase: 'focus', round: 0, laps: [] }));
    }
    case 'discardTimer':
      return mapTimer(state, action.id, (t) => ({ ...cleared(t), laps: [] }));
    case 'restoreTimer': {
      const snapshot = action.timer;
      const current = state.timers.find((t) => t.id === snapshot.id);
      // A stale undo cannot erase work started after the reset or re-create a removed timer.
      if (!current || current.running || current.elapsed > 0 || current.sessionStart !== null
        || current.kind !== snapshot.kind || current.phase !== snapshot.phase || current.round !== snapshot.round) return state;
      if (!Number.isFinite(action.resetAt) || !Number.isFinite(action.now)) return state;
      const target = targetOf(snapshot, state.settings, state.projects);
      // The reset may have completed the old phase instead. Never restore that completed work.
      if (!isFlowFocus(snapshot) && target !== null && workElapsed(snapshot, action.resetAt) >= target) return state;
      const restored = {
        ...pauseTimer(snapshot, state.settings, action.resetAt, state.projects),
        recordedMs: workElapsed(snapshot, action.resetAt),
        projectId: state.projects.some((p) => p.id === snapshot.projectId) ? snapshot.projectId : state.projects[0].id,
        taskId: state.tasks?.some((task) => task.id === snapshot.taskId) ? snapshot.taskId : undefined,
        ...(isFlowFocus(snapshot) && target !== null && workElapsed(snapshot, action.resetAt) >= target ? { overtimeNotified: true } : {}),
      };
      try {
        validateBackup({ ...toData(state), timers: state.timers.map((t) => t.id === snapshot.id ? restored : t) });
      } catch {
        return state;
      }
      return mapTimer(state, snapshot.id, () => restored);
    }
    case 'skip': {
      const settled = settleTimer(state, action.id, action.now);
      const t = settled.timers.find((x) => x.id === action.id);
      if (settled !== state && t && !isFlowFocus(t)) return settled;
      return t && t.kind === 'pomodoro' ? advancePomodoro(settled, t, action.now, false) : settled;
    }
    case 'setPhase': {
      const now = action.now ?? Date.now();
      let settled = settleTimer(state, action.id, now);
      const current = settled.timers.find((t) => t.id === action.id);
      if (!current || current.kind !== 'pomodoro' || current.phase === action.phase) return settled;
      if (current.phase === 'focus') {
        settled = advancePomodoro(settled, current, now, false);
      }
      if (settled !== state && settled.timers.find((t) => t.id === action.id)?.phase === action.phase) return settled;
      return mapTimer(settled, action.id, (t) => t.kind === 'pomodoro' ? { ...cleared(t), phase: action.phase } : t);
    }
    case 'lap':
      return mapTimer(state, action.id, (t) => {
        if (t.kind !== 'stopwatch' || !t.running || t.laps.length >= 1_000) return t;
        const elapsed = workElapsed(t, action.now);
        if (elapsed <= 0 || elapsed <= (t.laps[t.laps.length - 1] ?? 0)) return t;
        return { ...t, laps: [...t.laps, elapsed] };
      });
    case 'saveStopwatch': {
      const t = state.timers.find((x) => x.id === action.id);
      if (!t || t.kind !== 'stopwatch') return state;
      const segments = pendingSegments(t, action.now);
      const worked = segmentDuration(segments);
      const sessions =
        t.track && worked > 0
          ? [...state.sessions, makeSession(t, segments)]
          : state.sessions;
      return mapTimer({ ...state, sessions }, t.id, (x) => ({ ...cleared(x), laps: [] }));
    }
    case 'setDuration': {
      if (!Number.isFinite(action.ms)) return state;
      const timer = state.timers.find((t) => t.id === action.id);
      if (!timer || timer.kind !== 'countdown') return state;
      const now = action.now ?? Date.now();
      let settled = settleTimer(state, action.id, now);
      if (action.ms === 0) {
        const current = settled.timers.find((t) => t.id === action.id)!;
        settled = recordPending(settled, current, now);
        return mapTimer(settled, action.id, (t) => ({ ...cleared(t), duration: 0 }));
      }
      if (timer.running || timer.elapsed > 0) return settled;
      return mapTimer(settled, action.id, (t) => ({ ...cleared(t), duration: Math.min(24 * 60 * MIN, Math.max(0, action.ms)) }));
    }
    case 'addDuration': {
      if (!Number.isFinite(action.ms)) return state;
      const now = action.now ?? Date.now();
      const settled = settleTimer(state, action.id, now);
      if (action.ms > 0 && settled !== state) return settled;
      const updated = mapTimer(settled, action.id, (t) => t.kind === 'countdown'
        ? { ...t, duration: Math.min(Math.max(24 * 60 * MIN, t.duration), Math.max(MIN, t.duration + action.ms)) } : t);
      return settleTimer(updated, action.id, now);
    }
    case 'addTimer': {
      const next = { ...state, timers: [...state.timers, action.timer], activeId: action.timer.id };
      const project = state.projects.find(p => p.id === action.timer.projectId);
      return project ? configureProjectTimer(next, action.timer.id, { ...project,
        timerKind: project.timerKind ?? state.timers.find(t => t.projectId === project.id)?.kind }, Date.now()) : next;
    }
    case 'updateTimer': {
      const preset = action.patch.pomodoro;
      if (preset && ([['focusMin', 180], ['shortMin', 60], ['longMin', 120], ['longEvery', 12]] as const)
        .some(([key, max]) => !Number.isInteger(preset[key]) || preset[key] < 1 || preset[key] > max)) return state;
      const now = action.now ?? Date.now();
      let settled = settleTimer(state, action.id, now);
      const original = settled.timers.find((t) => t.id === action.id);
      if (original && (['name', 'projectId', 'track'] as const).some((key) => action.patch[key] !== undefined && action.patch[key] !== original[key])) {
        settled = splitTimer(settled, original, now);
      }
      const updated = mapTimer(settled, action.id, (t) => ({
        ...t,
        ...action.patch,
        taskId: action.patch.projectId && state.tasks?.find((task) => task.id === t.taskId)?.projectId !== action.patch.projectId ? undefined : t.taskId,
        phaseDuration: t.kind === 'pomodoro' && (t.running || t.elapsed > 0) ? t.phaseDuration ?? timerPhaseMs(t, settled.settings, t.phase, settled.projects) : t.phaseDuration,
        flow: t.running || t.elapsed > 0 || t.sessionStart !== null ? t.flow : action.patch.flow ?? t.flow,
        duration: t.kind === 'countdown' && !t.running && t.elapsed === 0 && Number.isFinite(action.patch.duration)
          ? Math.min(Math.max(24 * 60 * MIN, t.duration), Math.max(0, action.patch.duration!)) : t.duration,
      }));
      const project = state.projects.find(p => p.id === action.patch.projectId);
      return project ? configureProjectTimer(updated, action.id, { ...project,
        timerKind: project.timerKind ?? (original?.projectId !== project.id ? state.timers.find(t => t.projectId === project.id)?.kind : undefined) }, now) : updated;
    }
    case 'removeTimer': {
      if (state.timers.length <= 1) return state;
      const now = action.now ?? Date.now();
      let settled = settleTimer(state, action.id, now);
      const original = settled.timers.find((t) => t.id === action.id);
      if (original) settled = recordPending(settled, original, now);
      const timers = settled.timers.filter((t) => t.id !== action.id);
      return { ...settled, timers, activeId: settled.activeId === action.id ? timers[0].id : settled.activeId };
    }
    case 'select':
      return state.activeId !== action.id && state.timers.some((t) => t.id === action.id) ? { ...state, activeId: action.id } : state;
    case 'selectProject': {
      const project = state.projects.find(p => p.id === action.id);
      if (!project) return state;
      const existing = state.timers.find(t => t.projectId === project.id);
      if (existing) return state.activeId === existing.id ? state : { ...state, activeId: existing.id };
      const timer = { ...createTimer(project.timerKind ?? 'pomodoro', project.name, project.id, (project.countdownMin ?? 15) * MIN), flow: project.flow };
      return { ...state, timers: [...state.timers, timer], activeId: timer.id };
    }
    case 'addSession': {
      const safeId = action.session.id.startsWith('live-') ? uid() : action.session.id;
      if (state.sessions.some((s) => s.id === safeId)) return state;
      const session = {
        ...action.session,
        id: safeId,
        projectId: state.projects.some((p) => p.id === action.session.projectId) ? action.session.projectId : state.projects[0].id,
        ...(action.session.taskId && !state.tasks?.some((task) => task.id === action.session.taskId) ? { taskId: undefined } : {}),
      };
      return { ...state, sessions: [...state.sessions, session] };
    }
    case 'updateSession': {
      const original = state.sessions.find((session) => session.id === action.id);
      if (!original) return state;
      const start = action.patch.start ?? original.start;
      const duration = action.patch.duration ?? original.duration;
      const durationChanged = duration !== original.duration;
      const shift = start - original.start;
      if (durationChanged && !action.rebuild) return state;
      if (!Number.isFinite(start) || !Number.isFinite(duration) || duration < 0
        || Math.abs(start) > 8.64e15 || Math.abs(start + duration) > 8.64e15 || Math.abs(original.end + shift) > 8.64e15) return state;
      const requestedProject = action.patch.projectId ?? original.projectId;
      let previousLap = 0;
      const laps = action.patch.laps?.filter((lap) => {
        if (!Number.isFinite(lap) || lap < previousLap || lap > duration) return false;
        previousLap = lap;
        return true;
      });
      const updated: Session = {
        ...original,
        name: action.patch.name === undefined ? original.name : action.patch.name.trim().slice(0, 60) || original.name,
        projectId: state.projects.some((p) => p.id === requestedProject) ? requestedProject : state.projects[0].id,
        ...(action.patch.note !== undefined ? { note: action.patch.note.slice(0, 4000) } : {}),
        ...(action.patch.tags !== undefined ? { tags: [...new Set(action.patch.tags.map((tag) => tag.trim().replace(/^#/, '').slice(0, 40)).filter(Boolean))].slice(0, 20) } : {}),
        ...(durationChanged ? { laps: [], pomodoroCompleted: original.kind === 'pomodoro' ? false : original.pomodoroCompleted }
          : laps ? { laps } : {}),
        ...(durationChanged ? { start, duration, end: start + duration, segments: duration > 0 ? [{ start, end: start + duration }] : [] }
          : shift ? { start, end: original.end + shift, ...(original.segments ? { segments: original.segments.map((segment) => ({ start: segment.start + shift, end: segment.end + shift })) } : {}) } : {}),
      };
      return { ...state, sessions: state.sessions.map((session) => session.id === action.id ? updated : session) };
    }
    case 'removeSession':
      return state.sessions.some(s => s.id === action.id) ? { ...state, sessions: state.sessions.filter((s) => s.id !== action.id) } : state;
    case 'settings':
      if (Object.entries(action.patch).every(([key, value]) => state.settings[key as keyof Settings] === value)) return state;
      return {
        ...state,
        timers: state.timers.map((t) => t.kind === 'pomodoro' && t.phaseDuration === undefined && (t.running || t.elapsed > 0)
          ? { ...t, phaseDuration: timerPhaseMs(t, state.settings, t.phase, state.projects) } : t),
        settings: { ...state.settings, ...action.patch },
      };
    case 'addProject': {
      if (!validMonitorSettings(action.project)) return state;
      if (state.projects.some(p => p.id === action.project.id)) return state;
      if (action.project.idlePause !== undefined && typeof action.project.idlePause !== 'boolean') return state;
      if (action.project.idleTimeoutMin !== undefined && !validIdleMinutes(action.project.idleTimeoutMin)) return state;
      if (action.project.idleTimeoutSec !== undefined && !validIdleSeconds(action.project.idleTimeoutSec)) return state;
      const project = { ...action.project, timerKind: action.project.timerKind ?? 'pomodoro' as const };
      const timer = { ...createTimer(project.timerKind, project.name, project.id, (project.countdownMin ?? 15) * MIN), flow: project.flow };
      return { ...state, projects: [...state.projects, project], timers: [...state.timers, timer], activeId: timer.id };
    }
    case 'updateProject': {
      if (!validMonitorSettings(action.patch)) return state;
      if (action.patch.captureStopwatchLaps !== undefined && typeof action.patch.captureStopwatchLaps !== 'boolean') return state;
      if (action.patch.idlePause !== undefined && typeof action.patch.idlePause !== 'boolean') return state;
      if (action.patch.idleTimeoutMin !== undefined && !validIdleMinutes(action.patch.idleTimeoutMin)) return state;
      if (action.patch.idleTimeoutSec !== undefined && !validIdleSeconds(action.patch.idleTimeoutSec)) return state;
      if (action.patch.timerKind !== undefined && !KINDS.includes(action.patch.timerKind)) return state;
      if (action.patch.countdownMin !== undefined && (!Number.isInteger(action.patch.countdownMin) || action.patch.countdownMin < 0 || action.patch.countdownMin > 1440)) return state;
      if (action.patch.flow !== undefined && typeof action.patch.flow !== 'boolean') return state;
      if (action.patch.focusProgram !== undefined && !validProgram(action.patch.focusProgram)) return state;
      if (action.patch.focusPrograms !== undefined && !validPrograms(action.patch.focusPrograms)) return state;
      const rules = action.patch.timerRules;
      if (rules && (([['focusMin', 180], ['shortMin', 60], ['longMin', 120], ['longEvery', 12]] as const)
        .some(([key, max]) => !Number.isInteger(rules[key]) || rules[key] < 1 || rules[key] > max)
        || typeof rules.autoStartBreak !== 'boolean' || typeof rules.autoStartFocus !== 'boolean')) return state;
      const previous = state.projects.find(p => p.id === action.id);
      if (!previous) return state;
      const project = { ...previous, ...action.patch };
      if ('focusPrograms' in action.patch) {
        project.focusPrograms = normalizePrograms(action.patch.focusPrograms ?? []);
        delete project.focusProgram;
      } else if ('focusProgram' in action.patch) {
        // Old callers can still replace or clear a restriction after a list was saved.
        delete project.focusPrograms;
      }
      let next = state;
      const now = action.now ?? Date.now();
      if (['timerKind', 'countdownMin', 'flow', 'timerRules'].some(key => key in action.patch)) {
        for (const timer of state.timers.filter(t => t.projectId === action.id)) {
          next = configureProjectTimer(next, timer.id, project, now);
        }
      }
      if (project.name !== previous.name) {
        for (const timer of next.timers.filter(t => t.projectId === project.id && t.name === previous.name)) {
          if (!timer.running && timer.elapsed === 0) continue;
          next = settleTimer(next, timer.id, now);
          const current = next.timers.find(t => t.id === timer.id);
          if (current && current.name === previous.name && (current.running || current.elapsed > 0)) {
            next = splitTimer(next, current, now);
          }
        }
      }
      return { ...next, projects: next.projects.map(p => p.id === action.id ? project : p),
        timers: next.timers.map(t => t.projectId === project.id && t.name === previous.name ? { ...t, name: project.name } : t) };
    }
    case 'removeProject': {
      if (state.projects.length <= 1 || !state.projects.some((p) => p.id === action.id)) return state;
      const projects = state.projects.filter((p) => p.id !== action.id);
      const target = projects.some((p) => p.id === action.moveTo) ? action.moveTo! : projects[0].id;
      const move = <T extends { projectId: string }>(x: T): T => (x.projectId === action.id ? { ...x, projectId: target } : x);
      if (!action.deleteData) {
        let prepared = state;
        for (const timer of state.timers.filter(t => t.projectId === action.id)) {
          const now = action.now ?? Date.now();
          prepared = settleTimer(prepared, timer.id, now);
          const current = prepared.timers.find(t => t.id === timer.id);
          if (current) prepared = recordPending(prepared, current, now);
        }
        const timers = prepared.timers.filter(t => t.projectId !== action.id);
        if (!timers.some(t => t.projectId === target)) {
          const project = projects.find(p => p.id === target)!;
          timers.push({ ...createTimer(project.timerKind ?? 'pomodoro', project.name, target, (project.countdownMin ?? 15) * MIN), flow: project.flow });
        }
        return { ...prepared, projects, timers, sessions: prepared.sessions.map(move), tasks: state.tasks?.map(move), routines: state.routines?.map(move),
          activeId: timers.some(t => t.id === state.activeId) ? state.activeId : timers.find(t => t.projectId === target)!.id };
      }
      // Remove the project's timer and records, including legacy backup references.
      const owned = (x: { projectId: string }) => x.projectId === action.id;
      const tasks = state.tasks?.filter((t) => !owned(t));
      const routines = state.routines?.filter((r) => !owned(r));
      const taskIds = new Set(tasks?.map((t) => t.id));
      const routineIds = new Set(routines?.map((r) => r.id));
      let timers = state.timers.filter((t) => !owned(t));
      if (timers.length === 0) timers = [{ ...cleared(state.timers[0]), projectId: target, taskId: undefined, laps: [] }];
      timers = timers.map((t) => t.taskId && !taskIds.has(t.taskId) ? { ...t, taskId: undefined } : t);
      return {
        ...state, projects, timers,
        activeId: timers.some((t) => t.id === state.activeId) ? state.activeId : timers[0].id,
        sessions: state.sessions.filter((s) => !owned(s)).map((s) => s.taskId && !taskIds.has(s.taskId) ? { ...s, taskId: undefined } : s),
        tasks: tasks?.map((t) => t.routineId && !routineIds.has(t.routineId) ? { ...t, routineId: undefined } : t),
        routines,
      };
    }
    case 'clearEvents':
      return state.events.length ? { ...state, events: [] } : state;
    case 'replace':
      try {
        return { ...resetProgramObservation(validateBackup(action.data)), events: [] };
      } catch {
        return state;
      }
    default:
      return state;
  }
}

/** Keep sync version identifiers, without recording previous values or change logs. */
export function reducer(state: State, action: Action): State {
  let next = reduce(state, action);
  if (next === state || action.type === 'replace') return next;
  // Changing a project or its program closes the old interval at the edit.
  // Never carry an open wall-clock interval into program-restricted timing.
  if (['updateProject', 'removeProject', 'updateTimer', 'addTimer'].includes(action.type)) {
    const now = 'now' in action && typeof action.now === 'number' ? action.now : Date.now();
    let changed = false;
    const timers = next.timers.map(t => {
      if (!t.running) return t;
      const programs = focusProgramsFor(t, next.projects);
      const idleTimeout = idleTimeoutFor(t, next.projects);
      const before = state.timers.find(old => old.id === t.id);
      const oldPrograms = before ? focusProgramsFor(before, state.projects) : [];
      if (Boolean(programs.length || idleTimeout) === Boolean(t.programGate) && (!before?.running ||
        (samePrograms(programs, oldPrograms) && idleTimeout === idleTimeoutFor(before, state.projects)))) return t;
      changed = true;
      return startTimer(pauseTimer(t, next.settings, now, next.projects), next.settings, now, next.projects);
    });
    if (changed) next = { ...next, timers };
  }
  const changes: { key: string; deleted: boolean; base?: string }[] = [];
  for (const collection of ['sessions', 'projects', 'tasks', 'routines'] as const) {
    if (state[collection] === next[collection]) continue;
    const oldItems = state[collection] ?? [], newItems = next[collection] ?? [];
    let first = 0, oldEnd = oldItems.length, newEnd = newItems.length;
    while (first < oldEnd && first < newEnd && oldItems[first] === newItems[first]) first++;
    while (oldEnd > first && newEnd > first && oldItems[oldEnd - 1] === newItems[newEnd - 1]) { oldEnd--; newEnd--; }
    const before = new Map(oldItems.slice(first, oldEnd).map((item) => [item.id, item]));
    const after = new Map(newItems.slice(first, newEnd).map((item) => [item.id, item]));
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      const a = before.get(key), b = after.get(key);
      if (a === b || JSON.stringify(a) === JSON.stringify(b)) continue;
      const versionKey = `${collection}:${key}`;
      changes.push({ key: versionKey, deleted: b === undefined, ...(!state.versions?.[versionKey] && a ? { base: valueFingerprint(a) } : {}) });
    }
  }
  if (!changes.length) return next;
  const id = uid();
  const at = 'now' in action && typeof action.now === 'number' ? action.now : Date.now();
  const versions = { ...state.versions };
  for (const change of changes) {
    const key = change.key;
    const previous = versions[key];
    versions[key] = { id, at, parents: previous ? [...new Set([previous.id, ...previous.parents])].slice(0, 32) : change.base ? [change.base] : [], deleted: change.deleted };
  }
  return { ...next, versions };
}

export function toData(state: State): Data {
  return {
    version: 2,
    timers: state.timers,
    activeId: state.activeId,
    sessions: state.sessions,
    projects: state.projects,
    settings: state.settings,
    tasks: state.tasks ?? [],
    routines: state.routines ?? [],
    history: state.history ?? [],
    ...(state.versions ? { versions: state.versions } : {}),
    ...(state.syncState ? { syncState: state.syncState } : {}),
  };
}
