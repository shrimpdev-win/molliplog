import { describe, expect, it } from 'vitest';
import { filterSessions, timelineSegments, type LogFilters } from '../src/lib/log';
import { HOUR, MIN } from '../src/lib/time';
import type { Session } from '../src/state/types';

const from = new Date(2026, 9, 27).getTime();
const session: Session = { id: 's', name: 'Design', note: '고객 피드백', tags: ['urgent'], projectId: 'p', kind: 'stopwatch',
  start: from + 9 * HOUR, end: from + 11 * HOUR, duration: HOUR,
  segments: [{ start: from + 9 * HOUR, end: from + 9.5 * HOUR }, { start: from + 10.5 * HOUR, end: from + 11 * HOUR }] };
const empty: LogFilters = { query: '', projects: [], kinds: [], from: '', to: '' };

describe('record filters and timeline', () => {
  it.each(['design', '고객', '#urgent'])('searches names, notes and tags: %s', (query) => {
    expect(filterSessions([session], { ...empty, query })).toEqual([session]);
  });
  it('combines multi-select projects, kind and inclusive local start-date bounds', () => {
    expect(filterSessions([session], { ...empty, projects: ['other', 'p'], kinds: ['stopwatch'], from: '2026-10-27', to: '2026-10-27' })).toEqual([session]);
    expect(filterSessions([session], { ...empty, projects: ['other'] })).toEqual([]);
    expect(filterSessions([session], { ...empty, kinds: ['manual'] })).toEqual([]);
    expect(filterSessions([session], { ...empty, from: '2026-10-28' })).toEqual([]);
  });
  it('keeps pauses empty and clips actual segments at midnight', () => {
    const { segments } = timelineSegments([session], from + 9.25 * HOUR, from + 10.75 * HOUR);
    expect(segments.map(({ start, end }) => [start, end])).toEqual([
      [from + 9.25 * HOUR, from + 9.5 * HOUR], [from + 10.5 * HOUR, from + 10.75 * HOUR],
    ]);
    expect(segments.every((segment) => !segment.estimated)).toBe(true);
  });
  it('puts concurrent segments in separate lanes and reuses a free lane', () => {
    const second = { ...session, id: 'second', segments: [{ start: from + 9.25 * HOUR, end: from + 10 * HOUR }] };
    const { segments, lanes } = timelineSegments([session, second], from, from + 24 * HOUR);
    expect(lanes).toBe(2);
    expect(segments.map((segment) => segment.lane)).toEqual([0, 1, 0]);
  });
  it('marks legacy spans as estimates instead of presenting pause locations as exact', () => {
    const { segments } = timelineSegments([{ ...session, segments: undefined, duration: MIN }], from, from + 24 * HOUR);
    expect(segments).toHaveLength(1);
    expect(segments[0].estimated).toBe(true);
  });
});
