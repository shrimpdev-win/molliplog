import { tr } from '../i18n';
import { useEffect, useMemo, useRef } from 'react';
import { configureProgramTracking, findWatchedProcesses, readProgramActivity, supportsProgramTracking } from '../lib/programTracking';
import { normalizePrograms, projectPrograms } from '../lib/focusProgram';
import type { Action } from './reducer';
import { focusProgramsFor, idleTimeoutFor } from './selectors';
import type { State } from './types';
import type { ShowToast } from './toasts';

// Serialize setup/cleanup so an old cleanup cannot disable a newer monitor.
let configuration: Promise<unknown> = Promise.resolve();
function configure(programs: string[], idleTimeouts: number[] = []): Promise<unknown> {
  configuration = configuration.catch(() => {}).then(() => configureProgramTracking(programs, idleTimeouts));
  return configuration;
}

function useProgramLaunch(state: State, dispatch: (action: Action) => boolean, toast: ShowToast) {
  // Watch through pauses, saves and breaks so another sample of the same
  // application cannot undo a manual stop.
  const enabled = useMemo(() => new Map(state.projects.filter(project => project.autoStartOnProgramLaunch)
    .map(project => [project.id, projectPrograms(project)])), [state.projects]);
  const watches = enabled.size ? JSON.stringify(state.timers.flatMap(timer =>
    enabled.get(timer.projectId)?.map(executable => [timer.id, timer.projectId, executable]) ?? [])) : '[]';
  const observed = useRef(new Map<string, Set<number>>());
  useEffect(() => {
    if (!supportsProgramTracking) return;
    const entries: [string, string, string][] = JSON.parse(watches);
    const keys = new Set(entries.map(entry => JSON.stringify(entry)));
    for (const key of observed.current.keys()) if (!keys.has(key)) observed.current.delete(key);
    if (!entries.length) return;
    const names = normalizePrograms(entries.map(([, , name]) => name));
    let disposed = false;
    let timeout: ReturnType<typeof setTimeout>;
    let warned = false;
    const poll = async () => {
      try {
        const processes = await findWatchedProcesses(names);
        if (disposed) return;
        const byName = new Map<string, Set<number>>();
        for (const { executable, pid } of processes) {
          const name = executable.toLowerCase();
          const pids = byName.get(name);
          if (pids) pids.add(pid);
          else byName.set(name, new Set([pid]));
        }
        for (const entry of entries) {
          const [id, , executable] = entry;
          const key = JSON.stringify(entry);
          const current = byName.get(executable.toLowerCase());
          if (!current) { observed.current.delete(key); continue; }
          const previous = observed.current.get(key);
          // Another browser helper process does not mean the browser relaunched.
          if (!previous || ![...current].some(pid => previous.has(pid))) {
            if (!dispatch({ type: 'start', id, launchedProgram: executable, now: Date.now() })) continue;
          }
          observed.current.set(key, current);
        }
        warned = false;
      } catch {
        if (!disposed && !warned) toast(tr("프로그램 실행 여부를 확인하지 못했어요. 잠시 뒤 다시 확인해요."));
        warned = true;
      } finally {
        if (!disposed) timeout = setTimeout(poll, warned ? 3000 : 1000);
      }
    };
    void poll();
    return () => { disposed = true; clearTimeout(timeout); };
  }, [watches, dispatch, toast]);
}

export function useProgramTracking(state: State, dispatch: (action: Action) => boolean, toast: ShowToast) {
  useProgramLaunch(state, dispatch, toast);
  // Preserve executable spelling: the Windows monitor compares ASCII case only.
  const programs = JSON.stringify(normalizePrograms(state.timers.filter(t => t.running)
    .flatMap(t => focusProgramsFor(t, state.projects))).sort());
  const idleTimeouts = JSON.stringify([...new Set(state.timers.filter(t => t.running)
    .map(t => idleTimeoutFor(t, state.projects)).filter(Boolean))].sort((a, b) => a - b));
  const sinceRef = useRef<number | null>(null);
  const activeRef = useRef(false);
  useEffect(() => () => {
    if (activeRef.current) {
      activeRef.current = false;
      sinceRef.current = null;
      void configure([]).catch(() => {});
    }
  }, []);
  useEffect(() => {
    if (!supportsProgramTracking) return;
    if (programs === '[]' && idleTimeouts === '[]') {
      if (activeRef.current) {
        activeRef.current = false;
        sinceRef.current = null;
        void configure([]).catch(() => {});
      }
      return;
    }
    let disposed = false;
    let timeout: ReturnType<typeof setTimeout>;
    sinceRef.current ??= Date.now();
    activeRef.current = true;
    let warned = false;
    const selected = JSON.parse(programs) as string[];
    const timeouts = JSON.parse(idleTimeouts) as number[];
    const poll = async () => {
      try {
        if (warned) await configure(selected, timeouts);
        const cursor = sinceRef.current ?? Date.now();
        sinceRef.current = cursor;
        const activity = await readProgramActivity(cursor);
        if (disposed) return;
        // Detect wall-clock rollback (>5s) so program/idle timers never freeze permanently.
        if (Number.isFinite(activity.through) && activity.through < cursor - 5_000) {
          sinceRef.current = activity.through;
          dispatch({ type: 'rebaseClock', now: activity.through });
        }
        // A close/save may briefly defer samples. Keep the cursor so the next
        // read can recover those intervals after hiding to the tray or canceling.
        if (dispatch({ type: 'programActivity', activity })) {
          sinceRef.current = Math.max(sinceRef.current ?? activity.through, activity.through);
        }
        warned = false;
      } catch {
        if (disposed) return;
        // Keep sinceRef intact on transient polling failures so buffered Rust segments recover on retry.
        if (!warned) toast(tr("프로그램·입력 상태를 확인하지 못해 시간 측정을 기다리고 있어요. 자동으로 다시 연결해요."));
        warned = true;
      } finally {
        if (!disposed) timeout = setTimeout(poll, warned ? 3000 : 250);
      }
    };
    void configure(selected, timeouts).then(() => { if (!disposed) void poll(); }).catch(() => {
      if (!disposed) { warned = true; toast(tr("프로그램·입력 감지를 연결하지 못했어요. 자동으로 다시 연결해요.")); void poll(); }
    });
    return () => { disposed = true; clearTimeout(timeout); };
  }, [programs, idleTimeouts, dispatch, toast]);
}
