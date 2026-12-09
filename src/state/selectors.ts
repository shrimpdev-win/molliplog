import { tr, localized } from '../i18n';
import { MIN, countdownClock, elapsedClock } from '../lib/time';
import { projectPrograms } from '../lib/focusProgram';
import { projectIdleTimeout } from '../lib/idleTracking';
import type { Phase, Project, Session, Settings, State, Timer, WorkSegment } from './types';

export const PHASE_LABEL: Record<Phase, string> = localized({ focus: '집중', short: '짧은 휴식', long: '긴 휴식' });

export function workElapsed(t: Timer, now: number): number {
  if (!t.running || t.startedAt === null) return t.elapsed;
  return t.elapsed + Math.max(0, now - t.startedAt);
}

export function segmentDuration(segments: WorkSegment[]): number {
  return segments.reduce((sum, segment) => sum + segment.end - segment.start, 0);
}

/** 저장한 구간과 열린 구간을 합치고, 목표 작업 시간까지만 잘라 낸다. */
export function workSegments(t: Timer, now: number, limit = Infinity): WorkSegment[] {
  const previous = t.segments ?? (t.elapsed > 0
    ? [{ start: t.sessionStart ?? (t.startedAt ?? now) - t.elapsed, end: (t.sessionStart ?? (t.startedAt ?? now) - t.elapsed) + t.elapsed }]
    : []);
  const source = t.running && t.startedAt !== null && now > t.startedAt
    ? [...previous, { start: t.startedAt, end: now }]
    : previous;
  const segments: WorkSegment[] = [];
  let remaining = Math.max(0, limit);
  for (const segment of source) {
    const duration = Math.min(remaining, segment.end - segment.start);
    if (duration <= 0) continue;
    segments.push({ start: segment.start, end: segment.start + duration });
    remaining -= duration;
    if (remaining <= 0) break;
  }
  return segments;
}

/** 단계의 시계는 유지하면서 아직 확정하지 않은 작업만 반환한다. */
export function pendingSegments(t: Timer, now: number, limit = Infinity): WorkSegment[] {
  let skip = t.recordedMs ?? 0;
  return workSegments(t, now, limit).flatMap((segment) => {
    const length = segment.end - segment.start;
    const omitted = Math.min(skip, length);
    skip -= omitted;
    return omitted < length ? [{ start: segment.start + omitted, end: segment.end }] : [];
  });
}

function phaseMs(s: Settings, phase: Phase): number {
  const min = phase === 'focus' ? s.focusMin : phase === 'short' ? s.shortMin : s.longMin;
  return min * MIN;
}

/** Older projects inherit their saved defaults until their own rules are edited. */
export function settingsForProject(s: Settings, projectId: string, projects: Project[]): Settings {
  const rules = projects.find((project) => project.id === projectId)?.timerRules;
  return rules ? { ...s, ...rules } : s;
}

export function timerPhaseMs(t: Timer, s: Settings, phase = t.phase, projects: Project[] = []): number {
  return phaseMs({ ...settingsForProject(s, t.projectId, projects), ...t.pomodoro }, phase);
}

export function isFlowFocus(t: Timer): boolean {
  return t.kind === 'pomodoro' && t.phase === 'focus' && t.flow === true;
}

/** 끝나는 시간이 있는 타이머의 길이. 스톱워치는 null */
export function targetOf(t: Timer, s: Settings, projects: Project[] = []): number | null {
  if (t.kind === 'pomodoro') return t.phaseDuration ?? timerPhaseMs(t, s, t.phase, projects);
  if (t.kind === 'countdown') return t.duration;
  return null;
}

