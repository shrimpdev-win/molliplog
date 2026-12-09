import { useEffect, useRef, useState, type Dispatch } from 'react';
import { emitSoundEvent } from '../lib/soundEvents';
import { useOptionalSounds } from './sounds';
import { cueFor } from './sound-pack';
import { ambient } from '../lib/ambient';
import { notify } from '../lib/platform';
import { celebrateCompletion } from './celebration';
import type { Action } from './reducer';
import type { State } from './types';
import type { ShowToast } from './toasts';

export function useTimerEffects(state: State, dispatch: Dispatch<Action>, toast: ShowToast) {
  const sounds = useOptionalSounds();
  const library = sounds?.library;
  const loopPlayer = sounds?.loopPlayer;
  const soundsReady = sounds ? sounds.ready : true;
  const loopPack = soundsReady ? library?.packs.find(p => p.id === library.activeId) : undefined;
  const loopConfigured = !!(soundsReady && library?.enabled && loopPack?.clips.some(c => c.id === loopPack.cues.focusLoop?.clipId));

  const focusRunning = state.timers.some((timer) => timer.running && timer.programGate?.active !== false && timer.kind === 'pomodoro' && timer.phase === 'focus');
  const selectedLoop = soundsReady && library ? cueFor(library, 'focusLoop') : null;
  const loopClip = selectedLoop?.clip;
  const loopCue = selectedLoop?.cue;
  const loopKey = focusRunning && loopClip && loopCue
    ? `${loopClip.id}:${loopClip.bytes}:${loopCue.start}:${loopCue.end}`
    : '';

  const loopClipRef = useRef(loopClip);
  const loopCueRef = useRef(loopCue);
  const loopMasterVolumeRef = useRef(library?.volume ?? 0);
  loopClipRef.current = loopClip;
  loopCueRef.current = loopCue;
  loopMasterVolumeRef.current = library?.volume ?? 0;

  const [loopFailed, setLoopFailed] = useState(false);

  // Start/stop focusLoop only when the actual loop track/range or focus running state changes.
  useEffect(() => {
    if (!loopKey || !loopPlayer) {
      loopPlayer?.stop();
      setLoopFailed(false);
      return;
    }
    const clip = loopClipRef.current;
    const cue = loopCueRef.current;
    if (!clip || !cue) {
      loopPlayer.stop();
      return;
    }
    let cancelled = false;
    setLoopFailed(false);
    void loopPlayer.play(clip, cue, loopMasterVolumeRef.current, true).then(ok => {
      if (!cancelled && !ok && loopPlayer.lastOutcome === 'failed') {
        setLoopFailed(true);
      }
    });
    return () => {
      cancelled = true;
      loopPlayer.stop();
    };
  }, [loopKey, loopPlayer]);

  // Adjust focusLoop volume live without interrupting or restarting playback.
  useEffect(() => {
    if (!loopKey || !loopPlayer || !loopCue || !library) return;
    loopPlayer.setVolume(library.volume, loopCue.volume);
  }, [library?.volume, loopCue?.volume, loopKey, loopPlayer]);

  // Avoid boot flicker before sound library hydration; fall back to ambient if custom loop fails.
  const suppressAmbient = loopConfigured && !loopFailed;
  useEffect(() => {
    void ambient.run(
      state.settings.focusSound ?? 'off',
      state.settings.focusVolume ?? 0.3,
      soundsReady && focusRunning && !suppressAmbient,
    );
  }, [state.settings.focusSound, state.settings.focusVolume, soundsReady, focusRunning, suppressAmbient]);

  useEffect(() => () => { ambient.dispose(); }, []);

  // 타이머가 끝나면 소리 · 알림 · 토스트, 그리고 타이머의 캐릭터가 잠깐 '완료' 모션
  useEffect(() => {
    if (state.events.length === 0) return;
    // Simultaneous completions use one cue, preferring the timer being viewed.
    const audible = state.events.find(e => e.timerId === state.activeId) ?? state.events[0];
    if (state.settings.sound) emitSoundEvent(audible.sound ?? 'countdownComplete');
    for (const e of state.events) {
      if (state.settings.notifications !== false) notify(e.title, e.body);
      toast(`${e.title} · ${e.body}`, undefined, 'cheer', e.title);
      const timer = e.celebrate ? state.timers.find((t) => t.id === e.timerId) : undefined;
      // 앱이 꺼져 있는 동안 끝난 일은 늦게 축하하지 않는다
      if (timer && e.at !== undefined) celebrateCompletion(timer, e.at);
    }
    dispatch({ type: 'clearEvents' });
  }, [state.events, state.timers, state.activeId, state.settings.sound, state.settings.notifications, dispatch, toast]);
}
