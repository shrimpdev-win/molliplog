import { registerCloseFlush } from '../lib/closeFlush';
import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  addBackgroundImage,
  BACKGROUND_LIMITS,
  backgroundStorage,
  DEFAULT_BACKGROUND,
  loadBackgroundImage,
  loadBackgroundStore,
  normalizeBackground,
  prepareBackgroundAsset,
  removeBackgroundImage,
  saveBackgroundPrefs,
  type BackgroundImageMeta,
  type BackgroundPrefs,
  type BackgroundStoreSnapshot,
  type PreparedBackgroundAsset,
} from '../lib/background';
import { uid } from '../lib/util';

const BACKGROUND_CHANNEL = 'molliplog-background';
const SLIDER_DEBOUNCE_MS = 120;
const SLIDER_KEYS = new Set(['brightness', 'opacity', 'imageStrength', 'shade']);

export type BackgroundViewState = {
  prefs: BackgroundPrefs;
  gallery: BackgroundImageMeta[];
  activeImageId: string | null;
  url: string;
  thumbnails: Record<string, string>;
  totalBytes: number;
  ready: boolean;
  readable: boolean;
  busy: boolean;
  error: string;
};

export type BackgroundControllerDeps = {
  loadStore?: typeof loadBackgroundStore;
  loadImage?: typeof loadBackgroundImage;
  savePrefs?: typeof saveBackgroundPrefs;
  addImage?: typeof addBackgroundImage;
  removeImage?: typeof removeBackgroundImage;
  prepareAsset?: typeof prepareBackgroundAsset;
  legacyStorage?: typeof backgroundStorage;
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
  createChannel?: (name: string) => BroadcastChannel | null;
  debounceMs?: number;
};

export type BackgroundUploadResult = {
  added: number;
  failures: Array<{ name: string; reason: string }>;
};

export type BackgroundController = {
  getState: () => BackgroundViewState;
  subscribe: (listener: () => void) => () => void;
  start: () => void;
  dispose: () => void;
  reload: () => Promise<void>;
  flush: () => Promise<void>;
  change: (patch: Partial<BackgroundPrefs>, image?: Blob | null) => Promise<void>;
  selectImage: (id: string) => Promise<void>;
  upload: (files: File | File[]) => Promise<BackgroundUploadResult>;
  removeImage: (id?: string) => Promise<void>;
  reset: () => Promise<void>;
};

function defaultCreateChannel(name: string): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  try {
    return new BroadcastChannel(name);
  } catch {
    return null;
  }
}

function isSliderOnlyPatch(patch: Partial<BackgroundPrefs>, image?: Blob | null): boolean {
  if (image !== undefined) return false;
  const keys = Object.keys(patch).filter(key => patch[key as keyof BackgroundPrefs] !== undefined);
  return keys.length > 0 && keys.every(key => SLIDER_KEYS.has(key));
}

function sameThumbMap(a: Record<string, string>, b: Record<string, string>): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every(key => a[key] === b[key]);
}

