import { tr, getLocale } from '../i18n';
import type { Data } from '../state/types';
import type { Insights } from '../state/insights';
import type { MergeResult } from './merge';
import type { StoredData, WriteReceipt } from './repository';
import type { CsvJob, DataJob, DigestInput } from './data-work';

export class DataWorkerUnavailable extends Error { name = 'DataWorkerUnavailable'; }

/** Short-lived workers release full histories after each job and support view/unmount cancellation. */
export function runDataJob(job: CsvJob, signal?: AbortSignal): Promise<Blob>;
export function runDataJob(job: Extract<DataJob, { kind: 'export-json' }>, signal?: AbortSignal): Promise<Blob>;
export function runDataJob(job: Extract<DataJob, { kind: 'import-json' }>, signal?: AbortSignal): Promise<Data>;
export function runDataJob(job: Extract<DataJob, { kind: 'measure-json' }>, signal?: AbortSignal): Promise<number>;
export function runDataJob(job: Extract<DataJob, { kind: 'validate' }>, signal?: AbortSignal): Promise<Data>;
export function runDataJob(job: Extract<DataJob, { kind: 'persist-indexed' }>, signal?: AbortSignal): Promise<WriteReceipt>;
export function runDataJob(job: Extract<DataJob, { kind: 'encode-save' }>, signal?: AbortSignal): Promise<Uint8Array>;
export function runDataJob(job: Extract<DataJob, { kind: 'encode-backup' }>, signal?: AbortSignal): Promise<Uint8Array>;
export function runDataJob(job: Extract<DataJob, { kind: 'backup-indexed' }>, signal?: AbortSignal): Promise<void>;
export function runDataJob(job: Extract<DataJob, { kind: 'read-indexed-if-changed' }>, signal?: AbortSignal): Promise<StoredData | null>;
export function runDataJob(job: Extract<DataJob, { kind: 'insights' }>, signal?: AbortSignal): Promise<Insights>;
export function runDataJob(job: Extract<DataJob, { kind: 'digest' }>, signal?: AbortSignal): Promise<string>;
export function runDataJob(job: Extract<DataJob, { kind: 'merge' }>, signal?: AbortSignal): Promise<MergeResult>;
export function runDataJob(job: DataJob, signal?: AbortSignal): Promise<Blob | string | number | MergeResult | Data | Insights | WriteReceipt | StoredData | Uint8Array | null | void> {
  if (signal?.aborted) return Promise.reject(new DOMException(tr("작업을 취소했어요."), 'AbortError'));
  if (typeof Worker === 'undefined') {
    // Match postMessage ownership even in runtimes without workers. Owned
    // normalizers must never retain a caller's mutable graph across an await.
    try {
      const captured = structuredClone(job);
      return import('./data-work').then(async module => {
        if (signal?.aborted) throw new DOMException(tr("작업을 취소했어요."), 'AbortError');
        const value = await module.executeDataJob(captured);
        if (signal?.aborted) throw new DOMException(tr("작업을 취소했어요."), 'AbortError');
        return value;
      });
    } catch (error) { return Promise.reject(error); }
  }
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try { worker = new Worker(new URL('./data-worker.ts', import.meta.url), { type: 'module' }); }
    catch { reject(new DataWorkerUnavailable(tr("백그라운드 작업을 시작하지 못했어요."))); return; }
    const finish = () => { clearTimeout(timer); worker.terminate(); signal?.removeEventListener('abort', abort); };
    const abort = () => { finish(); reject(new DOMException(tr("작업을 취소했어요."), 'AbortError')); };
    const timer = job.kind === 'insights' ? setTimeout(() => { finish(); reject(new Error(tr("계산 시간이 너무 오래 걸려 중단했어요."))); }, 30_000) : undefined;
    signal?.addEventListener('abort', abort, { once: true });
    worker.onmessage = event => { finish(); event.data.ok ? resolve(event.data.value) : reject(new Error(event.data.error)); };
    worker.onmessageerror = () => { finish(); reject(new DataWorkerUnavailable(tr("자료를 처리하지 못했어요. 다시 시도해 주세요."))); };
    worker.onerror = event => { event.preventDefault(); finish(); reject(new DataWorkerUnavailable(event.message || tr("자료를 처리하지 못했어요. 다시 시도해 주세요."))); };
    try { worker.postMessage({ ...job, locale: getLocale() }); } catch (error) { finish(); reject(error); }
  });
}

/** A digest never needs timer or history bodies. */
export function digestInput(data: Data): DigestInput {
  return { sessions: data.sessions, projects: data.projects, tasks: data.tasks, routines: data.routines, versions: data.versions };
}

export async function downloadCsv(filename: string, job: Omit<CsvJob, 'kind'>, signal?: AbortSignal) {
  const blob = await runDataJob({ kind: 'csv', ...job }, signal);
  downloadBlob(filename, blob, signal);
}

export async function downloadJsonBackup(filename: string, data: Data, signal?: AbortSignal) {
  const job = { kind: 'export-json' as const, data, capturedAt: Date.now() };
  let blob: Blob;
  try { blob = await runDataJob(job, signal); }
  catch (error) {
    if (signal?.aborted) throw error;
    // Export is read-only. Keep emergency recovery available if a browser
    // blocks workers; never apply this retry to a save or other mutation.
    const { executeDataJob } = await import('./data-work');
    if (signal?.aborted) throw new DOMException(tr("작업을 취소했어요."), 'AbortError');
    blob = await executeDataJob(job) as Blob;
  }
  downloadBlob(filename, blob, signal);
}

export async function readJsonBackup(file: Blob, signal?: AbortSignal): Promise<Data> {
  try { return await runDataJob({ kind: 'import-json', file }, signal); }
  catch (error) {
    if (signal?.aborted || !(error instanceof DataWorkerUnavailable)) throw error;
    // Reading and validation do not modify the store. Preserve file recovery
    // when workers are blocked without retrying malformed input or cancellation.
    const { executeDataJob } = await import('./data-work');
    signal?.throwIfAborted();
    const data = await executeDataJob({ kind: 'import-json', file }) as Data;
    signal?.throwIfAborted();
    return data;
  }
}

function downloadBlob(filename: string, blob: Blob, signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException(tr("작업을 취소했어요."), 'AbortError');
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = filename;
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
