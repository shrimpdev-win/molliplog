import { tr } from '../i18n';
import { availableMonitors, getCurrentWindow, LogicalSize, PhysicalPosition, PhysicalSize, ProgressBarStatus, type Monitor } from '@tauri-apps/api/window';
import { invoke } from './native';
import { listen } from '@tauri-apps/api/event';
import { confirmDialog } from './confirm';
import { miniWindowSize, normalizeMiniScale } from './miniLayout';
import type { MiniLayout } from '../state/types';

export const isTauri: boolean = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
export const isMobileDevice: boolean =
  typeof navigator !== 'undefined' &&
  (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
/** 창 제어(최소화·항상 위·미니 모드)는 데스크톱 앱에서만 쓴다 */
export const isDesktopApp: boolean = isTauri && !isMobileDevice;

const MIN_NORMAL = { width: 300, height: 520 };
const MAX_NORMAL = { width: 360, height: 760 };
let miniLayout: MiniLayout = 'companion';
let miniScale = 100;
let MINI = miniWindowSize(miniLayout, miniScale);

async function run(fn: () => Promise<unknown>): Promise<boolean> {
  if (!isDesktopApp) return true;
  try {
    await fn();
    return true;
  } catch (err) {
    console.warn('[window]', err);
    return false;
  }
}

// A second request must not resize the window in the middle of the first one.
let windowQueue: Promise<unknown> = Promise.resolve();
function enqueue(fn: () => Promise<unknown>): Promise<boolean> {
  const result = windowQueue.then(() => run(fn));
  windowQueue = result;
  return result;
}

export const winMinimize = () => enqueue(async () => {
  await getCurrentWindow().minimize();
  window.dispatchEvent(new Event('molliplog:visibility'));
});
let trayTitlePending = false;
let latestTrayTitle: string | undefined;
let appliedTrayTitle: string | undefined;
let trayRetryTimer: ReturnType<typeof setTimeout> | undefined;

async function updateTrayTitle(): Promise<void> {
  if (trayTitlePending || trayRetryTimer !== undefined) return;
  trayTitlePending = true;
  try {
    // Coalesce requests while Explorer is busy. Always finish with the newest
    // title, including a pause/reset that occurs during a pending update.
    while (latestTrayTitle !== undefined && latestTrayTitle !== appliedTrayTitle) {
      const title = latestTrayTitle;
      try {
        await invoke('update_tray_tooltip', { title });
        appliedTrayTitle = title;
      } catch (error) {
        console.warn('[tray]', error);
        trayRetryTimer = setTimeout(() => {
          trayRetryTimer = undefined;
          void updateTrayTitle();
        }, 60_000);
        break;
      }
    }
  } finally { trayTitlePending = false; }
}

export const winSetTitle = (title: string) => run(async () => {
  latestTrayTitle = title;
  await getCurrentWindow().setTitle(title);
  // Retry independently of timer ticks, so an idle window also recovers when
  // Explorer becomes available again. Only one update/retry is active at once.
  await updateTrayTitle();
});
export const winSetPinned = (on: boolean) => enqueue(() => getCurrentWindow().setAlwaysOnTop(on));

/** Progress is a percentage (0..100), matching the native taskbar API. */
export const updateTaskbarProgress = (progress: number | null, running: boolean) => run(() =>
  getCurrentWindow().setProgressBar({
    status: progress === null ? ProgressBarStatus.None : running ? ProgressBarStatus.Normal : ProgressBarStatus.Paused,
    ...(progress === null ? {} : { progress: Math.round(Math.max(0, Math.min(100, progress))) }),
  }),
);

export type NativeAction = 'toggle' | 'mini' | 'quit';
export async function installNativeActionHandler(handler: (action: NativeAction) => void): Promise<() => void> {
  if (!isDesktopApp) return () => {};
  return listen<NativeAction>('native-action', (event) => {
    if (['toggle', 'mini', 'quit'].includes(event.payload)) handler(event.payload);
  });
}

let shortcutQueue: Promise<unknown> = Promise.resolve();

export async function configureNativeShortcuts(enabled: boolean, shortcuts?: { toggle?: string; mini?: string }): Promise<string[]> {
  if (!isDesktopApp) return [];
  const configure = async () => {
    try {
      return await invoke<string[]>('configure_native_shortcuts', {
        enabled,
        ...(shortcuts?.toggle ? { toggle: shortcuts.toggle } : {}),
        ...(shortcuts?.mini ? { mini: shortcuts.mini } : {}),
      });
    }
    catch { return [tr("전역 단축키를 설정하지 못했어요. 앱을 다시 시작해 주세요.")]; }
  };
  const result = shortcutQueue.then(configure, configure);
  shortcutQueue = result;
  return result;
}

type AppWindow = ReturnType<typeof getCurrentWindow>;
interface WindowSnapshot {
  size: { width: number; height: number };
  position: { x: number; y: number };
  maximized: boolean;
  pinned: boolean;
}
const WINDOW_SESSION_KEY = 'molliplog:window-session:v1';
interface WindowSession { normal: WindowSnapshot | null; miniPosition: { x: number; y: number } | null }
const finitePoint = (value: unknown): value is { x: number; y: number } => {
  const p = value as { x?: unknown; y?: unknown } | null;
  return Boolean(p && typeof p.x === 'number' && Number.isFinite(p.x) && typeof p.y === 'number' && Number.isFinite(p.y));
};
function readWindowSession(): WindowSession {
  try {
    const saved = JSON.parse(sessionStorage.getItem(WINDOW_SESSION_KEY) ?? 'null');
    const n = saved?.normal;
    const valid = n && finitePoint(n.position) && Number.isFinite(n.size?.width) && n.size.width >= 300 &&
      Number.isFinite(n.size?.height) && n.size.height >= 60 && typeof n.maximized === 'boolean' && typeof n.pinned === 'boolean';
    return { normal: valid ? n : null, miniPosition: finitePoint(saved?.miniPosition) ? saved.miniPosition : null };
  } catch { return { normal: null, miniPosition: null }; }
}
// Unlike the session above, placement survives quitting: the next launch opens where the window was.
const WINDOW_PLACEMENT_KEY = 'molliplog:window-placement:v1';
/** Position in physical pixels; size in logical pixels so it stays valid across DPI changes. */
interface WindowPlacement { normal: { x: number; y: number; width: number; height: number } | null; mini: { x: number; y: number } | null }
function readWindowPlacement(): WindowPlacement {
  try {
    const saved = JSON.parse(localStorage.getItem(WINDOW_PLACEMENT_KEY) ?? 'null');
    const n = saved?.normal as WindowPlacement['normal'];
    const normal = n && finitePoint(n) && Number.isFinite(n.width) && Number.isFinite(n.height) ? { x: n.x, y: n.y, width: n.width, height: n.height } : null;
    return { normal, mini: finitePoint(saved?.mini) ? { x: saved.mini.x, y: saved.mini.y } : null };
  } catch { return { normal: null, mini: null }; }
}
let placement = readWindowPlacement();
function persistWindowPlacement(): void {
  try { localStorage.setItem(WINDOW_PLACEMENT_KEY, JSON.stringify(placement)); } catch { /* Placement is a convenience. */ }
}

const restoredSession = readWindowSession();
let normalWindow: WindowSnapshot | null = restoredSession.normal;
let miniPosition = restoredSession.miniPosition ?? placement.mini;
let miniResizeSeq = 0;
let miniResizeInFlight = 0;

function persistWindowSession(): void {
  sessionStorage.setItem(WINDOW_SESSION_KEY, JSON.stringify({ normal: normalWindow, miniPosition }));
}

export function getInitialMiniMode(): boolean { return isDesktopApp && normalWindow !== null; }

/** Reposition a compact window inside the nearest monitor's usable area. */
export function clampMiniPosition(position: { x: number; y: number }, monitors: Monitor[]): PhysicalPosition {
  return clampToWorkArea(position, MINI, monitors);
}

/** Keep a window of the given logical size fully inside the nearest monitor's work area. */
function clampToWorkArea(position: { x: number; y: number }, logical: { width: number; height: number }, monitors: Monitor[]): PhysicalPosition {
  if (!monitors.length) return new PhysicalPosition(Math.round(position.x), Math.round(position.y));
  let selected = monitors[0];
  let distance = Infinity;
  for (const monitor of monitors) {
    const area = monitor.workArea;
    const dx = Math.max(area.position.x - position.x, 0, position.x - area.position.x - area.size.width);
    const dy = Math.max(area.position.y - position.y, 0, position.y - area.position.y - area.size.height);
    const next = dx * dx + dy * dy;
    if (next < distance) { selected = monitor; distance = next; }
  }
  const { position: origin, size } = selected.workArea;
  // Scaled mini sizes (e.g. 95%) are fractional in physical pixels. Native set_position accepts
  // only integers, so a window clamped against the taskbar must still land on a whole pixel.
  const width = Math.ceil(logical.width * selected.scaleFactor);
  const height = Math.ceil(logical.height * selected.scaleFactor);
  return new PhysicalPosition(
    Math.round(Math.max(origin.x, Math.min(position.x, origin.x + Math.max(0, size.width - width)))),
    Math.round(Math.max(origin.y, Math.min(position.y, origin.y + Math.max(0, size.height - height)))),
  );
}

async function snapshot(w: AppWindow): Promise<WindowSnapshot> {
  const [size, position, maximized, pinned] = await Promise.all([
    w.innerSize(), w.outerPosition(), w.isMaximized(), w.isAlwaysOnTop(),
  ]);
  return { size, position, maximized, pinned };
}

async function restore(w: AppWindow, saved: WindowSnapshot, mini: boolean): Promise<void> {
  if (await w.isMaximized()) await w.unmaximize();
  const min = mini ? MINI : MIN_NORMAL;
  await w.setMaxSize(null);
  await w.setMinSize(new LogicalSize(min.width, min.height));
  await w.setMaxSize(new LogicalSize(mini ? MINI.width : MAX_NORMAL.width, mini ? MINI.height : MAX_NORMAL.height));
  await w.setResizable(!mini);
  const rawBeforeScale = mini ? 1 : await w.scaleFactor();
  const beforeScale = Number.isFinite(rawBeforeScale) && rawBeforeScale > 0 ? rawBeforeScale : 1;
  const logical = mini ? MINI : {
    width: Math.min(MAX_NORMAL.width, Math.max(MIN_NORMAL.width, saved.size.width / beforeScale)),
    height: Math.min(MAX_NORMAL.height, Math.max(MIN_NORMAL.height, saved.size.height / beforeScale)),
  };
  const monitors = await availableMonitors();
  const onScreen = monitors.some(monitor => {
    const area = monitor.workArea;
    const width = Math.ceil(logical.width * monitor.scaleFactor);
    const height = Math.ceil(logical.height * monitor.scaleFactor);
    return saved.position.x + width > area.position.x + 40
      && saved.position.x < area.position.x + area.size.width - 40
      && saved.position.y + height > area.position.y + 40
      && saved.position.y < area.position.y + area.size.height - 40;
  });
  await w.setPosition(onScreen || !monitors.length
    ? new PhysicalPosition(saved.position.x, saved.position.y)
    : clampToWorkArea(saved.position, logical, monitors));
  const rawScale = await w.scaleFactor();
  const scale = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1;
  await w.setSize(mini ? new PhysicalSize(saved.size.width, saved.size.height)
    : new LogicalSize(Math.min(MAX_NORMAL.width, Math.max(MIN_NORMAL.width, saved.size.width / scale)), Math.min(MAX_NORMAL.height, Math.max(MIN_NORMAL.height, saved.size.height / scale))));
  await w.setAlwaysOnTop(saved.pinned);
}

async function rollback(w: AppWindow, saved: WindowSnapshot, mini: boolean): Promise<void> {
  try {
    await restore(w, saved, mini);
  } catch (err) {
    console.warn('[window rollback]', err);
  }
}

const isCompactSize = (size: { width: number; height: number }, scale: number) =>
  Math.abs(size.width - MINI.width * scale) <= 1 && Math.abs(size.height - MINI.height * scale) <= 1;

async function recoverMiniGeometry(w: AppWindow, preferredPosition?: { x: number; y: number }, shouldContinue: () => boolean = () => true): Promise<void> {
  if (!normalWindow || !shouldContinue()) return;
  const current = await snapshot(w);
  if (!normalWindow || !shouldContinue()) return;
  const scale = await w.scaleFactor();
  if (!normalWindow || !shouldContinue()) return;
  const monitors = await availableMonitors();
  if (!normalWindow || !shouldContinue()) return;
  const position = clampMiniPosition(preferredPosition ?? (isCompactSize(current.size, scale) ? current.position : miniPosition ?? normalWindow.position), monitors);
  if (current.maximized) {
    await w.unmaximize();
    if (!normalWindow || !shouldContinue()) return;
  }
  await w.setMaxSize(null);
  if (!shouldContinue()) return;
  await w.setMinSize(new LogicalSize(MINI.width, MINI.height));
  if (!shouldContinue()) return;
  await w.setMaxSize(new LogicalSize(MINI.width, MINI.height));
  if (!shouldContinue()) return;
  await w.setResizable(false);
  if (!shouldContinue()) return;
  await w.setPosition(position);
  if (!shouldContinue()) return;
  await w.setSize(new LogicalSize(MINI.width, MINI.height));
  if (!shouldContinue()) return;
  await w.setAlwaysOnTop(true);
  if (!shouldContinue()) return;
  miniPosition = { x: position.x, y: position.y };
  try { persistWindowSession(); } catch { /* Session copy is optional after geometry recovery. */ }
}

/** Native resize events can arrive after WebView hydration has already finished. */
export async function watchMiniWindow(onFailure: () => void = () => {}): Promise<() => void> {
  if (!isDesktopApp) return () => {};
  const w = getCurrentWindow();
  let active = true;
  const unlisten = await w.onResized((event) => {
    if (!active || !normalWindow || miniResizeInFlight > 0) return;
    void (async () => {
      try {
        const [scale, minimized] = await Promise.all([w.scaleFactor(), w.isMinimized()]);
        if (!active || !normalWindow || miniResizeInFlight > 0 || minimized || isCompactSize(event.payload, scale)) return;
        const success = await enqueue(async () => {
          // An exit queued before this recovery clears the normal snapshot.
          if (!active || !normalWindow || miniResizeInFlight > 0 || await w.isMinimized()) return;
          await recoverMiniGeometry(w, undefined, () => active && miniResizeInFlight === 0);
        });
        if (!success && active) onFailure();
      } catch { if (active) onFailure(); }
    })();
  });
  return () => { active = false; unlisten(); };
}

export const enterMiniWindow = (layout: MiniLayout = miniLayout, percent: number = miniScale) => {
  const seq = ++miniResizeSeq;
  miniResizeInFlight += 1;
  return enqueue(async () => {
    // Already in mini mode: drop superseded drag-resize requests so only the latest runs.
    if (normalWindow && seq !== miniResizeSeq) return;
    const w = getCurrentWindow();
    const previousLayout = miniLayout;
    const previousScale = miniScale;
    const previousSize = MINI;
    miniLayout = layout;
    miniScale = normalizeMiniScale(percent);
    MINI = miniWindowSize(layout, miniScale);
    if (normalWindow) {
      // WebView reload can restore native creation bounds independently of the
      // session-backed UI. Reapply compact geometry without replacing normal bounds.
      const previous = await snapshot(w);
      if (seq !== miniResizeSeq) {
        miniLayout = previousLayout; miniScale = previousScale; MINI = previousSize;
        return;
      }
      try {
        await recoverMiniGeometry(
          w,
          layout !== previousLayout || miniScale !== previousScale ? previous.position : undefined,
          () => seq === miniResizeSeq,
        );
      } catch (err) {
        miniLayout = previousLayout; miniScale = previousScale; MINI = previousSize;
        await rollback(w, previous, true);
        throw err;
      }
      return;
    }
    let saved = await snapshot(w);
    const previousMiniPosition = miniPosition;
    try {
      if (saved.maximized) {
        await w.unmaximize();
        // Capture the restored bounds, not the maximized monitor bounds.
        saved = { ...await snapshot(w), maximized: true, pinned: saved.pinned };
      }
      normalWindow = saved;
      miniPosition ??= saved.position;
      persistWindowSession(); // Persist before shrinking, so a reload can always recover.
      await w.setMaxSize(null);
      await w.setMinSize(new LogicalSize(MINI.width, MINI.height));
      await w.setMaxSize(new LogicalSize(MINI.width, MINI.height));
      await w.setResizable(false);
      if (miniPosition) await w.setPosition(clampMiniPosition(miniPosition, await availableMonitors()));
      await w.setSize(new LogicalSize(MINI.width, MINI.height));
      await w.setAlwaysOnTop(true);
    } catch (err) {
      miniLayout = previousLayout; miniScale = previousScale; MINI = previousSize;
      await rollback(w, saved, false);
      normalWindow = null;
      miniPosition = previousMiniPosition;
      try { persistWindowSession(); } catch { /* Keep the restored normal window usable. */ }
      throw err;
    }
  }).finally(() => {
    miniResizeInFlight -= 1;
  });
};

export const exitMiniWindow = (pinned: boolean) =>
  enqueue(async () => {
    if (!normalWindow) return;
    const w = getCurrentWindow();
    const previous = await snapshot(w);
    const savedNormal = normalWindow;
    const savedMiniPosition = miniPosition;
    try {
      await restore(w, { ...normalWindow, pinned }, false);
      miniPosition = previous.position;
      normalWindow = null;
      try { persistWindowSession(); } catch { /* Keep the restored normal window usable. */ }
      // The restore moved the still-compact window first; keep the mini position from before it.
      placement = { ...placement, mini: { x: previous.position.x, y: previous.position.y } };
      persistWindowPlacement();
    } catch (err) {
      normalWindow = savedNormal;
      miniPosition = savedMiniPosition;
      await rollback(w, previous, true);
      throw err;
    }
  });

/**
 * Reopen the window where it was when the app last closed. Runs through the window queue,
 * so a startup mini request waits and remembers these normal bounds instead of the centered default.
 * Only for a fresh launch: a WebView reload inside mini mode keeps its session geometry.
 */
export const restoreWindowPlacement = () => enqueue(async () => {
  if (!isDesktopApp || normalWindow) return;
  const saved = placement.normal;
  if (!saved) return;
  const w = getCurrentWindow();
  const size = {
    width: Math.min(MAX_NORMAL.width, Math.max(MIN_NORMAL.width, saved.width)),
    height: Math.min(MAX_NORMAL.height, Math.max(MIN_NORMAL.height, saved.height)),
  };
  await w.setSize(new LogicalSize(size.width, size.height));
  await w.setPosition(clampToWorkArea(saved, size, await availableMonitors()));
});

/** Record where the window is, separately for the normal window and mini mode. */
export async function trackWindowPlacement(): Promise<() => void> {
  if (!isDesktopApp) return () => {};
  const w = getCurrentWindow();
  let active = true;
  const record = async () => {
    if (!active) return;
    try {
      const [position, size, scale, maximized, minimized] = await Promise.all([
        w.outerPosition(), w.innerSize(), w.scaleFactor(), w.isMaximized(), w.isMinimized(),
      ]);
      if (!active || maximized || minimized || !Number.isFinite(scale) || scale <= 0 || size.width <= 0 || size.height <= 0) return;
      const compact = isCompactSize(size, scale);
      // Transitions resize and move the window in steps; record only settled bounds of each mode.
      if (normalWindow && compact) placement = { ...placement, mini: { x: position.x, y: position.y } };
      else if (!normalWindow && !compact) {
        const width = size.width / scale, height = size.height / scale;
        if (width < MIN_NORMAL.width || height < MIN_NORMAL.height) return;
        placement = { ...placement, normal: { x: position.x, y: position.y, width, height } };
      } else return;
      if (normalWindow && compact) { miniPosition = placement.mini; try { persistWindowSession(); } catch { /* Session copy is optional. */ } }
      persistWindowPlacement();
    } catch { /* Placement is a convenience. */ }
  };
  const removeMoved = await w.onMoved(() => void record());
  const removeResized = await w.onResized(() => void record());
  return () => { active = false; removeMoved(); removeResized(); };
}

type ClosePolicy = { flush: () => boolean | Promise<boolean>; toTray: () => boolean; finish: () => void };
let closePolicy: ClosePolicy | null = null;
let pendingClose: Promise<boolean> | null = null;
let pendingForceExit = false;

/** Both titlebar X and the OS close event use this save/confirm path. */
export function requestAppClose(forceExit = false): Promise<boolean> {
  if (!isDesktopApp) return Promise.resolve(false);
  if (pendingClose) {
    if (forceExit) pendingForceExit = true;
    return pendingClose;
  }
  const policy = closePolicy;
  pendingForceExit = forceExit;
  pendingClose = (async () => {
    let saved = !policy;
    if (policy) {
      try { saved = await policy.flush(); } catch { /* Offer a deliberate exit on save failure. */ }
    }
    if (!saved && !(await confirmDialog({
      title: tr("저장되지 않은 변경 사항이 있어요"),
      message: tr("그래도 창을 닫을까요?"),
      confirmLabel: tr("닫기"),
      tone: 'danger',
    }))) return false;
    return enqueue(async () => {
      if (!pendingForceExit && policy?.toTray()) {
        await getCurrentWindow().hide();
        window.dispatchEvent(new Event('molliplog:visibility'));
        if (pendingForceExit) await getCurrentWindow().destroy();
      } else await getCurrentWindow().destroy();
    });
  })().finally(() => { policy?.finish(); pendingClose = null; pendingForceExit = false; });
  return pendingClose;
}

export async function installCloseHandler(
  flush: () => boolean | Promise<boolean>, toTray: () => boolean = () => false,
  finish: () => void = () => {},
): Promise<() => void> {
  if (!isDesktopApp) return () => {};
  const policy = { flush, toTray, finish };
  closePolicy = policy;
  const unlisten = await getCurrentWindow().onCloseRequested((event) => {
    event.preventDefault();
    void requestAppClose();
  });
  return () => { unlisten(); if (closePolicy === policy) closePolicy = null; };
}

export const supportsNotifications = isTauri || (typeof window !== 'undefined' && 'Notification' in window);

export async function notificationPermission(): Promise<NotificationPermission> {
  try {
    if (isTauri) {
      const plugin = await import('@tauri-apps/plugin-notification');
      return await plugin.isPermissionGranted() ? 'granted' : 'default';
    }
    return supportsNotifications ? Notification.permission : 'denied';
  } catch { return 'denied'; }
}

export async function requestNotificationPermission(): Promise<NotificationPermission> {
  try {
    if (isTauri) return await (await import('@tauri-apps/plugin-notification')).requestPermission();
    return supportsNotifications ? await Notification.requestPermission() : 'denied';
  } catch { return 'denied'; }
}

/** Permission is requested only by the settings UI, never by a completion tick. */
export function notify(title: string, body: string): void { void sendNotification(title, body); }

async function sendNotification(title: string, body: string): Promise<void> {
  try {
    if (isTauri) {
      const plugin = await import('@tauri-apps/plugin-notification');
      if (await plugin.isPermissionGranted()) plugin.sendNotification({ title, body });
    } else if (supportsNotifications && Notification.permission === 'granted') {
      new Notification(title, { body });
    }
  } catch {
    // 알림을 지원하지 않는 환경
  }
}
