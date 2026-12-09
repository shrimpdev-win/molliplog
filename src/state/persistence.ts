import { tr } from '../i18n';
import { useCallback, useEffect, useRef, useState } from 'react';
import { actionSound, emitSoundEvent } from '../lib/soundEvents';
import { loadData } from '../lib/storage';
import { freezeBackup } from '../lib/backup';
import { resetProgramObservation } from '../lib/focusProgram';
import { Repository, StorageConflict, type RepositoryLoad, type WriteReceipt } from '../lib/repository';
import { withCuteDefaults } from './defaults';
import { reducer, toData, type Action } from './reducer';
import type { Data, State } from './types';

export type SaveStatus = 'pending' | 'saving' | 'saved' | 'failed' | 'conflict';

/** Repository ownership and startup recovery are independent of screen state. */
export function useRepositoryBootstrap() {
  const [bootstrap, setBootstrap] = useState<{ loaded: RepositoryLoad; repository: Repository | null } | null>(null);
  useEffect(() => {
    let disposed = false;
    let repository: Repository | null = null;
    void (async () => {
      try {
        repository = await Repository.open();
        const loaded = await repository.load();
        if (!disposed) setBootstrap({ loaded, repository });
      } catch (error) {
        const legacy = loadData();
        let raw = legacy.raw;
        try {
          if (repository) {
            const original = repository.backend.readRecoveryRaw ? await repository.backend.readRecoveryRaw() : await repository.backend.readRaw();
            raw = typeof original === 'string' ? original : JSON.stringify(original) ?? raw;
          }
        } catch { /* Keep any readable legacy source. */ }
        if (!disposed) setBootstrap({ repository, loaded: {
          data: legacy.data, revision: 0, dirty: false, raw,
          error: tr("저장소를 열지 못했어요. 원본을 보호하기 위해 자동 저장을 멈췄어요. {0}", error instanceof Error ? error.message : ''),
        } });
      } finally { if (disposed) repository?.close(); }
    })();
    return () => { disposed = true; repository?.close(); };
  }, []);
  return bootstrap;
}

const DATA_KEYS: (keyof Data)[] = ['version', 'timers', 'activeId', 'sessions', 'projects', 'settings', 'tasks', 'routines', 'history', 'versions', 'syncState'];
const changedData = (a: Data, b: Data) => DATA_KEYS.some((key) => a[key] !== b[key]);
// Compare only startup migrations, not the potentially large record collection.
const migratedData = (before: Data, after: Data) => before.activeId !== after.activeId
  || (['timers', 'projects', 'settings'] as const).some(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]));

