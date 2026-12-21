export type Kind = 'pomodoro' | 'stopwatch' | 'countdown';
export type SessionKind = Kind | 'manual';
export type Phase = 'focus' | 'short' | 'long';
export type ThemeMode = 'light' | 'dark' | 'system';
export type View = 'timer' | 'log' | 'settings';
/** 캐릭터 몰리의 표정 */
export type Mood = 'idle' | 'focus' | 'rest' | 'paused' | 'cheer' | 'sleepy';

/** 일시정지를 제외한 실제 작업 구간. 끝 시각은 포함하지 않는다. */
export interface WorkSegment {
  start: number;
  end: number;
}

export interface PomodoroPreset {
  focusMin: number;
  shortMin: number;
  longMin: number;
  longEvery: number;
}

export interface ProjectTimerRules extends PomodoroPreset {
  autoStartBreak: boolean;
  autoStartFocus: boolean;
}

/** @deprecated Retained solely for v2 backup/sync backward compatibility. */
export interface Task {
  id: string;
  name: string;
  projectId: string;
  day: string;
  targetMin: number;
  targetPomodoros: number;
  done: boolean;
  routineId?: string;
  archivedAt?: number;
}

/** @deprecated Retained solely for v2 backup/sync backward compatibility. */
export interface Routine {
  id: string;
  name: string;
  projectId: string;
  targetMin: number;
  targetPomodoros: number;
  cadence: 'daily' | 'weekly';
  weekdays: number[];
  enabled: boolean;
}

export interface Timer {
  id: string;
  kind: Kind;
  name: string;
  projectId: string;
  /** 작업 시간으로 기록할지 */
  track: boolean;
  running: boolean;
  /** 프로그램 제한 중에는 열린 구간 없이 OS에서 확인한 구간만 더한다. */
  programGate?: { since: number; active: boolean; reason?: 'idle' | 'program' };
  /** 지금 도는 구간이 시작된 시각(ms). 멈춰 있으면 null */
  startedAt: number | null;
  /** startedAt 전까지 쌓인 시간(ms) */
  elapsed: number;
  /** 이번 세션을 처음 시작한 시각. 기록의 시작 시각이 된다 */
  sessionStart: number | null;
  /** 이미 끝난 작업 구간. 진행 중 구간은 startedAt으로 계산한다. */
  segments?: WorkSegment[];
  /** 현재 단계 중 이미 기록했거나 기록 꺼짐으로 제외한 누적 시간. */
  recordedMs?: number;
  /** 뽀모도로 단계 */
  phase: Phase;
  /** 현재 뽀모도로 단계를 시작할 때 고정한 길이(ms) */
  phaseDuration?: number;
  /** 뽀모도로: 지금까지 끝낸 집중 횟수 */
  round: number;
  /** 타이머(카운트다운) 길이(ms) */
  duration: number;
  /** 스톱워치 랩: 누른 순간의 누적 시간(ms) */
  laps: number[];
  taskId?: string;
  pomodoro?: PomodoroPreset;
  flow?: boolean;
  overtimeNotified?: boolean;
}

export interface Session {
  id: string;
  name: string;
  projectId: string;
  kind: SessionKind;
  start: number;
  end: number;
  /** 멈춘 시간을 뺀 실제 작업 시간(ms) */
  duration: number;
  /** 기존 버전 1 기록에는 없으며, 없는 기록은 기간에 비례 배분한다. */
  segments?: WorkSegment[];
  taskId?: string;
  note?: string;
  tags?: string[];
  laps?: number[];
  pomodoroCompleted?: boolean;
}

export interface Project {
  captureStopwatchLaps?: boolean;
  id: string;
  name: string;
  color: string;
  timerRules?: ProjectTimerRules;
  /** 미지정인 이전 데이터는 기존 타이머 방식을 유지한다. */
  timerKind?: Kind;
  countdownMin?: number;
  flow?: boolean;
  /** 등록한 실행 파일 중 하나가 활성화되면 측정한다. 빈 목록은 항상 측정한다. */
  focusPrograms?: string[];
  /** Older projects monitor their registered programs without an explicit switch. */
  programMonitoring?: boolean;
  autoStartOnProgramLaunch?: boolean;
  /** 이전 단일 프로그램 설정. focusPrograms가 없을 때만 읽는다. */
  focusProgram?: string;
  /** Windows 전체의 마우스·키보드 입력이 없으면 측정을 기다린다. 기본 OFF. */
  idlePause?: boolean;
  idleTimeoutSec?: number;
  /** Legacy minute setting, converted to seconds when loading. */
  idleTimeoutMin?: number;
}

export type MiniLayout = 'classic' | 'balanced' | 'companion';

export interface Settings {
  /** Missing in older backups: follow this device's system language. */
  language?: import('../i18n').Language;
  theme: ThemeMode;
  accent: string;
  /** Empty or absent uses the theme's automatic text colors. */
  textColor?: string;
  focusMin: number;
  shortMin: number;
  longMin: number;
  /** 몇 번 집중하면 긴 휴식인지 */
  longEvery: number;
  autoStartBreak: boolean;
  autoStartFocus: boolean;
  dailyGoalMin: number;
  sound: boolean;
  /** 항상 위에 고정 */
  pinned: boolean;
  closeToTray?: boolean;
  notifications?: boolean;
  globalShortcuts?: boolean;
  globalShortcutToggle?: string;
  globalShortcutMini?: string;
  focusSound?: 'off' | 'rain' | 'pink' | 'fire';
  focusVolume?: number;
  /** 앱을 새로 실행할 때 사용할 창 모드 */
  startupMode?: 'normal' | 'mini';
  miniLayout?: MiniLayout;
  miniScale?: number;
}

export interface Data {
  version: 1 | 2;
  timers: Timer[];
  activeId: string;
  sessions: Session[];
  projects: Project[];
  settings: Settings;
  tasks?: Task[];
  routines?: Routine[];
  history?: HistoryEntry[];
  versions?: Record<string, ItemVersion>;
  syncState?: { at: number; digest: string };
}

export interface ItemVersion { id: string; parents: string[]; at: number; deleted: boolean }

export type HistoryCollection = 'timers' | 'sessions' | 'projects' | 'tasks' | 'routines' | 'settings';
export interface HistoryChange {
  collection: HistoryCollection;
  key: string;
  before?: unknown;
  after?: unknown;
  version?: ItemVersion;
}
export interface HistoryEntry {
  id: string;
  at: number;
  action: string;
  source?: string;
  changes: HistoryChange[];
}

/** 타이머가 끝났을 때 소리·알림으로 내보낼 일 */
export interface AppEvent {
  sound?: 'focusComplete' | 'breakComplete' | 'countdownComplete';
  id: string;
  title: string;
  body: string;
  /** 끝난 타이머. celebrate면 그 타이머의 캐릭터가 잠깐 '완료' 모션을 보인다 */
  timerId?: string;
  celebrate?: boolean;
  /** 실제로 끝난 시각. 앱이 꺼져 있던 동안 끝났으면 축하하지 않는다 */
  at?: number;
}

export interface State extends Data {
  events: AppEvent[];
}
