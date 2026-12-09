import type { Data } from '../state/types';
import { projectIdleTimeout } from './idleTracking';

export const validProgram = (value: unknown): value is string => typeof value === 'string'
  && value.length <= 260 && value === value.trim() && /^[^\\/:*?"<>|\x00-\x1f]+\.exe$/i.test(value);
export const sameProgram = (a: string | null | undefined, b: string | null | undefined) =>
  Boolean(a && b && a.toLowerCase() === b.toLowerCase());
export const validPrograms = (value: unknown): value is string[] => Array.isArray(value) && value.every(validProgram);
export function normalizePrograms(values: unknown[]): string[] {
  const seen = new Set<string>();
  return values.filter((value): value is string => {
    if (!validProgram(value) || seen.has(value.toLowerCase())) return false;
    seen.add(value.toLowerCase());
    return true;
  });
}
/** An explicit list (including an empty one) takes precedence over old single-program settings. */
type ProgramSettings = { focusPrograms?: unknown; focusProgram?: unknown; programMonitoring?: unknown };
export function selectedPrograms(project?: ProgramSettings): string[] {
  return normalizePrograms(Array.isArray(project?.focusPrograms) ? project.focusPrograms : [project?.focusProgram]);
}
export function projectPrograms(project?: ProgramSettings): string[] {
  return project?.programMonitoring === false ? [] : selectedPrograms(project);
}
export const includesProgram = (programs: string[], executable: string | null | undefined) =>
  programs.some(program => sameProgram(program, executable));
export function samePrograms(a: string[], b: string[]): boolean {
  const left = new Set(a.map(program => program.toLowerCase()));
  const right = new Set(b.map(program => program.toLowerCase()));
  return left.size === right.size && [...left].every(program => right.has(program));
}
/** A reload/replacement starts a new observation window, never an offline interval. */
export function resetProgramObservation(data: Data, now = Date.now()): Data {
  if (!data.timers.some(t => t.programGate)) return data;
  return { ...data, timers: data.timers.map(t => t.programGate ? { ...t,
    programGate: { since: Math.max(now, t.programGate.since), active: false,
      ...(projectIdleTimeout(data.projects.find(p => p.id === t.projectId)) ? { reason: 'idle' as const } : {}),
    },
  } : t) };
}
