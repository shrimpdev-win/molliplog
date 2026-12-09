import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useEffect, useId, useRef, useState } from 'react';
import { confirmDialog } from '../lib/confirm';
import { isDesktopApp } from '../lib/platform';
import { durationKo } from '../lib/time';
import { KIND_LABEL } from '../state/defaults';
import { PHASE_LABEL, displayClock, isProgramWaiting, progressOf, statusText, workElapsed } from '../state/selectors';
import { useFastClock, useStore } from '../state/store';
import { SplitClock, useSplitClock } from './SplitClock';
import { Icon } from './Icon';
import { TimerCharacter } from './Character';
import { ClassicMiniBar, useMiniPreviewFit } from './ClassicMiniBar';
import { MiniControls } from './MiniControls';
import { MiniNotice } from './Toasts';
import { MINI_LAYOUTS, normalizeMiniScale } from '../lib/miniLayout';
import { MiniResizeHandle } from './MiniResizeHandle';
import type { MiniLayout } from '../state/types';
import { useBackgroundAppearance, WorkspaceBackground } from './WorkspaceBackground';
import { MiniUpdateButton } from './UpdateNotice';
import { useUpdate } from '../state/update';

/** 타이머 조작은 본문에, 설정과 펼치기는 창 모서리에 둔다. */
export function MiniBar({ designPreview }: { designPreview?: MiniLayout } = {}) {
  useLocale();
  const { state, dispatch, setMini, saveStatus } = useStore();
  const { hasVisibleUpdate, release } = useUpdate();
  const showingUpdate = !designPreview && hasVisibleUpdate && Boolean(release);
  const now = useFastClock();
  const background = useBackgroundAppearance();
  const layout = designPreview ?? state.settings.miniLayout ?? 'companion';
  const [more, setMore] = useState(false);
  const moreButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const timer = state.timers.find((t) => t.id === state.activeId) ?? state.timers[0];
  const index = state.timers.findIndex((t) => t.id === timer.id);
  const project = state.projects.find((p) => p.id === timer.projectId);
  const rest = timer.kind === 'pomodoro' && timer.phase !== 'focus';
  const phase = timer.kind === 'pomodoro' ? PHASE_LABEL[timer.phase] : KIND_LABEL[timer.kind];
  const status = timer.running && !isProgramWaiting(timer) ? phase : statusText(timer, now);
  const [split, toggleSplit] = useSplitClock();
  const clock = displayClock(timer, state.settings, now, state.projects, split);
  const close = () => { setMore(false); moreButton.current?.focus({ preventScroll: true }); };
  const scale = normalizeMiniScale(state.settings.miniScale);
  const fit = useMiniPreviewFit(MINI_LAYOUTS[layout].width, scale, layout !== 'classic' && !designPreview && !isDesktopApp);

  useEffect(() => {
    if (!more) return;
    panel.current?.focus({ preventScroll: true });
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !panel.current?.contains(e.target) && !moreButton.current?.contains(e.target)) setMore(false);
    };
    const blur = () => setMore(false);
    document.addEventListener('pointerdown', outside);
    window.addEventListener('blur', blur);
    return () => { document.removeEventListener('pointerdown', outside); window.removeEventListener('blur', blur); };
  }, [more]);

  useEffect(() => {
    if (designPreview) return;
    const onDblClick = (e: MouseEvent) => {
      if (more) return;
      const target = e.target instanceof Element ? e.target : null;
      if (!target?.closest('.mini') || target.closest('button, a, input, select, textarea, [role="separator"], [role="dialog"], .mini-resize-handle')) return;
      setMini(false);
    };
    document.addEventListener('dblclick', onDblClick);
    return () => document.removeEventListener('dblclick', onDblClick);
  }, [designPreview, more, setMini]);

  const saveNotice = !designPreview && (saveStatus === 'failed' || saveStatus === 'conflict')
    ? tr("저장 실패")
    : null;
  const showUntracked = !timer.track && !rest && !saveNotice;
  const showProjectName = !showUntracked && !saveNotice;

  const settings = <>
    {layout === 'classic' && saveNotice && (
      <span
        className={'mini-save-status is-classic' + (showingUpdate ? ' has-update' : '')}
        role="status"
      >
        {saveNotice}
      </span>
    )}
    {!designPreview && <MiniUpdateButton />}
    <button ref={moreButton} className="mini-expand mini-settings" aria-label={tr("미니 모드 설정")} title={tr("미니 모드 설정")} aria-expanded={more} aria-controls={more ? panelId : undefined} aria-haspopup="dialog" onClick={() => setMore(!more)}><Icon name="settings" size={13} /></button>
    <button className="mini-expand" aria-label={tr("큰 창으로")} title={tr("큰 창으로 (M)")} onClick={() => setMini(false)}><Icon name="expand" size={13} /></button>
    {more && <div ref={panel} id={panelId} className="mini-more" role="dialog" aria-label={tr("미니 모드 설정")} tabIndex={-1} data-layer="" onKeyDown={(e) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      if (e.key === 'Tab') {
        const buttons = Array.from(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)') ?? []);
        if (!buttons.length) return;
        e.preventDefault();
        const current = buttons.indexOf(document.activeElement as HTMLElement);
        const next = current < 0 ? (e.shiftKey ? buttons.length - 1 : 0) : (current + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
        buttons[next].focus();
      }
    }}>
      <div className="mini-more-head"><div><strong title={timer.name}>{timer.name}</strong><small>{project?.name} · {phase}</small></div><button className="mini-btn" aria-label={tr("설정 닫기")} onClick={close}><Icon name="close" size={18} /></button></div>
      <div className="mini-more-body">
        <div className="mini-layout-picker" role="group" aria-label={tr("미니 모드 디자인")}>
          {(Object.entries(MINI_LAYOUTS) as [MiniLayout, typeof MINI_LAYOUTS[MiniLayout]][]).map(([value, option]) => <button type="button" key={value} aria-pressed={layout === value} onClick={() => {
            close(); dispatch({ type: 'settings', patch: { miniLayout: value } });
          }}>{option.label}</button>)}
        </div>
        <p>{rest ? tr("휴식 · 기록 제외") : timer.track ? tr("기록 켜짐 · 아직 저장 전 ") + durationKo(Math.max(0, workElapsed(timer, now) - (timer.recordedMs ?? 0))) : tr("기록 꺼짐 · 작업 통계에서 제외")}</p>
        <div className="mini-more-actions">
          {timer.kind === 'pomodoro' && <button aria-label={tr("현재 단계 건너뛰기")} onClick={async () => {
            close();
            if (timer.phase === 'focus' && !timer.track && workElapsed(timer, now) >= 60_000 && !(await confirmDialog({ title: tr("기록하지 않고 건너뛸까요?"), confirmLabel: tr("건너뛰기"), tone: 'danger', returnFocus: moreButton.current }))) return;
            dispatch({ type: 'skip', id: timer.id, now: Date.now() });
          }} title={tr("다음 단계")}><Icon name="skip" size={16} /><span>{tr("다음 단계")}</span></button>}
          {state.timers.length > 1 && <button aria-label={tr("다음 타이머")} onClick={() => { dispatch({ type: 'select', id: state.timers[(index + 1) % state.timers.length].id }); }} title={tr("다음 타이머")}><Icon name="next" size={16} /><span>{tr("다음 타이머")}</span></button>}
        </div>
      </div>
    </div>}
    {!designPreview && !more && <MiniResizeHandle />}
  </>;

  if (layout === 'classic') return <ClassicMiniBar designPreview={Boolean(designPreview)}>{settings}</ClassicMiniBar>;
  // 독립 미니 창은 문서의 유일한 본문이므로 main 랜드마크와 숨은 제목을 둔다. 설정 미리보기에는 넣지 않는다.
  const Root = designPreview ? 'div' : 'main';
  return (
    <Root className={'mini companion-mini' + (layout === 'balanced' ? ' balanced-mini' : '') + (designPreview ? ' mini-embedded' : ' mini-proportional' + (isDesktopApp ? '' : ' preview'))} style={{ ...background.style, width: MINI_LAYOUTS[layout].width, height: MINI_LAYOUTS[layout].height, ...{ '--mini-scale': scale / 100, '--mini-fit': fit } }} data-background={background.enabled ? 'custom' : 'default'} data-artwork={background.artwork || undefined} data-tauri-drag-region={designPreview ? undefined : true}>
      {!designPreview && <h1 className="sr-only">{tr("미니 모드")}</h1>}
      {background.enabled && <WorkspaceBackground />}
      {settings}
      <div className="mini-character-stage" data-tauri-drag-region>
        <TimerCharacter timer={timer} size={layout === 'balanced' ? 80 : 128} className="mini-molly" />
      </div>
      <div className="mini-main" data-tauri-drag-region>
        <div className="mini-status-row" data-tauri-drag-region>
          <MiniNotice preview={Boolean(designPreview)}>
          <span className="mini-status" title={timer.name + ' · ' + phase} data-tauri-drag-region>{status}</span>
          {showProjectName && (
            <span
              className="mini-project-name"
              title={project?.name ?? timer.name}
              data-tauri-drag-region
            >
              {timer.name}
            </span>
          )}
          {showUntracked && <span className="mini-untracked" title={tr("작업 통계에 포함되지 않아요")} data-tauri-drag-region>{tr("기록 꺼짐")}</span>}
          {saveNotice && (
            <span
              className="mini-save-status"
              role="status"
              data-tauri-drag-region
            >
              {saveNotice}
            </span>
          )}
          </MiniNotice>
        </div>
        <SplitClock timer={timer} clock={clock} sizeBasis={displayClock(timer, state.settings, now, state.projects)} split={split} onToggle={toggleSplit} />
        <div className="mini-progress-track" aria-hidden="true" data-tauri-drag-region>
          <span style={{ width: progressOf(timer, state.settings, now, state.projects) * 100 + '%' }} />
        </div>
        <MiniControls timer={timer} now={now} />
      </div>
    </Root>
  );
}