export function createBackgroundController(deps: BackgroundControllerDeps = {}): BackgroundController {
  const loadStore = deps.loadStore ?? loadBackgroundStore;
  const loadImage = deps.loadImage ?? loadBackgroundImage;
  const savePrefs = deps.savePrefs ?? saveBackgroundPrefs;
  const addImage = deps.addImage ?? addBackgroundImage;
  const removeImageFn = deps.removeImage ?? removeBackgroundImage;
  const prepareAsset = deps.prepareAsset ?? prepareBackgroundAsset;
  const legacyStorage = deps.legacyStorage ?? backgroundStorage;
  const createUrl = deps.createObjectURL ?? (blob => URL.createObjectURL(blob));
  const revokeUrl = deps.revokeObjectURL ?? (url => URL.revokeObjectURL(url));
  const openChannel = deps.createChannel ?? defaultCreateChannel;
  const debounceMs = deps.debounceMs ?? SLIDER_DEBOUNCE_MS;

  const senderId = uid();
  const listeners = new Set<() => void>();
  const thumbCache = new Map<string, string>();
  let fullCache: { id: string | null; url: string } = { id: null, url: '' };

  let state: BackgroundViewState = {
    prefs: DEFAULT_BACKGROUND,
    gallery: [],
    activeImageId: null,
    url: '',
    thumbnails: {},
    totalBytes: 0,
    ready: false,
    readable: false,
    busy: false,
    error: '',
  };

  let persistedPrefs: BackgroundPrefs = DEFAULT_BACKGROUND;
  let revision = 0;
  let mutationEpoch = 0;
  let pendingWrites = 0;
  let pendingSliderCommit = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingSliderResolvers: Array<() => void> = [];
  let queue: Promise<unknown> = Promise.resolve();
  let active = false;
  let sessionToken = 0;
  let channel: BroadcastChannel | null = null;
  let removeWindowListeners: (() => void) | null = null;

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const setState = (patch: Partial<BackgroundViewState>) => {
    state = { ...state, ...patch };
    notify();
  };

  const broadcast = (nextRevision: number) => {
    if (nextRevision > revision) revision = nextRevision;
    try {
      channel?.postMessage({ sender: senderId, revision });
    } catch {
      /* Ignore closed or unsupported channels */
    }
  };

  const clearDebounce = () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  };

  const resolveSliderWaiters = () => {
    if (!pendingSliderResolvers.length) return;
    const waiters = pendingSliderResolvers;
    pendingSliderResolvers = [];
    for (const resolve of waiters) resolve();
  };

  const revokeAllUrls = () => {
    if (fullCache.url) {
      revokeUrl(fullCache.url);
    }
    fullCache = { id: null, url: '' };
    for (const url of thumbCache.values()) {
      revokeUrl(url);
    }
    thumbCache.clear();
  };

  const syncThumbUrls = (gallery: BackgroundImageMeta[], blobs: Record<string, Blob>): Record<string, string> => {
    const validIds = new Set(gallery.map(item => item.id));
    for (const [id, url] of thumbCache.entries()) {
      if (!validIds.has(id)) {
        revokeUrl(url);
        thumbCache.delete(id);
      }
    }
    const nextMap: Record<string, string> = {};
    for (const item of gallery) {
      let existing = thumbCache.get(item.id);
      if (!existing && blobs[item.id]) {
        existing = createUrl(blobs[item.id]);
        thumbCache.set(item.id, existing);
      }
      if (existing) nextMap[item.id] = existing;
    }
    return sameThumbMap(state.thumbnails, nextMap) ? state.thumbnails : nextMap;
  };

  const syncFullUrl = (activeId: string | null, blob?: Blob, forceReplace = false): string => {
    if (!activeId) {
      if (fullCache.url) revokeUrl(fullCache.url);
      fullCache = { id: null, url: '' };
      return '';
    }
    if (!forceReplace && fullCache.id === activeId && fullCache.url) {
      return fullCache.url;
    }
    if (blob) {
      const nextUrl = createUrl(blob);
      if (fullCache.url) revokeUrl(fullCache.url);
      fullCache = { id: activeId, url: nextUrl };
      return nextUrl;
    }
    if (fullCache.id !== activeId) {
      if (fullCache.url) revokeUrl(fullCache.url);
      fullCache = { id: activeId, url: '' };
    }
    return fullCache.url;
  };

  const applySnapshot = (snapshot: BackgroundStoreSnapshot, forceReplaceFull = false) => {
    const activeId = snapshot.prefs.activeImageId && snapshot.gallery.some(item => item.id === snapshot.prefs.activeImageId)
      ? snapshot.prefs.activeImageId
      : snapshot.gallery[0]?.id ?? null;
    const thumbnails = syncThumbUrls(snapshot.gallery, snapshot.thumbnails);
    const url = syncFullUrl(activeId, snapshot.activeImage, forceReplaceFull);
    const totalBytes = snapshot.gallery.reduce((sum, item) => sum + item.bytes, 0);
    persistedPrefs = snapshot.prefs;
    revision = Math.max(revision, snapshot.prefs.revision ?? 0);
    setState({
      prefs: snapshot.prefs,
      gallery: snapshot.gallery,
      activeImageId: activeId,
      url,
      thumbnails,
      totalBytes,
      ready: true,
      readable: true,
      error: '',
    });
  };

  const enqueue = <T,>(task: () => Promise<T>): Promise<T> => {
    const next = queue.catch(() => undefined).then(task);
    queue = next.catch(() => undefined);
    return next;
  };

  const loadFromStore = (isInitialOrReload: boolean): Promise<void> => {
    const token = sessionToken;
    const epoch = mutationEpoch;
    return enqueue(async () => {
      if (!active || token !== sessionToken) return;
      if (!isInitialOrReload && (pendingWrites > 0 || pendingSliderCommit || state.busy)) return;
      try {
        const snapshot = await loadStore();
        if (!active || token !== sessionToken) return;
        if (!isInitialOrReload && (mutationEpoch !== epoch || pendingWrites > 0 || pendingSliderCommit)) return;
        const remoteRev = snapshot.prefs.revision ?? 0;
        if (!isInitialOrReload && remoteRev < revision) return;
        applySnapshot(snapshot);
      } catch {
        if (!active || token !== sessionToken) return;
        if (isInitialOrReload) {
          setState({
            ready: true,
            readable: false,
            error: tr("저장한 배경을 읽지 못했어요. 다시 열어 주세요."),
          });
        }
      }
    });
  };

  const commitPrefsNow = (targetPrefs: BackgroundPrefs, ensureImageId?: string | null): Promise<void> => {
    pendingWrites += 1;
    const commitTarget = targetPrefs;
    return enqueue(async () => {
      try {
        let loadedBlob: Blob | undefined;
        if (ensureImageId && (fullCache.id !== ensureImageId || !fullCache.url)) {
          loadedBlob = await loadImage(ensureImageId);
          if (!loadedBlob) {
            throw new Error(tr("선택한 배경 이미지를 찾을 수 없어요. 다시 불러와 주세요."));
          }
        }
        const saved = await savePrefs(commitTarget);
        persistedPrefs = saved;
        revision = Math.max(revision, saved.revision ?? 0);
        if (active) {
          const patch: Partial<BackgroundViewState> = {};
          if (state.prefs === commitTarget) {
            patch.prefs = saved;
            patch.error = '';
          }
          if (ensureImageId !== undefined) {
            patch.activeImageId = ensureImageId;
            if (loadedBlob || ensureImageId === null) {
              patch.url = syncFullUrl(ensureImageId, loadedBlob);
            }
          }
          if (Object.keys(patch).length > 0) setState(patch);
        }
        broadcast(saved.revision ?? revision + 1);
      } catch {
        if (active && state.prefs === commitTarget) {
          setState({
            prefs: persistedPrefs,
            activeImageId: persistedPrefs.activeImageId ?? state.gallery[0]?.id ?? null,
            error: tr("배경을 저장하지 못했어요. 저장 공간을 확인한 뒤 다시 선택해 주세요."),
          });
        } else if (active) {
          setState({ error: tr("배경을 저장하지 못했어요. 저장 공간을 확인한 뒤 다시 선택해 주세요.") });
        }
      } finally {
        pendingWrites = Math.max(0, pendingWrites - 1);
      }
    });
  };

  const flush = (): Promise<void> => {
    if (!pendingSliderCommit) {
      resolveSliderWaiters();
      return queue.then(() => undefined);
    }
    clearDebounce();
    pendingSliderCommit = false;
    const target = state.prefs;
    const commit = commitPrefsNow(target).finally(() => resolveSliderWaiters());
    return commit;
  };

  const guardWritable = (): boolean => {
    if (state.readable) return true;
    if (!state.error) {
      setState({ error: tr("저장한 배경을 읽지 못했어요. 다시 열어 주세요.") });
    }
    return false;
  };

  const removeImage = (targetId?: string): Promise<void> => {
    if (!guardWritable()) return Promise.resolve();
    const id = targetId ?? state.activeImageId;
    if (!id) return Promise.resolve();
    clearDebounce();
    pendingSliderCommit = false;
    resolveSliderWaiters();
    mutationEpoch += 1;
    pendingWrites += 1;
    setState({ error: '' });
    return enqueue(async () => {
      try {
        const snapshot = await removeImageFn(id);
        if (active) applySnapshot(snapshot);
        broadcast(snapshot.prefs.revision ?? revision + 1);
      } catch {
        if (active) setState({ error: tr("배경을 저장하지 못했어요. 저장 공간을 확인한 뒤 다시 선택해 주세요.") });
      } finally {
        pendingWrites = Math.max(0, pendingWrites - 1);
      }
    });
  };

  const change = (patch: Partial<BackgroundPrefs>, image?: Blob | null): Promise<void> => {
    if (!guardWritable()) return Promise.resolve();

    if (image === null) {
      const targetId = state.activeImageId;
      if (targetId) {
        return removeImage(targetId).then(() => {
          const restPatch: Partial<BackgroundPrefs> = { ...patch };
          delete restPatch.activeImageId;
          if (Object.keys(restPatch).length > 0 && state.readable) {
            const next = normalizeBackground({ ...state.prefs, ...restPatch });
            if (JSON.stringify(next) !== JSON.stringify(state.prefs)) {
              setState({ prefs: next });
              return commitPrefsNow(next);
            }
          }
          return undefined;
        });
      }
    }

    if (image instanceof Blob) {
      clearDebounce();
      pendingSliderCommit = false;
      resolveSliderWaiters();
      mutationEpoch += 1;
      pendingWrites += 1;
      const next = normalizeBackground({ ...state.prefs, ...patch });
      setState({ prefs: next, error: '' });
      return enqueue(async () => {
        try {
          await legacyStorage({ prefs: next, image });
          const snapshot = await loadStore();
          if (active) applySnapshot(snapshot, true);
          broadcast(snapshot.prefs.revision ?? revision + 1);
        } catch {
          if (active) {
            setState({
              prefs: persistedPrefs,
              error: tr("배경을 저장하지 못했어요. 저장 공간을 확인한 뒤 다시 선택해 주세요."),
            });
          }
        } finally {
          pendingWrites = Math.max(0, pendingWrites - 1);
        }
      });
    }

    mutationEpoch += 1;
    const nextActiveId = patch.activeImageId !== undefined
      ? (patch.activeImageId || null)
      : (state.prefs.activeImageId ?? state.activeImageId);
    const next = normalizeBackground({
      ...state.prefs,
      ...patch,
      activeImageId: nextActiveId ?? undefined,
    });
    setState({
      prefs: next,
      activeImageId: next.activeImageId ?? state.gallery[0]?.id ?? null,
      error: '',
    });

    if (isSliderOnlyPatch(patch, image)) {
      pendingSliderCommit = true;
      clearDebounce();
      return new Promise<void>(resolve => {
        pendingSliderResolvers.push(resolve);
        debounceTimer = setTimeout(() => {
          void flush();
        }, debounceMs);
      });
    }

    clearDebounce();
    pendingSliderCommit = false;
    resolveSliderWaiters();
    const needLoadId = next.preset === 'image' ? (next.activeImageId ?? state.gallery[0]?.id ?? null) : undefined;
    return commitPrefsNow(next, needLoadId);
  };

  const selectImage = (id: string): Promise<void> => {
    if (!guardWritable()) return Promise.resolve();
    if (!state.gallery.some(item => item.id === id)) return Promise.resolve();
    return change({ preset: 'image', activeImageId: id });
  };

  const upload = async (input: File | File[]): Promise<BackgroundUploadResult> => {
    if (!guardWritable()) return { added: 0, failures: [] };
    const files = Array.isArray(input) ? input : [input];
    if (files.length === 0) return { added: 0, failures: [] };

    clearDebounce();
    if (pendingSliderCommit) await flush();

    setState({ busy: true, error: '' });
    let addedCount = 0;
    const failures: Array<{ name: string; reason: string }> = [];

    try {
      for (const file of files) {
        let asset: PreparedBackgroundAsset;
        try {
          asset = await prepareAsset(file);
        } catch (reason) {
          failures.push({
            name: file.name || 'image',
            reason: reason instanceof Error ? reason.message : tr("이미지를 준비하지 못했어요."),
          });
          continue;
        }

        mutationEpoch += 1;
        pendingWrites += 1;
        try {
          const added = await enqueue(() => addImage(asset, { activate: true, prefs: state.prefs }));
          addedCount += 1;
          if (active) {
            const thumbMap = syncThumbUrls(added.gallery, { [added.meta.id]: added.thumb });
            const nextUrl = syncFullUrl(added.meta.id, added.activeImage, true);
            const totalBytes = added.gallery.reduce((sum, item) => sum + item.bytes, 0);
            persistedPrefs = added.prefs;
            revision = Math.max(revision, added.prefs.revision ?? 0);
            setState({
              prefs: added.prefs,
              gallery: added.gallery,
              activeImageId: added.meta.id,
              url: nextUrl,
              thumbnails: thumbMap,
              totalBytes,
            });
          }
          broadcast(added.prefs.revision ?? revision + 1);
        } catch (reason) {
          failures.push({
            name: file.name || asset.name,
            reason: reason instanceof Error ? reason.message : tr("배경을 저장하지 못했어요."),
          });
        } finally {
          pendingWrites = Math.max(0, pendingWrites - 1);
        }
      }

      if (active && failures.length > 0) {
        if (files.length === 1) {
          setState({ error: failures[0].reason });
        } else {
          const detail = failures.map(item => `${item.name} (${item.reason})`).join(', ');
          const summary = addedCount > 0
            ? tr("{0}장을 추가했지만 {1}장은 불러오지 못했어요: {2}", addedCount, failures.length, detail)
            : tr("{0}장을 불러오지 못했어요: {1}", failures.length, detail);
          setState({ error: summary });
        }
      }
      return { added: addedCount, failures };
    } finally {
      if (active) setState({ busy: false });
    }
  };

  const reset = (): Promise<void> => {
    if (!guardWritable()) return Promise.resolve();
    clearDebounce();
    pendingSliderCommit = false;
    resolveSliderWaiters();
    mutationEpoch += 1;
    const next = normalizeBackground({
      ...DEFAULT_BACKGROUND,
      activeImageId: state.activeImageId ?? undefined,
    });
    setState({ prefs: next, error: '' });
    return commitPrefsNow(next);
  };

  const reload = (): Promise<void> => {
    if (!active) return Promise.resolve();
    setState({ error: '' });
    return loadFromStore(true);
  };

  let removeCloseFlush: (() => void) | null = null;
  const start = () => {
    if (active) return;
    active = true;
    sessionToken += 1;
    removeCloseFlush = registerCloseFlush(() => flush());

    channel = openChannel(BACKGROUND_CHANNEL);
    if (channel) {
      channel.onmessage = event => {
        const payload = event.data as { sender?: string; revision?: number } | null;
        if (!payload || payload.sender === senderId) return;
        if (typeof payload.revision === 'number' && payload.revision <= revision) return;
        void loadFromStore(false);
      };
    }

    if (typeof window !== 'undefined') {
      const onFocus = () => {
        if (!active || !state.ready || !state.readable || state.busy || pendingWrites > 0 || pendingSliderCommit) return;
        void loadFromStore(false);
      };
      const onPageHide = () => {
        void flush();
      };
      window.addEventListener('focus', onFocus);
      window.addEventListener('pagehide', onPageHide);
      removeWindowListeners = () => {
        window.removeEventListener('focus', onFocus);
        window.removeEventListener('pagehide', onPageHide);
      };
    }

    void loadFromStore(true);
  };

  const dispose = () => {
    if (!active) return;
    if (pendingSliderCommit) {
      clearDebounce();
      pendingSliderCommit = false;
      const target = state.prefs;
      void enqueue(() => savePrefs(target)).catch(() => undefined).finally(() => resolveSliderWaiters());
    } else {
      clearDebounce();
      resolveSliderWaiters();
    }
    active = false;
    sessionToken += 1;
    removeCloseFlush?.();
    removeCloseFlush = null;
    removeWindowListeners?.();
    removeWindowListeners = null;
    try {
      channel?.close();
    } catch {
      /* Ignore already closed channel */
    }
    channel = null;
    revokeAllUrls();
    state = { ...state, url: '', thumbnails: {} };
  };

  return {
    getState: () => state,
    subscribe: listener => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start,
    dispose,
    reload,
    flush,
    change,
    selectImage,
    upload,
    removeImage,
    reset,
  };
}

