import { tr, LANGUAGES, type Language } from '../i18n';
import { DEFAULT_GLOBAL_SHORTCUTS, parseGlobalShortcut } from './shortcuts';
import { DEFAULT_PROJECTS, DEFAULT_SETTINGS, initialData } from '../state/defaults';
import type { Data, HistoryChange, HistoryCollection, HistoryEntry, ItemVersion, Kind, Phase, Project, Routine, Session, SessionKind, Settings, Task, ThemeMode, Timer } from '../state/types';
import { MIN, toDateInput } from './time';
import { uid } from './util';
import { normalizePrograms, projectPrograms, validProgram, validPrograms } from './focusProgram';
import { projectIdleSeconds, projectIdleTimeout, validIdleMinutes, validIdleSeconds } from './idleTracking';
import { MINI_SCALE_MIN, MINI_SCALE_MAX, normalizeMiniScale } from './miniLayout';

export const STORAGE_KEY = 'molliplog:data:v1';

export interface LoadResult {
  data: Data;
  error: string | null;
  raw: string | null;
  serialized: string | null;
}

export function loadData(): LoadResult {
  if (typeof localStorage === 'undefined') {
    return { data: initialData(), error: null, raw: null, serialized: null };
  }
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
    return { data: raw === null ? initialData() : parseBackup(raw), error: null, raw: null, serialized: raw };
  } catch {
    return { data: initialData(), error: tr("저장된 데이터를 읽지 못했어요. 원본을 보호하기 위해 자동 저장을 멈췄어요."), raw, serialized: raw };
  }
}

export function saveData(data: Data): string | null {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    return null;
  } catch {
    return tr("변경 사항을 저장하지 못했어요. 백업을 내보내고 저장 공간이나 브라우저 설정을 확인해 주세요.");
  }
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
const str = (x: unknown, d: string) => (typeof x === 'string' ? x : d);
const bool = (x: unknown, d: boolean) => (typeof x === 'boolean' ? x : d);
const int = (x: unknown, lo: number, hi: number, d: number) => Math.min(hi, Math.max(lo, Math.round(num(x, d))));

const KIND_SET: string[] = ['pomodoro', 'stopwatch', 'countdown'];
const PHASE_SET: string[] = ['focus', 'short', 'long'];
const THEME_SET: string[] = ['light', 'dark', 'system'];
const HISTORY_COLLECTIONS: readonly HistoryCollection[] = ['timers', 'sessions', 'projects', 'tasks', 'routines', 'settings'];
const MAX_HISTORY_ENTRIES = 50_000;
const MAX_HISTORY_CHANGES = 200_000;
const MAX_SESSION_SPAN = 200 * 366 * 86_400_000;
const MAX_IMPORT_LAPS = 10_000;
const MAX_IMPORT_SEGMENTS = 100_000;

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const timestamp = (x: unknown): x is number => finite(x) && Math.abs(x) <= 8.64e15;
const validId = (x: unknown): x is string => typeof x === 'string' && x.trim().length > 0;
const color = (x: unknown) => typeof x === 'string' && /^#[0-9a-fA-F]{6}$/.test(x);
const dayKey = (x: unknown): x is string => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x) && toDateInput(new Date(`${x}T12:00:00`).getTime()) === x;
const validPreset = (x: unknown): boolean => isObj(x) &&
  [['focusMin', 180], ['shortMin', 60], ['longMin', 120], ['longEvery', 12]].every(([key, max]) =>
    finite(x[key]) && Number.isInteger(x[key]) && x[key] >= 1 && x[key] <= Number(max));

function validLaps(value: unknown): value is number[] {
  if (!Array.isArray(value) || value.length > MAX_IMPORT_LAPS) return false;
  let previous = 0;
  return value.every((v) => {
    if (!finite(v) || v < previous || v > 8.64e15) return false;
    previous = v;
    return true;
  });
}

function assert(valid: unknown): asserts valid {
  if (!valid) throw new Error(tr("몰입로그 백업 형식이 올바르지 않아요. 기존 데이터는 유지돼요."));
}

function checkVersion(value: unknown): void {
  assert(isObj(value) && validId(value.id) && timestamp(value.at) && typeof value.deleted === 'boolean');
  assert(Array.isArray(value.parents) && value.parents.every(validId));
}

function records(value: unknown, nonempty = false): Obj[] {
  assert(Array.isArray(value) && (!nonempty || value.length > 0));
  const ids = new Set<string>();
  for (const item of value) {
    assert(isObj(item) && validId(item.id) && !ids.has(item.id));
    ids.add(item.id);
  }
  return value as Obj[];
}

