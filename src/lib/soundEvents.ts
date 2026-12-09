import type { Action } from '../state/reducer';
import type { State } from '../state/types';
import { COMPLETION_SOUNDS, type SoundEvent } from '../state/sound-pack';
import { chime } from './sound';
const listeners = new Set<(event: SoundEvent) => void>();
export function onSoundEvent(listener: (event: SoundEvent) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function emitSoundEvent(event: SoundEvent) {
  if (!listeners.size && COMPLETION_SOUNDS.includes(event)) chime();
  for (const listener of listeners) { try { listener(event); } catch { /* Audio never interrupts timer state. */ } }
}
export function actionSound(before: State, next: State, action: Action): SoundEvent | null {
  if (before === next || !('id' in action)) return null;
  // A completion settled by this click takes precedence over its requested action.
  if (next.events.some(e => e.timerId === action.id && !before.events.some(old => old.id === e.id))) return null;
  const old = before.timers.find(t => t.id === action.id), timer = next.timers.find(t => t.id === action.id);
  if (!old || !timer || old === timer) return null;
  switch (action.type) {
    case 'start': return !old.running && timer.running ? (old.sessionStart === null ? 'start' : 'resume') : null;
    case 'pause': return old.running && !timer.running ? 'pause' : null;
    case 'reset': case 'discardTimer': return old.sessionStart !== null || old.elapsed > 0 || old.laps.length > 0 ? 'reset' : null;
    case 'resetPomodoro': return old.sessionStart !== null || old.elapsed > 0 || old.round > 0 || old.phase !== 'focus' ? 'reset' : null;
    case 'lap': return timer.laps.length > old.laps.length ? 'lap' : null;
    case 'saveStopwatch': return old.sessionStart !== null || old.elapsed > 0 ? 'save' : null;
    case 'skip': case 'setPhase': return timer.phase !== old.phase || timer.round !== old.round ? 'phaseChange' : null;
    default: return null;
  }
}
