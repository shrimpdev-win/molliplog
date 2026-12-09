import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';

export type CloseReason = 'outside' | 'escape' | 'blur' | 'scroll';

interface Place {
  left: number;
  top: number;
  maxHeight: number;
  minWidth: number;
  above: boolean;
}

const MARGIN = 8;
const GAP = 6;

/** 누른 칸이 화면이나 스크롤 상자 밖으로 완전히 밀려났는가 */
function anchorHidden(anchor: HTMLElement): boolean {
  const box = anchor.getBoundingClientRect();
  if (box.width === 0 && box.height === 0) return !anchor.isConnected || anchor.getClientRects().length === 0;
  let top = Math.max(box.top, 0);
  let bottom = Math.min(box.bottom, window.innerHeight);
  let left = Math.max(box.left, 0);
  let right = Math.min(box.right, document.documentElement.clientWidth);
  for (let node = anchor.parentElement; node && node !== document.body; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
    const clip = node.getBoundingClientRect();
    top = Math.max(top, clip.top);
    bottom = Math.min(bottom, clip.bottom);
    left = Math.max(left, clip.left);
    right = Math.min(right, clip.right);
  }
  return bottom - top < 1 || right - left < 1;
}

/** 손가락으로 누르는 기기에서는 기본 입력 칸에 포커스를 주지 않는다(기본 선택 창이 뜨지 않게) */
export const isTouchUi = () => document.documentElement.classList.contains('touch');

/**
 * 판을 여닫는 칸에 붙이는 손잡이. 마우스는 누르는 순간 열고(포커스를 빼앗지 않게),
 * 손가락은 뗄 때 연다(화면을 밀다가 열리지 않게). 칸을 감싼 <label> 이 한 번 더 누르지 않게 막는다.
 */
export function useToggleTrigger(toggle: () => void, disabled = false) {
  const pointer = useRef('');
  return {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      pointer.current = '';
      // 판(포털)에서 올라온 이벤트는 무시한다
      if (disabled || e.button !== 0 || !e.currentTarget.contains(e.target as Node)) return;
      pointer.current = e.pointerType;
      if (e.pointerType !== 'mouse') return;
      e.preventDefault();
      toggle();
    },
    onClick: (e: ReactMouseEvent<HTMLElement>) => {
      if (disabled || !e.currentTarget.contains(e.target as Node)) return;
      const by = pointer.current;
      pointer.current = '';
      e.preventDefault();
      // 마우스는 이미 열었다. 손가락이거나 이름표를 눌러 넘어온 클릭이면 지금 연다
      if (by !== 'mouse') toggle();
    },
  };
}

/** 바깥을 눌러 판을 닫을 때, 그 클릭이 아래 버튼까지 누르지 않게 한 번 삼킨다 */
function swallowNextClick() {
  const controller = new AbortController();
  const options = { capture: true, once: true, signal: controller.signal };
  const stop = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    controller.abort();
  };
  const release = () => window.setTimeout(() => controller.abort());
  document.addEventListener('click', stop, options);
  document.addEventListener('pointerup', release, options);
  document.addEventListener('pointercancel', release, options);
  window.addEventListener('blur', release, { once: true, signal: controller.signal });
}

/**
 * 브라우저 기본 팝업(선택 목록 · 달력 · 시계 · 색 고르기) 대신 쓰는 떠 있는 판.
 * 누른 칸 바로 아래에 붙고, 아래 자리가 모자라면 위로 올라간다.
 * 바깥을 누르거나 Esc를 누르거나 창이 포커스를 잃으면 닫힌다.
 * 대화상자 안에서도 쓸 수 있게 data-layer 로 표시한다(Dialog 가 포커스를 빼앗지 않는다).
 */
