import { useCallback, useEffect, useRef, useState } from 'react';
import { uid } from '../lib/util';
import type { Mood } from './types';

export interface Toast {
  id: string;
  text: string;
  /** Short wording for the mini timer's single-line status area. */
  compactText?: string;
  action?: { label: string; run: () => void };
  /** 있으면 토스트에 몰리가 이 표정으로 나온다 */
  mood?: Mood;
}

export type ShowToast = (text: string, action?: Toast['action'], mood?: Mood, compactText?: string) => void;

const MAX_TOASTS = 5;

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const listRef = useRef<Toast[]>(toasts);
  listRef.current = toasts;
  const timers = useRef(new Map<string, number>());

  const clearTimers = useCallback(() => {
    for (const handle of timers.current.values()) window.clearTimeout(handle);
    timers.current.clear();
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  useEffect(() => {
    const activeIds = new Set(toasts.map((item) => item.id));
    for (const [id, handle] of timers.current.entries()) {
      if (!activeIds.has(id)) {
        window.clearTimeout(handle);
        timers.current.delete(id);
      }
    }
  }, [toasts]);

  const clearToasts = useCallback(() => {
    clearTimers();
    listRef.current = [];
    setToasts([]);
  }, [clearTimers]);

  const dismissToast = useCallback((id: string) => {
    const handle = timers.current.get(id);
    if (handle !== undefined) {
      window.clearTimeout(handle);
      timers.current.delete(id);
    }
    const next = listRef.current.filter((t) => t.id !== id);
    listRef.current = next;
    setToasts(next);
  }, []);

  const toast = useCallback(
    (text: string, action?: Toast['action'], mood?: Mood, compactText?: string) => {
      const id = uid();
      const base = action
        ? listRef.current.filter((item) => {
          if (!item.action) return true;
          const handle = timers.current.get(item.id);
          if (handle !== undefined) {
            window.clearTimeout(handle);
            timers.current.delete(item.id);
          }
          return false;
        })
        : listRef.current;
      const next = [...base, { id, text, action, mood, compactText }];
      while (next.length > MAX_TOASTS) {
        const plainIndex = next.findIndex((item) => !item.action);
        const removed = next.splice(plainIndex >= 0 ? plainIndex : 0, 1)[0];
        if (removed && removed.id !== id) {
          const handle = timers.current.get(removed.id);
          if (handle !== undefined) {
            window.clearTimeout(handle);
            timers.current.delete(removed.id);
          }
        }
      }
      const kept = next.some((item) => item.id === id);
      listRef.current = next;
      setToasts(next);
      if (!kept) return;
      const delay = action ? 10_000 : mood ? 6_000 : 3_800;
      const handle = window.setTimeout(() => dismissToast(id), delay);
      timers.current.set(id, handle);
    },
    [dismissToast],
  );

  return { toasts, toast, dismissToast, clearToasts };
}
