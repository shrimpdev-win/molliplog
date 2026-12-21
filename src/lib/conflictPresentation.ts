import { getIntlLocale, tr, localized } from '../i18n';
import type { Data } from '../state/types';
import { canonical, type BackupSource, type MergeConflict } from './merge';
import { durationKo, weekdayLabel } from './time';

const labels: Record<string, string> = localized({
  captureStopwatchLaps: '타임 인증에 랩 시간 포함',
  programMonitoring: '프로그램 감시', autoStartOnProgramLaunch: '프로그램 실행 시 자동 시작',
  focusPrograms: '감시 프로그램', focusProgram: '감시 프로그램',
  idlePause: '무입력 자동 정지', idleTimeoutSec: '무입력 대기 시간(초)', idleTimeoutMin: '무입력 대기 시간(분)',
  timerKind: '타이머 방식', countdownMin: '타이머 시간(분)', flow: '초과 집중', timerRules: '뽀모도로 규칙',
  id: '항목 식별자', name: '이름', kind: '기록 종류', note: '메모', tags: '태그',
  start: '시작 시각', end: '종료 시각', duration: '작업 시간', projectId: '프로젝트', taskId: '할 일', routineId: '루틴',
  day: '계획 날짜', targetMin: '목표 분', targetPomodoros: '목표 집중 횟수', done: '완료', archivedAt: '보관 시각',
  pomodoroCompleted: '집중 완료', segments: '작업 구간', laps: '랩', enabled: '루틴 사용', weekdays: '반복 요일', cadence: '반복 주기', color: '색상',
  language: '언어', theme: '밝기', accent: '테마 색', textColor: '글자 색',
  focusMin: '집중 시간', shortMin: '짧은 휴식', longMin: '긴 휴식', longEvery: '긴 휴식 간격',
  autoStartBreak: '휴식 자동 시작', autoStartFocus: '집중 자동 시작', dailyGoalMin: '하루 목표',
  sound: '끝날 때 소리', pinned: '항상 위', closeToTray: '닫을 때 트레이로 보내기',
  notifications: '시스템 알림', globalShortcuts: '전역 단축키',
  globalShortcutToggle: '전역 단축키 · 시작·정지', globalShortcutMini: '전역 단축키 · 미니 모드',
  focusSound: '집중 배경 소리', focusVolume: '배경 소리 크기',
  startupMode: '시작 모드', miniLayout: '미니 모드 디자인', miniScale: '미니 모드 크기',
});
const kinds: Record<string, string> = localized({
  pomodoro: '뽀모도로', stopwatch: '스톱워치', countdown: '타이머', manual: '직접 기록', daily: '매일', weekly: '매주',
  light: '라이트', dark: '다크', system: '시스템',
  off: '끄기', rain: '빗소리', pink: '핑크노이즈', fire: '장작불',
  normal: '일반 모드', mini: '미니 모드',
  classic: '슬림 바', balanced: '가로 카드', companion: '캐릭터 카드',
});
type Names = Map<string, Map<string, Map<string, string>>>;
export function conflictNames(local: Data, remote: BackupSource[]): Names {
  return new Map([{ id: 'local', data: local }, ...remote].map(source => [source.id, new Map(['projects', 'tasks', 'routines'].map(collection => [collection,
    new Map((source.data[collection as 'projects' | 'tasks' | 'routines'] ?? []).map(item => [item.id, item.name])),
  ]))]));
}
const exactTime = (value: number) => `${new Date(value).toLocaleString(getIntlLocale())} (${new Date(value).toISOString()})`;
const exactDuration = (value: number) => `${durationKo(value)} · ${value.toLocaleString(getIntlLocale())}ms`;

function display(key: string, value: unknown, source: string, names: Names): string {
  if (value === undefined) return tr("필드 없음");
  if (value === null) return tr("비어 있음");
  if (value === '') return tr("(빈 문자열)");
  if (typeof value === 'number' && ['start', 'end', 'archivedAt'].includes(key)) return exactTime(value);
  if (key === 'duration' && typeof value === 'number') return exactDuration(value);
  if (['projectId', 'taskId', 'routineId'].includes(key) && typeof value === 'string') {
    const collection = key === 'projectId' ? 'projects' : key === 'taskId' ? 'tasks' : 'routines';
    const name = names.get(source)?.get(collection)?.get(value);
    return `${name ?? tr("연결 이름을 찾지 못함")} · ${value}`;
  }
  if (key === 'segments' && Array.isArray(value)) return value.length ? value.map(segment => `${exactTime(segment.start)} – ${exactTime(segment.end)}`).join('\n') : tr("빈 목록");
  if (key === 'laps' && Array.isArray(value)) return value.length ? value.map((lap, i) => tr("{0}회: {1}", i + 1, exactDuration(lap))).join('\n') : tr("빈 목록");
  if (key === 'weekdays' && Array.isArray(value)) return value.length ? value.map(day => (Number.isInteger(day) && day >= 0 && day < 7 ? weekdayLabel(day) : undefined) ?? String(day)).join(', ') : tr("빈 목록");
  if (key === 'tags' && Array.isArray(value)) return value.length ? value.map((tag, index) => `${index + 1}. ${tag}`).join('\n') : tr("빈 목록");
  if (key === 'focusPrograms' && Array.isArray(value)) return value.length ? value.join(', ') : tr("빈 목록");
  if (key === 'timerRules' && typeof value === 'object' && !Array.isArray(value)) {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length) {
      return entries.map(([field, fieldValue]) => `${labels[field] ?? field}: ${display(field, fieldValue, source, names)}`).join('\n');
    }
  }
  if (typeof value === 'boolean') return value ? tr("예") : tr("아니요");
  if (['kind', 'timerKind', 'cadence', 'theme', 'focusSound', 'startupMode', 'miniLayout'].includes(key) && typeof value === 'string') return kinds[value] ?? value;
  if (Array.isArray(value)) return value.length ? JSON.stringify(value, null, 2) : tr("빈 목록");
  return typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
}

/** The union catches optional, newly introduced and future fields rather than a display allowlist. */
export function conflictRows(conflict: MergeConflict, names: Names) {
  const keys = new Set(conflict.variants.flatMap(variant => Object.keys((variant.value ?? {}) as object)));
  return [...keys].sort((a, b) => {
    const order = Object.keys(labels), ai = order.indexOf(a), bi = order.indexOf(b);
    return (ai < 0 ? 100 : ai) - (bi < 0 ? 100 : bi) || a.localeCompare(b);
  }).map(key => {
    const values = conflict.variants.map(variant => (variant.value as Record<string, unknown> | undefined)?.[key]);
    const texts = values.map((value, index) => conflict.variants[index].deleted ? tr("삭제된 항목") : display(key, value, conflict.variants[index].source, names));
    return { key, label: labels[key] ?? key, changed: new Set(values.map(canonical)).size > 1 || new Set(texts).size > 1, texts };
  });
}