export function Popover({
  anchor,
  onClose,
  children,
  className,
  matchWidth = false,
  role,
  label,
  consumeOutsideClick = true,
}: {
  anchor: RefObject<HTMLElement | null>;
  onClose: (reason: CloseReason) => void;
  children: ReactNode;
  className?: string;
  /** 누른 칸보다 좁아지지 않게 */
  matchWidth?: boolean;
  role?: string;
  label?: string;
  /** 모달 위의 도구는 바깥 클릭을 소비하고, 독립 필터는 다음 조작을 허용한다. */
  consumeOutsideClick?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });
  const [place, setPlace] = useState<Place | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let frame = 0;
    const measure = () => {
      const target = anchor.current;
      if (!target) return;
      // 누른 칸이 스크롤로 사라지면 판만 허공에 남기지 않고 닫는다
      if (anchorHidden(target)) {
        closeRef.current('scroll');
        return;
      }
      const box = target.getBoundingClientRect();
      const vw = document.documentElement.clientWidth;
      const vh = window.innerHeight;
      const natural = el.scrollHeight + (el.offsetHeight - el.clientHeight);
      const below = vh - box.bottom - GAP - MARGIN;
      const above = box.top - GAP - MARGIN;
      const centered = vh <= 600 && natural > Math.max(below, above);
      const up = !centered && natural > below && above > below;
      const maxHeight = Math.max(0, Math.floor(centered ? vh - MARGIN * 2 : up ? above : below));
      const height = Math.min(natural, maxHeight);
      const minWidth = matchWidth ? Math.min(Math.round(box.width), vw - MARGIN * 2) : 0;
      const width = Math.max(el.offsetWidth, minWidth);
      const left = Math.round(Math.max(MARGIN, Math.min(box.left, vw - MARGIN - width)));
      const top = Math.round(centered ? Math.max(MARGIN, (vh - height) / 2) : up ? box.top - GAP - height : box.bottom + GAP);
      setPlace((p) =>
        p && p.left === left && p.top === top && p.maxHeight === maxHeight && p.minWidth === minWidth && p.above === up
          ? p
          : { left, top, maxHeight, minWidth, above: up },
      );
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    measure();
    const observer = new ResizeObserver(schedule);
    observer.observe(el);
    if (anchor.current) observer.observe(anchor.current);
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
    };
  }, [anchor, matchWidth]);

  useEffect(() => {
    const inside = (node: EventTarget | null) =>
      node instanceof Node && Boolean(ref.current?.contains(node) || anchor.current?.contains(node));
    const down = (e: PointerEvent) => {
      if (inside(e.target)) return;
      // 바깥을 눌러 닫을 때 그 아래(대화상자 배경 · 버튼 등)까지 같이 눌리지 않게 한다
      if (consumeOutsideClick) {
        e.preventDefault();
        swallowNextClick();
      }
      closeRef.current('outside');
    };
    const focus = (e: FocusEvent) => {
      if (!inside(e.target)) closeRef.current('blur');
    };
    const blur = () => closeRef.current('blur');
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('focusin', focus);
    window.addEventListener('blur', blur);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('focusin', focus);
      window.removeEventListener('blur', blur);
    };
  }, [anchor, consumeOutsideClick]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeRef.current('escape');
    } else if (e.key === 'Tab') {
      // 판 안에서만 돈다. 닫을 때는 Esc 나 고르기로
      const items = Array.from(ref.current?.querySelectorAll<HTMLElement>('button, input, select, [tabindex]') ?? []).filter(
        (item) => item.tabIndex >= 0 && !(item as HTMLButtonElement).disabled && item.getClientRects().length > 0,
      );
      if (items.length === 0) return;
      e.preventDefault();
      const index = items.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (index <= 0 ? items.length - 1 : index - 1) : index === items.length - 1 ? 0 : index + 1;
      items[next].focus();
    }
  };

  return createPortal(
    <div
      ref={ref}
      data-layer=""
      role={role}
      aria-label={label}
      className={'pop' + (place?.above ? ' above' : '') + (className ? ` ${className}` : '')}
      style={
        place
          ? { left: place.left, top: place.top, maxHeight: place.maxHeight, minWidth: place.minWidth || undefined }
          : // 자리를 재는 첫 순간. 안 보이게 하되 포커스는 받을 수 있게(visibility 는 포커스를 막는다)
            { left: 0, top: 0, opacity: 0 }
      }
      onKeyDown={onKeyDown}
    >
      {children}
    </div>,
    document.body,
  );
}
