import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { registerCloseFlush } from '../lib/closeFlush';
import { SoundRepository } from '../lib/soundStore';
import { createSoundPlayer } from '../lib/soundPlayer';
import { onSoundEvent } from '../lib/soundEvents';
import { playBuiltinCue, stopChime, unlockAudio } from '../lib/sound';
import { COMPLETION_SOUNDS, cueFor, emptySoundLibrary, type SoundEvent, type SoundLibrary, type SoundPack } from './sound-pack';

function packsEqual(a: SoundPack, b: SoundPack): boolean {
  if (a === b) return true;
  if (a.id !== b.id || a.name !== b.name || a.clips.length !== b.clips.length) return false;
  for (let i = 0; i < a.clips.length; i++) {
    const ca = a.clips[i], cb = b.clips[i];
    if (ca === cb) continue;
    if (ca.id !== cb.id || ca.name !== cb.name || ca.mime !== cb.mime || ca.bytes !== cb.bytes
      || ca.duration !== cb.duration || ca.data !== cb.data) return false;
  }
  const aKeys = Object.keys(a.cues) as SoundEvent[];
  const bKeys = Object.keys(b.cues) as SoundEvent[];
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    const qa = a.cues[key], qb = b.cues[key];
    if (!qa || !qb) return false;
    if (qa.clipId !== qb.clipId || qa.start !== qb.start || qa.end !== qb.end || qa.volume !== qb.volume) return false;
  }
  return true;
}

function librariesSamePacks(a: SoundPack[], b: SoundPack[]): boolean {
  return a === b || (a.length === b.length && a.every((pack, index) => packsEqual(pack, b[index])));
}

