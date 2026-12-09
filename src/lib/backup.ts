import { isFlowFocus, segmentDuration, targetOf, workSegments } from '../state/selectors';
import type { Data } from '../state/types';

/** Restore only measured work up to the known capture instant, never time since the backup. */
export function freezeBackup(data: Data, capturedAt?: number): Data {
  return { ...data, timers: data.timers.map((timer) => {
    const at = capturedAt ?? timer.startedAt ?? timer.segments?.at(-1)?.end ?? timer.sessionStart ?? 0;
    const segments = workSegments(timer, at, isFlowFocus(timer) ? Infinity : targetOf(timer, data.settings, data.projects) ?? Infinity);
    const elapsed = segmentDuration(segments);
    return { ...timer, running: false, programGate: undefined, startedAt: null, segments, elapsed,
      recordedMs: Math.min(timer.recordedMs ?? 0, elapsed), laps: timer.laps.filter((lap) => lap <= elapsed),
    };
  }) };
}
