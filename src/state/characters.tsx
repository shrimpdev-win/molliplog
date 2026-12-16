import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '../lib/native';
import { registerCloseFlush } from '../lib/closeFlush';
import { CharacterRepository } from '../lib/characterStore';
import { createCharacterIconUpdater, renderBuiltinCharacterIcon, renderCharacterIcon } from '../lib/characterIcon';
import { characterClock } from '../lib/characterClock';
import { isDesktopApp } from '../lib/platform';
import { BUILTIN_CHARACTER_KEY, readBuiltinCharacter, writeBuiltinCharacter, type BuiltinCharacterId } from './builtinCharacter';
import { EMPTY_LIBRARY, validateCharacterPack, type CharacterImage, type CharacterLibrary, type CharacterPack } from './character';

interface CharactersValue {
  library: CharacterLibrary;
  builtinId: BuiltinCharacterId;
  loading: boolean;
  saving: boolean;
  error: string | null;
  storageError: string | null;
  usageBytes: number;
  savePack: (pack: CharacterPack, blobs: Map<string, Blob>, activate: boolean, expected?: CharacterPack) => Promise<boolean>;
  selectPack: (id: string | null) => Promise<boolean>;
  selectBuiltin: (id: BuiltinCharacterId) => Promise<boolean>;
  deletePack: (id: string) => Promise<boolean>;
  readImage: (id: string) => Promise<Blob>;
  imageUrl: (image: CharacterImage) => Promise<string>;
  /** Already decoded URL for this image, if any (synchronous, for the first paint). */
  peekUrl: (image: CharacterImage) => string | undefined;
  reload: () => Promise<void>;
}
export async function decodeImage(url: string, image: CharacterImage) {
  const probe = new Image();
  probe.src = url;
  await probe.decode();
  if (probe.naturalWidth !== image.width || probe.naturalHeight !== image.height) throw new Error(tr("캐릭터 그림 크기가 달라요."));
}

const CharactersContext = createContext<CharactersValue | null>(null);
export const useOptionalCharacters = () => useContext(CharactersContext);
export function useCharacters() {
  const value = useOptionalCharacters();
  if (!value) throw new Error(tr("CharacterProvider 안에서 캐릭터를 사용할 수 있어요."));
  return value;
}

