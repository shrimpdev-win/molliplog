import { tr } from '../i18n';
import { useLocale, useAppLanguage } from '../i18n/react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { loadQuery, QUERY_KEY, type ReportQuery } from '../lib/query';
import { flushPendingStores } from '../lib/closeFlush';
import type { Repository, RepositoryLoad } from '../lib/repository';
import { MIN, startOfDay } from '../lib/time';
import { isTextReadable, preferredThemeForText, themeVars } from '../lib/theme';
import { BootFrame } from '../components/SettingsPlaceholder';
import { Character } from '../components/Character';
import type { Action } from './reducer';
import { isFlowFocus, targetOf, workElapsed } from './selectors';
import type { Data, State, View } from './types';
import { usePersistentState, useRepositoryBootstrap, type SaveStatus } from './persistence';
import { useNativeWindow } from './native-window';
import { useTimerEffects } from './timer-effects';
import { useProgramTracking } from './program-tracking';
import { useToasts, type Toast, type ShowToast } from './toasts';
import { ClockProvider } from './clock';
export { useFastClock, toggleTimer } from './clock';
export type { Toast } from './toasts';

interface StoreValue {
  state: State;
  query: ReportQuery;
  setQuery: (patch: Partial<ReportQuery>) => void;
  dispatch: (action: Action) => boolean;
  minuteNow: number;
  todayStart: number;
  resetTimer: (id: string) => void;
  view: View;
  setView: (view: View) => void;
  mini: boolean;
  setMini: (on: boolean) => void;
  dark: boolean;
  toasts: Toast[];
  toast: ShowToast;
  savedToast: (text: string, action?: Toast['action']) => Promise<boolean>;
  saveStatus: SaveStatus;
  lastSavedAt: number | null;
  dismissToast: (id: string) => void;
  storageError: string | null;
  recoveryRaw: string | null;
  storageBlocked: boolean;
  flushData: () => Promise<boolean>;
  retrySave: () => Promise<boolean>;
  replaceData: (data: Data | ((current: Data) => Data)) => Promise<boolean>;
  restoreBackup: (data: Data, capturedAt?: number) => Promise<boolean>;
  loadLatest: () => Promise<boolean>;
}

const StoreContext = createContext<StoreValue | null>(null);
type DataViewValue = Pick<StoreValue, 'state' | 'query' | 'setQuery' | 'dispatch' | 'minuteNow' | 'todayStart' | 'resetTimer' | 'view' | 'setView' | 'mini' | 'setMini' | 'dark' | 'toast' | 'savedToast'>;
const DataViewContext = createContext<DataViewValue | null>(null);
/** Heavy record views do not subscribe to save indicators and toast lifetimes. */
export function useDataView(): DataViewValue {
  const value = useContext(DataViewContext);
  if (!value) throw new Error('Data view requires StoreProvider');
  return value;
}

export function useStore(): StoreValue {
  const value = useContext(StoreContext);
  if (!value) throw new Error(tr("StoreProvider 안에서만 쓸 수 있어요"));
  return value;
}

const VIEWS: View[] = ['timer', 'log', 'settings'];

function viewFromHash(): View {
  const hash = window.location.hash.slice(1);
  if (hash === 'stats') return 'log';
  return VIEWS.includes(hash as View) ? (hash as View) : 'timer';
}

export function StoreProvider({ children }: { children: ReactNode }) {
  useLocale();
  const bootstrap = useRepositoryBootstrap();
  if (!bootstrap) return <BootFrame />;
  return <ReadyStore loaded={bootstrap.loaded} repository={bootstrap.repository}>{children}</ReadyStore>;
}

