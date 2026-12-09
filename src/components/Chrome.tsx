import { tr, localized } from '../i18n';
import { useLocale } from '../i18n/react';
import { isDesktopApp, requestAppClose, winMinimize } from '../lib/platform';
import { focusDialogOpener } from '../lib/dialogFocus';
import { displayClock } from '../state/selectors';
import { useFastClock, useStore } from '../state/store';
import type { View } from '../state/types';
import { Icon, type IconName } from './Icon';
import { Character } from './Character';
import { TitleBarUpdateButton } from './UpdateNotice';

const NAV: { view: View; label: string; icon: IconName }[] = localized([
  { view: 'timer', label: '타이머', icon: 'clock' },
  { view: 'log', label: '기록', icon: 'log' },
  { view: 'settings', label: '설정', icon: 'settings' },
]);

/** decorations 를 끈 Tauri 창에서 쓰는 제목 표시줄. 빈 곳을 끌면 창이 움직인다 */
export function TitleBar() {
  useLocale();
  const { state, dispatch, view, setView, setMini } = useStore();
  const now = useFastClock();
  const pinned = state.settings.pinned;
  const running = state.timers.filter((t) => t.running);
  const otherRunning = running.filter((t) => t.id !== state.activeId);
  const pillList = view === 'timer' ? otherRunning : running;
  const lead = view === 'timer'
    ? otherRunning[0]
    : (running.find((t) => t.id === state.activeId) ?? running[0]);


  return (
    <header className={'titlebar' + (isDesktopApp ? ' native-titlebar' : '')} data-tauri-drag-region>
      <div className="tb-left" data-tauri-drag-region>
        <Character mood="idle" size={28} className="logo" alwaysVisible />
        <span className="tb-name" data-tauri-drag-region>
          {tr("몰입로그")}</span>
      </div>
      <div className="tb-center" data-tauri-drag-region>
        {lead && (
          <button
            className="run-pill"
            title={view === 'timer' ? tr("다른 창에서 실행 중: {0}", lead.name) : lead.name}
            onClick={() => {
              dispatch({ type: 'select', id: lead.id });
              setView('timer');
            }}
          >
            <span className="dot" style={{ background: 'var(--accent)' }} aria-hidden="true" />
            <span className="run-name">{lead.name}</span>
            <span className="num">{displayClock(lead, state.settings, now, state.projects)}</span>
            {pillList.length > 1 && <span className="muted">{tr("외 {0}개", pillList.length - 1)}</span>}
          </button>
        )}
      </div>
      <div className="tb-right">
        <TitleBarUpdateButton />
        {isDesktopApp && (
          <button
            className="tb-btn"
            aria-label={pinned ? tr("항상 위 고정 풀기") : tr("항상 위에 고정")}
            aria-pressed={pinned}
            data-tip={pinned ? tr("항상 위 고정 풀기") : tr("항상 위에 고정")}
            onClick={() => dispatch({ type: 'settings', patch: { pinned: !pinned } })}
          >
            <Icon name="pin" size={15} />
          </button>
        )}
        <button className="tb-btn" aria-label={tr("미니 모드")} data-tip={tr("작은 창으로 (M)")} onClick={() => setMini(true)}>
          <Icon name="mini" size={16} />
        </button>
        {isDesktopApp && (
          <>
            <span className="tb-sep" aria-hidden="true" />
            <button className="win-btn" aria-label={tr("최소화")} data-tip={tr("최소화")} onClick={() => void winMinimize()}>
              <svg width="11" height="11" viewBox="0 0 10 10" aria-hidden="true">
                <path d="M1 5h8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
            </button>
            <button className="win-btn close" aria-label={tr("닫기")} data-tip={tr("닫기")} onClickCapture={focusDialogOpener} onClick={() => void requestAppClose()}>
              <svg width="11" height="11" viewBox="0 0 10 10" aria-hidden="true">
                <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
            </button>
          </>
        )}
      </div>
    </header>
  );
}

/** PC: 왼쪽 세로 메뉴 */
export function Rail() {
  useLocale();
  const { view, setView } = useStore();
  return (
    <nav className="rail" aria-label={tr("메뉴")}>
      {NAV.map((n) => (
        <button
          key={n.view}
          className={'rail-btn' + (n.view === 'settings' ? ' bottom' : '')}
          aria-current={view === n.view ? 'page' : undefined}
          onClick={() => setView(n.view)}
        >
          <Icon name={n.icon} size={18} />
          <span>{n.label}</span>
        </button>
      ))}
    </nav>
  );
}

/** 모바일: 하단 탭 */
export function TabBar() {
  useLocale();
  const { view, setView } = useStore();
  return (
    <nav className="tabbar" aria-label={tr("메뉴")}>
      {NAV.map((n) => (
        <button
          key={n.view}
          className="tab-btn"
          aria-current={view === n.view ? 'page' : undefined}
          onClick={() => setView(n.view)}
        >
          <Icon name={n.icon} size={21} />
          <span>{n.label}</span>
        </button>
      ))}
    </nav>
  );
}
