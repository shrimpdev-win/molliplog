import { HOUR, MIN, addDays, startOfDay } from '../lib/time';
import type { Session } from './types';

export interface Insights {
  currentStreak: number;
  bestStreak: number;
  goalDays: number;
  goldenHour: number | null;
  goldenHourMs: number;
  focusRatio: number;
  workMs: number;
  legacyEstimated: boolean;
}

function addPartialDayHours(hours: number[], from: number, to: number, weight: number) {
  for (let cursor = from; cursor < to;) {
    const date = new Date(cursor);
    const next = Math.min(to, cursor + HOUR - date.getMinutes() * MIN - date.getSeconds() * 1000 - date.getMilliseconds());
    if (!Number.isFinite(next) || next <= cursor) break;
    hours[date.getHours()] += (next - cursor) * weight;
    cursor = next;
  }
}

/** 각 타이머의 작업은 합산한다. 구간이 없는 과거 기록만 기간에 비례 추정한다. */
export function calculateInsights(sessions: Session[], dailyGoalMin: number, now: number, goalForDay?: (day: number) => number): Insights {
  const daily = new Map<number, number>();
  const hours = new Array<number>(24).fill(0);
  let workMs = 0;
  let spanMs = 0;
  let legacyEstimated = false;
  for (const session of sessions) {
    const end = Math.min(session.end, now);
    if (end <= session.start || session.duration <= 0) continue;
    spanMs += end - session.start;
    const spans = session.segments
      ? session.segments.map((segment) => ({ ...segment, weight: 1 }))
      : [{ start: session.start, end: session.end, weight: session.duration / (session.end - session.start) }];
    if (!session.segments) legacyEstimated = true;
    for (const span of spans) {
      const to = Math.min(span.end, now);
      if (to <= span.start) continue;
      workMs += (to - span.start) * span.weight;
      for (let cursor = span.start; cursor < to;) {
        const dayDate = new Date(cursor);
        dayDate.setHours(0, 0, 0, 0);
        const day = dayDate.getTime();
        const boundaryDate = new Date(day);
        boundaryDate.setDate(boundaryDate.getDate() + 1);
        if (dayDate.getHours() !== 0) boundaryDate.setHours(0, 0, 0, 0);
        const boundary = boundaryDate.getTime();
        const next = Math.min(to, boundary);
        if (!Number.isFinite(next) || next <= cursor) {
          addPartialDayHours(hours, cursor, to, span.weight);
          break;
        }
        daily.set(day, (daily.get(day) ?? 0) + (next - cursor) * span.weight);
        // A complete ordinary civil day contributes one hour to every bucket.
        // Keep transition/partial days on the elapsed-time path: local days may
        // be 23, 25, 23.5 or 24.5 hours, or begin after a skipped midnight.
        if (cursor === day && next === boundary && boundary - day === 24 * HOUR
          && dayDate.getHours() === 0 && boundaryDate.getHours() === 0
          && dayDate.getTimezoneOffset() === boundaryDate.getTimezoneOffset()) {
          const perHour = HOUR * span.weight;
          // Preserve accumulation order for weighted legacy records and ties.
          for (let hour = 0; hour < 24; hour++) hours[hour] += perHour;
        } else addPartialDayHours(hours, cursor, next, span.weight);
        cursor = next;
      }
    }
  }
  const goal = dailyGoalMin * MIN;
  const achieved = new Set([...daily].filter(([day, duration]) => {
    const target = goalForDay ? goalForDay(day) * MIN : goal;
    return target > 0 && duration >= target;
  }).map(([day]) => day));
  const sorted = [...achieved].sort((a, b) => a - b);
  let bestStreak = 0;
  let run = 0;
  let previous: number | undefined;
  for (const day of sorted) {
    run = previous !== undefined && addDays(previous, 1) === day ? run + 1 : 1;
    bestStreak = Math.max(bestStreak, run);
    previous = day;
  }
  const today = startOfDay(now);
  let cursor = achieved.has(today) ? today : addDays(today, -1);
  let currentStreak = 0;
  while (achieved.has(cursor)) { currentStreak++; cursor = addDays(cursor, -1); }
  const goldenHourMs = Math.max(...hours);
  const goldenHour = goldenHourMs > 0 ? hours.indexOf(goldenHourMs) : null;
  return {
    currentStreak, bestStreak, goalDays: achieved.size, goldenHour, goldenHourMs,
    focusRatio: spanMs > 0 ? Math.min(1, Math.max(0, workMs / spanMs)) : 0,
    workMs, legacyEstimated,
  };
}
