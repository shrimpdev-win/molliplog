import { tr, getLocale } from '../i18n';
import type { Data } from '../state/types';
import { decodeSyncBackup } from './syncFormat';

export class InvalidRemoteArchive extends Error { name = 'InvalidRemoteArchive'; }

export async function decodeRemoteBackup(text: string, signal?: AbortSignal): Promise<Data> {
  signal?.throwIfAborted();
  if (typeof Worker === 'undefined') {
    try { return decodeSyncBackup(text); }
    catch (error) { throw new InvalidRemoteArchive(error instanceof Error ? error.message : tr("백업 형식을 확인하지 못했어요.")); }
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./syncDecode-worker.ts', import.meta.url), { type: 'module' });
    const finish = () => { worker.terminate(); signal?.removeEventListener('abort', abort); };
    const abort = () => { finish(); reject(new DOMException(tr("드라이브 확인을 취소했어요."), 'AbortError')); };
    signal?.addEventListener('abort', abort, { once: true });
    worker.onmessage = event => {
      finish();
      event.data.ok ? resolve(event.data.data) : reject(new InvalidRemoteArchive(event.data.error));
    };
    worker.onmessageerror = () => { finish(); reject(new Error(tr("백업 검사 작업을 실행하지 못했어요. 다시 시도해 주세요."))); };
    // Execution/transport failures are not evidence that a user's archive is corrupt.
    worker.onerror = event => { event.preventDefault(); finish(); reject(new Error(event.message || tr("백업 검사 작업을 실행하지 못했어요. 다시 시도해 주세요."))); };
    try { worker.postMessage({ kind: 'decode', text, locale: getLocale() }); } catch (error) { finish(); reject(error); }
  });
}
