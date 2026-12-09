import { KIND_LABEL } from '../state/defaults';
import { tr } from '../i18n';
import type { Project, Session } from '../state/types';
import { recordMetrics, scopedSegments } from './query';
import { overlapMs } from '../state/selectors';
import { MIN, pad, timeOfDay, toDateInput } from './time';

/** Quoting alone does not stop spreadsheet applications from evaluating formulas. */
function cell(value: string): string {
  const text = /^[\s\u0000-\u001f]*[=+\-@]/u.test(value) || /^[\t\r\n]/u.test(value) ? `'${value}` : value;
  return `"${text.replace(/"/g, '""')}"`;
}

export function sessionsCsv(sessions: Session[], projects: Project[], scope: { from: number; to: number } = { from: -Infinity, to: Infinity }): string {
  const projectNames = new Map(projects.map((project) => [project.id, project.name]));
  const rows = [...sessions].sort((a, b) => a.start - b.start).map((session) => [
    toDateInput(session.start),
    timeOfDay(session.start),
    toDateInput(session.end),
    timeOfDay(session.end),
    String(session.duration / MIN),
    session.name,
    projectNames.get(session.projectId) ?? '',
    KIND_LABEL[session.kind],
    session.note ?? '',
    session.tags?.map((tag) => `#${tag}`).join(' ') ?? '',
    session.laps?.map((lap, index, laps) => `${index + 1}: ${((lap - (laps[index - 1] ?? 0)) / 1000).toFixed(3)}s`).join(' | ') ?? '',
    session.id, session.projectId,
    new Date(session.start).toISOString(), new Date(session.end).toISOString(), String(session.start), String(session.end),
    String(session.duration), String(overlapMs(session, scope.from, scope.to)),
    session.kind === 'pomodoro' ? session.pomodoroCompleted === undefined ? 'legacy-assumed-complete' : String(session.pomodoroCompleted) : '',
    session.id.startsWith('live-') ? 'provisional' : 'committed', session.segments ? 'measured' : 'estimated',
    JSON.stringify(session.segments ?? null), JSON.stringify(session.laps ?? []),
    Number.isFinite(scope.from) ? new Date(scope.from).toISOString() : '', Number.isFinite(scope.to) ? new Date(scope.to).toISOString() : '',
  ].map(cell).join(','));
  const labels = ['시작 날짜', '시작', '종료 날짜', '끝', '분', '작업', '프로젝트', '도구', '메모', '태그', '랩 구간(초)'].map(label => tr(label)).join(',');
  return '\uFEFF' + [`${labels},session_id,project_id,start_iso_utc,end_iso_utc,start_ms,end_ms,duration_ms,scoped_duration_ms,pomodoro_completed,status,precision,segments_json,laps_ms_json,scope_from_utc,scope_to_exclusive_utc`, ...rows].join('\r\n');
}

export function segmentsCsv(sessions: Session[], from: number, to: number): string {
  const rows = sessions.flatMap((session) => scopedSegments(session, from, to).map((segment, index) => [
    session.id, String(index + 1), session.projectId, session.name,
    new Date(segment.start).toISOString(), new Date(segment.end).toISOString(), String(segment.start), String(segment.end), String(segment.duration),
    segment.estimated ? 'estimated' : 'measured', session.id.startsWith('live-') ? 'provisional' : 'committed',
  ].map(cell).join(',')));
  return '\uFEFF' + ['session_id,segment_index,project_id,name,start_iso_utc,end_iso_utc,start_ms,end_ms,duration_ms,precision,status', ...rows].join('\r\n');
}

export function aggregateCsv(sessions: Session[], projects: Project[], from: number, to: number): string {
  const projectNames = new Map(projects.map(project => [project.id, project.name]));
  const groups = new Map<string, Session[]>();
  for (const s of sessions) { const key = JSON.stringify([s.projectId, s.kind]); const group = groups.get(key) ?? []; group.push(s); groups.set(key, group); }
  const rows = [...groups.values()].map((group) => {
    const s = group[0], metrics = recordMetrics(group, from, to);
    const scopedMs = group.reduce((sum, item) => sum + overlapMs(item, from, to), 0);
    const scopedMin = String(Math.round((scopedMs / MIN) * 100) / 100);
    const totalMin = Math.floor(Math.max(0, scopedMs) / MIN);
    const scopedHhmm = `${pad(Math.floor(totalMin / 60))}:${pad(totalMin % 60)}`;
    return [s.projectId, projectNames.get(s.projectId) ?? '', s.kind,
      String(scopedMs), String(metrics.sessions), String(metrics.completed), String(metrics.partial),
      Number.isFinite(from) ? new Date(from).toISOString() : '', Number.isFinite(to) ? new Date(to).toISOString() : '',
      scopedMin, scopedHhmm,
    ].map(cell).join(',');
  });
  return '\uFEFF' + ['project_id,project_name,kind,scoped_duration_ms,ended_sessions,completed_pomodoros,partial_pomodoros,scope_from_utc,scope_to_exclusive_utc,scoped_duration_min,scoped_duration_hhmm', ...rows].join('\r\n');
}
