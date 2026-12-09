import { afterEach, expect, test } from 'vitest';
import { calculateInsights, type Insights } from '../src/state/insights';
import { HOUR, MIN, addDays, startOfDay } from '../src/lib/time';
import type { Session } from '../src/state/types';

const originalTimezone = process.env.TZ;
afterEach(() => {
  if (originalTimezone === undefined) delete process.env.TZ;
  else process.env.TZ = originalTimezone;
});

// Independent reference: the original two separate day/hour walks, without the
// new complete-day shortcut. Compare public outcomes, including weighted ties.
function reference(sessions: Session[], dailyGoalMin: number, now: number, goalForDay?: (day: number) => number): Insights {
  const daily = new Map<number, number>(), hours = new Array<number>(24).fill(0);
  let workMs = 0, spanMs = 0, legacyEstimated = false;
  for (const session of sessions) {
    const end = Math.min(session.end, now);
    if (end <= session.start || session.duration <= 0) continue;
    spanMs += end - session.start;
    const spans = session.segments
      ? session.segments.map(segment => ({ ...segment, weight: 1 }))
      : [{ start: session.start, end: session.end, weight: session.duration / (session.end - session.start) }];
    legacyEstimated ||= !session.segments;
    for (const span of spans) {
      const to = Math.min(span.end, now);
      if (to <= span.start) continue;
      workMs += (to - span.start) * span.weight;
      for (let cursor = span.start; cursor < to;) {
        const day = startOfDay(cursor), next = Math.min(to, addDays(day, 1));
        if (!Number.isFinite(next) || next <= cursor) break;
        daily.set(day, (daily.get(day) ?? 0) + (next - cursor) * span.weight);
        cursor = next;
      }
      for (let cursor = span.start; cursor < to;) {
        const date = new Date(cursor);
        const next = Math.min(to, cursor + HOUR - date.getMinutes() * MIN - date.getSeconds() * 1000 - date.getMilliseconds());
        if (!Number.isFinite(next) || next <= cursor) break;
        hours[date.getHours()] += (next - cursor) * span.weight;
        cursor = next;
      }
    }
  }
  const achieved = new Set([...daily].filter(([day, duration]) => {
    const target = (goalForDay?.(day) ?? dailyGoalMin) * MIN;
    return target > 0 && duration >= target;
  }).map(([day]) => day));
  let bestStreak = 0, run = 0, previous: number | undefined;
  for (const day of [...achieved].sort((a, b) => a - b)) {
    run = previous !== undefined && addDays(previous, 1) === day ? run + 1 : 1;
    bestStreak = Math.max(bestStreak, run); previous = day;
  }
  const today = startOfDay(now);
  let cursor = achieved.has(today) ? today : addDays(today, -1), currentStreak = 0;
  while (achieved.has(cursor)) { currentStreak++; cursor = addDays(cursor, -1); }
  const goldenHourMs = Math.max(...hours);
  return { currentStreak, bestStreak, goalDays: achieved.size, goldenHour: goldenHourMs > 0 ? hours.indexOf(goldenHourMs) : null,
    goldenHourMs, focusRatio: spanMs > 0 ? Math.min(1, Math.max(0, workMs / spanMs)) : 0,
    workMs, legacyEstimated };
}

function measured(id: string, start: number, end: number): Session {
  return { id, name: id, projectId: 'p', kind: 'manual', start, end, duration: end - start, segments: [{ start, end }] };
}

