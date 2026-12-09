import { afterEach, expect, test, vi } from 'vitest';
import { MIN } from '../src/lib/time';
import { celebrate, celebrateCompletion, celebrationOf, endCelebration, subscribeCelebrations, timerSignature } from '../src/state/celebration';
import { createTimer, initialData } from '../src/state/defaults';
import { reducer } from '../src/state/reducer';
import type { Kind, State } from '../src/state/types';

const origin = new Date('2026-10-31T09:00:00+09:00').getTime();
function fixture(kind: Kind = 'pomodoro', flow = false): State {
  const data = initialData();
  const timer = { ...createTimer(kind, '축하', data.projects[0].id, MIN), id: 'timer', track: true, flow };
  return { ...data, timers: [timer], activeId: timer.id, settings: { ...data.settings, focusMin: 1, shortMin: 1 }, events: [] };
}
const start = (state: State, now = origin) => reducer(state, { type: 'start', id: 'timer', now });
afterEach(() => { endCelebration('timer'); vi.useRealTimers(); });

test('finishing focus, a countdown or a flow goal asks the timer to celebrate; a break ending does not', () => {
  const focus = reducer(start(fixture()), { type: 'tick', now: origin + MIN });
  expect(focus.events).toEqual([expect.objectContaining({ title: '집중 끝', timerId: 'timer', celebrate: true, at: origin + MIN })]);
  const rest = reducer({ ...focus, events: [] }, { type: 'tick', now: origin + 2 * MIN + 5000 });
  expect(rest.events).toEqual([expect.objectContaining({ title: '휴식 끝', timerId: 'timer' })]);
  expect(rest.events[0].celebrate).toBeUndefined();
  const countdown = reducer(start(fixture('countdown')), { type: 'tick', now: origin + MIN + 250 });
  expect(countdown.events).toEqual([expect.objectContaining({ title: '타이머 끝', celebrate: true, at: origin + MIN })]);
  const flow = reducer(start(fixture('pomodoro', true)), { type: 'tick', now: origin + MIN + 250 });
  expect(flow.events).toEqual([expect.objectContaining({ title: '집중 목표 달성', celebrate: true, at: origin + MIN })]);
});

test('a timer that finished while the app was closed reports when it really ended and is not celebrated late', () => {
  const late = reducer(start(fixture('countdown')), { type: 'tick', now: origin + 3 * 60 * MIN });
  expect(late.events[0].at).toBe(origin + MIN);
  const timer = late.timers[0];
  expect(celebrateCompletion(timer, late.events[0].at!, origin + 3 * 60 * MIN)).toBe(false);
  expect(celebrationOf('timer')).toBeNull();
  // Within a minute it still counts as just finished, and plays from now.
  expect(celebrateCompletion(timer, origin + MIN, origin + MIN + 59_999)).toBe(true);
  expect(celebrationOf('timer')).toEqual({ at: origin + MIN + 59_999, signature: timerSignature(timer) });
  endCelebration('timer');
  expect(celebrateCompletion(timer, origin + MIN, origin + 2 * MIN)).toBe(false);
});

test('a celebration belongs to the timer state it finished in and is forgotten after the longest motion', () => {
  vi.useFakeTimers();
  const listener = vi.fn();
  const stop = subscribeCelebrations(listener);
  const timer = { ...fixture().timers[0], phase: 'short' as const, running: true, round: 1 };
  celebrate(timer, 1000);
  expect(celebrationOf('timer')).toEqual({ at: 1000, signature: timerSignature(timer) });
  expect(timerSignature({ ...timer, running: false })).not.toBe(timerSignature(timer));
  expect(listener).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(12_999);
  expect(celebrationOf('timer')).not.toBeNull();
  vi.advanceTimersByTime(1);
  expect(celebrationOf('timer')).toBeNull();
  expect(listener).toHaveBeenCalledTimes(2);
  celebrate(timer);
  endCelebration('timer');
  expect(celebrationOf('timer')).toBeNull();
  stop();
});
