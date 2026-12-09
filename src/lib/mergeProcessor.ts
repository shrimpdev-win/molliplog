import { tr, getLocale } from '../i18n';
import type { Data } from '../state/types';
import type { BackupSource, MergeChoices, MergeResult } from './merge';

interface Pending { choices: MergeChoices; resolve: (value: MergeResult) => void; reject: (error: Error) => void }
const cancelled = () => new DOMException(tr("병합 조건이 바뀌었어요."), 'AbortError');

/** Keep one immutable merge plan in a worker; conflict choices send only a small selection map. */
export function createMergeProcessor(local: Data, remote: BackupSource[]) {
  if (typeof Worker === 'undefined') {
    const plan = import('./merge').then(module => module.prepareMerge(local, remote));
    let disposed = false;
    return { calculate: async (choices: MergeChoices) => { const apply = await plan; if (disposed) throw cancelled(); return apply(choices); }, dispose: () => { disposed = true; } };
  }
  let worker: Worker;
  try { worker = new Worker(new URL('./data-worker.ts', import.meta.url), { type: 'module' }); }
  catch (reason) {
    const error = reason instanceof Error ? reason : new Error(String(reason));
    return { calculate: () => Promise.reject<MergeResult>(error), dispose: () => undefined };
  }
  let ready = false, disposed = false;
  let current: Pending | undefined, pending: Pending | undefined;
  let failure: Error | undefined;
  const next = () => {
    if (!ready || current || !pending || disposed) return;
    current = pending; pending = undefined;
    try { worker.postMessage({ kind: 'resolve-merge', locale: getLocale(), choices: current.choices }); }
    catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
  };
  const fail = (error: Error) => { failure = error; current?.reject(error); pending?.reject(error); current = pending = undefined; worker.terminate(); };
  worker.onmessage = event => {
    if (!event.data.ok) { fail(new Error(event.data.error)); return; }
    if (event.data.ready) ready = true;
    else { current?.resolve(event.data.value); current = undefined; }
    next();
  };
  worker.onmessageerror = () => fail(new Error(tr("병합 자료를 처리하지 못했어요.")));
  worker.onerror = event => { event.preventDefault(); fail(new Error(event.message || tr("병합 자료를 처리하지 못했어요."))); };
  try { worker.postMessage({ kind: 'prepare-merge', local, remote, locale: getLocale() }); } catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
  return {
    calculate(choices: MergeChoices): Promise<MergeResult> {
      if (disposed || failure) return Promise.reject(failure ?? cancelled());
      return new Promise((resolve, reject) => { pending?.reject(cancelled()); pending = { choices, resolve, reject }; next(); });
    },
    dispose() { disposed = true; fail(cancelled()); },
  };
}
