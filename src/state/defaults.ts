import { MIN } from '../lib/time';
import { localized, tr } from '../i18n';
import { selectedPrograms } from '../lib/focusProgram';
import { uid } from '../lib/util';
import type { Data, Kind, Project, SessionKind, Settings, Timer } from './types';

export const DEFAULT_PROJECTS: Project[] = [
  { id: 'p-dev', name: '스탑워치', color: '#5B9CF0', timerKind: 'stopwatch' },
  { id: 'p-plan', name: '뽀모도로', color: '#F2A93B', timerKind: 'pomodoro' },
  { id: 'p-etc', name: '타이머', color: '#B3A49C', timerKind: 'countdown', countdownMin: 15 },
];

export const DEFAULT_SETTINGS: Settings = {
  language: 'system',
  theme: 'system',
  accent: '#EE5D52',
  focusMin: 25,
  shortMin: 5,
  longMin: 15,
  longEvery: 4,
  autoStartBreak: true,
  autoStartFocus: false,
  dailyGoalMin: 7 * 60,
  sound: true,
  pinned: false,
  startupMode: 'normal',
};

/** 테마 색. 고른 색에 맞춰 바탕 · 버튼 · 몰리 색이 같이 바뀐다 */
export const ACCENTS: { name: string; color: string }[] = localized([
  { name: '토마토', color: '#EE5D52' },
  { name: '딸기우유', color: '#E9658F' },
  { name: '말차라떼', color: '#4FAE6A' },
  { name: '소다', color: '#4A97E6' },
  { name: '라벤더', color: '#8A75E8' },
  { name: '레몬', color: '#E8A80C' },
  { name: '코코아', color: '#A0705A' },
]);
export const PROJECT_COLORS = ['#5B9CF0', '#F07EA6', '#9C84EA', '#3FB991', '#F2A93B', '#B3A49C', '#FF7B6E', '#7CC47F'];

// 처음 버전의 기본색. 이 색을 그대로 쓰던 데이터는 새 기본색으로 바꿔 준다
const LEGACY_ACCENT = '#D13438';
const LEGACY_PROJECT_COLORS: Record<string, string> = {
  'p-dev': '#2563EB',
  'p-design': '#DB2777',
  'p-meeting': '#7C3AED',
  'p-study': '#0D9488',
  'p-plan': '#B45309',
  'p-etc': '#71717A',
};

/** 기본색을 한 번도 바꾸지 않은 데이터만 새 기본색으로 바꾼다. 사용자가 고른 색은 그대로 둔다 */
export function withCuteDefaults(data: Data): Data {
  const accent = data.settings.accent.toUpperCase() === LEGACY_ACCENT ? DEFAULT_SETTINGS.accent : data.settings.accent;
  const projects = data.projects.map((p) => {
    const next = DEFAULT_PROJECTS.find((d) => d.id === p.id)?.color;
    return next && p.color.toUpperCase() === LEGACY_PROJECT_COLORS[p.id] ? { ...p, color: next } : p;
  });
  const timers = data.timers.map(t => t.kind === 'countdown' && /^\d+분 타이머$/.test(t.name) ? { ...t, name: '타이머' } : t);
  return withProjectTimers({ ...data, settings: { ...data.settings, accent }, projects, timers });
}

/** Give every project its own timer without dropping old timers or measured work. */
export function withProjectTimers(data: Data): Data {
  const oldNames: Record<string, string> = { 'p-dev': '개발', 'p-plan': '기획', 'p-etc': '기타' };
  const unusedDefaults: Record<string, string> = { 'p-design': '디자인', 'p-meeting': '회의', 'p-study': '학습' };
  const referenced = new Set([...data.timers, ...data.sessions, ...data.tasks ?? [], ...data.routines ?? []].map(item => item.projectId));
  const projects = data.projects.filter(p => !(p.name === unusedDefaults[p.id] && !referenced.has(p.id) && !p.timerRules && !selectedPrograms(p).length && !p.programMonitoring && !p.idlePause && !p.timerKind)).map(p => {
    const starter = DEFAULT_PROJECTS.find(item => item.id === p.id);
    return starter && (p.name === oldNames[p.id] || (p.id === 'p-dev' && p.name === '작업체크')) ? { ...p, name: starter.name } : { ...p };
  });
  const assigned = new Set<string>();
  const projectIds = new Set(projects.map(p => p.id));
  const order = new Map(data.timers.map((timer, index) => [timer.id, index]));
  const timers: Timer[] = [...data.timers].sort((a, b) => Number(b.id === data.activeId) - Number(a.id === data.activeId)).map(timer => {
    let project = projects.find(p => p.id === timer.projectId)!;
    if (assigned.has(project.id)) {
      let id = `timer-project:${timer.id}`;
      while (projectIds.has(id)) id += '-copy';
      project = { ...project, id, name: `${project.name} · ${timer.name}`.slice(0, 60), timerKind: timer.kind,
        countdownMin: timer.duration <= 1440 * MIN && Number.isInteger(timer.duration / MIN) ? timer.duration / MIN : undefined, flow: timer.flow };
      projects.push(project); projectIds.add(id);
    }
    assigned.add(project.id);
    const original = data.projects.find(p => p.id === timer.projectId);
    const renamedDefault = original && original.name !== project.name &&
      (original.name === oldNames[original.id] || (original.id === 'p-dev' && original.name === '작업체크'));
    const name = renamedDefault && [original.name, '집중', '작업 기록', '타이머'].includes(timer.name) ? project.name : timer.name;
    return { ...timer, projectId: project.id, name, taskId: undefined };
  });
  // Keep device timer ordering stable for mini mode and existing backups.
  timers.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  for (const project of projects) {
    if (assigned.has(project.id)) continue;
    const timer = createTimer(project.timerKind ?? 'pomodoro', project.name, project.id, (project.countdownMin ?? 15) * MIN);
    timer.id = `project-timer:${project.id}`;
    while (timers.some(t => t.id === timer.id)) timer.id += '-copy';
    timers.push({ ...timer, flow: project.flow });
  }
  return { ...data, projects, timers, activeId: timers.some(t => t.id === data.activeId) ? data.activeId : timers[0].id };
}

export const KINDS: Kind[] = ['pomodoro', 'stopwatch', 'countdown'];

export const KIND_LABEL: Record<SessionKind, string> = localized({
  pomodoro: '집중 모드',
  stopwatch: '작업 기록',
  countdown: '타이머',
  manual: '직접 입력',
});

export function createTimer(kind: Kind, name: string, projectId: string, durationMs = 15 * MIN): Timer {
  return {
    id: uid(),
    kind,
    name,
    projectId,
    track: kind !== 'countdown',
    running: false,
    startedAt: null,
    elapsed: 0,
    sessionStart: null,
    phase: 'focus',
    round: 0,
    duration: durationMs,
    laps: [],
  };
}

export function initialData(): Data {
  const timers = [
    createTimer('pomodoro', tr('뽀모도로'), 'p-plan'),
    createTimer('stopwatch', tr('스탑워치'), 'p-dev'),
    createTimer('countdown', tr('타이머'), 'p-etc', 15 * MIN),
  ];
  return {
    version: 2,
    timers,
    activeId: timers[0].id,
    sessions: [],
    projects: DEFAULT_PROJECTS.map((p) => ({ ...p, name: tr(p.name) })),
    settings: { ...DEFAULT_SETTINGS },
    tasks: [],
    routines: [],
  };
}