function checkSegments(value: unknown, total: number, start?: number, end?: number): void {
  if (value === undefined) return; // 버전 1 과거 기록은 구간 정보가 없다.
  assert(Array.isArray(value) && value.length <= MAX_IMPORT_SEGMENTS);
  let sum = 0;
  let previous = start ?? -Infinity;
  for (const segment of value) {
    assert(isObj(segment) && timestamp(segment.start) && timestamp(segment.end));
    assert(segment.start >= previous && segment.end > segment.start && (end === undefined || segment.end <= end));
    sum += segment.end - segment.start;
    previous = segment.end;
  }
  assert(Math.abs(sum - total) < 1);
}

function shortcutFields(st: Record<string, unknown>, strict: boolean) {
  const toggle = parseGlobalShortcut(str(st.globalShortcutToggle, ''));
  const mini = parseGlobalShortcut(str(st.globalShortcutMini, ''));
  const distinct = (toggle ?? DEFAULT_GLOBAL_SHORTCUTS.toggle) !== (mini ?? DEFAULT_GLOBAL_SHORTCUTS.mini);
  if (strict) {
    assert(st.globalShortcutToggle === undefined || toggle !== null);
    assert(st.globalShortcutMini === undefined || mini !== null);
    assert(distinct);
  }
  return distinct ? {
    ...(toggle && { globalShortcutToggle: toggle }),
    ...(mini && { globalShortcutMini: mini }),
  } : {};
}