/** Owns record edits, the ordered save queue, recovery, and cross-window updates. */
export function usePersistentState(loaded: RepositoryLoad, repository: Repository | null, onReplaced: () => void) {
  const [startup] = useState(() => {
    const data = withCuteDefaults(loaded.data);
    return { data, dirty: loaded.dirty || migratedData(loaded.data, data) };
  });
  const [state, setState] = useState<State>(() => ({ ...resetProgramObservation(startup.data), events: [] }));
  const [storageError, setStorageError] = useState(loaded.error);
  const [recoveryRaw, setRecoveryRaw] = useState(loaded.raw);
  const [storageBlocked, setStorageBlocked] = useState(Boolean(loaded.error));
  const [saveStatus, setSaveStatus] = useState<SaveStatus>(loaded.error ? 'failed' : startup.dirty ? 'pending' : 'saved');
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(loaded.savedAt ?? null);
  const blockedRef = useRef(Boolean(loaded.error));
  const stateRef = useRef(state);
  const dirtyRef = useRef(startup.dirty);
  const revisionRef = useRef(loaded.revision);
  const initialWritePending = useRef(loaded.dirty && loaded.revision === 0 && !loaded.error);
  const localEdits = useRef(false);
  const repositoryRef = useRef(repository);
  const [activeRepository, setActiveRepository] = useState(repository);
  const openingRepository = useRef<Promise<Repository> | null>(null);
  const disposedRef = useRef(false);
  const replacingRef = useRef(false);
  const [replacing, setReplacing] = useState(false);
  const closingRef = useRef(false);
  const preparingCloseRef = useRef(false);
  const [closing, setClosing] = useState(false);
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSince = useRef(0);
  const tickOnlyDirty = useRef(false);
  const autosaveFailed = useRef(false);
  const ensureRepository = useCallback(async () => {
    if (repositoryRef.current) return repositoryRef.current;
    openingRepository.current ??= Repository.open();
    try {
      const opened = await openingRepository.current;
      if (disposedRef.current) { opened.close(); throw new Error(tr("저장소 연결이 종료됐어요.")); }
      repositoryRef.current = opened;
      setActiveRepository(opened);
      return opened;
    } finally { openingRepository.current = null; }
  }, []);
  const captureRecoveryRaw = useCallback(async () => {
    try {
      const backend = (await ensureRepository()).backend;
      const original = backend.readRecoveryRaw ? await backend.readRecoveryRaw() : await backend.readRaw();
      const raw = typeof original === 'string' ? original : original == null ? null : JSON.stringify(original);
      if (!disposedRef.current && raw != null) setRecoveryRaw(raw);
    } catch { /* A read failure must not discard the last available recovery source. */ }
  }, [ensureRepository]);
  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      if (repositoryRef.current !== repository) repositoryRef.current?.close();
    };
  }, [repository]);
  const dispatch = useCallback((action: Action): boolean => {
    if (replacingRef.current || closingRef.current) return false;
    const launch = action.type === 'start' && action.launchedProgram !== undefined;
    if (preparingCloseRef.current && (action.type === 'programActivity' || launch)) return false;
    const before = stateRef.current;
    const next = reducer(before, action);
    // A launch observed while already running must not restart a later manual pause;
    // standby programActivity samples still advance the polling cursor when not deferred.
    if (before === next) return launch || action.type === 'programActivity';
    if (changedData(before, next)) {
      const steadyActivityTick = action.type === 'programActivity'
        && before.sessions === next.sessions
        && before.projects === next.projects
        && before.settings === next.settings
        && before.activeId === next.activeId
        && before.timers.length === next.timers.length
        && before.timers.every((t, i) => {
          const n = next.timers[i];
          return t.id === n.id && t.running === n.running && t.phase === n.phase
            && t.programGate?.active === n.programGate?.active && t.programGate?.reason === n.programGate?.reason;
        });
      const wasDirty = dirtyRef.current;
      tickOnlyDirty.current = steadyActivityTick && (!wasDirty || tickOnlyDirty.current);
      localEdits.current = true; dirtyRef.current = true; autosaveFailed.current = false; setSaveStatus('pending');
    }
    stateRef.current = next;
    setState(next);
    const sound = actionSound(before, next, action);
    if (sound) emitSoundEvent(sound);
    return true;
  }, []);

  const getState = useCallback(() => stateRef.current, []);

  const acceptStored = useCallback((data: Data, revision: number, savedAt: number) => {
    const migrated = withCuteDefaults(data);
    stateRef.current = { ...resetProgramObservation(migrated), events: [] };
    revisionRef.current = revision;
    dirtyRef.current = migratedData(data, migrated);
    initialWritePending.current = false;
    autosaveFailed.current = false;
    if (saveTimer.current !== null) { clearTimeout(saveTimer.current); saveTimer.current = null; }
    pendingSince.current = 0;
    blockedRef.current = false;
    setStorageBlocked(false);
    setStorageError(null);
    setRecoveryRaw(null);
    setSaveStatus(dirtyRef.current ? 'pending' : 'saved');
    setLastSavedAt(savedAt);
    setState(stateRef.current);
    onReplaced();
  }, [onReplaced]);

  const persist = useCallback((force = false, replacement?: Data | ((current: Data) => Data)) => {
    if (saveTimer.current !== null) { clearTimeout(saveTimer.current); saveTimer.current = null; }
    pendingSince.current = 0;
    const execute = async () => {
      if (closingRef.current && replacement) return false;
      if (blockedRef.current && !force && !replacement) return false;
      if (!dirtyRef.current && !force && !replacement) return true;
      const current = stateRef.current;
      const initialAttempt = initialWritePending.current && !localEdits.current && !force && !replacement;
      // Capture the revision with the data. An initial migration may adopt
      // another window's winner while opening/committing this older snapshot.
      const expectedRevision = force || (replacement && blockedRef.current) ? undefined : revisionRef.current;
      if (replacement) { localEdits.current = true; initialWritePending.current = false; replacingRef.current = true; setReplacing(true); }
      setSaveStatus('saving');
      try {
        const ready = await ensureRepository();
        // Replacements return normalized data; ordinary edits need only the
        // receipt and can keep their full validation/write work in a worker.
        const data = replacement ? typeof replacement === 'function' ? replacement(toData(current)) : replacement : toData(current);
        let saved: WriteReceipt;
        let replacementData: Data | undefined;
        if (replacement) {
          const normalized = await ready.save(withCuteDefaults(data), expectedRevision);
          saved = normalized;
          replacementData = normalized.data;
        } else saved = await ready.commitImmutable(data, expectedRevision);
        initialWritePending.current = false;
        if (initialAttempt && !localEdits.current && !dirtyRef.current && revisionRef.current >= saved.revision) return true;
        revisionRef.current = saved.revision;
        dirtyRef.current = replacement ? false : changedData(current, stateRef.current);
        if (!dirtyRef.current) tickOnlyDirty.current = false;
        setLastSavedAt(saved.savedAt);
        setSaveStatus(dirtyRef.current ? 'pending' : 'saved');
        blockedRef.current = false;
        setStorageBlocked(false);
        setStorageError(null);
        setRecoveryRaw(null);
        autosaveFailed.current = false;
        if (replacementData) {
          stateRef.current = { ...resetProgramObservation(withCuteDefaults(replacementData)), events: [] };
          setState(stateRef.current);
          onReplaced();
        }
        return true;
      } catch (error) {
        // Two untouched windows can initialize the same empty database. Their
        // unsaved bootstrap copies are not user edits: adopt the strictly read
        // winner instead of leaving an otherwise empty follower in conflict.
        if (error instanceof StorageConflict && initialAttempt && !localEdits.current) {
          if (!dirtyRef.current && revisionRef.current > 0) return true;
          try {
            const stored = await (await ensureRepository()).backend.read();
            if (stored && !localEdits.current && !replacingRef.current && !disposedRef.current) {
              if (stored.revision >= revisionRef.current) {
                acceptStored(stored.data, stored.revision, stored.savedAt);
                return true;
              }
              if (!dirtyRef.current) return true;
            }
          } catch { /* Keep the original conflict if the winner cannot be validated. */ }
        }
        autosaveFailed.current = true;
        if (saveTimer.current !== null) { clearTimeout(saveTimer.current); saveTimer.current = null; }
        pendingSince.current = 0;
        setSaveStatus(error instanceof StorageConflict ? 'conflict' : 'failed');
        if (error instanceof StorageConflict) {
          blockedRef.current = true;
          setStorageBlocked(true);
        }
        setStorageError(error instanceof StorageConflict ? error.message : tr("변경 사항을 저장하지 못했어요. 현재 데이터를 백업하고 저장 공간이나 권한을 확인해 주세요."));
        return false;
      } finally { if (replacement) { replacingRef.current = false; setReplacing(false); } }
    };
    const task = saveQueue.current.then(execute, execute);
    saveQueue.current = task;
    return task;
  }, [ensureRepository, onReplaced, acceptStored]);
  const flushData = useCallback(() => persist(), [persist]);
  const prepareClose = useCallback(async () => {
    // Continuous foreground samples must not keep the close flush dirty forever.
    // The native monitor retains intervals until polling resumes after close.
    preparingCloseRef.current = true;
    // Drain the queue and any edits accepted during its awaited writes. Lock
    // only once clean, in this same task, until hide/destroy/cancel completes.
    while (!disposedRef.current) {
      if (!await persist()) return false;
      const tail = saveQueue.current;
      await tail;
      if (tail !== saveQueue.current || dirtyRef.current) continue;
      if (blockedRef.current) return false;
      closingRef.current = true;
      setClosing(true);
      return true;
    }
    return false;
  }, [persist]);
  const finishClose = useCallback(() => { preparingCloseRef.current = false; closingRef.current = false; setClosing(false); }, []);
  const retrySave = useCallback(() => persist(blockedRef.current), [persist]);
  const replaceData = useCallback((data: Data | ((current: Data) => Data)) => persist(false, data), [persist]);
  const restoreBackup = useCallback((data: Data, capturedAt?: number) => persist(false, freezeBackup(data, capturedAt)), [persist]);

  const loadLatest = useCallback(() => {
    const execute = async () => {
      if (closingRef.current) return false;
      replacingRef.current = true; setReplacing(true);
      try {
        const ready = await ensureRepository();
        const stored = await ready.backend.read();
        if (!stored) return false;
        acceptStored(stored.data, stored.revision, stored.savedAt);
        return true;
      } catch { setStorageError(tr("최신 저장본을 읽지 못했어요. 현재 데이터는 유지돼요.")); return false; }
      finally { replacingRef.current = false; setReplacing(false); }
    };
    const task = saveQueue.current.then(execute, execute);
    saveQueue.current = task;
    return task;
  }, [acceptStored, ensureRepository]);
  // 저장: 바뀐 뒤 잠깐 기다렸다가, 창을 닫거나 숨길 때는 바로
  useEffect(() => {
    if (!dirtyRef.current || blockedRef.current || autosaveFailed.current) return;
    const now = Date.now();
    pendingSince.current ||= now;
    // Steady programActivity ticks checkpoint every 10s (still flushing immediately on pause/close/hide)
    // to avoid 1.5s full-file fsync storms while preserving responsive 300ms-1.5s commits for user edits.
    const delay = tickOnlyDirty.current
      ? Math.max(0, pendingSince.current + 10_000 - now)
      : Math.max(0, Math.min(300, pendingSince.current + 1500 - now));
    saveTimer.current = setTimeout(() => { void flushData(); }, delay);
    return () => { if (saveTimer.current !== null) { clearTimeout(saveTimer.current); saveTimer.current = null; } };
  }, [state, flushData]);

  useEffect(() => {
    const flush = () => { void flushData(); };
    const hidden = () => { if (document.hidden) flush(); };
    const beforeUnload = (event: BeforeUnloadEvent) => {
      flush();
      if (dirtyRef.current || replacingRef.current) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [flushData]);

  useEffect(() => {
    let disposed = false;
    let reading = false;
    let again = false;
    const external = async (announcedRevision?: number) => {
      if (disposed || replacingRef.current || closingRef.current) return;
      if (announcedRevision !== undefined && Number.isSafeInteger(announcedRevision) && announcedRevision <= revisionRef.current) return;
      if (reading) { again = true; return; }
      reading = true;
      try {
        const currentRepo = repositoryRef.current;
        const backend = currentRepo?.backend;
        const stored = await (backend?.readIfChanged ? backend.readIfChanged(revisionRef.current) : backend?.read());
        if (disposed || replacingRef.current || closingRef.current || !stored || stored.revision <= revisionRef.current) return;
        if (stored.writer === currentRepo?.writerId) return;
        if (dirtyRef.current && (!initialWritePending.current || localEdits.current)) throw new StorageConflict();
        acceptStored(stored.data, stored.revision, stored.savedAt);
      } catch (error) {
        if (disposed) return;
        setSaveStatus(error instanceof StorageConflict ? 'conflict' : 'failed');
        blockedRef.current = true;
        setStorageBlocked(true);
        if (!(error instanceof StorageConflict)) await captureRecoveryRaw();
        if (disposed) return;
        setStorageError(error instanceof Error ? error.message : tr("다른 창의 저장 데이터를 읽지 못했어요."));
      } finally {
        reading = false;
        if (again && !disposed) { again = false; void external(); }
      }
    };
    const remove = repositoryRef.current?.subscribe((revision) => { void external(revision); });
    const focus = () => { void external(); };
    window.addEventListener('focus', focus);
    return () => { disposed = true; remove?.(); window.removeEventListener('focus', focus); };
  }, [acceptStored, activeRepository, captureRecoveryRaw]);

  return { state, getState, dispatch, replacing: replacing || closing, storageError, recoveryRaw, storageBlocked, saveStatus, lastSavedAt,
    flushData, prepareClose, finishClose, retrySave, replaceData, restoreBackup, loadLatest };
}
