import { invoke } from './native';
import { isDesktopApp } from './platform';
import type { WorkSegment } from '../state/types';

export interface RunningProgram { executable: string; title: string }
export interface WatchedProcess { executable: string; pid: number }
export interface ProgramSegment { start: number; end: number; executable: string }
export interface IdleActivity { timeoutMs: number; active: boolean; segments: WorkSegment[] }
export interface ProgramActivity { through: number; executable: string | null; segments: ProgramSegment[]; idle?: IdleActivity[] }

export const supportsProgramTracking = isDesktopApp && typeof navigator !== 'undefined' && /Win/i.test(navigator.platform);
export const listRunningPrograms = () => invoke<RunningProgram[]>('list_running_programs');
export const findWatchedProcesses = (programs: string[]) => invoke<WatchedProcess[]>('find_watched_processes', { programs });
export const configureProgramTracking = (programs: string[], idleTimeouts: number[] = []) => invoke<void>('configure_program_tracking', { programs, idleTimeouts });
export const readProgramActivity = (since: number) => invoke<ProgramActivity>('read_program_activity', { since });
