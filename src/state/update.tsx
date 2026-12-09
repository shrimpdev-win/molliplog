import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getLocale, tr } from '../i18n';
import { useLocale } from '../i18n/react';
import {
  CURRENT_APP_VERSION,
  UPDATE_CHECK_INTERVAL_MS,
  fetchLatestRelease,
  isNewerVersion,
  loadUpdatePrefs,
  openReleasePage,
  saveUpdatePrefs,
  type ReleaseInfo,
  type UpdatePrefs,
} from '../lib/updateCheck';
import { useStore } from './store';

export type UpdateStatus = 'idle' | 'checking' | 'available' | 'upToDate' | 'error';

export interface UpdateContextValue {
  currentVersion: string;
  prefs: UpdatePrefs;
  status: UpdateStatus;
  release: ReleaseInfo | null;
  error: string | null;
  hasNewerRelease: boolean;
  isSkipped: boolean;
  dismissedForSession: boolean;
  hasVisibleUpdate: boolean;
  popoverOpen: boolean;
  setPopoverOpen: (open: boolean) => void;
  checkNow: () => Promise<void>;
  dismissForSession: () => void;
  skipVersion: (version: string) => void;
  clearSkippedVersion: () => void;
  setAutoCheck: (enabled: boolean, options?: { fromPopover?: boolean }) => void;
  openDownloadPage: () => Promise<void>;
  openFromMini: () => void;
}

const UpdateContext = createContext<UpdateContextValue | null>(null);

function autoCheckAllowedInEnv(): boolean {
  if (import.meta.env.MODE !== 'e2e') return true;
  try {
    return localStorage.getItem('molliplog:e2e-update') === '1';
  } catch {
    return false;
  }
}