/** 복원 경계에서는 보정으로 데이터를 버리지 않고, 형식 전체를 먼저 검증한다. */
export function assertBackup(input: unknown): asserts input is Data {
  assert(isObj(input));
  if (input.version !== 1 && input.version !== 2) throw new Error(tr("지원하지 않는 백업 버전이에요. 기존 데이터는 유지돼요."));
  const projects = records(input.projects, true);
  const projectIds = new Set(projects.map((p) => p.id));
  for (const p of projects) {
    assert(typeof p.name === 'string' && p.name.trim() && color(p.color));
    assert(p.focusProgram === undefined || validProgram(p.focusProgram));
    assert(p.focusPrograms === undefined || validPrograms(p.focusPrograms));
    assert(p.programMonitoring === undefined || typeof p.programMonitoring === 'boolean');
    assert(p.autoStartOnProgramLaunch === undefined || typeof p.autoStartOnProgramLaunch === 'boolean');
    assert(p.captureStopwatchLaps === undefined || typeof p.captureStopwatchLaps === 'boolean');
    assert(p.idlePause === undefined || typeof p.idlePause === 'boolean');
    assert(p.idleTimeoutMin === undefined || validIdleMinutes(p.idleTimeoutMin));
    assert(p.idleTimeoutSec === undefined || validIdleSeconds(p.idleTimeoutSec));
    assert(p.timerKind === undefined || KIND_SET.includes(p.timerKind as string));
    assert(p.countdownMin === undefined || (finite(p.countdownMin) && Number.isInteger(p.countdownMin) && p.countdownMin >= 0 && p.countdownMin <= 1440));
    assert(p.flow === undefined || typeof p.flow === 'boolean');
    assert(p.timerRules === undefined || (validPreset(p.timerRules) && isObj(p.timerRules)
      && typeof p.timerRules.autoStartBreak === 'boolean' && typeof p.timerRules.autoStartFocus === 'boolean'));
  }
  const routines = records(input.routines ?? (input.version === 1 ? [] : undefined));
  const routineIds = new Set(routines.map((r) => r.id));
  const tasks = records(input.tasks ?? (input.version === 1 ? [] : undefined));
  const taskIds = new Set(tasks.map((t) => t.id));
  for (const item of [...tasks, ...routines]) {
    assert(typeof item.name === 'string' && item.name.trim() && projectIds.has(item.projectId));
    assert(finite(item.targetMin) && Number.isInteger(item.targetMin) && item.targetMin >= 0 && item.targetMin <= 1440);
    assert(finite(item.targetPomodoros) && Number.isInteger(item.targetPomodoros) && item.targetPomodoros >= 0 && item.targetPomodoros <= 96);
    assert(item.targetMin > 0 || item.targetPomodoros > 0);
  }
  for (const routine of routines) {
    assert(['daily', 'weekly'].includes(String(routine.cadence)) && typeof routine.enabled === 'boolean');
    assert(Array.isArray(routine.weekdays) && routine.weekdays.every((d) => finite(d) && Number.isInteger(d) && d >= 0 && d <= 6));
  }
  for (const task of tasks) {
    assert(dayKey(task.day) && typeof task.done === 'boolean');
    assert(task.routineId === undefined || routineIds.has(task.routineId));
    assert(task.archivedAt === undefined || timestamp(task.archivedAt));
  }
  const timers = records(input.timers, true);
  assert(timers.some((t) => t.id === input.activeId));
  for (const t of timers) {
    assert(KIND_SET.includes(String(t.kind)) && typeof t.name === 'string' && projectIds.has(t.projectId));
    assert(typeof t.track === 'boolean' && typeof t.running === 'boolean' && PHASE_SET.includes(String(t.phase)));
    assert(finite(t.elapsed) && t.elapsed >= 0 && t.elapsed <= 8.64e15);
    assert(t.recordedMs === undefined || (finite(t.recordedMs) && t.recordedMs >= 0 && t.recordedMs <= t.elapsed));
    // 이전 버전의 +1분에는 상한이 없어 24시간을 넘는 기존 타이머도 보존한다.
    // The countdown setting is retained when switching a project to another mode.
    assert(finite(t.duration) && t.duration >= 0 && t.duration <= 8.64e15);
    assert(finite(t.round) && Number.isSafeInteger(t.round) && t.round >= 0);
    assert(t.sessionStart === null || timestamp(t.sessionStart));
    assert(t.elapsed === 0 || timestamp(t.sessionStart));
    if (t.programGate !== undefined) {
      assert(isObj(t.programGate) && timestamp(t.programGate.since) && typeof t.programGate.active === 'boolean');
      assert(t.running && t.startedAt === null && timestamp(t.sessionStart) && t.sessionStart <= t.programGate.since);
      assert(t.programGate.reason === undefined || ['idle', 'program'].includes(String(t.programGate.reason)));
      assert(projects.some(p => p.id === t.projectId && (projectPrograms(p).length > 0 || projectIdleTimeout(p) > 0)) && !(t.kind === 'pomodoro' && t.phase !== 'focus'));
      assert(Array.isArray(t.segments));
    } else assert(t.running ? timestamp(t.startedAt) && timestamp(t.sessionStart) && t.sessionStart <= t.startedAt : t.startedAt === null);
    if (t.running && !t.programGate && t.segments === undefined) assert(t.elapsed <= (t.startedAt as number) - (t.sessionStart as number));
    assert(t.phaseDuration === undefined || (finite(t.phaseDuration) && t.phaseDuration >= MIN && t.phaseDuration <= 180 * MIN));
    assert(t.taskId === undefined || taskIds.has(t.taskId));
    assert(t.pomodoro === undefined || validPreset(t.pomodoro));
    assert(t.flow === undefined || typeof t.flow === 'boolean');
    assert(t.overtimeNotified === undefined || typeof t.overtimeNotified === 'boolean');
    assert(Array.isArray(t.laps) && t.laps.length <= MAX_IMPORT_LAPS);
    let lap = 0;
    for (const v of t.laps) {
      assert(finite(v) && v >= lap && v <= 8.64e15);
      lap = v;
    }
    checkSegments(t.segments, t.elapsed, timestamp(t.sessionStart) ? t.sessionStart : undefined,
      isObj(t.programGate) ? t.programGate.since as number : t.running ? t.startedAt as number : undefined);
  }
  for (const s of records(input.sessions)) {
    assert(!String(s.id).startsWith('live-'));
    assert(typeof s.name === 'string' && projectIds.has(s.projectId) && [...KIND_SET, 'manual'].includes(String(s.kind)));
    assert(timestamp(s.start) && timestamp(s.end) && s.end >= s.start && s.end - s.start <= MAX_SESSION_SPAN);
    assert(finite(s.duration) && s.duration >= 0 && s.duration <= s.end - s.start);
    checkSegments(s.segments, s.duration, s.start, s.end);
    assert(s.taskId === undefined || taskIds.has(s.taskId));
    assert(s.note === undefined || typeof s.note === 'string');
    assert(s.tags === undefined || (Array.isArray(s.tags) && s.tags.every((tag) => typeof tag === 'string')));
    assert(s.laps === undefined || validLaps(s.laps));
    assert(s.pomodoroCompleted === undefined || typeof s.pomodoroCompleted === 'boolean');
  }
  assert(isObj(input.settings));
  const st = input.settings;
  assert(st.language === undefined || LANGUAGES.includes(st.language as Language));
  if (input.versions !== undefined) {
    assert(isObj(input.versions));
    for (const [key, version] of Object.entries(input.versions)) {
      assert(/^(timers|sessions|projects|tasks|routines|settings):.+/.test(key));
      checkVersion(version);
    }
  }
  if (input.syncState !== undefined) assert(isObj(input.syncState) && timestamp(input.syncState.at) && typeof input.syncState.digest === 'string');
  const historyEntries = records(input.history ?? []);
  assert(historyEntries.length <= MAX_HISTORY_ENTRIES);
  let totalChanges = 0;
  for (const entry of historyEntries) {
    assert(timestamp(entry.at) && typeof entry.action === 'string' && Array.isArray(entry.changes));
    assert(entry.source === undefined || typeof entry.source === 'string');
    totalChanges += entry.changes.length;
    assert(totalChanges <= MAX_HISTORY_CHANGES);
    for (const change of entry.changes) {
      assert(isObj(change) && HISTORY_COLLECTIONS.includes(String(change.collection) as HistoryCollection) && validId(change.key));
      assert(change.before === undefined || isObj(change.before));
      assert(change.after === undefined || isObj(change.after));
      assert(change.before !== undefined || change.after !== undefined);
      if (change.version !== undefined) checkVersion(change.version);
    }
  }
  assert(THEME_SET.includes(String(st.theme)) && color(st.accent));
  assert(st.textColor === undefined || st.textColor === '' || color(st.textColor));
  for (const k of ['autoStartBreak', 'autoStartFocus', 'sound', 'pinned']) assert(typeof st[k] === 'boolean');
  for (const k of ['closeToTray', 'captureStopwatchLaps', 'notifications', 'globalShortcuts']) assert(st[k] === undefined || typeof st[k] === 'boolean');
  shortcutFields(st, true);
  assert(st.focusSound === undefined || ['off', 'rain', 'pink', 'fire'].includes(String(st.focusSound)));
  assert(st.miniLayout === undefined || ['classic', 'balanced', 'companion'].includes(String(st.miniLayout)));
  assert(st.miniScale === undefined || (finite(st.miniScale) && Number.isInteger(st.miniScale) && st.miniScale >= MINI_SCALE_MIN && st.miniScale <= MINI_SCALE_MAX));
  assert(st.startupMode === undefined || st.startupMode === 'normal' || st.startupMode === 'mini');
  assert(st.focusVolume === undefined || (finite(st.focusVolume) && st.focusVolume >= 0 && st.focusVolume <= 1));
  for (const [k, lo, hi] of [['focusMin', 1, 180], ['shortMin', 1, 60], ['longMin', 1, 120], ['longEvery', 1, 12], ['dailyGoalMin', 10, 1440]] as const) {
    assert(finite(st[k]) && Number.isInteger(st[k]) && st[k] >= lo && st[k] <= hi);
  }
}

