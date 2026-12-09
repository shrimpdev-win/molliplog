import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { MINI_LAYOUTS, MINI_SCALE_MIN, miniScaleCap, normalizeMiniScale } from '../lib/miniLayout';
import { useStore } from '../state/store';
import type { MiniLayout } from '../state/types';
import { MiniBar } from './MiniBar';

export function MiniLayoutSettings() {
  useLocale();
  const { state, dispatch } = useStore();
  const selected = state.settings.miniLayout ?? 'companion';
  const percent = normalizeMiniScale(state.settings.miniScale);
  const max = Math.max(percent, miniScaleCap(selected, { width: window.screen.availWidth, height: window.screen.availHeight }));
  return <section className="panel" aria-labelledby="mini-layout-settings">
    <h2 id="mini-layout-settings">{tr("미니 모드 디자인")}</h2>
    <p className="muted">{tr("원하는 모양을 골라 보세요. 선택한 배경과 캐릭터가 미리보기에도 함께 나와요.")}</p>
    <label className="field range-field">
      <span className="range-head"><span>{tr("미니 창 크기")}</span><b>{percent}%</b></span>
      <input className="cute-range" type="range" aria-label={tr("미니 창 크기")} min={MINI_SCALE_MIN} max={max} step={5} value={percent}
        style={{ '--fill': `${(percent - MINI_SCALE_MIN) / (max - MINI_SCALE_MIN) * 100}%` } as CSSProperties}
        onChange={event => dispatch({ type: 'settings', patch: { miniScale: normalizeMiniScale(+event.target.value) } })} />
    </label>
    <div className="btn-row">
      {[{ label: tr("작게"), value: 70 }, { label: tr("보통"), value: 100 }, { label: tr("크게"), value: 140 }, { label: tr("아주 크게"), value: 180 }].filter(item => item.value <= max).map(item =>
        <button key={item.value} type="button" className="btn small" aria-pressed={percent === item.value} onClick={() => dispatch({ type: 'settings', patch: { miniScale: item.value } })}>{item.label}</button>)}
    </div>
    <p className="muted">{tr("미니 모드에서는 슬림 바·가로 카드의 오른쪽 손잡이를 좌우로, 캐릭터 카드의 오른쪽 아래 모서리를 드래그해도 조절돼요. 비율은 유지되고 화면보다 커지지는 않아요.")}</p>
    <div className="mini-layout-options" role="group" aria-label={tr("미니 모드 디자인")}>
      {(Object.entries(MINI_LAYOUTS) as [MiniLayout, typeof MINI_LAYOUTS[MiniLayout]][]).map(([value, option]) => <div key={value} className="mini-layout-card" data-selected={selected === value}>
        <LayoutPreview layout={value} />
        <button className="mini-layout-option" aria-pressed={selected === value} onClick={() => dispatch({ type: 'settings', patch: { miniLayout: value } })}>
          <span className="mini-layout-description"><strong>{option.label}</strong><small>{option.description}</small></span>
          <span className="mini-layout-selected" aria-hidden="true">{selected === value ? '✓' : ''}</span>
        </button>
      </div>)}
    </div>
  </section>;
}

/** Render the real UI at its native dimensions, then uniformly scale the whole frame. */
function LayoutPreview({ layout }: { layout: MiniLayout }) {
  useLocale();
  const { state } = useStore();
  const frame = useRef<HTMLDivElement>(null);
  const [fit, setScale] = useState(0.5);
  // 미리보기는 카드 칸 안에 들어가야 하므로 줄인 비율만 반영한다.
  const scale = fit * Math.min(100, normalizeMiniScale(state.settings.miniScale)) / 100;
  const { width, height } = MINI_LAYOUTS[layout];
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const measure = () => setScale(Math.min(1, element.clientWidth / MINI_LAYOUTS.balanced.width));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return <div ref={frame} className="mini-layout-preview" aria-hidden="true" inert>
    <div className="mini-layout-viewport" style={{ width: width * scale, height: height * scale }}>
      <div className="mini-layout-scaled" style={{ width, height, transform: `scale(${scale})` }}><MiniBar designPreview={layout} /></div>
    </div>
  </div>;
}
