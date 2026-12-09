import { expect, test } from 'vitest';
import { HOUR, MIN, addDays, startOfDay } from '../src/lib/time';
import { calculateInsights } from '../src/state/insights';
import type { Session } from '../src/state/types';

const today = new Date('2026-10-27T00:00:00').getTime();
const now = today + 12 * HOUR;
function session(start: number, duration = HOUR): Session {
  return { id: `s-${start}`, name: '작업', projectId: 'p', kind: 'stopwatch', start, end: start + duration, duration, segments: [{ start, end: start + duration }] };
}

test('empty and future-only data have no streaks or golden hour', () => {
  const expected = { currentStreak: 0, bestStreak: 0, goalDays: 0, goldenHour: null, focusRatio: 0 };
  expect(calculateInsights([], 60, now)).toMatchObject(expected);
  expect(calculateInsights([session(addDays(today, 1) + 9 * HOUR)], 60, now)).toMatchObject(expected);
});

test('an unfinished today retains the streak through yesterday but a missed yesterday breaks it', () => {
  const sessions = [-3, -2, -1].map((day) => session(addDays(today, day) + 9 * HOUR));
  expect(calculateInsights(sessions, 60, now)).toMatchObject({ currentStreak: 3, bestStreak: 3, goalDays: 3 });
  expect(calculateInsights(sessions.filter((s) => startOfDay(s.start) !== addDays(today, -1)), 60, now).currentStreak).toBe(0);
  expect(calculateInsights([...sessions, session(today + 9 * HOUR)], 60, now).currentStreak).toBe(4);
});

test.each([3, 7, 30])('%i consecutive goal days count actual work', (days) => {
  const sessions = Array.from({ length: days }, (_, i) => session(addDays(today, -i) + 9 * HOUR));
  const insight = calculateInsights(sessions, 60, now);
  expect(insight).toMatchObject({ currentStreak: days, bestStreak: days, goalDays: days });
});

test('best streak remains earned after the current streak ends', () => {
  const sessions = Array.from({ length: 7 }, (_, i) => session(addDays(today, -i - 3) + 9 * HOUR));
  expect(calculateInsights(sessions, 60, now)).toMatchObject({ currentStreak: 0, bestStreak: 7 });
});

test('pauses are excluded from golden-hour buckets and counted in the focus ratio denominator', () => {
  const start = today + 9 * HOUR;
  const work: Session = { ...session(start), duration: 40 * MIN, segments: [{ start, end: start + 20 * MIN }, { start: start + 40 * MIN, end: start + HOUR }] };
  const insight = calculateInsights([work], 60, now);
  expect(insight.goldenHour).toBe(9);
  expect(insight.goldenHourMs).toBe(40 * MIN);
  expect(insight.workMs).toBe(40 * MIN);
  expect(insight.focusRatio).toBeCloseTo(2 / 3);
  expect(insight.goalDays).toBe(0);
});

test('midnight work contributes to each actual day and time of day', () => {
  const insight = calculateInsights([session(today - 30 * MIN)], 30, now);
  expect(insight).toMatchObject({ currentStreak: 2, goalDays: 2, goldenHourMs: 30 * MIN, focusRatio: 1 });
  expect([0, 23]).toContain(insight.goldenHour);
});

test('legacy records use proportional attribution and explicitly mark estimates', () => {
  const work = { ...session(today + 9 * HOUR, 2 * HOUR), duration: HOUR, segments: undefined };
  expect(calculateInsights([work], 60, now)).toMatchObject({ workMs: HOUR, focusRatio: 0.5, legacyEstimated: true, goldenHourMs: 30 * MIN, goalDays: 1 });
});

test('overlapping timers continue to sum work independently', () => {
  const work = session(today + 9 * HOUR);
  expect(calculateInsights([work, { ...work, id: 'parallel' }], 120, now)).toMatchObject({ workMs: 2 * HOUR, goldenHourMs: 2 * HOUR, focusRatio: 1, goalDays: 1 });
});

test('ongoing and future portions of a session are clipped at the observation time', () => {
  const insight = calculateInsights([session(now - 30 * MIN, HOUR)], 60, now);
  expect(insight.workMs).toBe(30 * MIN);
  expect(insight.goalDays).toBe(0);
  expect(insight.focusRatio).toBe(1);
});