export function validateBackup(input: unknown): Data {
  assertBackup(input);
  return sanitize(input, true);
}

/**
 * For a freshly decoded/IndexedDB-owned graph, or immutable reducer state that
 * the caller consumes synchronously. History/version refs stay shared: this
 * result must not be presented as an independently mutable copy of caller data.
 */
export function validateOwnedBackup(input: unknown): Data {
  assertBackup(input);
  return normalize(input, true, false);
}

export function parseBackup(raw: string): Data {
  let value: unknown;
  try { value = JSON.parse(raw); }
  catch { throw new Error(tr("JSON 백업 파일을 읽지 못했어요. 기존 데이터는 유지돼요.")); }
  return validateBackup(value);
}

/** 저장된 값이나 불러온 백업을 믿지 않고 하나씩 확인해서 앱 데이터로 만든다 */
export function sanitize(input: unknown, preserveText = false): Data {
  return normalize(input, preserveText, true);
}

function normalize(input: unknown, preserveText: boolean, cloneHistory: boolean): Data {
  const base = initialData();
  if (!isObj(input)) return base;
  // UI limits govern newly entered text. A structurally valid historical backup
  // must not silently lose accepted names, notes or tags while loading/saving.
  const text = (value: unknown, fallback: string, limit: number, trim = false) => {
    const original = str(value, fallback);
    return preserveText ? original : (trim ? original.trim() : original).slice(0, limit);
  };

  const uniqueId = (disallowPrefix?: string) => {
    const used = new Set<string>();
    return (candidate: unknown) => {
      let id = validId(candidate) && (!disallowPrefix || !candidate.startsWith(disallowPrefix)) ? candidate : uid();
      while (used.has(id)) id = uid();
      used.add(id);
      return id;
    };
  };
  const pid = uniqueId();
  const tid = uniqueId();
  const sid = uniqueId('live-');
  const rid = uniqueId();
  const taskId = uniqueId();
  const segmentsOf = (value: unknown) => {
    if (!Array.isArray(value)) return undefined;
    let previous = -Infinity;
    const out: { start: number; end: number }[] = [];
    for (const v of value) {
      if (out.length >= MAX_IMPORT_SEGMENTS) break;
      if (!isObj(v) || !timestamp(v.start) || !timestamp(v.end) || v.start < previous || v.end <= v.start) continue;
      previous = v.end;
      out.push({ start: v.start, end: v.end });
    }
    return out;
  };
  const projects: Project[] = Array.isArray(input.projects)
    ? input.projects.filter(isObj).map((p) => ({
        id: pid(p.id),
        name: text(p.name, tr("프로젝트"), 40, true) || tr("프로젝트"),
        color: /^#[0-9a-fA-F]{6}$/.test(str(p.color, '')) ? str(p.color, '#71717A') : '#71717A',
        ...(validProgram(p.focusProgram) ? { focusProgram: p.focusProgram } : {}),
        ...(Array.isArray(p.focusPrograms) ? { focusPrograms: normalizePrograms(p.focusPrograms) } : {}),
        ...(typeof p.programMonitoring === 'boolean' ? { programMonitoring: p.programMonitoring } : {}),
        ...(typeof p.autoStartOnProgramLaunch === 'boolean' ? { autoStartOnProgramLaunch: p.autoStartOnProgramLaunch } : {}),
        ...(typeof p.idlePause === 'boolean' ? { idlePause: p.idlePause } : {}),
        ...(typeof p.captureStopwatchLaps === 'boolean' ? { captureStopwatchLaps: p.captureStopwatchLaps } : {}),
        ...(validIdleSeconds(p.idleTimeoutSec) || validIdleMinutes(p.idleTimeoutMin) ? { idleTimeoutSec: projectIdleSeconds(p) } : {}),
        ...(KIND_SET.includes(p.timerKind as string) ? { timerKind: p.timerKind as Kind } : {}),
        ...(finite(p.countdownMin) && Number.isInteger(p.countdownMin) && p.countdownMin >= 0 && p.countdownMin <= 1440 ? { countdownMin: p.countdownMin } : {}),
        ...(typeof p.flow === 'boolean' ? { flow: p.flow } : {}),
        ...(validPreset(p.timerRules) && isObj(p.timerRules) && typeof p.timerRules.autoStartBreak === 'boolean' && typeof p.timerRules.autoStartFocus === 'boolean'
          ? { timerRules: { focusMin: p.timerRules.focusMin as number, shortMin: p.timerRules.shortMin as number,
            longMin: p.timerRules.longMin as number, longEvery: p.timerRules.longEvery as number,
            autoStartBreak: p.timerRules.autoStartBreak, autoStartFocus: p.timerRules.autoStartFocus } } : {}),
      }))
    : [];
  const projectList = projects.length ? projects : DEFAULT_PROJECTS.map((p) => ({ ...p }));
  const knownProjects = new Set(projectList.map(p => p.id));
  const projectId = (x: unknown) => {
    const id = str(x, '');
    return knownProjects.has(id) ? id : projectList[0].id;
  };
  const estimate = (x: Obj) => {
    const targetPomodoros = int(x.targetPomodoros, 0, 96, 0);
    return { targetPomodoros, targetMin: int(x.targetMin, 0, 1440, 25) || (targetPomodoros ? 0 : 25) };
  };
  const routines: Routine[] = Array.isArray(input.routines) ? input.routines.filter(isObj).map((r) => ({
    id: rid(r.id), name: text(r.name, tr("루틴"), 60, true) || tr("루틴"), projectId: projectId(r.projectId),
    ...estimate(r), cadence: r.cadence === 'weekly' ? 'weekly' : 'daily',
    weekdays: Array.isArray(r.weekdays) ? [...new Set(r.weekdays.filter((d): d is number => finite(d) && Number.isInteger(d) && d >= 0 && d <= 6))] : [],
    enabled: bool(r.enabled, true),
  })) : [];
  const knownRoutines = new Set(routines.map(r => r.id));
  const tasks: Task[] = Array.isArray(input.tasks) ? input.tasks.filter(isObj).map((t) => ({
    id: taskId(t.id), name: text(t.name, tr("할 일"), 60, true) || tr("할 일"), projectId: projectId(t.projectId),
    ...estimate(t), day: dayKey(t.day) ? t.day : toDateInput(Date.now()), done: bool(t.done, false),
    ...(typeof t.routineId === 'string' && knownRoutines.has(t.routineId) ? { routineId: t.routineId } : {}),
    ...(timestamp(t.archivedAt) ? { archivedAt: t.archivedAt } : {}),
  })) : [];

  const knownTasks = new Set(tasks.map(t => t.id));
  const timers: Timer[] = Array.isArray(input.timers)
    ? input.timers
        .filter(isObj)
        .filter((t) => typeof t.kind === 'string' && KIND_SET.includes(t.kind))
        .map((t) => {
          const kind = t.kind as Kind;
          const gate = isObj(t.programGate) && timestamp(t.programGate.since) && typeof t.programGate.active === 'boolean' ? t.programGate : undefined;
          const project = projectList.find(p => p.id === projectId(t.projectId));
          const projectGated = (projectPrograms(project).length > 0 || projectIdleTimeout(project) > 0) && !(kind === 'pomodoro' && t.phase !== 'focus');
          // Preserve ignoreGate: true timers running directly without a programGate.
          const useGate = projectGated && !(bool(t.running, false) && timestamp(t.startedAt) && gate === undefined);
          const running = bool(t.running, false) && (timestamp(t.startedAt) || (useGate && Boolean(gate)));
          const startedAt = running && !useGate ? t.startedAt as number : null;
          let elapsed = Math.min(8.64e15, Math.max(0, num(t.elapsed, 0)));
          let segments = segmentsOf(t.segments);
          let sessionStart = timestamp(t.sessionStart) ? t.sessionStart : null;
          if (sessionStart === null && (elapsed > 0 || segments?.length || running)) {
            sessionStart = segments?.[0]?.start ?? Math.max(-8.64e15, (startedAt ?? Date.now()) - elapsed);
          }
          if (startedAt !== null) sessionStart = Math.min(sessionStart ?? startedAt, startedAt);
          if (segments) {
            let remaining = 8.64e15;
            segments = segments.flatMap((segment) => {
              const start = Math.max(segment.start, sessionStart ?? segment.start);
              const end = Math.min(segment.end, startedAt ?? 8.64e15, start + remaining);
              remaining -= Math.max(0, end - start);
              return end > start ? [{ start, end }] : [];
            });
            elapsed = segments.reduce((sum, segment) => sum + (segment.end - segment.start), 0);
          } else if (startedAt !== null) {
            elapsed = Math.min(elapsed, startedAt - (sessionStart ?? startedAt));
          } else if (running && useGate && sessionStart !== null) {
            elapsed = Math.min(elapsed, 8.64e15 - sessionStart);
          }
          let previousLap = 0;
          return {
            id: tid(t.id),
            kind,
            name: text(t.name, tr("타이머"), 60),
            projectId: projectId(t.projectId),
            track: bool(t.track, kind !== 'countdown'),
            running,
            ...(running && useGate ? { programGate: { since: Math.max(gate?.since as number ?? Date.now(), sessionStart ?? -Infinity, segments?.at(-1)?.end ?? -Infinity, !segments && elapsed > 0 && sessionStart !== null ? sessionStart + elapsed : -Infinity), active: gate?.active === true, ...(gate?.reason === 'idle' ? { reason: 'idle' as const } : {}) } } : {}),
            startedAt,
            elapsed,
            ...(finite(t.recordedMs) ? { recordedMs: Math.min(elapsed, Math.max(0, t.recordedMs)) } : {}),
            sessionStart,
            phase: typeof t.phase === 'string' && PHASE_SET.includes(t.phase) ? (t.phase as Phase) : 'focus',
            round: Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(num(t.round, 0)))),
            duration: Math.min(8.64e15, Math.max(0, num(t.duration, 15 * MIN))),
            ...(segments ? { segments } : running && useGate ? { segments: elapsed > 0 ? [{ start: sessionStart!, end: sessionStart! + elapsed }] : [] } : {}),
            ...(finite(t.phaseDuration) && t.phaseDuration >= MIN && t.phaseDuration <= 180 * MIN ? { phaseDuration: t.phaseDuration } : {}),
            ...(typeof t.taskId === 'string' && knownTasks.has(t.taskId) ? { taskId: t.taskId } : {}),
            ...(validPreset(t.pomodoro) && isObj(t.pomodoro) ? { pomodoro: {
              focusMin: t.pomodoro.focusMin as number,
              shortMin: t.pomodoro.shortMin as number,
              longMin: t.pomodoro.longMin as number,
              longEvery: t.pomodoro.longEvery as number,
            } } : {}),
            ...(typeof t.flow === 'boolean' ? { flow: t.flow } : {}),
            ...(typeof t.overtimeNotified === 'boolean' ? { overtimeNotified: t.overtimeNotified } : {}),
            laps: Array.isArray(t.laps) ? t.laps.filter((v): v is number => {
              if (!finite(v) || v < previousLap || v > 8.64e15) return false;
              previousLap = v;
              return true;
            }).slice(0, MAX_IMPORT_LAPS) : [],
          };
        })
    : [];
  const timerList = timers.length ? timers : base.timers.map((t) => ({ ...t, projectId: projectId(t.projectId) }));

  const sessions: Session[] = Array.isArray(input.sessions)
    ? input.sessions
        .filter(isObj)
        .filter((s) => timestamp(s.start) && timestamp(s.end))
        .map((s) => {
          const start = s.start as number;
          const end = Math.min(Math.max(start, s.end as number), start + MAX_SESSION_SPAN);
          const segments = segmentsOf(s.segments)?.filter((v) => v.start >= start && v.end <= end);
          const sessionLaps = Array.isArray(s.laps) ? s.laps.slice(0, MAX_IMPORT_LAPS) : undefined;
          return {
            id: sid(s.id),
            name: text(s.name, tr("작업"), 60),
            projectId: projectId(s.projectId),
            kind: typeof s.kind === 'string' && [...KIND_SET, 'manual'].includes(s.kind) ? (s.kind as SessionKind) : 'manual',
            start,
            end,
            duration: segments ? segments.reduce((sum, v) => sum + (v.end - v.start), 0) : Math.min(end - start, Math.max(0, num(s.duration, end - start))),
            ...(segments ? { segments } : {}),
            ...(typeof s.taskId === 'string' && knownTasks.has(s.taskId) ? { taskId: s.taskId } : {}),
            ...(typeof s.note === 'string' ? { note: text(s.note, '', 4000) } : {}),
            ...(Array.isArray(s.tags) ? { tags: s.tags.filter((v): v is string => typeof v === 'string').map((v) => text(v, '', 40)).slice(0, preserveText ? undefined : 20) } : {}),
            ...(validLaps(sessionLaps) ? { laps: [...sessionLaps] } : {}),
            ...(typeof s.pomodoroCompleted === 'boolean' ? { pomodoroCompleted: s.pomodoroCompleted } : {}),
          };
        })
    : [];

  const st = isObj(input.settings) ? input.settings : {};
  // Version 0.2.39 had a single opt-in. Migrate only projects already using a stopwatch.
  if (st.captureStopwatchLaps === true) {
    const stopwatchProjects = new Set(timerList.filter(t => t.kind === 'stopwatch').map(t => t.projectId));
    for (const project of projectList) {
      if (project.captureStopwatchLaps === undefined && (stopwatchProjects.has(project.id) || project.timerKind === 'stopwatch')) {
        project.captureStopwatchLaps = true;
      }
    }
  }
  const d = DEFAULT_SETTINGS;
  const settings: Settings = {
    language: LANGUAGES.includes(st.language as Language) ? st.language as Language : 'system',
    theme: typeof st.theme === 'string' && THEME_SET.includes(st.theme) ? (st.theme as ThemeMode) : d.theme,
    accent: /^#[0-9a-fA-F]{6}$/.test(str(st.accent, '')) ? str(st.accent, d.accent) : d.accent,
    ...(st.textColor === '' || color(st.textColor) ? { textColor: String(st.textColor) } : {}),
    focusMin: int(st.focusMin, 1, 180, d.focusMin),
    shortMin: int(st.shortMin, 1, 60, d.shortMin),
    longMin: int(st.longMin, 1, 120, d.longMin),
    longEvery: int(st.longEvery, 1, 12, d.longEvery),
    autoStartBreak: bool(st.autoStartBreak, d.autoStartBreak),
    autoStartFocus: bool(st.autoStartFocus, d.autoStartFocus),
    dailyGoalMin: int(st.dailyGoalMin, 10, 24 * 60, d.dailyGoalMin),
    sound: bool(st.sound, d.sound),
    pinned: bool(st.pinned, d.pinned),
    ...(typeof st.closeToTray === 'boolean' ? { closeToTray: st.closeToTray } : {}),
    ...(typeof st.notifications === 'boolean' ? { notifications: st.notifications } : {}),
    ...(typeof st.globalShortcuts === 'boolean' ? { globalShortcuts: st.globalShortcuts } : {}),
    ...shortcutFields(st, false),
    ...(typeof st.focusSound === 'string' && ['off', 'rain', 'pink', 'fire'].includes(st.focusSound) ? { focusSound: st.focusSound as Settings['focusSound'] } : {}),
    ...(finite(st.focusVolume) ? { focusVolume: Math.min(1, Math.max(0, st.focusVolume)) } : {}),
    ...(st.startupMode === 'normal' || st.startupMode === 'mini' ? { startupMode: st.startupMode } : {}),
    ...(['classic', 'balanced', 'companion'].includes(String(st.miniLayout)) ? { miniLayout: st.miniLayout as Settings['miniLayout'] } : {}),
    ...(finite(st.miniScale) ? { miniScale: normalizeMiniScale(st.miniScale) } : {}),
  };

  const safeCloneObj = (value: unknown): unknown => {
    if (!isObj(value)) return undefined;
    try { return structuredClone(value); } catch { return undefined; }
  };
  const sanitizeVersion = (value: unknown): ItemVersion | undefined => {
    if (!isObj(value) || !validId(value.id) || !timestamp(value.at) || typeof value.deleted !== 'boolean') return undefined;
    if (!Array.isArray(value.parents) || !value.parents.every(validId)) return undefined;
    return { id: value.id, at: value.at, deleted: value.deleted, parents: [...value.parents] };
  };
  const sanitizeHistory = (value: unknown[]): HistoryEntry[] => {
    const usedIds = new Set<string>();
    const out: HistoryEntry[] = [];
    let totalChanges = 0;
    for (const item of value) {
      if (out.length >= MAX_HISTORY_ENTRIES) break;
      if (!isObj(item) || !validId(item.id) || usedIds.has(item.id) || !timestamp(item.at) || typeof item.action !== 'string' || !Array.isArray(item.changes)) continue;
      if (item.source !== undefined && typeof item.source !== 'string') continue;
      const changes: HistoryChange[] = [];
      for (const rawChange of item.changes) {
        if (totalChanges >= MAX_HISTORY_CHANGES) break;
        if (!isObj(rawChange) || !HISTORY_COLLECTIONS.includes(String(rawChange.collection) as HistoryCollection) || !validId(rawChange.key)) continue;
        const before = rawChange.before === undefined ? undefined : safeCloneObj(rawChange.before);
        const after = rawChange.after === undefined ? undefined : safeCloneObj(rawChange.after);
        if (before === undefined && after === undefined) continue;
        const version = rawChange.version === undefined ? undefined : sanitizeVersion(rawChange.version);
        if (rawChange.version !== undefined && !version) continue;
        changes.push({
          collection: rawChange.collection as HistoryCollection,
          key: rawChange.key,
          ...(before !== undefined ? { before } : {}),
          ...(after !== undefined ? { after } : {}),
          ...(version ? { version } : {}),
        });
        totalChanges += 1;
      }
      usedIds.add(item.id);
      out.push({
        id: item.id,
        at: item.at,
        action: item.action,
        ...(item.source !== undefined ? { source: item.source } : {}),
        changes,
      });
    }
    return out;
  };
  const sanitizeVersions = (value: Obj): Record<string, ItemVersion> => {
    const out: Record<string, ItemVersion> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (!/^(timers|sessions|projects|tasks|routines|settings):.+/.test(key)) continue;
      const version = sanitizeVersion(entry);
      if (version) out[key] = version;
    }
    return out;
  };

  const activeId = timerList.some((t) => t.id === input.activeId) ? (input.activeId as string) : timerList[0].id;
  return { version: 2, timers: timerList, activeId, sessions, projects: projectList, settings, tasks, routines,
    ...(Array.isArray(input.history) ? { history: cloneHistory ? sanitizeHistory(input.history) : input.history as HistoryEntry[] } : {}),
    ...(isObj(input.versions) ? { versions: cloneHistory ? sanitizeVersions(input.versions) : input.versions as Record<string, ItemVersion> } : {}),
    ...(isObj(input.syncState) && timestamp(input.syncState.at) && typeof input.syncState.digest === 'string'
      ? { syncState: { at: input.syncState.at, digest: input.syncState.digest } } : {}),
  };
}
