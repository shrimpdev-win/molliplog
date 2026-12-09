import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { focusDialogOpener } from '../lib/dialogFocus';
import { Icon } from './Icon';

interface DialogEntry {
  token: symbol;
  ensureHistory: () => void;
}

// 대화상자 위에 확인 창이 또 뜰 수 있다. 키보드 · 포커스는 맨 위 창만 다룬다
const openDialogs: DialogEntry[] = [];
// 뒤로 가기(popstate)로 모달을 닫기 위한 히스토리 스택
let nextDialogHistoryId = 1;
const pushedDialogIds: string[] = [];
const closingDialogIds = new Set<string>();
let historyFlushScheduled = false;
let pendingHistoryGo = 0;
let pendingGoTimer: number | null = null;
let globalPopListenerBound = false;

function currentDialogHistoryId(): string | undefined {
  const state = window.history.state;
  return state && typeof state === 'object' && typeof (state as { molliplogDialog?: unknown }).molliplogDialog === 'string'
    ? (state as { molliplogDialog: string }).molliplogDialog
    : undefined;
}

function scheduleHistoryFlush() {
  if (historyFlushScheduled) return;
  historyFlushScheduled = true;
  queueMicrotask(flushClosingHistory);
}

function restoreTopDialogHistoryIfIdle() {
  if (pendingHistoryGo > 0 || closingDialogIds.size > 0) return;
  openDialogs[openDialogs.length - 1]?.ensureHistory();
}

function onGlobalPopState() {
  if (pendingHistoryGo <= 0) return;
  pendingHistoryGo = 0;
  if (pendingGoTimer !== null) {
    window.clearTimeout(pendingGoTimer);
    pendingGoTimer = null;
  }
  if (closingDialogIds.size > 0) scheduleHistoryFlush();
  else queueMicrotask(restoreTopDialogHistoryIfIdle);
}

function ensureGlobalPopListener() {
  if (globalPopListenerBound || typeof window === 'undefined') return;
  globalPopListenerBound = true;
  window.addEventListener('popstate', onGlobalPopState, true);
}

function flushClosingHistory() {
  historyFlushScheduled = false;
  if (pendingHistoryGo > 0) return;
  let pops = 0;
  while (pushedDialogIds.length && closingDialogIds.has(pushedDialogIds[pushedDialogIds.length - 1])) {
    const id = pushedDialogIds[pushedDialogIds.length - 1];
    if (pops === 0 && currentDialogHistoryId() !== id) {
      // 외부 내비게이션이 이미 히스토리를 이동시킨 경우, 잘못된 history.go 없이 스테일 ID만 정리한다
      pushedDialogIds.pop();
      closingDialogIds.delete(id);
      continue;
    }
    pushedDialogIds.pop();
    closingDialogIds.delete(id);
    pops += 1;
  }
  if (pops > 0) {
    ensureGlobalPopListener();
    pendingHistoryGo = pops;
    if (pendingGoTimer !== null) window.clearTimeout(pendingGoTimer);
    pendingGoTimer = window.setTimeout(() => {
      pendingGoTimer = null;
      if (pendingHistoryGo > 0) {
        pendingHistoryGo = 0;
        if (closingDialogIds.size > 0) scheduleHistoryFlush();
        else restoreTopDialogHistoryIfIdle();
      }
    }, 500);
    window.history.go(-pops);
  } else {
    restoreTopDialogHistoryIfIdle();
  }
}
// 대화상자 안에서 연 목록 · 달력 같은 떠 있는 판(Popover)
const inLayer = (target: EventTarget | null) => target instanceof Element && target.closest('[data-layer]') !== null;
// 겹친 창이 닫히는 순서와 관계없이, 마지막 창이 닫힐 때만 배경을 원래대로 되돌린다
const inertHolds = new Map<HTMLElement, { count: number; original: boolean }>();
function holdInert(element: HTMLElement) {
  const hold = inertHolds.get(element);
  if (hold) { hold.count += 1; return; }
  inertHolds.set(element, { count: 1, original: element.inert });
  element.inert = true;
}
function releaseInert(element: HTMLElement) {
  const hold = inertHolds.get(element);
  if (!hold) return;
  hold.count -= 1;
  if (hold.count > 0) return;
  inertHolds.delete(element);
  element.inert = hold.original;
}

