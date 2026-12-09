import { tr } from '../i18n';
interface Shared { url: string; count: number; decoded?: Promise<void>; release?: ReturnType<typeof setTimeout> }
const shared = new Map<Blob, Shared>();

/** One object URL per picture however many previews show it; revoked a moment after the last one leaves. */
export function acquireBlobUrl(blob: Blob): string {
  let entry = shared.get(blob);
  if (!entry) { entry = { url: URL.createObjectURL(blob), count: 0 }; shared.set(blob, entry); }
  if (entry.release !== undefined) { clearTimeout(entry.release); entry.release = undefined; }
  entry.count += 1;
  return entry.url;
}

export function releaseBlobUrl(blob: Blob): void {
  const entry = shared.get(blob);
  if (!entry || entry.count <= 0) return;
  entry.count -= 1;
  if (entry.count > 0) return;
  if (entry.release !== undefined) clearTimeout(entry.release);
  // Switching moods or remounting usually asks for the same picture right away, so keep it briefly.
  entry.release = setTimeout(() => { shared.delete(blob); URL.revokeObjectURL(entry.url); }, 2000);
}

/** Decodes a shared picture once; later previews of the same blob reuse the result. */
export function decodeBlobUrl(blob: Blob, decode: (url: string) => Promise<void>): Promise<void> {
  const entry = shared.get(blob);
  if (!entry) return Promise.reject(new Error(tr("그림 주소를 찾지 못했어요.")));
  if (!entry.decoded) {
    let raw: Promise<void>;
    try { raw = decode(entry.url); } catch (error) { return Promise.reject(error); }
    const pending = raw.catch((error) => {
      if (entry.decoded === pending) entry.decoded = undefined;
      throw error;
    });
    entry.decoded = pending;
  }
  return entry.decoded;
}
