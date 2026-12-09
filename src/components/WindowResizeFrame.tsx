import { getCurrentWindow } from '@tauri-apps/api/window';
import { isDesktopApp } from '../lib/platform';

const directions = ['North', 'South', 'East', 'West', 'NorthEast', 'NorthWest', 'SouthEast', 'SouthWest'] as const;

/** Explicit edge and corner targets for the transparent, undecorated window. */
export function WindowResizeFrame() {
  if (!isDesktopApp) return null;
  return <div className="window-resize-frame" aria-hidden="true">{directions.map(direction => <div
    key={direction} data-resize={direction} className={`resize-handle resize-${direction}`}
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.preventDefault(); event.stopPropagation();
      void getCurrentWindow().startResizeDragging(direction).catch(() => {});
    }}
  />)}</div>;
}