export function Dialog({
  title,
  onClose,
  children,
  role = 'dialog',
  className,
  describedBy,
  closeButton = true,
  returnFocus,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  role?: 'dialog' | 'alertdialog';
  className?: string;
  describedBy?: string;
  /** 확인 창처럼 아래에 취소 버튼이 있으면 모서리 X 를 뺀다(같은 이름 버튼이 둘 생기지 않게) */
  closeButton?: boolean;
  /** Explicit opener for asynchronous flows that temporarily disable it. */
  returnFocus?: HTMLElement | null;
}) {
  useLocale();
  const titleId = useId();
  const overlayRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const startedInsideRef = useRef(false);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    // StrictMode can replay setup after cleanup while focus is still inside the
    // dialog. Retain the first opener rather than replacing it with our own child.
    const previous = openerRef.current ??= returnFocus ?? document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    if (!panel) return;
    const token = Symbol('dialog');
    let mounted = true;
    const onTop = () => openDialogs[openDialogs.length - 1]?.token === token;
    ensureGlobalPopListener();
    let historyId = '';
    let pushedHistory = false;
    let poppedByBack = false;
    let restoreTimer: number | null = null;

    const pushOrClaimHistory = () => {
      const topId = pushedDialogIds[pushedDialogIds.length - 1];
      if (topId && closingDialogIds.has(topId) && currentDialogHistoryId() === topId) {
        // React StrictMode 이중 마운트: 직전 언마운트에서 대기 중인 히스토리 엔트리를 재사용한다
        closingDialogIds.delete(topId);
        historyId = topId;
        pushedHistory = true;
        poppedByBack = false;
        return;
      }
      const nextId = `molliplog-dialog-${nextDialogHistoryId++}`;
      try {
        const base = window.history.state && typeof window.history.state === 'object' ? window.history.state : {};
        window.history.pushState({ ...base, molliplogDialog: nextId }, '');
        pushedDialogIds.push(nextId);
        historyId = nextId;
        pushedHistory = true;
        poppedByBack = false;
      } catch { /* Restricted history environments */ }
    };

    const ensureHistory = () => {
      if (!mounted || !poppedByBack || !onTop() || pendingHistoryGo > 0) return;
      pushOrClaimHistory();
    };

    const entry: DialogEntry = { token, ensureHistory };
    openDialogs.push(entry);
    pushOrClaimHistory();

    const onPopState = () => {
      if (pendingHistoryGo > 0 || !pushedHistory || poppedByBack || !onTop()) return;
      if (currentDialogHistoryId() === historyId) return;
      poppedByBack = true;
      const idx = pushedDialogIds.lastIndexOf(historyId);
      if (idx >= 0) pushedDialogIds.splice(idx, 1);
      closeRef.current();
      // dirty 모달이 취소되거나 busy로 닫히지 않고 유지되면 다음 뒤로가기도 막도록 히스토리를 복원한다
      if (restoreTimer !== null) window.clearTimeout(restoreTimer);
      restoreTimer = window.setTimeout(() => {
        restoreTimer = null;
        ensureHistory();
      }, 0);
    };
    window.addEventListener('popstate', onPopState);
    const notices = document.querySelector<HTMLElement>('.toasts');
    const reserveNoticeSpace = () => {
      const overlay = overlayRef.current;
      if (!overlay) return;
      const bounds = notices?.getBoundingClientRect();
      const occupied = bounds && bounds.height > 0 ? Math.max(0, window.innerHeight - bounds.top + 12) : 0;
      overlay.classList.toggle('has-notices', occupied > 0);
      overlay.style.paddingBottom = occupied > 0 ? `${occupied}px` : '';
    };
    const noticeObserver = new ResizeObserver(reserveNoticeSpace);
    if (notices) noticeObserver.observe(notices);
    window.addEventListener('resize', reserveNoticeSpace);
    reserveNoticeSpace();
    const background = Array.from(document.body.children)
      .filter((element): element is HTMLElement => element instanceof HTMLElement && element !== overlayRef.current && !element.matches('.toasts'));
    background.forEach(holdInert);
    const focusable = () => [panel, ...Array.from(document.querySelectorAll<HTMLElement>('.toasts'))]
      .flatMap((root) => Array.from(root.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], summary, [tabindex]',
      )))
      .filter((element) => element.tabIndex >= 0 && element.getClientRects().length > 0);
    const initial = focusable().find((element) => !element.classList.contains('dialog-x'));
    // 진입 애니메이션 중 스크롤이 튀지 않게, 첫 칸에 포커스만 준다
    (initial ?? panel).focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (!onTop() || inLayer(e.target)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeRef.current();
      } else if (e.key === 'Tab') {
        const elements = focusable();
        e.preventDefault();
        const index = elements.indexOf(document.activeElement as HTMLElement);
        const next = e.shiftKey ? (index <= 0 ? elements.length - 1 : index - 1) : (index + 1) % elements.length;
        (elements[next] ?? panel).focus();
      }
    };
    const keepFocus = (e: FocusEvent) => {
      if (!onTop() || inLayer(e.target)) return;
      if (!panel.contains(e.target as Node) && !(e.target as Element).closest('.toasts')) (focusable()[0] ?? panel).focus();
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('focusin', keepFocus);
    return () => {
      mounted = false;
      if (restoreTimer !== null) {
        window.clearTimeout(restoreTimer);
        restoreTimer = null;
      }
      const entryIndex = openDialogs.findIndex((item) => item.token === token);
      if (entryIndex >= 0) openDialogs.splice(entryIndex, 1);
      window.removeEventListener('popstate', onPopState);
      if (pushedHistory && !poppedByBack && historyId) {
        closingDialogIds.add(historyId);
        scheduleHistoryFlush();
      } else {
        queueMicrotask(restoreTopDialogHistoryIfIdle);
      }
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('focusin', keepFocus);
      noticeObserver.disconnect();
      window.removeEventListener('resize', reserveNoticeSpace);
      background.forEach(releaseInert);
      // Nested dialogs can unmount in the same commit. Wait until every cleanup
      // releases its inert hold before restoring the surviving outer opener.
      queueMicrotask(() => {
        if (previous?.isConnected && !previous.closest('[inert]')) previous.focus({ preventScroll: true });
      });
    };
  }, []);

  return createPortal(
    <div
      className="overlay"
      ref={overlayRef}
      onPointerDown={(e) => {
        startedInsideRef.current = e.target !== e.currentTarget;
      }}
      onClick={(e) => {
        const inside = startedInsideRef.current;
        startedInsideRef.current = false;
        if (e.target === e.currentTarget && !inside) closeRef.current();
      }}
    >
      <div
        className={'dialog' + (className ? ` ${className}` : '')}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedBy}
        ref={panelRef}
        tabIndex={-1}
      >
        <div className="dialog-head">
          <h2 id={titleId}>{title}</h2>
          {closeButton && (
            <button className="icon-btn dialog-x" aria-label={tr("닫기")} onClickCapture={focusDialogOpener} onClick={() => closeRef.current()}>
              <Icon name="close" size={14} />
            </button>
          )}
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}
