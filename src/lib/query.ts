import type { Data, Session, SessionKind, State, WorkSegment } from '../state/types';
import { liveSessions, overlapMs } from '../state/selectors';
import { recordMetrics } from './metrics';
export { recordMetrics } from './metrics';
import { addDays, addMonths, startOfDay, startOfMonth, startOfWeek, toDateInput } from './time';

export type ReportRange = 'day' | 'week' | 'month' | 'year' | 'all' | 'custom';
export interface ReportQuery {
  range: ReportRange; anchor: string; from: string; to: string; query: string;
  projects: string[]; kinds: SessionKind[]; tags: string[]; tasks: string[];
  includeLive: boolean; dateBasis: 'overlap' | 'start'; compare: boolean;
}
export const EMPTY_QUERY: ReportQuery = { range: 'all', anchor: '', from: '', to: '', query: '', projects: [], kinds: [], tags: [], tasks: [], includeLive: false, dateBasis: 'overlap', compare: false };
export const QUERY_KEY = 'molliplog:report-query:v1';
const date = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return NaN;
  const parsed = new Date(`${s}T00:00`).getTime();
  return Number.isFinite(parsed) && toDateInput(parsed) === s ? parsed : NaN;
};
const validDate = (s: string, fallback: number) => {
  if (!s) return fallback;
  const parsed = date(s);
  return Number.isFinite(parsed) ? parsed : fallback;
};
export function loadQuery(): ReportQuery {
  try {
    const q = JSON.parse(localStorage.getItem(QUERY_KEY) ?? 'null');
    if (!q || typeof q !== 'object') return EMPTY_QUERY;
    const result = { ...EMPTY_QUERY };
    for (const key of ['query', 'anchor', 'from', 'to'] as const) {
      if (typeof q[key] === 'string' && (key === 'query' || !q[key] || Number.isFinite(date(q[key])))) result[key] = q[key];
    }
    for (const key of ['projects', 'kinds', 'tags'] as const) {
      if (Array.isArray(q[key]) && q[key].every((v: unknown) => typeof v === 'string')) {
        if (key === 'kinds') result.kinds = q[key].filter((v: string): v is SessionKind => ['pomodoro', 'stopwatch', 'countdown', 'manual'].includes(v));
        else result[key] = q[key];
      }
    }
    if (['day', 'week', 'month', 'year', 'all', 'custom'].includes(q.range)) result.range = q.range;
    if (q.dateBasis === 'start') result.dateBasis = 'start';
    result.includeLive = q.includeLive === true;
    result.compare = q.compare === true;
    return result;
  } catch { return EMPTY_QUERY; }
}

export function queryBounds(q: ReportQuery, sessions: Session[], now: number): { from: number; to: number } {
  const anchor = validDate(q.anchor, now);
  if (q.range === 'day') { const from = startOfDay(anchor); return { from, to: addDays(from, 1) }; }
  if (q.range === 'week') { const from = startOfWeek(anchor); return { from, to: addDays(from, 7) }; }
  if (q.range === 'month') { const from = startOfMonth(anchor); return { from, to: addMonths(from, 1) }; }
  if (q.range === 'year') { const from = new Date(new Date(anchor).getFullYear(), 0, 1).getTime(); return { from, to: addMonths(from, 12) }; }
  let first = now, last = now;
  for (const s of sessions) { first = Math.min(first, s.start); last = Math.max(last, s.end); }
  const parsedFrom = q.range === 'custom' && q.from ? date(q.from) : NaN;
  const parsedTo = q.range === 'custom' && q.to ? date(q.to) : NaN;
  return {
    from: Number.isFinite(parsedFrom) ? parsedFrom : startOfDay(first),
    to: Number.isFinite(parsedTo) ? addDays(parsedTo, 1) : addDays(startOfDay(last), 1),
  };
}

export function matchesQuery(s: Session, q: ReportQuery): boolean {
  return compileQuery(q)(s);
}

