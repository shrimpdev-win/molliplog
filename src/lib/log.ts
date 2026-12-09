import type { Session, SessionKind } from '../state/types';
import { addDays } from './time';

export interface LogFilters {
  query: string;
  projects: string[];
  kinds: SessionKind[];
  from: string;
  to: string;
}

export function filterSessions(sessions: Session[], filters: LogFilters): Session[] {
  const query = filters.query.trim().toLocaleLowerCase();
  const from = filters.from ? new Date(`${filters.from}T00:00`).getTime() : -Infinity;
  const to = filters.to ? addDays(new Date(`${filters.to}T00:00`).getTime(), 1) : Infinity;
  return sessions.filter((session) => (!query || [session.name, session.note ?? '', ...(session.tags ?? [])]
    .join(' ').toLocaleLowerCase().includes(query.replace(/^#/, '')))
    && (filters.projects.length === 0 || filters.projects.includes(session.projectId))
    && (filters.kinds.length === 0 || filters.kinds.includes(session.kind))
    && session.start >= from && session.start < to);
}

export interface TimelineSegment {
  session: Session;
  start: number;
  end: number;
  estimated: boolean;
  lane: number;
}

export function timelineSegments(sessions: Session[], from: number, to: number): { segments: TimelineSegment[]; lanes: number } {
  const segments = sessions.flatMap((session) => (session.segments ?? [{ start: session.start, end: session.end }])
    .map((segment) => ({ session, start: Math.max(from, segment.start), end: Math.min(to, segment.end), estimated: !session.segments, lane: 0 }))
    .filter((segment) => segment.end > segment.start))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  // Reuse the earliest finishing lane in O(log n), including heavily overlapping imports.
  const heap: { end: number; lane: number }[] = [];
  let lanes = 0;
  const push = (value: { end: number; lane: number }) => {
    let i = heap.push(value) - 1;
    while (i > 0) { const parent = (i - 1) >> 1; if (heap[parent].end <= value.end) break; heap[i] = heap[parent]; i = parent; }
    heap[i] = value;
  };
  const pop = () => {
    const first = heap[0], last = heap.pop()!;
    if (heap.length) {
      let i = 0;
      while (i * 2 + 1 < heap.length) {
        let child = i * 2 + 1;
        if (child + 1 < heap.length && heap[child + 1].end < heap[child].end) child++;
        if (heap[child].end >= last.end) break;
        heap[i] = heap[child]; i = child;
      }
      heap[i] = last;
    }
    return first;
  };
  for (const segment of segments) {
    const lane = heap.length && heap[0].end <= segment.start ? pop().lane : lanes++;
    segment.lane = lane;
    push({ end: segment.end, lane });
  }
  return { segments, lanes: Math.max(1, lanes) };
}
