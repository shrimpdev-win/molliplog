import { tr, translateError } from '../i18n';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type Dispatch } from 'react';
import { resolveGlobalShortcuts, type GlobalShortcutBindings } from '../lib/shortcuts';
import { configureNativeShortcuts, enterMiniWindow, exitMiniWindow, getInitialMiniMode, installCloseHandler, installNativeActionHandler, requestAppClose, watchMiniWindow, winSetPinned } from '../lib/platform';
import { toggleTimer } from './clock';
import type { Action } from './reducer';
import type { State } from './types';
import type { ShowToast } from './toasts';

export function formatShortcutNotice(errors: readonly string[]): string | null {
  const messages = errors.map(item => translateError(item).trim()).filter(Boolean);
  return [...new Set(messages)].join(' ') || null;
}

let captureActive = false;
const captureListeners = new Set<(active: boolean) => void>();
export function isGlobalShortcutCaptureActive() { return captureActive; }
export function setGlobalShortcutCaptureActive(active: boolean) {
  if (active === captureActive) return;
  captureActive = active;
  captureListeners.forEach(listener => listener(active));
}
export function subscribeGlobalShortcutCapture(listener: (active: boolean) => void) {
  captureListeners.add(listener);
  return () => { captureListeners.delete(listener); };
}

export function applyShortcutPreference(enabled: boolean, toast: ShowToast, shortcuts?: GlobalShortcutBindings) {
  let disposed = false;
  const pending = captureActive ? configureNativeShortcuts(false) : configureNativeShortcuts(enabled, shortcuts);
  void pending.then((errors) => {
    if (disposed) return;
    const notice = formatShortcutNotice(errors);
    if (notice) toast(notice);
  });
  return () => { disposed = true; };
}

/** Native window lifecycle consumes saved state through a read-only accessor. */
export function useNativeWindow({ getState, settings, dispatch, flushData, finishClose, storageError, toast }: {
  getState: () => State; settings: State['settings']; dispatch: Dispatch<Action>;
  flushData: () => Promise<boolean>; finishClose: () => void; storageError: string | null; toast: ShowToast;
}) {
  // Settings are loaded before this hook mounts. Apply the preference once;
  // changing it or returning to the normal window must not reopen mini mode.
  // Preserve the native session when the WebView reloads inside a mini window.
  const [mini, setMiniState] = useState(() => getInitialMiniMode() || (!storageError && settings.startupMode === 'mini'));
  useEffect(() => {
    let disposed = false;
    let remove: (() => void) | undefined;
    void installCloseHandler(flushData, () => Boolean(getState().settings.closeToTray), finishClose).then((cleanup) => {
      if (disposed) cleanup(); else remove = cleanup;
    });
    return () => { disposed = true; remove?.(); };
  }, [flushData, getState, finishClose]);

  const capturing = useSyncExternalStore(subscribeGlobalShortcutCapture, isGlobalShortcutCaptureActive);
  const { toggle, mini: miniShortcut } = resolveGlobalShortcuts(settings);
  useEffect(() => applyShortcutPreference(Boolean(settings.globalShortcuts), toast, { toggle, mini: miniShortcut }),
    [settings.globalShortcuts, toggle, miniShortcut, capturing, toast]);

  useEffect(() => {
    if (!mini) void winSetPinned(settings.pinned);
  }, [settings.pinned, mini]);

  const miniRef = useRef(mini);
  miniRef.current = mini;
  const storageErrorRef = useRef(storageError);
  storageErrorRef.current = storageError;
  const miniPending = useRef(false);
  const pendingExitForError = useRef(false);
  const setMini = useCallback((on: boolean) => {
    if (on && storageErrorRef.current) {
      toast(tr("저장 문제를 해결한 뒤 미니 모드를 사용할 수 있어요."));
      return;
    }
    if (miniPending.current) return;
    miniPending.current = true;
    void (async () => {
      let shouldExit = false;
      try {
        const current = getState().settings;
        const success = await (on ? enterMiniWindow(current.miniLayout ?? 'companion', current.miniScale ?? 100) : exitMiniWindow(current.pinned));
        if (success) {
          setMiniState(on);
          miniRef.current = on;
          if (on && (pendingExitForError.current || storageErrorRef.current)) shouldExit = true;
        } else toast(tr("창 모드를 바꾸지 못했어요. 다시 시도해 주세요."));
      } finally {
        miniPending.current = false;
        pendingExitForError.current = false;
      }
      if (shouldExit) setMini(false);
    })();
  }, [toast, getState]);

  const appliedMini = useRef({ layout: settings.miniLayout, scale: settings.miniScale });
  useEffect(() => {
    if (!mini) return;
    let disposed = false;
    let remove: (() => void) | undefined;
    const failed = () => { if (!disposed) setMini(false); };
    void (async () => {
      try {
        // Listen first: late native resize events must also recover compact bounds.
        const cleanup = await watchMiniWindow(failed);
        if (disposed) { cleanup(); return; }
        remove = cleanup;
        const current = getState().settings;
        appliedMini.current = { layout: current.miniLayout, scale: current.miniScale };
        if (!await enterMiniWindow(current.miniLayout ?? 'companion', current.miniScale ?? 100)) failed();
      } catch { failed(); }
    })();
    return () => { disposed = true; remove?.(); };
  }, [mini, setMini, getState]);

  useEffect(() => {
    const previous = appliedMini.current;
    if (previous.layout === settings.miniLayout && previous.scale === settings.miniScale) return;
    appliedMini.current = { layout: settings.miniLayout, scale: settings.miniScale };
    if (!miniRef.current) return;
    let disposed = false;
    void enterMiniWindow(settings.miniLayout ?? 'companion', settings.miniScale ?? 100).then((success) => {
      if (!success && !disposed) setMini(false);
    });
    return () => { disposed = true; };
  }, [settings.miniLayout, settings.miniScale, setMini]);

  useEffect(() => {
    if (!storageError) { pendingExitForError.current = false; return; }
    if (miniPending.current) { pendingExitForError.current = true; return; }
    if (mini) setMini(false);
  }, [storageError, mini, setMini]);

  useEffect(() => {
    let disposed = false;
    let remove: (() => void) | undefined;
    void installNativeActionHandler((action) => {
      if (captureActive && action !== 'quit') return;
      if (action === 'mini') setMini(!miniRef.current);
      else if (action === 'quit') void requestAppClose(true);
      else {
        const current = getState();
        const active = current.timers.find((t) => t.id === current.activeId) ?? current.timers[0];
        toggleTimer(dispatch, active);
      }
    }).then((cleanup) => { if (disposed) cleanup(); else remove = cleanup; });
    return () => { disposed = true; remove?.(); };
  }, [dispatch, setMini, getState]);

  return { mini, setMini };
}
