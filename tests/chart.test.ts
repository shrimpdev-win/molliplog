import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { currentBucket, localHourBuckets } from '../src/lib/chart';
import { HOUR } from '../src/lib/time';
import { bucketize } from '../src/state/selectors';
import type { Session } from '../src/state/types';

const originalTimezone = process.env.TZ;
beforeAll(() => { process.env.TZ = 'America/New_York'; });
afterAll(() => {
  if (originalTimezone === undefined) delete process.env.TZ;
  else process.env.TZ = originalTimezone;
});

describe('local day chart boundaries', () => {
  it.each([
    [2026, 2, 8, 23],
    [2026, 10, 1, 25],
    [2026, 9, 27, 24],
  ])('covers every hour exactly once on %i-%i-%i (%i hours)', (year, month, day, hours) => {
    const from = new Date(year, month, day).getTime();
    const to = new Date(year, month, day + 1).getTime();
    const { edges } = localHourBuckets(from);
    expect(edges.length - 1).toBe(hours);
    expect(edges[0]).toBe(from);
    expect(edges.at(-1)).toBe(to);
    const wholeDay: Session = { id: 's', projectId: 'p', kind: 'manual', name: '', start: from, end: to, duration: to - from };
    const buckets = bucketize([wholeDay], edges);
    expect(buckets.reduce((sum, value) => sum + value, 0)).toBe(to - from);
    expect(buckets.every((value) => value === HOUR)).toBe(true);
    expect(bucketize([{ ...wholeDay, start: to, end: to + HOUR, duration: HOUR }], edges).every((value) => value === 0)).toBe(true);
  });

  it('distinguishes both occurrences of the repeated fall-back hour', () => {
    const { edges, labels } = localHourBuckets(new Date(2026, 10, 1).getTime());
    expect(labels[1]).toBe('1시 (UTC-04:00)');
    expect(labels[2]).toBe('1시 (UTC-05:00)');
    expect(currentBucket(edges, Date.parse('2026-11-01T01:30:00-04:00'))).toBe(1);
    expect(currentBucket(edges, Date.parse('2026-11-01T01:30:00-05:00'))).toBe(2);
    expect(currentBucket(edges, edges.at(-1)!)).toBe(-1);
  });

  it('finds the calendar day rather than dividing by a fixed 24 hours', () => {
    const days = Array.from({ length: 8 }, (_, index) => new Date(2026, 2, 2 + index).getTime());
    expect(currentBucket(days, new Date(2026, 2, 8, 23, 30).getTime())).toBe(6);
  });
});