function useBackgroundState() {
  const controllerRef = useRef<BackgroundController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createBackgroundController();
  }
  const controller = controllerRef.current;
  const [snapshot, setSnapshot] = useState<BackgroundViewState>(() => controller.getState());

  useEffect(() => {
    const unsubscribe = controller.subscribe(() => setSnapshot(controller.getState()));
    controller.start();
    setSnapshot(controller.getState());
    return () => {
      unsubscribe();
      controller.dispose();
    };
  }, [controller]);

  return {
    ...snapshot,
    maxImages: BACKGROUND_LIMITS.maxImages,
    maxTotalBytes: BACKGROUND_LIMITS.maxTotalBytes,
    change: controller.change,
    selectImage: controller.selectImage,
    upload: controller.upload,
    removeImage: controller.removeImage,
    reset: controller.reset,
    reload: controller.reload,
  };
}

const BackgroundContext = createContext<ReturnType<typeof useBackgroundState> | null>(null);

export function BackgroundProvider({ children }: { children: ReactNode }) {
  useLocale();
  const value = useBackgroundState();
  return <BackgroundContext.Provider value={value}>{children}</BackgroundContext.Provider>;
}

export function useBackground() {
  const value = useContext(BackgroundContext);
  if (!value) throw new Error('BackgroundProvider missing');
  return value;
}
