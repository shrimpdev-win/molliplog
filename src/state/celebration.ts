import type { Timer } from './types';

/** A completion the timer's character is celebrating, tied to the timer state it finished in. */
export interface Celebration { at: number; signature: string }

const celebrations = new Map<string, Celebration>();
const cleanups = new Map<string, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
// The longest completion motion (12s) plus slack; entries are forgotten after this.
const FORGET_MS = 13_000;
// A completion found later than this happened while the app was closed.
const FRESH_MS = 60_000;

/** Starting, pausing or skipping changes this, which ends the celebration at once. */
export const timerSignature = (timer: Timer) => `${timer.phase}|${timer.running}|${timer.round}`;

export function celebrate(timer: Timer, at = Date.now()): void {
  celebrations.set(timer.id, { at, signature: timerSignature(timer) });
  clearTimeout(cleanups.get(timer.id));
  cleanups.set(timer.id, setTimeout(() => endCelebration(timer.id), FORGET_MS));
  emit();
}

/** Celebrates a completion that just happened; one found long after it ended is not celebrated late. */
export function celebrateCompletion(timer: Timer, finishedAt: number, now = Date.now()): boolean {
  if (now - finishedAt >= FRESH_MS) return false;
  celebrate(timer, now);
  return true;
}

export function endCelebration(timerId: string): void {
  clearTimeout(cleanups.get(timerId));
  cleanups.delete(timerId);
  if (celebrations.delete(timerId)) emit();
}

export function subscribeCelebrations(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const celebrationOf = (timerId: string): Celebration | null => celebrations.get(timerId) ?? null;