function useSoundLibrary() {
  const [library, setLibrary] = useState(emptySoundLibrary);
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [eventPlaying, setEventPlaying] = useState(false);
  const [loopPlaying, setLoopPlaying] = useState(false);
  const current = useRef(library);
  const repository = useRef<SoundRepository | null>(null);
  const writable = useRef(false);
  const readyRef = useRef(false);
  const pendingEvent = useRef<SoundEvent | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const channel = useRef<BroadcastChannel | null>(null);
  const alive = useRef(false);
  const initialized = useRef(false);
  const pendingLoads = useRef(0);
  const pendingSaves = useRef(0);
  const [eventPlayer] = useState(createSoundPlayer);
  const [loopPlayer] = useState(createSoundPlayer);

  const playEvent = useCallback((lib: SoundLibrary, event: SoundEvent) => {
    const selected = cueFor(lib, event);
    if (!selected) return;
    if (selected.cue.clipId === 'builtin') {
      eventPlayer.stop();
      playBuiltinCue(event, lib.volume * selected.cue.volume);
    } else if (selected.clip) {
      stopChime();
      void eventPlayer.play(selected.clip, selected.cue, lib.volume);
    }
  }, [eventPlayer]);

  const accept = useCallback((next: SoundLibrary) => {
    const prev = current.current;
    const changed = !writable.current || prev.revision !== next.revision;
    if (changed) {
      current.current = next;
      setLibrary(next);
      const onlyVolumeChanged = writable.current
        && prev.enabled === next.enabled
        && prev.activeId === next.activeId
        && librariesSamePacks(prev.packs, next.packs);
      if (!next.enabled) {
        eventPlayer.stop();
        stopChime();
      } else if (onlyVolumeChanged) {
        eventPlayer.setVolume(next.volume);
        loopPlayer.setVolume(next.volume);
      } else {
        eventPlayer.stop();
      }
    }
    writable.current = true;
    setError(null);
  }, [eventPlayer, loopPlayer]);

  const loadLibrary = useCallback(async (silent: boolean) => {
    const trackLoading = !silent || !initialized.current;
    if (trackLoading) { pendingLoads.current += 1; setLoading(true); }
    const operation = async () => {
      try {
        if (repository.current?.isClosed) repository.current = null;
        const repo = repository.current ?? await SoundRepository.open();
        if (!alive.current) { repo.close(); return; }
        repository.current = repo;
        const next = silent && initialized.current ? await repo.loadIfChanged() : await repo.load();
        if (!alive.current) return;
        if (next !== null) accept(next);
        else setError(null);
        if (!readyRef.current) {
          readyRef.current = true;
          setReady(true);
          const queued = pendingEvent.current;
          pendingEvent.current = null;
          if (queued) playEvent(current.current, queued);
        }
      } catch (e) {
        writable.current = false;
        pendingEvent.current = null;
        if (repository.current?.isClosed) repository.current = null;
        if (alive.current) {
          setError(e instanceof Error ? e.message : String(e));
          if (!readyRef.current) {
            readyRef.current = true;
            setReady(true);
          }
        }
      } finally {
        initialized.current = true;
        if (trackLoading) pendingLoads.current = Math.max(0, pendingLoads.current - 1);
        if (alive.current && pendingLoads.current === 0) setLoading(false);
      }
    };
    const result = queue.current.then(operation, operation);
    queue.current = result.catch(() => {});
    await result;
  }, [accept, playEvent]);

  const reload = useCallback(() => loadLibrary(false), [loadLibrary]);

  useEffect(() => {
    alive.current = true;
    const unsubEvent = eventPlayer.subscribe(setEventPlaying);
    const unsubLoop = loopPlayer.subscribe(setLoopPlaying);
    void loadLibrary(false);
    try {
      channel.current = new BroadcastChannel('molliplog-sounds');
      channel.current.onmessage = () => void loadLibrary(true);
    } catch { /* Focus refresh still works. */ }
    const focus = () => void loadLibrary(true);
    window.addEventListener('focus', focus);
    const unlock = () => {
      unlockAudio();
      eventPlayer.unlock();
      loopPlayer.unlock();
    };
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
    const remove = onSoundEvent(event => {
      if (!readyRef.current) {
        pendingEvent.current = event;
        return;
      }
      if (!writable.current) {
        // Sound library storage failed to load: still preserve the built-in completion chime.
        if (COMPLETION_SOUNDS.includes(event)) playBuiltinCue(event, 1);
        return;
      }
      playEvent(current.current, event);
    });
    const removeCloseFlush = registerCloseFlush(() => queue.current.then(() => undefined, () => undefined));
    return () => {
      alive.current = false;
      removeCloseFlush();
      unsubEvent();
      unsubLoop();
      remove();
      channel.current?.close();
      channel.current = null;
      window.removeEventListener('focus', focus);
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
      void queue.current.finally(() => {
        if (!alive.current) {
          repository.current?.close();
          repository.current = null;
        }
      });
      void eventPlayer.dispose();
      void loopPlayer.dispose();
    };
  }, [loadLibrary, eventPlayer, loopPlayer, playEvent]);

  const update = useCallback(async (change: (current: SoundLibrary) => SoundLibrary): Promise<boolean> => {
    pendingSaves.current += 1;
    setSaving(true);
    const operation = async () => {
      try {
        if (repository.current?.isClosed) repository.current = null;
        if (!writable.current || !repository.current) {
          throw new Error(tr("사운드 목록을 다시 불러온 뒤 저장해 주세요."));
        }
        const next = await repository.current.save(change(current.current));
        if (alive.current) accept(next);
        channel.current?.postMessage(next.revision);
        return true;
      } catch (e) {
        if (alive.current) setError(e instanceof Error ? e.message : String(e));
        return false;
      } finally {
        pendingSaves.current = Math.max(0, pendingSaves.current - 1);
        if (alive.current && pendingSaves.current === 0) setSaving(false);
      }
    };
    const result = queue.current.then(operation, operation);
    queue.current = result.catch(() => {});
    return result;
  }, [accept]);

  const savePack = useCallback((pack: SoundPack, activate: boolean, original?: SoundPack) => update(v => {
    const index = v.packs.findIndex(p => p.id === pack.id);
    const existing = index >= 0 ? v.packs[index] : undefined;
    if (original ? original.id !== pack.id || !existing || !packsEqual(existing, original) : !!existing) {
      throw new Error(tr("다른 창에서 이 사운드팩을 고치거나 지웠어요. 편집 창을 닫고 최신 사운드팩을 다시 열어 주세요."));
    }
    const packs = index >= 0
      ? [...v.packs.slice(0, index), pack, ...v.packs.slice(index + 1)]
      : [...v.packs, pack];
    return { ...v, packs, activeId: activate ? pack.id : v.activeId };
  }), [update]);

  const setLiveVolume = useCallback((volume: number) => {
    eventPlayer.setVolume(volume);
    loopPlayer.setVolume(volume);
  }, [eventPlayer, loopPlayer]);

  const stopEvent = useCallback(() => {
    eventPlayer.stop();
    stopChime();
  }, [eventPlayer]);

  const stopAll = useCallback(() => {
    eventPlayer.stop();
    loopPlayer.stop();
    stopChime();
  }, [eventPlayer, loopPlayer]);

  return {
    library,
    ready,
    loading,
    saving,
    error,
    playing: eventPlaying || loopPlaying,
    eventPlaying,
    loopPlaying,
    reload,
    update,
    savePack,
    setLiveVolume,
    stopEvent,
    stopAll,
    loopPlayer,
  };
}

type SoundContextValue = ReturnType<typeof useSoundLibrary>;
const SoundContext = createContext<SoundContextValue | null>(null);
export const useOptionalSounds = () => useContext(SoundContext);
export function useSounds() { const value = useOptionalSounds(); if (!value) throw new Error('SoundProvider is required'); return value; }
export function SoundProvider({ children }: { children: ReactNode }) {
  useLocale();
  return <SoundContext.Provider value={useSoundLibrary()}>{children}</SoundContext.Provider>;
}