export function UpdateProvider({ children }: { children: ReactNode }) {
  const locale = useLocale();
  const { toast, mini, setMini } = useStore();
  const [prefs, setPrefs] = useState<UpdatePrefs>(() => loadUpdatePrefs());
  const [release, setRelease] = useState<ReleaseInfo | null>(() => {
    const initial = loadUpdatePrefs();
    return initial.cachedRelease && isNewerVersion(initial.cachedRelease.version, CURRENT_APP_VERSION)
      ? initial.cachedRelease
      : null;
  });
  const [status, setStatus] = useState<UpdateStatus>(() => {
    const initial = loadUpdatePrefs();
    if (initial.cachedRelease && isNewerVersion(initial.cachedRelease.version, CURRENT_APP_VERSION)) return 'available';
    return initial.lastCheckedAt ? 'upToDate' : 'idle';
  });
  const [error, setError] = useState<string | null>(null);
  const [dismissedForSession, setDismissedForSession] = useState(false);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const pendingOpenFromMini = useRef(false);
  const activeFetch = useRef<AbortController | null>(null);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  const updatePrefs = useCallback((updater: (current: UpdatePrefs) => UpdatePrefs): boolean => {
    const next = updater(prefsRef.current);
    prefsRef.current = next;
    setPrefs(next);
    return saveUpdatePrefs(next);
  }, []);

  const runCheck = useCallback(async (mode: 'auto' | 'manual') => {
    activeFetch.current?.abort();
    const controller = new AbortController();
    activeFetch.current = controller;
    if (mode === 'manual') {
      setStatus('checking');
      setError(null);
      setDismissedForSession(false);
    }
    try {
      const info = await fetchLatestRelease({ lang: getLocale(), signal: controller.signal });
      if (controller.signal.aborted) return;
      const now = Date.now();
      const newer = isNewerVersion(info.version, CURRENT_APP_VERSION);
      updatePrefs((current) => ({
        ...current,
        lastCheckedAt: now,
        cachedRelease: newer ? info : null,
      }));
      if (newer) {
        setRelease(info);
        setStatus('available');
        setError(null);
        if (mode === 'manual') toast(tr("새 버전 v{0}이 나왔어요", info.version));
      } else {
        setRelease(null);
        setStatus('upToDate');
        setError(null);
        if (mode === 'manual') toast(tr("최신 버전을 사용 중이에요"));
      }
    } catch {
      if (controller.signal.aborted) return;
      if (mode === 'manual') {
        setStatus('error');
        setError(tr("업데이트를 확인하지 못했어요. 인터넷 연결을 확인한 뒤 다시 시도해 주세요."));
      }
    } finally {
      if (activeFetch.current === controller) activeFetch.current = null;
    }
  }, [toast, updatePrefs]);

  // Automatic check once on launch (respects autoCheck opt-out, 12h cache TTL, and e2e offline guard).
  useEffect(() => {
    if (!prefsRef.current.autoCheck || !autoCheckAllowedInEnv()) return;
    const { lastCheckedAt, cachedRelease } = prefsRef.current;
    const fresh = lastCheckedAt !== null && Date.now() - lastCheckedAt < UPDATE_CHECK_INTERVAL_MS;
    const langMatches = !cachedRelease || cachedRelease.lang === getLocale();
    if (fresh && langMatches) return;
    const delay = import.meta.env.MODE === 'e2e' ? 120 : 1800;
    const timer = window.setTimeout(() => {
      if (prefsRef.current.autoCheck && autoCheckAllowedInEnv()) void runCheck('auto');
    }, delay);
    return () => window.clearTimeout(timer);
  }, [runCheck]);

  // Refresh release notes in the newly selected language when an update is already known.
  useEffect(() => {
    if (!release || release.lang === locale) return;
    if (!prefsRef.current.autoCheck || !autoCheckAllowedInEnv()) return;
    void runCheck('auto');
  }, [locale, release, runCheck]);

  // Cleanup any in-flight request on unmount.
  useEffect(() => () => { activeFetch.current?.abort(); activeFetch.current = null; }, []);

  // Open the update popover automatically once returning from mini mode.
  useEffect(() => {
    if (!mini && pendingOpenFromMini.current) {
      pendingOpenFromMini.current = false;
      setPopoverOpen(true);
    }
  }, [mini]);

  const checkNow = useCallback(async () => {
    await runCheck('manual');
  }, [runCheck]);

  const dismissForSession = useCallback(() => {
    setDismissedForSession(true);
    setPopoverOpen(false);
  }, []);

  const skipVersion = useCallback((version: string) => {
    const clean = version.trim().replace(/^v/i, '');
    const saved = updatePrefs((current) => ({ ...current, skippedVersion: clean }));
    setPopoverOpen(false);
    if (saved) toast(tr("v{0} 알림을 건너뛰었어요", clean));
  }, [toast, updatePrefs]);

  const clearSkippedVersion = useCallback(() => {
    updatePrefs((current) => ({ ...current, skippedVersion: null }));
    setDismissedForSession(false);
  }, [updatePrefs]);

  const setAutoCheck = useCallback((enabled: boolean, options?: { fromPopover?: boolean }) => {
    const saved = updatePrefs((current) => ({ ...current, autoCheck: enabled }));
    if (!enabled) {
      activeFetch.current?.abort();
      setPopoverOpen(false);
      if (saved && options?.fromPopover) {
        toast(tr("자동 업데이트 확인을 껐어요. 설정에서 언제든 다시 켤 수 있어요"));
      }
    } else {
      setDismissedForSession(false);
    }
  }, [toast, updatePrefs]);

  const openDownloadPage = useCallback(async () => {
    try {
      await openReleasePage(getLocale());
      setPopoverOpen(false);
    } catch {
      toast(tr("브라우저를 열지 못했어요. shrimpdev.win에서 직접 받아 주세요"));
    }
  }, [toast]);

  const openFromMini = useCallback(() => {
    pendingOpenFromMini.current = true;
    setMini(false);
  }, [setMini]);

  const hasNewerRelease = Boolean(release && isNewerVersion(release.version, CURRENT_APP_VERSION));
  const isSkipped = Boolean(hasNewerRelease && release && prefs.skippedVersion === release.version);
  const hasVisibleUpdate = Boolean(hasNewerRelease && prefs.autoCheck && !isSkipped && !dismissedForSession);

  const value = useMemo<UpdateContextValue>(() => ({
    currentVersion: CURRENT_APP_VERSION,
    prefs,
    status,
    release,
    error,
    hasNewerRelease,
    isSkipped,
    dismissedForSession,
    hasVisibleUpdate,
    popoverOpen,
    setPopoverOpen,
    checkNow,
    dismissForSession,
    skipVersion,
    clearSkippedVersion,
    setAutoCheck,
    openDownloadPage,
    openFromMini,
  }), [
    prefs,
    status,
    release,
    error,
    hasNewerRelease,
    isSkipped,
    dismissedForSession,
    hasVisibleUpdate,
    popoverOpen,
    checkNow,
    dismissForSession,
    skipVersion,
    clearSkippedVersion,
    setAutoCheck,
    openDownloadPage,
    openFromMini,
  ]);

  return <UpdateContext.Provider value={value}>{children}</UpdateContext.Provider>;
}

export function useUpdate(): UpdateContextValue {
  const value = useContext(UpdateContext);
  if (!value) throw new Error('UpdateProvider required');
  return value;
}
