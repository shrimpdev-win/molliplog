import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { isTouchUi } from './Popover';

const MARGIN = 6;
const GAP = 8;

interface Tip {
  text: string;
  box: DOMRect;
}

/**
 * 브라우저 기본 풍선 도움말(title) 대신 쓰는 말풍선. data-tip 이 있는 요소에 마우스를 올리거나
 * 키보드로 옮겨 가면 뜬다. 화면 읽기 프로그램은 버튼 이름(aria-label)을 읽으므로 말풍선은 숨긴다.
 */
export function TooltipLayer() {
  const [tip, setTip] = useState<Tip | null>(null);

  useEffect(() => {
    let timer = 0;
    let current: Element | null = null;
    const hide = () => {
      window.clearTimeout(timer);
      current = null;
      setTip(null);
    };
    const show = (el: Element, delay: number) => {
      window.clearTimeout(timer);
      current = el;
      timer = window.setTimeout(() => {
        const text = el.getAttribute('data-tip');
        if (current === el && text && el.isConnected) setTip({ text, box: el.getBoundingClientRect() });
      }, delay);
    };
    const over = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || isTouchUi()) return;
      const el = (e.target as Element | null)?.closest?.('[data-tip]') ?? null;
      if (el === current) return;
      if (el) show(el, current ? 120 : 480);
      else hide();
    };
    const focus = (e: FocusEvent) => {
      const el = (e.target as Element | null)?.closest?.('[data-tip]');
      if (el && el.matches(':focus-visible')) show(el, 300);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    };
    document.addEventListener('pointerover', over);
    document.documentElement.addEventListener('pointerleave', hide);
    document.addEventListener('pointerdown', hide, true);
    document.addEventListener('focusin', focus);
    document.addEventListener('focusout', hide);
    document.addEventListener('keydown', key, true);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('blur', hide);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('pointerover', over);
      document.documentElement.removeEventListener('pointerleave', hide);
      document.removeEventListener('pointerdown', hide, true);
      document.removeEventListener('focusin', focus);
      document.removeEventListener('focusout', hide);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('blur', hide);
    };
  }, []);

  return tip ? <Bubble tip={tip} /> : null;
}

function Bubble({ tip }: { tip: Tip }) {
  const ref = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<{ left: number; top: number; side: 'top' | 'bottom' | 'left' | 'right'; arrow: number } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { box } = tip;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const cx = box.left + box.width / 2;
    const cy = box.top + box.height / 2;
    const clampX = (x: number) => Math.max(MARGIN, Math.min(x, vw - MARGIN - w));
    const clampY = (y: number) => Math.max(MARGIN, Math.min(y, vh - MARGIN - h));
    // 위 → 아래 → 왼쪽 → 오른쪽 순서로 들어가는 자리를 찾는다 (72px 미니 창은 옆으로)
    if (box.top - GAP - h >= MARGIN) {
      const left = clampX(cx - w / 2);
      setStyle({ left, top: box.top - GAP - h, side: 'top', arrow: cx - left });
    } else if (box.bottom + GAP + h <= vh - MARGIN) {
      const left = clampX(cx - w / 2);
      setStyle({ left, top: box.bottom + GAP, side: 'bottom', arrow: cx - left });
    } else if (box.left - GAP - w >= MARGIN) {
      const top = clampY(cy - h / 2);
      setStyle({ left: box.left - GAP - w, top, side: 'left', arrow: cy - top });
    } else {
      const top = clampY(cy - h / 2);
      setStyle({ left: Math.min(box.right + GAP, vw - MARGIN - w), top, side: 'right', arrow: cy - top });
    }
  }, [tip]);

  return createPortal(
    <div
      ref={ref}
      className={'tip' + (style ? ` ${style.side}` : '')}
      aria-hidden="true"
      style={
        style
          ? ({ left: style.left, top: style.top, '--arrow': `${style.arrow}px` } as CSSProperties)
          : { left: 0, top: 0, visibility: 'hidden' }
      }
    >
      {tip.text}
    </div>,
    document.body,
  );
}
