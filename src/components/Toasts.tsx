import type { CSSProperties, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { isDesktopApp } from '../lib/platform';
import { useStore } from '../state/store';
import { Character } from './Character';
import { StorageNotice } from './StorageNotice';
import { Icon } from './Icon';

// 축하 토스트 둘레로 튀는 색종이. 위치와 색은 CSS 변수로 넘긴다
const CONFETTI = Array.from({ length: 12 }, (_, i) => {
  const angle = (i / 12) * Math.PI * 2;
  return {
    x: Math.round(Math.cos(angle) * (70 + (i % 3) * 18)),
    y: Math.round(Math.sin(angle) * (34 + (i % 2) * 14)) - 10,
    color: ['var(--accent)', '#F5B84B', '#5DB97A', '#5B9CF0', '#F07EA6'][i % 5],
    delay: (i % 4) * 40,
  };
});

export function Toasts() {
  const { toasts, dismissToast, mini } = useStore();
  return createPortal(
    <div className={'toasts' + (mini ? ' mini-storage-notices' + (isDesktopApp ? '' : ' mini-storage-preview') : '')} role="status" aria-live="polite">
      <StorageNotice />
      {!mini && toasts.map((t) => (
        <div key={t.id} className={'toast' + (t.mood ? ' cute' : '')}>
          {t.mood && <Character mood={t.mood} size={44} />}
          {t.mood === 'cheer' && (
            <span className="confetti" aria-hidden="true">
              {CONFETTI.map((c, i) => (
                <i
                  key={i}
                  style={{ '--x': `${c.x}px`, '--y': `${c.y}px`, '--c': c.color, animationDelay: `${c.delay}ms` } as CSSProperties}
                />
              ))}
            </span>
          )}
          <span>{t.text}</span>
          {t.action && (
            <button
              onClick={() => {
                t.action?.run();
                dismissToast(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>,
    document.body,
  );
}

/** Reuse the status/name row so notifications never cover the character or controls. */
export function MiniNotice({ children, preview = false }: { children: ReactNode; preview?: boolean }) {
  const { toasts, dismissToast } = useStore();
  const latestAction = [...toasts].reverse().find((t) => t.action);
  const notice = preview ? undefined : (latestAction ?? toasts.at(-1));
  return <div className="mini-notice-slot" role={preview ? undefined : 'status'} aria-live={preview ? undefined : 'polite'} aria-atomic="true">
    {notice ? <div className="mini-toasts mini-inline-notice" title={notice.text}>
      {notice.mood && <Icon name="check" size={12} />}
      <span className="mini-notice-text" aria-hidden="true">{notice.compactText ?? notice.text}</span>
      <span className="sr-only">{notice.text}</span>
      {notice.action && <button type="button" onClick={() => { notice.action?.run(); dismissToast(notice.id); }}>{notice.action.label}</button>}
    </div> : children}
  </div>;
}