test.each(['UTC', 'Asia/Seoul', 'America/New_York', 'Australia/Lord_Howe', 'Pacific/Apia', 'America/Sao_Paulo'])(
  'multi-year weighted overlaps and changing goals match the original walks in %s', timezone => {
    process.env.TZ = timezone;
    const start = new Date(2009, 5, 23, 9, 17, 13).getTime(), end = new Date(2013, 1, 5, 19, 43, 27).getTime();
    const pauseStart = new Date(2011, 11, 15, 13, 25).getTime(), pauseEnd = new Date(2012, 0, 3, 11, 35).getTime();
    const now = end - 37 * MIN;
    const sessions = [
      { ...measured('gapped', start, end), duration: end - start - (pauseEnd - pauseStart),
        segments: [{ start, end: pauseStart }, { start: pauseEnd, end }] },
      { ...measured('legacy', start - 11 * MIN, end + 71 * MIN), duration: (end + 82 * MIN - start) / 3, segments: undefined },
      measured('future-clipped', now - 20 * MIN, now + HOUR),
    ];
    const goal = (day: number) => new Date(day).getDate() % 11 === 0 ? 1440 : 720;
    expect(calculateInsights(sessions, 720, now, goal)).toEqual(reference(sessions, 720, now, goal));
  },
);

test.each([
  ['America/New_York', 2026, 2, 8, 23, 0, HOUR],
  ['America/New_York', 2026, 10, 1, 25, 1, 2 * HOUR],
  ['Australia/Lord_Howe', 2026, 9, 4, 23.5, 0, HOUR],
  ['Australia/Lord_Howe', 2026, 3, 5, 24.5, 1, 1.5 * HOUR],
] as const)('transition day %s %i-%i-%i preserves elapsed hours', (timezone, year, month, date, length, goldenHour, goldenHourMs) => {
  process.env.TZ = timezone;
  const from = new Date(year, month, date).getTime(), to = new Date(year, month, date + 1).getTime();
  const sessions = [measured('transition', from, to)];
  expect(to - from).toBe(length * HOUR);
  const actual = calculateInsights(sessions, 1440, to);
  expect(actual).toEqual(reference(sessions, 1440, to));
  expect(actual).toMatchObject({ workMs: length * HOUR, goldenHour, goldenHourMs, goalDays: length >= 24 ? 1 : 0 });
});

test('a midnight clock change keeps the following day\'s first hour under its own goal', () => {
  process.env.TZ = 'America/Sao_Paulo';
  const first = new Date(2018, 10, 4).getTime(), second = new Date(2018, 10, 5).getTime();
  expect(new Date(first).getHours()).toBe(1);
  expect(addDays(first, 1)).toBe(second);
  const sessions = [measured('across-midnight', second - HOUR, second + HOUR)];
  expect(calculateInsights(sessions, 60, second + HOUR)).toMatchObject({ currentStreak: 2, bestStreak: 2, goalDays: 2 });
});

test('streaks progress backwards across a date skipped by a time zone change', () => {
  process.env.TZ = 'Pacific/Apia';
  const first = new Date(2011, 11, 29).getTime(), second = new Date(2011, 11, 31).getTime();
  expect(addDays(second, -1)).toBe(first);
  const sessions = [measured('dateline', second - HOUR, second + HOUR)];
  expect(calculateInsights(sessions, 60, second + HOUR)).toMatchObject({ currentStreak: 2, bestStreak: 2, goalDays: 2 });
});

test('a 120-year continuous record is retained without truncating days or changing weighted hour ties', () => {
  process.env.TZ = 'UTC';
  const from = Date.UTC(1900, 0, 1), to = Date.UTC(2020, 0, 1);
  const sessions = [{ ...measured('long', from, to), duration: (to - from) / 3, segments: undefined }];
  const result = calculateInsights(sessions, 480, to);
  expect(result).toEqual(reference(sessions, 480, to));
  expect(result).toMatchObject({ workMs: (to - from) / 3, goalDays: (to - from) / (24 * HOUR), goldenHour: 0 });
});

test('the final representable date still contributes hourly work when its next day is invalid', () => {
  process.env.TZ = 'Asia/Seoul';
  const to = 8.64e15, from = to - 37 * MIN;
  const sessions = [measured('date-limit', from, to)];
  expect(calculateInsights(sessions, 30, to)).toEqual(reference(sessions, 30, to));
});
