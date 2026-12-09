import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { setConfirmHandler, type ConfirmOptions } from '../lib/confirm';
import { MINI_LAYOUTS, normalizeMiniScale } from '../lib/miniLayout';
import { isDesktopApp } from '../lib/platform';
import { useStore } from '../state/store';
import { Dialog } from './DialogFrame';
import { Character } from './Character';

interface Pending {
  id: number;
  key: string;
  options: ConfirmOptions;
  promise: Promise<boolean>;
  resolve: (ok: boolean) => void;
}

let nextId = 1;

/** confirmDialog() 로 부른 확인 창을 그린다. 미니 창(72px)에서는 한 줄짜리로 그린다 */
export function ConfirmHost() {
  useLocale();
  const { mini } = useStore();
  const [queue, setQueue] = useState<Pending[]>([]);
  const queueRef = useRef(queue);
  queueRef.current = queue;

  useEffect(() => {
    setConfirmHandler((options) => {
      const key = `${options.title}\0${options.message ?? ''}`;
      const existing = queueRef.current.find((item) => item.key === key);
      if (existing) return existing.promise;
      let resolve!: (ok: boolean) => void;
      const promise = new Promise<boolean>((res) => { resolve = res; });
      const entry: Pending = { id: nextId++, key, options, promise, resolve };
      queueRef.current = [...queueRef.current, entry];
      setQueue(queueRef.current);
      return promise;
    });
    return () => {
      setConfirmHandler(null);
      // 화면이 사라지면 기다리던 질문은 '취소'로 끝낸다
      queueRef.current.forEach((item) => item.resolve(false));
      queueRef.current = [];
    };
  }, []);

  const current = queue[0];
  if (!current) return null;
  const answer = (ok: boolean) => {
    queueRef.current = queueRef.current.filter((item) => item.id !== current.id);
    setQueue(queueRef.current);
    current.resolve(ok);
  };
  return mini ? (
    <MiniConfirm key={current.id} options={current.options} onAnswer={answer} />
  ) : (
    <ConfirmDialog key={current.id} options={current.options} onAnswer={answer} />
  );
}

function ConfirmDialog({ options, onAnswer }: { options: ConfirmOptions; onAnswer: (ok: boolean) => void }) {
  useLocale();
  const messageId = useId();
  return (
    <Dialog
      title={options.title}
      role="alertdialog"
      className="confirm"
      describedBy={options.message ? messageId : undefined}
      closeButton={false}
      returnFocus={options.returnFocus}
      onClose={() => onAnswer(false)}
    >
      <div className="confirm-body">
        <Character mood="paused" size={68} className="confirm-molly" />
        {options.message && <p id={messageId}>{options.message}</p>}
      </div>
      <div className="dialog-foot confirm-foot">
        <span className="spacer" />
        <button type="button" className="btn" onClick={() => onAnswer(false)}>
          {options.cancelLabel ?? tr("취소")}
        </button>
        <button type="button" className={'btn ' + (options.tone === 'danger' ? 'danger-fill' : 'accent')} onClick={() => onAnswer(true)}>
          {options.confirmLabel ?? tr("확인")}
        </button>
      </div>
    </Dialog>
  );
}

/** 미니 창 안에 들어가는 확인 대화상자. 뒤의 미니 막대는 잠깐 누를 수 없게 한다 */
function MiniConfirm({ options, onAnswer }: { options: ConfirmOptions; onAnswer: (ok: boolean) => void }) {
  useLocale();
  const { state } = useStore();
  const titleId = useId();
  const messageId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const answerRef = useRef(onAnswer);
  useEffect(() => {
    answerRef.current = onAnswer;
  });
  useEffect(() => {
    const previous = options.returnFocus ?? document.activeElement as HTMLElement | null;
    const root = document.getElementById('root');
    const wasInert = root?.inert ?? false;
    if (root) root.inert = true;
    const focusable = () => Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], summary, [tabindex]',
    ) ?? []).filter((element) => element.tabIndex >= 0 && element.getClientRects().length > 0);
    (cancelRef.current ?? dialogRef.current)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        answerRef.current(false);
      } else if (e.key === 'Tab') {
        const elements = focusable();
        e.preventDefault();
        const index = elements.indexOf(document.activeElement as HTMLElement);
        const next = e.shiftKey ? (index <= 0 ? elements.length - 1 : index - 1) : (index + 1) % elements.length;
        (elements[next] ?? dialogRef.current)?.focus();
      }
    };
    const keepFocus = (e: FocusEvent) => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      if (!dialog.contains(e.target as Node)) (focusable()[0] ?? dialog).focus();
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('focusin', keepFocus);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('focusin', keepFocus);
      if (root) root.inert = wasInert;
      if (previous?.isConnected && !previous.closest('[inert]')) previous.focus();
    };
  }, []);
  const layout = state.settings.miniLayout ?? 'companion';
  const spec = MINI_LAYOUTS[layout];
  const scale = normalizeMiniScale(state.settings.miniScale) / 100;
  return createPortal(
    <div
      ref={dialogRef}
      className={`mini-confirm mini-confirm-${layout}${isDesktopApp ? '' : ' preview'}${options.message ? ' has-message' : ''}`}
      style={{ width: spec.width, height: spec.height, '--mini-scale': scale } as CSSProperties}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={options.message ? messageId : undefined}
      tabIndex={-1}
      data-tauri-drag-region
    >
      <Character mood="paused" size={layout === 'classic' ? 32 : layout === 'balanced' ? 40 : 48} className="mini-confirm-molly" />
      <div className="mini-confirm-main" data-tauri-drag-region>
        <div className="mini-confirm-copy" data-tauri-drag-region>
          <span id={titleId} className="mini-confirm-text" title={options.title} data-tauri-drag-region>
            {options.title}
          </span>
          {options.message && (
            <span id={messageId} className="mini-confirm-message" title={options.message} data-tauri-drag-region>
              {options.message}
            </span>
          )}
        </div>
        <div className="mini-confirm-actions">
          <button ref={cancelRef} type="button" className="mini-confirm-btn" onClick={() => onAnswer(false)}>
            {options.cancelLabel ?? tr("취소")}
          </button>
          <button
            type="button"
            className={'mini-confirm-btn ok' + (options.tone === 'danger' ? ' danger' : '')}
            onClick={() => onAnswer(true)}
          >
            {options.confirmLabel ?? tr("확인")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
