import type { WorkSegment } from '../state/types';

export const DEFAULT_IDLE_SECONDS = 300;
export const MAX_IDLE_SECONDS = 7200;
export const validIdleSeconds = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_IDLE_SECONDS;
/** Compatibility with settings and backups saved before 0.2.29. */
export const validIdleMinutes = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 120;

type IdleSettings = { idlePause?: unknown; idleTimeoutSec?: unknown; idleTimeoutMin?: unknown };
export function projectIdleSeconds(project?: IdleSettings): number {
  if (validIdleSeconds(project?.idleTimeoutSec)) return project.idleTimeoutSec;
  if (validIdleMinutes(project?.idleTimeoutMin)) return project.idleTimeoutMin * 60;
  return DEFAULT_IDLE_SECONDS;
}

export function projectIdleTimeout(project?: IdleSettings): number {
  return project?.idlePause === true ? projectIdleSeconds(project) * 1000 : 0;
}

/** Intersect ordered observation intervals without filling inactive gaps. */
export function intersectActivity(a: WorkSegment[], b: WorkSegment[]): WorkSegment[] {
  const result: WorkSegment[] = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    const start = Math.max(a[i].start, b[j].start), end = Math.min(a[i].end, b[j].end);
    if (end > start) result.push({ start, end });
    if (a[i].end <= b[j].end) i++; else j++;
  }
  return result;
}