function ReadyStore({ children, loaded, repository }: { children: ReactNode; loaded: RepositoryLoad; repository: Repository | null }) {
  useLocale();
  const [minuteNow, setMinuteNow] = useState(() => Date.now());
  const { toasts, toast, dismissToast, clearToasts } = useToasts();
  const [query, updateQuery] = useState(loadQuery);
  const setQuery = useCallback((patch: Partial<ReportQuery>) => updateQuery((current) => {
    const next = { ...current, ...patch };
    try { localStorage.setItem(QUERY_KEY, JSON.stringify(next)); } catch { /* Filtering remains usable without preference storage. */ }
    return next;
  }), []);
  const { state, getState, dispatch, replacing, storageError, recoveryRaw, storageBlocked, saveStatus, lastSavedAt,
    flushData, prepareClose, finishClose, retrySave, replaceData, restoreBackup, loadLatest,
  } = usePersistentState(loaded, repository, clearToasts);
  useAppLanguage(state.settings.language);
  useEffect(() => {
    const validIds = new Set(state.projects.map((p) => p.id));
    updateQuery((current) => {
      const kept = current.projects.filter((id) => validIds.has(id));
      if (kept.length === current.projects.length) return current;
      const next = { ...current, projects: kept };
      try { localStorage.setItem(QUERY_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }, [state.projects]);
  const prepareAllClose = useCallback(async () => {
    const ok = await prepareClose();
    if (!ok) return false;
    await flushPendingStores();
    return true;
  }, [prepareClose]);
  const [view, setViewState] = useState<View>(viewFromHash);
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  const { mini, setMini } = useNativeWindow({ getState, settings: state.settings, dispatch, flushData: prepareAllClose, finishClose, storageError, toast });
  useTimerEffects(state, dispatch, toast);
  useProgramTracking(state, dispatch, toast);

  const setView = useCallback((next: View) => {
    const url = new URL(window.location.href);
    url.hash = next === 'timer' ? '' : next;
    if (url.href !== window.location.href) window.history.pushState(null, '', url);
    setViewState(next);
  }, []);

  // 외부 hash 이동 및 브라우저 뒤로/앞으로를 현재 화면에 반영한다.
  useEffect(() => {
    const sync = () => {
      const next = viewFromHash();
      if (window.location.hash === '#stats') {
        const url = new URL(window.location.href); url.hash = 'log';
        window.history.replaceState(null, '', url);
      }
      setViewState(next);
    };
    sync();
    window.addEventListener('hashchange', sync);
    window.addEventListener('popstate', sync);
    return () => {
      window.removeEventListener('hashchange', sync);
      window.removeEventListener('popstate', sync);
    };
  }, []);

  const savedToast = useCallback(async (text: string, action?: Toast['action']) => {
    if (!await flushData()) return false;
    toast(text, action);
    return true;
  }, [flushData, toast]);

  const resetTimer = useCallback((id: string) => {
    const timer = getState().timers.find((t) => t.id === id);
    if (!timer) return;
    const now = Date.now();
    const target = targetOf(timer, getState().settings, getState().projects);
    const expired = !isFlowFocus(timer) && target !== null && workElapsed(timer, now) >= target;
    if (!dispatch({ type: 'reset', id, now })) return;
    if (!expired && workElapsed(timer, now) >= MIN) {
      void savedToast(timer.track ? tr("측정 시간을 기록하고 초기화했어요") : tr("기록 꺼짐 상태로 초기화했어요"), { label: tr("되돌리기"), run: () => dispatch({ type: 'restoreTimer', timer, resetAt: now, now: Date.now() }) });
    }
  }, [dispatch, savedToast, getState]);

  // 테마와 강조색
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setSystemDark(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const dark = state.settings.theme === 'dark' || (state.settings.theme === 'system' && systemDark);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = dark ? 'dark' : 'light';
    // 강조색 하나로 바탕 · 테두리 · 버튼 · 몰리 색까지 맞춘다
    const vars = themeVars(state.settings.accent, dark, state.settings.textColor);
    for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', vars['--bg']);
    return () => { for (const name of Object.keys(vars)) root.style.removeProperty(name); };
  }, [dark, state.settings.accent, state.settings.textColor]);

  // 시스템 테마가 실행 중에 바뀌어 고른 글자색이 새 바탕에서 읽히지 않으면,
  // themeVars 가 기본 글자색으로 되돌려 백지 · 먹지를 막고, 여기서 알리며 맞는 테마로 되돌릴 길을 준다.
  const previousDark = useRef(dark);
  useEffect(() => {
    const was = previousDark.current;
    previousDark.current = dark;
    const textColor = state.settings.textColor;
    if (was === dark || !textColor || state.settings.theme !== 'system' || isTextReadable(textColor, dark, 3)) return;
    toast(tr("바뀐 테마에서 잘 보이지 않는 글자색이라 기본 글자색으로 표시해요"), {
      label: tr("글자색에 맞는 테마로"),
      run: () => dispatch({ type: 'settings', patch: { theme: preferredThemeForText(textColor) } }),
    });
  }, [dark, state.settings.textColor, state.settings.theme, toast, dispatch]);

  const value = useMemo<StoreValue>(
    () => ({ state, query, setQuery, dispatch, minuteNow, todayStart: startOfDay(minuteNow), resetTimer, view, setView, mini, setMini, dark, toasts, toast, dismissToast,
      storageError, recoveryRaw, storageBlocked, flushData, retrySave, replaceData, restoreBackup, loadLatest, saveStatus, lastSavedAt, savedToast }),
    [state, query, setQuery, dispatch, minuteNow, resetTimer, view, setView, mini, setMini, dark, toasts, toast, dismissToast, storageError, recoveryRaw, storageBlocked, flushData, retrySave, replaceData, restoreBackup, loadLatest, saveStatus, lastSavedAt, savedToast],
  );

  const dataValue = useMemo<DataViewValue>(() => ({ state, query, setQuery, dispatch, minuteNow, todayStart: startOfDay(minuteNow), resetTimer, view, setView, mini, setMini, dark, toast, savedToast }),
    [state, query, setQuery, dispatch, minuteNow, resetTimer, view, setView, mini, setMini, dark, toast, savedToast]);
  return <StoreContext.Provider value={value}><DataViewContext.Provider value={dataValue}><ClockProvider state={state} dispatch={dispatch} onMinute={setMinuteNow}>
    <div style={{ display: 'contents' }} inert={replacing}>{children}</div>
    {replacing && <div className="data-saving-overlay" role="status"><Character mood="focus" size={84} />{tr("데이터를 저장하고 있어요…")}</div>}
  </ClockProvider></DataViewContext.Provider></StoreContext.Provider>;
}
