import { audioBytes } from './soundImport';
import type { SoundClip, SoundCue } from '../state/sound-pack';

export type PlayOutcome = 'idle' | 'played' | 'cancelled' | 'failed';

const MAX_DECODE_CACHE = 10;

function defaultAudioContext(): AudioContext {
  const Constructor = globalThis.AudioContext ?? globalThis.webkitAudioContext;
  if (!Constructor) throw new Error('AudioContext unavailable');
  return new Constructor();
}

function clampVolume(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

function cacheKey(clip: SoundClip): string {
  const data = clip.data;
  if (data.length <= 128) return `${clip.id}:${clip.bytes}:${clip.duration}:${data}`;
  const mid = Math.floor(data.length / 2);
  return `${clip.id}:${clip.bytes}:${clip.duration}:${data.length}:${data.slice(0, 32)}:${data.slice(mid - 16, mid + 16)}:${data.slice(-32)}`;
}

/** One voice per channel; stale decodes/resumes cannot play after stop or selection changes. */
export function createSoundPlayer(factory: () => AudioContext = defaultAudioContext) {
  let context: AudioContext | null = null;
  let source: AudioBufferSourceNode | null = null;
  let gain: GainNode | null = null;
  let generation = 0;
  let decodingCount = 0;
  let inFlight = 0;
  let outcome: PlayOutcome = 'idle';
  let masterVolume = 1;
  let cueVolume = 1;
  let currentLoop = false;
  let currentEndTime = 0;
  const cache = new Map<string, AudioBuffer>();
  const listeners = new Set<(playing: boolean) => void>();
  let idle: ReturnType<typeof setTimeout> | undefined;

  const notify = (playing: boolean) => {
    for (const listener of listeners) {
      try { listener(playing); } catch { /* Listener errors must not break audio playback. */ }
    }
  };

  const clearIdle = () => {
    if (idle !== undefined) clearTimeout(idle);
    idle = undefined;
  };

  const disconnect = () => {
    const wasPlaying = source !== null;
    if (source) {
      try { source.onended = null; } catch { /* Already ended. */ }
      try { source.stop(); } catch { /* Already ended. */ }
      try { source.disconnect(); } catch { /* Already disconnected. */ }
    }
    try { gain?.disconnect(); } catch { /* Already disconnected. */ }
    source = null;
    gain = null;
    currentLoop = false;
    currentEndTime = 0;
    if (wasPlaying) notify(false);
  };

  const ensureContext = () => {
    if (!context || context.state === 'closed') {
      cache.clear();
      context = factory();
    }
    return context;
  };

  const suspend = () => {
    if (context?.state === 'running') {
      try { void context.suspend().catch(() => {}); } catch { /* Optional audio. */ }
    }
  };

  const scheduleIdleSuspend = (c: AudioContext, rev: number) => {
    clearIdle();
    idle = setTimeout(() => {
      idle = undefined;
      if (context !== c || rev !== generation || source !== null || decodingCount > 0 || inFlight > 0 || c.state !== 'running') return;
      suspend();
    }, 3000);
  };

  const stopInternal = (markCancelled: boolean) => {
    const wasActive = inFlight > 0 || source !== null;
    generation++;
    if (markCancelled && wasActive) outcome = 'cancelled';
    clearIdle();
    disconnect();
    suspend();
  };

  const stop = () => stopInternal(true);

  const unlock = () => {
    try {
      const c = ensureContext();
      const rev = generation;
      if (c.state !== 'running') {
        void c.resume().then(() => {
          if (context === c && rev === generation && source === null && decodingCount === 0 && inFlight === 0 && c.state === 'running') {
            scheduleIdleSuspend(c, rev);
          }
        }).catch(() => {});
      } else if (source === null && decodingCount === 0 && inFlight === 0) {
        scheduleIdleSuspend(c, rev);
      }
    } catch { /* Optional audio. */ }
  };

  const setVolume = (volume: number, nextCueVolume?: number) => {
    masterVolume = clampVolume(volume);
    if (nextCueVolume !== undefined) cueVolume = clampVolume(nextCueVolume);
    if (!gain || !context || context.state === 'closed') return;
    const target = clampVolume(masterVolume * cueVolume);
    const param = gain.gain;
    if (typeof param.cancelScheduledValues === 'function' && typeof param.setTargetAtTime === 'function' && Number.isFinite(context.currentTime)) {
      const now = context.currentTime;
      param.cancelScheduledValues(now);
      param.setTargetAtTime(target, now, 0.015);
      if (!currentLoop && currentEndTime > now + 0.02 && typeof param.setValueAtTime === 'function' && typeof param.linearRampToValueAtTime === 'function') {
        const fade = Math.min(0.015, (currentEndTime - now) / 4);
        param.setValueAtTime(target, Math.max(now + 0.01, currentEndTime - fade));
        param.linearRampToValueAtTime(0, currentEndTime);
      }
    } else {
      param.value = target;
    }
  };

  const getCachedBuffer = (key: string): AudioBuffer | undefined => {
    const existing = cache.get(key);
    if (!existing) return undefined;
    cache.delete(key);
    cache.set(key, existing);
    return existing;
  };

  const setCachedBuffer = (key: string, buffer: AudioBuffer) => {
    if (cache.has(key)) cache.delete(key);
    cache.set(key, buffer);
    while (cache.size > MAX_DECODE_CACHE) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  };

  async function play(clip: SoundClip, cue: SoundCue, volume: number, loop = false): Promise<boolean> {
    const superseding = inFlight > 0 || source !== null;
    const revision = ++generation;
    outcome = superseding ? 'cancelled' : 'idle';
    inFlight++;
    clearIdle();
    disconnect();
    try {
      const c = ensureContext();
      if (c.state !== 'running') await c.resume();
      if (revision !== generation) return false;
      if (c.state !== 'running') {
        outcome = 'failed';
        return false;
      }
      const key = cacheKey(clip);
      let buffer = getCachedBuffer(key);
      if (!buffer) {
        decodingCount++;
        try {
          buffer = await c.decodeAudioData(audioBytes(clip));
        } finally {
          decodingCount = Math.max(0, decodingCount - 1);
        }
        if (context === c) setCachedBuffer(key, buffer);
      }
      if (revision !== generation) return false;
      const start = Number.isFinite(cue.start) ? Math.max(0, cue.start) : 0;
      const end = Number.isFinite(cue.end) ? Math.min(cue.end, buffer.duration) : 0;
      const duration = end - start;
      if (!Number.isFinite(duration) || duration < 0.01) {
        outcome = 'failed';
        stopInternal(false);
        return false;
      }
      masterVolume = clampVolume(volume);
      cueVolume = clampVolume(cue.volume);
      const target = clampVolume(masterVolume * cueVolume);
      source = c.createBufferSource();
      gain = c.createGain();
      source.buffer = buffer;
      source.loop = loop;
      source.loopStart = start;
      source.loopEnd = end;
      currentLoop = loop;
      const param = gain.gain;
      const canRamp = typeof param.setValueAtTime === 'function'
        && typeof param.linearRampToValueAtTime === 'function'
        && Number.isFinite(c.currentTime);
      if (canRamp) {
        const now = c.currentTime;
        const fade = Math.min(0.015, duration / 4);
        param.setValueAtTime(0, now);
        param.linearRampToValueAtTime(target, now + fade);
        if (!loop && duration > fade * 2) {
          currentEndTime = now + duration;
          param.setValueAtTime(target, now + duration - fade);
          param.linearRampToValueAtTime(0, currentEndTime);
        } else {
          currentEndTime = 0;
        }
      } else {
        param.value = target;
      }
      source.connect(gain).connect(c.destination);
      source.onended = () => {
        if (revision === generation) {
          disconnect();
          suspend();
        }
      };
      if (loop) source.start(0, start);
      else source.start(0, start, duration);
      outcome = 'played';
      notify(true);
      return true;
    } catch {
      if (revision === generation) {
        outcome = 'failed';
        stopInternal(false);
      }
      return false;
    } finally {
      inFlight = Math.max(0, inFlight - 1);
    }
  }

  function subscribe(listener: (playing: boolean) => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }

  async function dispose() {
    stop();
    cache.clear();
    listeners.clear();
    const old = context;
    context = null;
    if (old && old.state !== 'closed') await old.close().catch(() => {});
  }

  return {
    play,
    stop,
    unlock,
    setVolume,
    subscribe,
    dispose,
    get lastOutcome(): PlayOutcome { return outcome; },
    get playing(): boolean { return source !== null; },
  };
}

export type SoundPlayer = ReturnType<typeof createSoundPlayer>;