export function CharacterProvider({ children }: { children: ReactNode }) {
  useLocale();
  const [library, setLibrary] = useState<CharacterLibrary>(EMPTY_LIBRARY);
  const [builtinId, setBuiltinId] = useState<BuiltinCharacterId>(readBuiltinCharacter);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [iconError, setIconError] = useState<string | null>(null);
  const updateIcon = useMemo(() => createCharacterIconUpdater(rgba => invoke('update_character_icon', { rgba })), []);
  const libraryRef = useRef(library);
  const repository = useRef<CharacterRepository | null>(null);
  const readable = useRef(false);
  const mounted = useRef(false);
  const generation = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const channel = useRef<BroadcastChannel | null>(null);
  const urls = useRef(new Map<string, { promise: Promise<string>; url?: string }>());

  const releaseUrls = useCallback(() => {
    for (const entry of urls.current.values()) if (entry.url) URL.revokeObjectURL(entry.url);
    urls.current.clear();
  }, []);
  const accept = useCallback((next: CharacterLibrary) => {
    // Image ids never change content, so URLs for the active character's images stay valid.
    // Keeping them lets every view draw it immediately instead of flashing Molly; others are released.
    const active = next.packs.find((pack) => pack.id === next.activeId);
    const kept = new Set(active?.images.map((image) => image.id));
    for (const [id, entry] of urls.current) {
      if (kept.has(id)) continue;
      if (entry.url) URL.revokeObjectURL(entry.url);
      urls.current.delete(id);
    }
    libraryRef.current = next;
    setLibrary(next);
    readable.current = true;
    setError(null);
  }, []);

  const reload = useCallback(async () => {
    const started = generation.current;
    const active = () => mounted.current && generation.current === started;
    const operation = async () => {
      if (!active()) return;
      try {
        if (!repository.current) {
          const opened = await CharacterRepository.open();
          if (!active()) { opened.close(); return; }
          repository.current = opened;
        }
        const next = await repository.current.load();
        if (active()) accept(next);
      }
      catch (reason) { if (active()) setError(reason instanceof Error ? reason.message : tr("캐릭터 보관함을 읽지 못했어요.")); }
    };
    const pending = queue.current.then(operation, operation);
    queue.current = pending;
    await pending;
  }, [accept]);

  useEffect(() => {
    let disposed = false;
    mounted.current = true;
    generation.current += 1;
    const external = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('molliplog-characters');
    channel.current = external;
    const syncExternal = () => {
      setBuiltinId(readBuiltinCharacter());
      void reload();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === BUILTIN_CHARACTER_KEY) setBuiltinId(readBuiltinCharacter());
    };
    external?.addEventListener('message', syncExternal);
    window.addEventListener('storage', onStorage);
    // Startup, broadcasts and retries share one queue and one repository connection.
    void reload().finally(() => { if (!disposed) setLoading(false); });
    return () => {
      disposed = true; mounted.current = false; readable.current = false;
      window.removeEventListener('storage', onStorage);
      external?.close();
      if (channel.current === external) channel.current = null;
      repository.current?.close();
      repository.current = null;
      releaseUrls();
    };
  }, [accept, releaseUrls, reload]);

  const needsNativeClock = library.packs.length > 0 || builtinId === 'pixel';
  useEffect(() => {
    if (!isDesktopApp || !needsNativeClock) return;
    let disposed = false;
    let refreshing = false;
    let queued = false;
    const removers: (() => void)[] = [];
    const refresh = async () => {
      if (refreshing) { queued = true; return; }
      refreshing = true;
      try {
        do {
          queued = false;
          const win = getCurrentWindow();
          const [visible, minimized] = await Promise.all([win.isVisible(), win.isMinimized()]);
          if (!disposed) characterClock.setNativeVisible(visible && !minimized);
        } while (queued && !disposed);
      } catch { /* Document visibility remains the fallback. */ }
      finally { refreshing = false; }
    };
    const changed = () => { void refresh(); };
    window.addEventListener('molliplog:visibility', changed);
    window.addEventListener('focus', changed);
    document.addEventListener('visibilitychange', changed);
    void (async () => {
      for (const remove of await Promise.all([getCurrentWindow().onFocusChanged(changed), getCurrentWindow().onResized(changed), listen('character-visibility', changed)])) {
        if (disposed) remove(); else removers.push(remove);
      }
    })().catch(() => {});
    changed();
    const interval = window.setInterval(changed, 15_000);
    return () => {
      disposed = true; removers.forEach((remove) => remove()); window.clearInterval(interval);
      window.removeEventListener('molliplog:visibility', changed); window.removeEventListener('focus', changed);
      document.removeEventListener('visibilitychange', changed);
      characterClock.setNativeVisible(true);
    };
  }, [needsNativeClock]);

  const update = useCallback((makeNext: (current: CharacterLibrary) => CharacterLibrary, blobs = new Map<string, Blob>()) => {
    const operation = async () => {
      if (!repository.current || !readable.current) { setError(tr("캐릭터 보관함을 먼저 다시 불러와 주세요.")); return false; }
      setSaving(true);
      try {
        const next = makeNext(libraryRef.current);
        await repository.current.commit(next, blobs);
        if (mounted.current) { accept(next); channel.current?.postMessage('changed'); }
        return true;
      } catch (reason) {
        if (mounted.current) setError(reason instanceof Error ? reason.message : tr("캐릭터를 저장하지 못했어요. 기존 캐릭터는 유지돼요."));
        return false;
      } finally { if (mounted.current) setSaving(false); }
    };
    const pending = queue.current.then(operation, operation);
    queue.current = pending;
    return pending;
  }, [accept]);

  const savePack = useCallback((pack: CharacterPack, blobs: Map<string, Blob>, activate: boolean, expected?: CharacterPack) => update((current) => {
    const checked = validateCharacterPack(pack);
    const found = current.packs.find((item) => item.id === checked.id);
    if (expected ? expected.id !== checked.id || !found || JSON.stringify(found) !== JSON.stringify(validateCharacterPack(expected)) : !!found) {
      throw new Error(tr("다른 창에서 이 캐릭터를 고치거나 지웠어요. 편집 창을 닫고 최신 캐릭터를 다시 열어 주세요."));
    }
    return { ...current, activeId: activate ? checked.id : current.activeId,
      packs: found ? current.packs.map((item) => item.id === checked.id ? checked : item) : [...current.packs, checked] };
  }, blobs), [update]);
  const selectPack = useCallback((id: string | null) => update((current) => ({ ...current, activeId: id })), [update]);
  const selectBuiltin = useCallback(async (id: BuiltinCharacterId) => {
    if (libraryRef.current.activeId !== null) {
      const ok = await selectPack(null);
      if (!ok) return false;
    }
    writeBuiltinCharacter(id);
    setBuiltinId(id);
    channel.current?.postMessage('changed');
    return true;
  }, [selectPack]);
  const deletePack = useCallback((id: string) => update((current) => ({ ...current,
    activeId: current.activeId === id ? null : current.activeId, packs: current.packs.filter((pack) => pack.id !== id) })), [update]);
  const readImage = useCallback(async (id: string) => {
    if (!repository.current) throw new Error(tr("캐릭터 보관함을 불러오는 중이에요."));
    return repository.current.readImage(id);
  }, []);
  const imageUrl = useCallback((image: CharacterImage) => {
    const existing = urls.current.get(image.id);
    if (existing) return existing.promise;
    const entry: { promise: Promise<string>; url?: string } = { promise: Promise.resolve('') };
    entry.promise = readImage(image.id).then(async (blob) => {
      if (urls.current.get(image.id) !== entry) throw new Error(tr("캐릭터 선택이 바뀌었어요."));
      const url = URL.createObjectURL(blob);
      try { await decodeImage(url, image); }
      catch (reason) { URL.revokeObjectURL(url); throw reason; }
      if (urls.current.get(image.id) !== entry) { URL.revokeObjectURL(url); throw new Error(tr("캐릭터 선택이 바뀌었어요.")); }
      entry.url = url;
      return url;
    });
    entry.promise.catch(() => { if (urls.current.get(image.id) === entry) urls.current.delete(image.id); });
    urls.current.set(image.id, entry);
    return entry.promise;
  }, [readImage]);
  const peekUrl = useCallback((image: CharacterImage) => urls.current.get(image.id)?.url, []);

  useEffect(() => {
    if (!isDesktopApp || loading) return;
    setIconError(null);
    const pack = library.packs.find(pack => pack.id === library.activeId);
    return updateIcon(() => pack ? renderCharacterIcon(pack, imageUrl) : renderBuiltinCharacterIcon(builtinId), setIconError).cancel;
  }, [library, builtinId, loading, imageUrl, updateIcon]);

  // Warm only images used by an active mood, with bounded decoding concurrency.
  // Unused imported sheets remain on disk until explicitly requested.
  useEffect(() => {
    const active = library.packs.find((pack) => pack.id === library.activeId);
    if (!active) return;
    let disposed = false;
    const used = new Set(Object.values(active.states).map(clip => clip.imageId));
    const pending = active.images.filter(image => used.has(image.id));
    const warm = async () => {
      while (!disposed && pending.length) await imageUrl(pending.shift()!).catch(() => {});
    };
    void warm(); void warm();
    return () => { disposed = true; };
  }, [library, imageUrl]);

  useEffect(() => registerCloseFlush(() => queue.current.then(() => undefined, () => undefined)), []);

  const value = useMemo<CharactersValue>(() => ({ library, builtinId, loading, saving, error: error ?? iconError, storageError: error,
    usageBytes: library.packs.reduce((sum, pack) => sum + pack.images.reduce((bytes, image) => bytes + image.bytes, 0), 0),
    savePack, selectPack, selectBuiltin, deletePack, readImage, imageUrl, peekUrl, reload,
  }), [library, builtinId, loading, saving, error, iconError, savePack, selectPack, selectBuiltin, deletePack, readImage, imageUrl, peekUrl, reload]);
  return <CharactersContext.Provider value={value}>{children}</CharactersContext.Provider>;
}
