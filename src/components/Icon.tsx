import type { ReactNode } from 'react';

export type IconName =
  | 'pomodoro'
  | 'stopwatch'
  | 'countdown'
  | 'clock'
  | 'log'
  | 'settings'
  | 'plus'
  | 'play'
  | 'pause'
  | 'reset'
  | 'skip'
  | 'lap'
  | 'stop'
  | 'pin'
  | 'mini'
  | 'expand'
  | 'next'
  | 'chevronLeft'
  | 'chevronRight'
  | 'chevronDown'
  | 'trash'
  | 'close'
  | 'download'
  | 'camera'
  | 'upload'
  | 'check'
  | 'minus'
  | 'calendar';

const PATHS: Record<Exclude<IconName, 'play'>, ReactNode> = {
  camera: <><path d="M4 7h3l2-3h6l2 3h3v13H4z" /><circle cx="12" cy="13" r="3.5" /></>,
  pomodoro: (
    <>
      <circle cx="12" cy="13.5" r="7.5" />
      <path d="M12 6V3.5" />
      <path d="M12 6c1.5-1.8 3.5-2.2 5-1.6" />
    </>
  ),
  stopwatch: (
    <>
      <circle cx="12" cy="14" r="7.5" />
      <path d="M12 14v-3.5" />
      <path d="M10 2.5h4" />
      <path d="M12 2.5v4" />
    </>
  ),
  countdown: (
    <>
      <path d="M6.5 3h11" />
      <path d="M6.5 21h11" />
      <path d="M7.5 3v2.5c0 2.2 4.5 4.2 4.5 6.5s-4.5 4.3-4.5 6.5V21" />
      <path d="M16.5 3v2.5c0 2.2-4.5 4.2-4.5 6.5s4.5 4.3 4.5 6.5V21" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="13" r="8" />
      <path d="M12 9v4l2.5 2" />
      <path d="M9.5 2.5h5" />
    </>
  ),
  log: (
    <>
      <path d="M9 6h11" />
      <path d="M9 12h11" />
      <path d="M9 18h11" />
      <path d="M4.5 6h.01" />
      <path d="M4.5 12h.01" />
      <path d="M4.5 18h.01" />
    </>
  ),
  settings: (
    <>
      <path d="M4 7h9" />
      <path d="M17 7h3" />
      <circle cx="15" cy="7" r="2" />
      <path d="M4 17h3" />
      <path d="M11 17h9" />
      <circle cx="9" cy="17" r="2" />
    </>
  ),
  plus: (
    <>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </>
  ),
  pause: (
    <>
      <path d="M8 5v14" />
      <path d="M16 5v14" />
    </>
  ),
  reset: (
    <>
      <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1" />
      <path d="M3.5 3.5v5h5" />
    </>
  ),
  skip: (
    <>
      <path d="M5 5l10 7-10 7z" />
      <path d="M19 5v14" />
    </>
  ),
  lap: (
    <>
      <path d="M5 21V4" />
      <path d="M5 4h11l-2 4 2 4H5" />
    </>
  ),
  stop: <rect x="6" y="6" width="12" height="12" rx="1.5" />,
  pin: (
    <>
      <path d="M9 3.5h6l-1 5.5 3.5 3V14h-11v-2L10 9z" />
      <path d="M12 14v6.5" />
    </>
  ),
  mini: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <rect x="12" y="11.5" width="6.5" height="5" rx="1" fill="currentColor" stroke="none" />
    </>
  ),
  expand: (
    <>
      <path d="M15 3h6v6" />
      <path d="M9 21H3v-6" />
      <path d="M21 3l-7 7" />
      <path d="M3 21l7-7" />
    </>
  ),
  next: (
    <>
      <path d="M4 12h14" />
      <path d="M13 6l6 6-6 6" />
    </>
  ),
  chevronLeft: <path d="M15 6l-6 6 6 6" />,
  chevronRight: <path d="M9 6l6 6-6 6" />,
  chevronDown: <path d="M6 9l6 6 6-6" />,
  trash: (
    <>
      <path d="M4 7h16" />
      <path d="M9 7V4h6v3" />
      <path d="M6 7l1 13h10l1-13" />
    </>
  ),
  close: (
    <>
      <path d="M6 6l12 12" />
      <path d="M18 6L6 18" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v11" />
      <path d="M7 10l5 5 5-5" />
      <path d="M5 20h14" />
    </>
  ),
  upload: (
    <>
      <path d="M12 20V9" />
      <path d="M7 14l5-5 5 5" />
      <path d="M5 4h14" />
    </>
  ),
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  minus: <path d="M6 12h12" />,
  calendar: (
    <>
      <rect x="4" y="5.5" width="16" height="14.5" rx="4" />
      <path d="M4 10.5h16" />
      <path d="M8.5 3.5v4" />
      <path d="M15.5 3.5v4" />
    </>
  ),
};

export function Icon({ name, size = 18, strokeWidth = 2 }: { name: IconName; size?: number; strokeWidth?: number }) {
  if (name === 'play') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5z" />
      </svg>
    );
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  );
}
