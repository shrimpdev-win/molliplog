import { tr, getLocale } from '../i18n';
import type { Data } from '../state/types';
import { encodeSyncBackup, verifySyncBackup } from './syncFormat';

/** Keep the normalized comparison baseline in one worker through upload and readback.
 * Only transferable UTF-8 bytes leave it; verification never returns a cloned full backup. */
export function prepareRemoteUpload(input: Data, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (typeof Worker === 'undefined') {
    const encoded = encodeSyncBackup(input);
    let disposed = false;
    return {
      ready: Promise.resolve(encoded.bytes),
      async verify(text: string) {
        signal?.throwIfAborted();
        if (disposed) throw new DOMException(tr("동기화 작업을 취소했어요."), 'AbortError');
        verifySyncBackup(text, encoded.data);
      },
      dispose() { disposed = true; },
    };
  }
  const worker = new Worker(new URL('./syncDecode-worker.ts', import.meta.url), { type: 'module' });
  let disposed = false;
  let pending: { resolve: (value: Uint8Array | undefined) => void; reject: (error: Error) => void } | undefined;
  const stop = (error: Error = new DOMException(tr("동기화 작업을 취소했어요."), 'AbortError')) => {
    disposed = true; worker.terminate(); signal?.removeEventListener('abort', abort);
    pending?.reject(error); pending = undefined;
  };
  const abort = () => stop();
  signal?.addEventListener('abort', abort, { once: true });
  worker.onerror = event => { event.preventDefault(); stop(new Error(event.message || tr("업로드 자료를 처리하지 못했어요."))); };
  worker.onmessageerror = () => stop(new Error(tr("업로드 자료를 처리하지 못했어요.")));
  worker.onmessage = event => {
    if (!event.data.ok) { stop(new Error(event.data.error)); return; }
    const task = pending; pending = undefined; task?.resolve(event.data.bytes);
  };
  const request = (message: { kind: 'encode'; data: Data } | { kind: 'verify'; text: string }) => new Promise<Uint8Array | undefined>((resolve, reject) => {
    if (disposed || signal?.aborted) { reject(new DOMException(tr("동기화 작업을 취소했어요."), 'AbortError')); return; }
    if (pending) { reject(new Error(tr("업로드 자료 검사가 아직 진행 중이에요."))); return; }
    pending = { resolve, reject };
    try { worker.postMessage({ ...message, locale: getLocale() }); } catch (error) { stop(error instanceof Error ? error : new Error(String(error))); }
  });
  const ready = request({ kind: 'encode', data: input }).then(bytes => {
    if (!(bytes instanceof Uint8Array)) throw new Error(tr("업로드 자료를 준비하지 못했어요."));
    return bytes;
  });
  return { ready, async verify(text: string) { await request({ kind: 'verify', text }); }, dispose: () => stop() };
}
