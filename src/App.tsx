import { tr } from './i18n';
import { useLocale } from './i18n/react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isDesktopApp } from './lib/platform';
import { WindowResizeFrame } from './components/WindowResizeFrame';
import { SettingsPlaceholder } from './components/SettingsPlaceholder';
import { useBackgroundAppearance, WorkspaceBackground } from './components/WorkspaceBackground';
import { Rail, TabBar, TitleBar } from './components/Chrome';
import { ConfirmHost } from './components/Confirm';
import { MiniBar } from './components/MiniBar';
import { Toasts } from './components/Toasts';
import { TimerView } from './components/TimerView';
import { TooltipLayer } from './components/Tooltip';
import { SaveStatus } from './components/StorageNotice';
import { ViewBoundary } from './components/ViewBoundary';
import { useJsonBackup } from './components/useJsonBackup';
import { toData } from './state/reducer';
import { KIND_LABEL } from './state/defaults';
import { toggleTimer, useStore } from './state/store';
import type { Timer } from './state/types';

const createViews = () => ({
  SettingsView: lazy(() => import('./components/SettingsView').then(module => ({ default: module.SettingsView }))),
  LogView: lazy(() => import('./components/LogView').then(module => ({ default: module.LogView }))),
});

export default function App() {
  useLocale();
  useEffect(() => {
    if (!isDesktopApp) return;
    let disposed = false, unlisten: (() => void) | undefined;
    const window = getCurrentWindow();
    const syncCorners = async () => {
      try { const maximized = await window.isMaximized(); if (!disposed) document.documentElement.classList.toggle('window-maximized', maximized); }
      catch { /* Keep the rounded default when window state is unavailable. */ }
    };
    void syncCorners();
    void window.onResized(() => void syncCorners()).then(remove => { if (disposed) remove(); else unlisten = remove; }).catch(() => {});
    return () => { disposed = true; unlisten?.(); };
  }, []);
  const { state, dispatch, view, mini, setMini } = useStore();
  const active = state.timers.find((t) => t.id === state.activeId) ?? state.timers[0];

  // 키보드: Space 시작·정지, L 랩, M 미니 모드
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[aria-modal="true"]') ||
          e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.repeat) return;
      const el = e.target as HTMLElement | null;
      // 입력 칸이나 펼친 목록 · 달력(data-layer) 안에서 누른 글자는 단축키가 아니다
      if (el && (el.isContentEditable || el.closest('input, textarea, select, [data-layer], [data-shortcut-capture="true"]'))) return;
      const timerVisible = view === 'timer' || mini;
      if (e.code === 'Space' && timerVisible && !el?.closest('button, a, summary, [role="button"], [role="switch"], [role="tab"], [role="separator"]')) {
        e.preventDefault();
        toggleTimer(dispatch, active);
      } else if (e.code === 'KeyL' && timerVisible && active.kind === 'stopwatch') {
        e.preventDefault();
        dispatch({ type: 'lap', id: active.id, now: Date.now() });
      } else if (e.code === 'KeyM') {
        e.preventDefault();
        setMini(!mini);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, dispatch, mini, setMini, view]);

  // 확인 창 · 말풍선은 미니 모드를 오가도 그대로 남도록 같은 자리에 둔다
  return (
    <>
      {mini ? (
        <>
          <MiniBar />
          <Toasts />
        </>
      ) : (
        <MainWindow active={active} />
      )}
      <ConfirmHost />
      <TooltipLayer />
      {!mini && <WindowResizeFrame />}
    </>
  );
}

function MainWindow({ active }: { active: Timer }) {
  useLocale();
  const { state, view, setView } = useStore();
  const background = useBackgroundAppearance();
  const backup = useJsonBackup();
  const [views, setViews] = useState(createViews);
  const { SettingsView, LogView } = views;

  return (
    <div className="app" data-background={background.enabled ? 'custom' : 'default'} data-artwork={background.artwork || undefined} style={background.style}>
      {background.enabled && <WorkspaceBackground />}
      <TitleBar />
      <div className="frame">
        <Rail />
        <main className="content">
          <ViewBoundary key={view} onHome={() => setView('timer')} onRetry={() => setViews(createViews())}
            onBackup={() => void backup.send('molliplog-current-work.json', toData(state))}
            backupBusy={backup.busy} backupError={backup.error} onCancelBackup={backup.cancel}>
          <Suspense fallback={view === 'settings' ? <SettingsPlaceholder /> : <section className="card page" aria-busy="true"><div className="page-head"><h1>{tr("기록")}</h1></div><span className="settings-value-placeholder" /></section>}>
          {view === 'timer' && (
            <div className="timer-screen">
              <section className="card timer-card" aria-label={`${KIND_LABEL[active.kind]} ${active.name}`}>
                <TimerView timer={active} />
              </section>
            </div>
          )}
          {view === 'log' && <LogView />}
          {view === 'settings' && <SettingsView />}
          </Suspense>
          </ViewBoundary>
        </main>
      </div>
      <SaveStatus />
      <TabBar />
      <Toasts />
    </div>
  );
}
