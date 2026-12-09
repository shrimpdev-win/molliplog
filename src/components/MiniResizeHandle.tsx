import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useEffect, useRef, type PointerEvent } from 'react';
import { MINI_SCALE_MIN, MINI_SCALE_MAX, miniScaleAfterDrag, miniScaleCap, normalizeMiniScale } from '../lib/miniLayout';
import { useStore } from '../state/store';

/** Pointer capture keeps the resize active as the native window shrinks. */
export function MiniResizeHandle() {
  useLocale();
  const { state, dispatch } = useStore();
  const layout = state.settings.miniLayout ?? 'companion';
  const horizontal = layout === 'classic' || layout === 'balanced';
  const percent = normalizeMiniScale(state.settings.miniScale);
  // 화면보다 커지지 않게 현재 화면 크기로 상한을 둔다.
  const cap = () => Math.max(percent, miniScaleCap(layout, { width: window.screen.availWidth, height: window.screen.availHeight }));
  const limit = (value: number) => Math.min(cap(), normalizeMiniScale(value));
  const drag = useRef<{ pointer: number; x: number; y: number; percent: number } | null>(null);
  const pending = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastDispatched = useRef<number>(percent);
  lastDispatched.current = percent;
  const flush = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    if (pending.current !== null) {
      const value = pending.current;
      pending.current = null;
      if (value !== lastDispatched.current) {
        lastDispatched.current = value;
        dispatch({ type: 'settings', patch: { miniScale: value } });
      }
    }
  };
  useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current); }, []);
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start || start.pointer !== event.pointerId) return;
    pending.current = limit(miniScaleAfterDrag(layout, start.percent, event.screenX - start.x, event.screenY - start.y));
    if (timer.current === null) timer.current = setTimeout(flush, 60);
  };
  const finish = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer !== event.pointerId) return;
    if (event.type === 'pointerup') move(event);
    flush();
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  return <div className={'mini-resize-handle' + (horizontal ? ' horizontal' : '')} role="separator" tabIndex={0} aria-label={tr("미니 창 크기 조절")}
    aria-orientation={horizontal ? 'vertical' : undefined}
    aria-valuemin={MINI_SCALE_MIN} aria-valuemax={MINI_SCALE_MAX} aria-valuenow={percent} aria-valuetext={`${percent}%`}
    title={horizontal ? tr("좌우로 드래그해서 비율을 유지하며 크기 조절 (50~200%)") : tr("드래그해서 크기 조절 (50~200%)")} onPointerDown={event => {
      if (event.button !== 0) return;
      event.preventDefault(); event.stopPropagation();
      drag.current = { pointer: event.pointerId, x: event.screenX, y: event.screenY, percent };
      event.currentTarget.setPointerCapture(event.pointerId);
    }} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
    onKeyDown={event => {
      const next = event.key === 'Home' ? MINI_SCALE_MIN : event.key === 'End' ? cap()
        : (event.key === 'ArrowLeft' || (!horizontal && event.key === 'ArrowUp')) ? percent - 5
          : (event.key === 'ArrowRight' || (!horizontal && event.key === 'ArrowDown')) ? percent + 5 : null;
      if (next === null) return;
      event.preventDefault(); event.stopPropagation();
      dispatch({ type: 'settings', patch: { miniScale: limit(next) } });
    }}>
    <svg viewBox="0 0 18 18" aria-hidden="true"><path d={horizontal ? 'M7 4v10M11 4v10' : 'M5 12 12 5M9 13 13 9'} /></svg>
  </div>;
}
