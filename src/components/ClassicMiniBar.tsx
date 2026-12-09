import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useEffect, useState, type ReactNode } from 'react';
import { isDesktopApp } from '../lib/platform';
import { displayClock, isProgramWaiting, progressOf, waitingText } from '../state/selectors';
import { useFastClock, useStore } from '../state/store';
import { SplitClock, useSplitClock } from './SplitClock';
import { TimerCharacter } from './Character';
import { MiniControls } from './MiniControls';
import { MiniNotice } from './Toasts';
import { MINI_LAYOUTS, normalizeMiniScale } from '../lib/miniLayout';
import { useBackgroundAppearance, WorkspaceBackground } from './WorkspaceBackground';

/**
 * 웹 미리보기(.preview)에서 화면 폭이 미니 창보다 좁으면 창이 잘리지 않게 추가로 줄일 비율.
 * 실제 데스크톱 미니 창과 설정 미리보기는 항상 1이다.
 */
export function useMiniPreviewFit(width: number, scalePercent: number, enabled: boolean): number {
  const [viewport, setViewport] = useState(() => (typeof window === 'undefined' ? Infinity : window.innerWidth));
  useEffect(() => {
    if (!enabled) return;
    const measure = () => setViewport(window.innerWidth);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [enabled]);
  if (!enabled || !Number.isFinite(viewport)) return 1;
  const visual = width * scalePercent / 100;
  return Math.max(0.2, Math.min(1, (viewport - 16) / visual));
}

/** 슬림 바: 작업 이름과 시간을 한 줄로 보여 준다. */
export function ClassicMiniBar({ designPreview = false, children }: { designPreview?: boolean; children?: ReactNode } = {}) {
  useLocale();
  const { state } = useStore();
  const now = useFastClock();
  const background = useBackgroundAppearance();
  const timer = state.timers.find(t => t.id === state.activeId) ?? state.timers[0];
  const project = state.projects.find(p => p.id === timer.projectId);
  const [split, toggleSplit] = useSplitClock();
  const clock = displayClock(timer, state.settings, now, state.projects, split);
  const meta = isProgramWaiting(timer) ? waitingText(timer) : !timer.track ? tr("기록 꺼짐") : null;
  const scale = normalizeMiniScale(state.settings.miniScale);
  const fit = useMiniPreviewFit(MINI_LAYOUTS.classic.width, scale, !designPreview && !isDesktopApp);
  // 독립 미니 창은 문서의 유일한 본문이므로 main 랜드마크와 숨은 제목을 둔다. 설정 미리보기에는 넣지 않는다.
  const Root = designPreview ? 'div' : 'main';
  return <Root className={'mini classic-mini' + (designPreview ? ' mini-embedded' : ' mini-proportional' + (isDesktopApp ? '' : ' preview'))} style={{ ...background.style, width: MINI_LAYOUTS.classic.width, height: MINI_LAYOUTS.classic.height, ...{ '--mini-scale': scale / 100, '--mini-fit': fit } }} data-background={background.enabled ? 'custom' : 'default'} data-artwork={background.artwork || undefined} data-tauri-drag-region={designPreview ? undefined : true}>
    {!designPreview && <h1 className="sr-only">{tr("미니 모드")}</h1>}
    {background.enabled && <WorkspaceBackground />}
    {children}
    <TimerCharacter timer={timer} size={46} className="mini-molly" />
    <div className="mini-text" data-tauri-drag-region>
      <MiniNotice preview={designPreview}><span className="mini-name" title={timer.name} data-tauri-drag-region><span className="dot mini-project-dot" style={{ background: project?.color }} title={project?.name} />{timer.name}</span></MiniNotice>
      <span className="mini-clock-row" data-tauri-drag-region><SplitClock timer={timer} clock={clock} sizeBasis={displayClock(timer, state.settings, now, state.projects)} split={split} onToggle={toggleSplit} /></span>
      {meta && <span className="mini-meta" title={meta} data-tauri-drag-region>{meta}</span>}
    </div>
    <MiniControls timer={timer} now={now} compact />
    <span className="mini-progress" style={{ width: `calc((100% - 24px) * ${progressOf(timer, state.settings, now, state.projects)})` }} aria-hidden="true" />
  </Root>;
}