/** 뽀모도로·타이머는 남은 시간, 스톱워치는 흐른 시간 */
export function displayClock(t: Timer, s: Settings, now: number, projects: Project[] = [], split = false): string {
  const target = targetOf(t, s, projects);
  const worked = workElapsed(t, now);
  if (split && t.kind === 'stopwatch') return elapsedClock(worked - (t.laps.length ? t.laps[t.laps.length - 1] : 0));
  if (isFlowFocus(t) && target !== null && worked >= target) return `+${elapsedClock(worked - target)}`;
  return target === null ? elapsedClock(worked) : countdownClock(target - worked);
}

/** 0~1. 스톱워치는 한 시간에 한 바퀴 */
export function progressOf(t: Timer, s: Settings, now: number, projects: Project[] = []): number {
  const target = targetOf(t, s, projects);
  const worked = workElapsed(t, now);
  if (target === null) return (worked % (60 * MIN)) / (60 * MIN);
  return target > 0 ? Math.min(1, worked / target) : 0;
}

export function statusText(t: Timer, now: number): string {
  if (isProgramWaiting(t)) return waitingText(t);
  if (t.running) return tr("실행 중");
  return workElapsed(t, now) > 0 ? tr("일시정지") : tr("대기");
}

export const isProgramWaiting = (t: Timer): boolean => t.running && t.programGate?.active === false;
export const waitingText = (t: Timer): string => t.programGate?.reason === 'idle' ? tr("입력 대기") : tr("프로그램 대기");
export const focusProgramsFor = (t: Timer, projects: Project[]): string[] =>
  t.kind === 'pomodoro' && t.phase !== 'focus' ? [] : projectPrograms(projects.find(p => p.id === t.projectId));
export const idleTimeoutFor = (t: Timer, projects: Project[]): number =>
  t.kind === 'pomodoro' && t.phase !== 'focus' ? 0 : projectIdleTimeout(projects.find(p => p.id === t.projectId));

/** 아직 저장되지 않은 진행 중인 작업도 통계에 넣기 위해 기록처럼 만든다 */
export function liveSessions(state: State, now: number): Session[] {
  const out: Session[] = [];
  for (const t of state.timers) {
    if (!t.track) continue;
    if (t.kind === 'pomodoro' && t.phase !== 'focus') continue;
    const segments = pendingSegments(t, now, isFlowFocus(t) ? Infinity : targetOf(t, state.settings, state.projects) ?? Infinity);
    const worked = segmentDuration(segments);
    if (worked <= 0) continue;
    out.push({
      id: `live-${t.id}`,
      name: t.name,
      projectId: t.projectId,
      kind: t.kind,
      start: segments[0].start,
      end: segments[segments.length - 1].end,
      duration: worked,
      segments,
      ...(t.taskId ? { taskId: t.taskId } : {}),
    });
  }
  return out;
}

export function overlapMs(s: Session, from: number, to: number): number {
  if (to <= from) return 0;
  if (s.segments) {
    return s.segments.reduce((sum, segment) => sum + Math.max(0, Math.min(segment.end, to) - Math.max(segment.start, from)), 0);
  }
  const span = s.end - s.start;
  if (span <= 0) return s.start >= from && s.start < to ? s.duration : 0;
  const ov = Math.min(s.end, to) - Math.max(s.start, from);
  return ov <= 0 ? 0 : (s.duration * ov) / span;
}

export function totalIn(sessions: Session[], from: number, to: number): number {
  let sum = 0;
  for (const s of sessions) sum += overlapMs(s, from, to);
  return sum;
}

/** edges 사이 구간마다 작업 시간을 나눠 담는다 */
export function bucketize(sessions: Session[], edges: number[]): number[] {
  const out = new Array<number>(Math.max(0, edges.length - 1)).fill(0);
  const first = edges[0];
  const last = edges[edges.length - 1];
  for (const s of sessions) {
    if (s.end < first || s.start >= last) continue;
    let lo = 0, hi = out.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (edges[mid + 1] <= s.start) lo = mid + 1; else hi = mid; }
    for (let i = lo; i < out.length && edges[i] <= s.end; i++) out[i] += overlapMs(s, edges[i], edges[i + 1]);
  }
  return out;
}