const searchText = new WeakMap<Session, string>();
function compileQuery(q: ReportQuery): (s: Session) => boolean {
  const query = q.query.trim().replace(/^#/, '').toLocaleLowerCase();
  const projects = new Set(q.projects), kinds = new Set(q.kinds), tags = new Set(q.tags);
  return (s) => {
    if ((projects.size && !projects.has(s.projectId)) || (kinds.size && !kinds.has(s.kind))
      || (tags.size && !s.tags?.some(tag => tags.has(tag)))) return false;
    if (!query) return true;
    let text = searchText.get(s);
    if (text === undefined) { text = [s.name, s.note ?? '', ...(s.tags ?? [])].join(' ').toLocaleLowerCase(); searchText.set(s, text); }
    return text.includes(query);
  };
}

export function clipSession(session: Session, from: number, to: number, duration = overlapMs(session, from, to)): Session {
  // Most records sit wholly inside the requested period. Reuse their immutable
  // segments instead of allocating another record and segment list per search.
  if (session.start >= from && session.end <= to && duration === session.duration) return session;
  const segments = session.segments?.flatMap((s) => {
    const start = Math.max(from, s.start), end = Math.min(to, s.end);
    return end > start ? [{ start, end }] : [];
  });
  return { ...session, start: Math.max(from, session.start), end: Math.min(to, session.end), duration, ...(segments ? { segments } : {}) };
}

/** Exact union for measured intervals. Legacy intervals use their uniform work density. */
export function unionDuration(sessions: Session[]): number {
  const edges: { at: number; weight: number; delta: number }[] = [];
  for (const s of sessions) {
    const weight = s.segments ? 1 : s.end > s.start ? s.duration / (s.end - s.start) : 0;
    for (const segment of s.segments ?? [{ start: s.start, end: s.end }]) {
      edges.push({ at: segment.start, weight, delta: 1 }, { at: segment.end, weight, delta: -1 });
    }
  }
  edges.sort((a, b) => a.at - b.at);
  let previous = edges[0]?.at ?? 0, total = 0;
  const weights = new Map<number, number>();
  // A max heap keeps overlapping historical densities O(n log n). Scanning all
  // active densities at every edge can freeze reports for tens of seconds.
  const heap: number[] = [];
  const push = (weight: number) => {
    let index = heap.length;
    heap.push(weight);
    while (index > 0) {
      const parent = (index - 1) >>> 1;
      if (heap[parent] >= weight) break;
      heap[index] = heap[parent]; index = parent;
    }
    heap[index] = weight;
  };
  const pop = () => {
    const last = heap.pop()!;
    if (!heap.length) return;
    let index = 0;
    while (index * 2 + 1 < heap.length) {
      let child = index * 2 + 1;
      if (child + 1 < heap.length && heap[child + 1] > heap[child]) child++;
      if (heap[child] <= last) break;
      heap[index] = heap[child]; index = child;
    }
    heap[index] = last;
  };
  for (const edge of edges) {
    total += (edge.at - previous) * (heap[0] ?? 0);
    weights.set(edge.weight, (weights.get(edge.weight) ?? 0) + edge.delta);
    if (!weights.get(edge.weight)) weights.delete(edge.weight);
    if (edge.delta > 0) push(edge.weight);
    while (heap.length && !weights.has(heap[0])) pop();
    previous = edge.at;
  }
  return total;
}

export function querySessions(state: State, q: ReportQuery, now: number, bounds?: { from: number; to: number }) {
  const all = q.includeLive ? [...state.sessions, ...liveSessions(state, now)] : state.sessions;
  const { from, to } = bounds ?? queryBounds(q, all, now);
  const matches = compileQuery(q);
  const sessions: Session[] = [], scoped: Session[] = [];
  let total = 0, estimated = false;
  // A record ending exactly at midnight contributes its count to the new day,
  // even though all of its work belongs to the previous day. Keep it inspectable.
  for (const session of all) {
    if (!matches(session) || (q.dateBasis === 'start' && (session.start < from || session.start >= to))) continue;
    const duration = overlapMs(session, from, to);
    if (duration <= 0 && (session.id.startsWith('live-') || session.end < from || session.end >= to)) continue;
    const clipped = clipSession(session, from, to, duration);
    sessions.push(session); scoped.push(clipped);
    total += clipped.duration;
    estimated ||= clipped.segments === undefined;
  }
  // Only the expanded analysis needs these aggregates. Cache the exact values
  // on first access so ordinary lists, comparisons and exports avoid sorting
  // every work interval, while existing callers retain the same result API.
  let union: number | undefined;
  let metrics: ReturnType<typeof recordMetrics> | undefined;
  return { sessions, scoped, from, to, total,
    get union() { return union ??= unionDuration(scoped); },
    get metrics() { return metrics ??= recordMetrics(sessions, from, to); },
    estimated,
  };
}

export function previousBounds(q: ReportQuery, from: number, to: number) {
  if (q.range === 'month') return { from: addMonths(from, -1), to: from };
  if (q.range === 'year') return { from: addMonths(from, -12), to: from };
  const days = Math.max(1, Math.round((Date.UTC(new Date(to).getFullYear(), new Date(to).getMonth(), new Date(to).getDate()) - Date.UTC(new Date(from).getFullYear(), new Date(from).getMonth(), new Date(from).getDate())) / 86400000));
  return { from: addDays(from, -days), to: from };
}

export function queryCaption(from: number, to: number): string {
  return `${toDateInput(from)} – ${toDateInput(addDays(to, -1))}`;
}

const goalTimelines = new WeakMap<NonNullable<Data['history']>, { length: number; initial?: number; entries: { at: number; goal?: number }[] }>();
export function goalAt(data: Pick<Data, 'history' | 'settings'>, day: number): number {
  const history = data.history;
  if (!history?.length) return data.settings.dailyGoalMin;
  let timeline = goalTimelines.get(history);
  if (!timeline || timeline.length !== history.length) {
    const changes = history.flatMap(entry => entry.changes.filter(c => c.collection === 'settings')
      .map(c => ({ at: entry.at, before: c.before as Data['settings'] | undefined, after: c.after as Data['settings'] | undefined }))).sort((a, b) => a.at - b.at);
    const initial = changes[0]?.before?.dailyGoalMin;
    let goal = initial;
    timeline = { length: history.length, initial, entries: changes.map(change => {
      goal = change.after?.dailyGoalMin ?? goal;
      return { at: change.at, goal };
    }) };
    goalTimelines.set(history, timeline);
  }
  const end = addDays(startOfDay(day), 1);
  let lo = 0, hi = timeline.entries.length;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (timeline.entries[mid].at < end) lo = mid + 1; else hi = mid; }
  // Old backups may describe earlier goals; newer edits no longer create history.
  if (lo === timeline.entries.length) return data.settings.dailyGoalMin;
  return (lo ? timeline.entries[lo - 1].goal : timeline.initial) ?? data.settings.dailyGoalMin;
}

export function scopedSegments(session: Session, from: number, to: number): (WorkSegment & { estimated: boolean; duration: number })[] {
  const clipped = clipSession(session, from, to);
  const segments = clipped.segments ?? (clipped.duration > 0 ? [{ start: clipped.start, end: clipped.end }] : []);
  return segments.map((s) => ({ ...s, estimated: !clipped.segments, duration: clipped.segments ? s.end - s.start : clipped.duration }));
}
