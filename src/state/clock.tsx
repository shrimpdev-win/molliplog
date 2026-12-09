import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { createContext, useContext, useEffect, useRef, useState, type Dispatch, type ReactNode } from 'react';
import { isDesktopApp, updateTaskbarProgress, winSetTitle } from '../lib/platform';
import { unlockAudio } from '../lib/sound';
import { endCelebration } from './celebration';
import { MIN } from '../lib/time';
import { displayClock, progressOf } from './selectors';
import type { Action } from './reducer';
import type { State, Timer } from './types';

const FastClockContext = createContext(Date.now());
export function useFastClock(): number { return useContext(FastClockContext); }

export function toggleTimer(dispatch: Dispatch<Action>, t: Timer): void {
  unlockAudio();
  endCelebration(t.id);
  dispatch({ type: t.running ? 'pause' : 'start', id: t.id, now: Date.now() });
}

export function ClockProvider({ children, state, dispatch, onMinute }: { children: ReactNode; state: State; dispatch: Dispatch<Action>; onMinute: (time: number) => void }) {
  useLocale();
  const [now, setNow] = useState(Date.now);
  const timerRef = useRef(state.timers);
  timerRef.current = state.timers;
  const running = state.timers.some(timer => timer.running);
  const lastMinute = useRef(-1);
  const lastWallNow = useRef(Date.now());
  useEffect(() => {
    let timeout: number;
    const refresh = () => {
      window.clearTimeout(timeout);
      const time = Date.now();
      if (time < lastWallNow.current - 5_000) {
        dispatch({ type: 'rebaseClock', now: time, previousNow: lastWallNow.current });
      }
      lastWallNow.current = time;
      setNow(time);
      if (Math.floor(time / MIN) !== lastMinute.current) {
        lastMinute.current = Math.floor(time / MIN);
        onMinute(time);
      }
      dispatch({ type: 'tick', now: time });
      // Idle timers only need the next minute/date boundary; running timers
      // retain the existing 250ms cadence and focus always refreshes immediately.
      const delay = timerRef.current.some(timer => timer.running) ? 250 : Math.max(1, MIN - time % MIN);
      timeout = window.setTimeout(refresh, delay);
    };
    refresh();
    const visible = () => { if (!document.hidden) refresh(); };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [dispatch, onMinute, running]);
  useEffect(() => { setNow(Date.now()); }, [state.timers]);
  return <FastClockContext.Provider value={now}><WindowTitle state={state} now={now} />{children}</FastClockContext.Provider>;
}

function WindowTitle({ state, now }: { state: State; now: number }) {
  useLocale();
  const lead = state.timers.find((t) => t.id === state.activeId && t.running) ?? state.timers.find((t) => t.running);
  const title = lead ? tr("{0} · {1} — 몰입로그", displayClock(lead, state.settings, now, state.projects), lead.name) : tr("몰입로그");
  useEffect(() => {
    document.title = title;
    if (isDesktopApp) void winSetTitle(title);
  }, [title]);
  const active = state.timers.find((t) => t.id === state.activeId) ?? state.timers[0];
  const progressTimer = lead ?? active;
  const progress = progressTimer.running || progressTimer.elapsed > 0
    ? Math.round(progressOf(progressTimer, state.settings, now, state.projects) * 100) : null;
  const counting = progressTimer.running && progressTimer.programGate?.active !== false;
  useEffect(() => { void updateTaskbarProgress(progress, counting); }, [progress, counting]);
  return null;
}
