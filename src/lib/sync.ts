import { tr } from '../i18n';
import type { Data } from '../state/types';
import { isTauri } from './platform';
import { mergeMany, type BackupSource, type MergeChoices } from './merge';
import { runDataJob } from './dataJobs';
import { decodeRemoteBackup, InvalidRemoteArchive } from './syncDecode';
import { prepareRemoteUpload } from './syncUpload';

export interface RemoteIssue { id: string; version: string; name: string; error: string }
export interface RemoteBackup {
  exists: boolean; data: Data | null; revision: string | null; fileId: string | null;
  sources?: BackupSource[]; fileCount?: number; files?: DriveFile[]; issues?: RemoteIssue[]; totalBytes?: number;
  /** An explicit recovery selection. A report containing issues cannot be uploaded without it. */
  selectedSourceIds?: string[];
}
export interface SyncProgress {
  phase: 'listing' | 'reading' | 'merging' | 'preparing' | 'uploading' | 'verifying' | 'cleaning' | 'saving';
  completed: number; total?: number; downloadedBytes: number; cachedBytes: number;
}
export interface RemoteReadOptions {
  signal?: AbortSignal; onProgress?: (progress: SyncProgress) => void;
  /** Inspect malformed originals without authorizing a partial merge or upload. */
  inspect?: boolean;
  /** Tests may lower these limits; callers cannot raise the application safety limits. */
  limits?: Partial<typeof REMOTE_LIMITS>;
}
export const REMOTE_LIMITS = { fileBytes: 64 * 1024 * 1024, totalBytes: 128 * 1024 * 1024 };
export interface DriveEndpoints { api: string; upload: string }
export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;
export const DRIVE: DriveEndpoints = { api: 'https://www.googleapis.com/drive/v3', upload: 'https://www.googleapis.com/upload/drive/v3' };
export const SYNC_FILE = 'molliplog-sync.json';
export const SYNC_PREFIX = 'molliplog-sync-v3-';
const CONFLICT = '드라이브 파일을 읽지 못했어요. 상태를 다시 확인해 주세요.';

/** Session-only cache; a different token, endpoint or transport can never reuse another account's bodies. */
export class RemoteCache {
  private scope: { token: string; api: string; fetcher: Fetcher } | null = null;
  private rows = new Map<string, { version: string; data: Data; bytes: number }>();
  private bytes = 0;
  private last?: { revision: string; value: WeakRef<RemoteBackup> };
  constructor(private readonly maxBytes = 64 * 1024 * 1024, private readonly maxEntries = 32) {}
  clear() { this.rows.clear(); this.bytes = 0; this.scope = null; this.last = undefined; }
  matching(files: DriveFile[]) { return this.last?.revision === JSON.stringify(files) ? this.last.value.deref() : undefined; }
  remember(token: string, api: string, fetcher: Fetcher, result: RemoteBackup) {
    if (this.scope?.token !== token || this.scope.api !== api || this.scope.fetcher !== fetcher) return;
    // Reuse a result while its screen still owns it without retaining an unbounded source list in the cache.
    if (typeof WeakRef !== 'undefined' && result.revision) this.last = { revision: result.revision, value: new WeakRef(result) };
  }
  prepare(token: string, api: string, fetcher: Fetcher, files: DriveFile[]) {
    if (!this.scope || this.scope.token !== token || this.scope.api !== api || this.scope.fetcher !== fetcher) this.clear();
    this.scope = { token, api, fetcher };
    const versions = new Map(files.map(file => [file.id, file.version]));
    for (const [id, row] of this.rows) if (versions.get(id) !== row.version) { this.rows.delete(id); this.bytes -= row.bytes; }
    // Capture hits before reading misses, so LRU eviction cannot turn this read into a cache-thrashing loop.
    return new Map([...this.rows].map(([id, row]) => [id, { data: row.data, bytes: row.bytes }]));
  }
  put(token: string, api: string, fetcher: Fetcher, file: DriveFile, data: Data, bytes: number) {
    if (this.scope?.token !== token || this.scope.api !== api || this.scope.fetcher !== fetcher || bytes > this.maxBytes) return;
    const previous = this.rows.get(file.id);
    if (previous) { this.bytes -= previous.bytes; this.rows.delete(file.id); }
    this.rows.set(file.id, { version: file.version, data, bytes }); this.bytes += bytes;
    while (this.bytes > this.maxBytes || this.rows.size > this.maxEntries) {
      const oldest = this.rows.keys().next().value!;
      this.bytes -= this.rows.get(oldest)!.bytes; this.rows.delete(oldest);
    }
  }
}

export class GoogleAuthExpired extends Error {
  constructor() { super(tr("구글 연결이 만료됐어요. 다시 연결해 주세요.")); this.name = 'GoogleAuthExpired'; }
}

export async function transport(input: string, init?: RequestInit): Promise<Response> {
  const timeout = AbortSignal.timeout(20_000);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  const options = { ...init, redirect: 'error' as const, signal };
  // Keep the composed signal active through body consumption. WebKit can otherwise
  // collect its abort forwarding; adapters may also settle only after a late reply.
  return new Promise<Response>((resolve, reject) => {
    let settled = false, finished = false;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let bodyController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const cleanup = () => signal.removeEventListener('abort', abort);
    const finish = () => {
      finished = true; cleanup();
      reader?.releaseLock(); reader = null;
    };
    const cancelBody = (reason: unknown) => {
      // Do not let a native adapter's pending/rejected cancellation hold up the UI.
      void reader?.cancel(reason).catch(() => undefined);
      finish();
    };
    const abort = () => {
      if (finished) return;
      const reason = signal.reason ?? new DOMException('The request was aborted.', 'AbortError');
      if (!settled) { settled = true; reject(reason); }
      else bodyController?.error(reason);
      cancelBody(reason);
    };
    if (signal.aborted) { abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
    void (async () => {
      if (isTauri) {
        const { fetch } = await import('@tauri-apps/plugin-http');
        signal.throwIfAborted();
        return fetch(input, { ...options, maxRedirections: 0, connectTimeout: 20_000 });
      }
      return globalThis.fetch(input, options);
    })().then(response => {
      if (settled) { void response.body?.cancel().catch(() => undefined); return; }
      if (!response.body) { settled = true; finish(); resolve(response); return; }
      try {
        reader = response.body.getReader();
        const body = new ReadableStream<Uint8Array>({
          start(controller) { bodyController = controller; },
          async pull(controller) {
            try {
              const next = await reader!.read();
              if (finished) return;
              if (next.done) { controller.close(); finish(); }
              else controller.enqueue(next.value);
            } catch (error) {
              if (!finished) { controller.error(error); finish(); }
            }
          },
          cancel(reason) { if (!finished) cancelBody(reason); },
        });
        const wrapped = new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
        // Preserve fetch metadata while all body readers use the guarded stream.
        for (const key of ['url', 'type', 'redirected'] as const) Object.defineProperty(wrapped, key, { value: response[key] });
        settled = true; resolve(wrapped);
      } catch (error) { settled = true; cancelBody(error); reject(error); }
    }, error => {
      if (settled) return;
      settled = true; finish(); reject(error);
    });
  });
}

const discardBody = (response: Response) => { void response.body?.cancel().catch(() => undefined); };

function fail(status: number): never {
  if (status === 401) throw new GoogleAuthExpired();
  if (status === 403) throw new Error(tr("구글 드라이브 접근 권한을 확인해 주세요. 연결을 끊고 다시 연결하면 권한을 다시 물어봐요."));
  if (status === 404 || status === 409 || status === 412) throw new Error(tr(CONFLICT));
  if (status === 429 || status >= 500) throw new Error(tr("구글 드라이브가 잠시 응답하지 않아요. 잠시 뒤 다시 시도해 주세요."));
  throw new Error(tr("구글 드라이브 요청을 완료하지 못했어요. (HTTP {0})", status));
}


const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
export interface DriveFile { id: string; version: string; name?: string; size?: string }
const validFile = (value: unknown): value is DriveFile => !!value && typeof value === 'object' && 'id' in value && typeof value.id === 'string' && /^[\w-]+$/.test(value.id) && 'version' in value && typeof value.version === 'string';

/** Enumerate every page, including duplicate legacy files and concurrent immutable uploads. */
async function findFiles(token: string, fetcher: Fetcher, endpoints: DriveEndpoints, options: RemoteReadOptions): Promise<DriveFile[]> {
  const files = new Map<string, DriveFile>();
  const visited = new Set<string>();
  let pageToken = '';
  do {
    options.signal?.throwIfAborted();
    const query = new URLSearchParams({ spaces: 'appDataFolder',
      q: `(name = '${SYNC_FILE}' or name contains '${SYNC_PREFIX}') and trashed = false`,
      fields: 'nextPageToken,incompleteSearch,files(id,version,name,size)', pageSize: '1000', ...(pageToken ? { pageToken } : {}) });
    const response = await fetcher(`${endpoints.api}/files?${query}`, { headers: bearer(token), cache: 'no-store', signal: options.signal });
    if (!response.ok) { discardBody(response); fail(response.status); }
    const body = await response.json() as { files?: unknown; nextPageToken?: unknown; incompleteSearch?: boolean };
    if (!Array.isArray(body.files) || body.incompleteSearch) throw new Error(tr("드라이브 파일 목록을 모두 읽지 못했어요. 다시 시도해 주세요."));
    for (const file of body.files) {
      if (!validFile(file)) throw new Error(tr("드라이브 파일 응답을 읽지 못했어요."));
      files.set(file.id, { id: file.id, version: file.version, ...(typeof file.name === 'string' ? { name: file.name } : {}), ...(typeof file.size === 'string' ? { size: file.size } : {}) });
    }
    options.onProgress?.({ phase: 'listing', completed: files.size, downloadedBytes: 0, cachedBytes: 0 });
    if (body.nextPageToken !== undefined && typeof body.nextPageToken !== 'string') throw new Error(tr("드라이브 페이지 정보를 읽지 못했어요."));
    pageToken = body.nextPageToken as string || '';
    if (pageToken && visited.has(pageToken)) throw new Error(tr("드라이브 파일 목록이 반복돼요. 다시 시도해 주세요."));
    visited.add(pageToken);
  } while (pageToken);
  return [...files.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export async function readAccount(token: string, fetcher: Fetcher = transport, endpoints: DriveEndpoints = DRIVE, signal?: AbortSignal): Promise<{ email: string; name: string }> {
  const response = await fetcher(`${endpoints.api}/about?fields=user(emailAddress,displayName)`, { headers: bearer(token), cache: 'no-store', signal });
  if (!response.ok) { discardBody(response); fail(response.status); }
  const body = await response.json() as { user?: { emailAddress?: unknown; displayName?: unknown } };
  const email = typeof body.user?.emailAddress === 'string' ? body.user.emailAddress : '';
  const name = typeof body.user?.displayName === 'string' ? body.user.displayName : '';
  return { email, name };
}


function limitError(reason: string) {
  return new Error(tr("{0}. 기기의 메모리를 보호하려고 전체 확인을 중단했어요. 일부 파일만 합치지는 않았으며 드라이브 원본과 이 기기의 기록은 그대로예요. 현재 한 파일 64 MiB, 전체 원본 본문 128 MiB까지 확인할 수 있어요. 지금은 각 기기의 백업 내보내기·불러오기로 자료를 옮겨 주세요.", reason));
}

/** Count bytes from the actual stream, never trust Content-Length or metadata alone. */
async function boundedText(response: Response, maximum: number, signal: AbortSignal | undefined, onBytes: (bytes: number) => void) {
  const declared = Number(response.headers.get('Content-Length'));
  if (Number.isFinite(declared) && declared > maximum) { void response.body?.cancel().catch(() => undefined); throw limitError(tr("백업의 읽기 용량 한도를 넘었어요")); }
  if (!response.body) return { text: '', bytes: 0 };
  const reader = response.body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true });
  let parts: string[] | null = [];
  let bytes = 0;
  const abort = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    while (true) {
      signal?.throwIfAborted();
      const next = await reader.read();
      signal?.throwIfAborted();
      bytes += next.value?.byteLength ?? 0;
      if (bytes > maximum) { abort(); throw limitError(tr("백업의 읽기 용량 한도를 넘었어요")); }
      if (parts) {
        try { parts.push(decoder.decode(next.value, { stream: !next.done })); }
        catch { parts = null; } // Count the remaining bytes even for an unreadable archive.
      }
      if (next.done) break;
      onBytes(bytes);
    }
    // Empty input follows the same invalid-archive path as unreadable JSON.
    return { text: parts?.join('') ?? '', bytes };
  } finally { signal?.removeEventListener('abort', abort); if (signal?.aborted) abort(); reader.releaseLock(); }
}

export function selectRemoteSources(report: RemoteBackup, selectedIds: string[]): RemoteBackup {
  const selected = new Set(selectedIds), sources = report.sources?.filter(source => selected.has(source.id)) ?? [];
  if (!sources.length || sources.length !== selected.size) throw new Error(tr("검사를 통과한 백업을 하나 이상 선택해 주세요."));
  return { ...report, sources, selectedSourceIds: [...selected], data: sources[0].data };
}

export async function readRemote(token: string, fetcher: Fetcher = transport, endpoints: DriveEndpoints = DRIVE, cache?: RemoteCache, options: RemoteReadOptions = {}): Promise<RemoteBackup> {
  const limits = { ...REMOTE_LIMITS };
  for (const key of Object.keys(limits) as (keyof typeof limits)[]) {
    const requested = options.limits?.[key];
    if (requested !== undefined && Number.isFinite(requested) && requested > 0) limits[key] = Math.min(limits[key], requested);
  }
  options.signal?.throwIfAborted();
  const files = await findFiles(token, fetcher, endpoints, options);
  const cached = cache?.prepare(token, endpoints.api, fetcher, files);
  const previous = cache?.matching(files);
  if (previous && !options.limits && !previous.issues?.length) {
    options.onProgress?.({ phase: 'reading', completed: files.length, total: files.length, downloadedBytes: 0, cachedBytes: [...(cached?.values() ?? [])].reduce((sum, row) => sum + row.bytes, 0) });
    options.signal?.throwIfAborted(); return previous;
  }
  if (!files.length) return { exists: false, data: null, revision: null, fileId: null };
  const sources: BackupSource[] = [];
  const issues: RemoteIssue[] = [];
  let downloadedBytes = 0, cachedBytes = 0, completed = 0;
  let lastProgress = -Infinity;
  const progress = (phase: SyncProgress['phase'], partial = 0) => {
    const now = performance.now();
    if (partial && now - lastProgress < 100) return;
    lastProgress = now;
    options.onProgress?.({ phase, completed, total: files.length, downloadedBytes: downloadedBytes + partial, cachedBytes });
  };
  // Bounded sequential reads keep large histories from issuing an unbounded request fanout.
  for (const file of files) {
    options.signal?.throwIfAborted();
    const known = cached?.get(file.id);
    if (known) {
      if (known.bytes > limits.fileBytes || downloadedBytes + cachedBytes + known.bytes > limits.totalBytes) throw limitError(tr("전체 백업의 읽기 용량 한도를 넘었어요"));
      sources.push({ id: file.id, data: known.data }); cachedBytes += known.bytes; completed++; progress('reading'); continue;
    }
    const response = await fetcher(`${endpoints.api}/files/${file.id}?alt=media`, { headers: bearer(token), cache: 'no-store', signal: options.signal });
    if (!response.ok) { discardBody(response); fail(response.status); }
    const body = await boundedText(response, Math.min(limits.fileBytes, limits.totalBytes - downloadedBytes - cachedBytes), options.signal, bytes => progress('reading', bytes));
    downloadedBytes += body.bytes;
    try {
      const data = await decodeRemoteBackup(body.text, options.signal);
      cache?.put(token, endpoints.api, fetcher, file, data, body.bytes);
      sources.push({ id: file.id, data });
    } catch (error) {
      if (!options.inspect || !(error instanceof InvalidRemoteArchive)) throw error;
      issues.push({ id: file.id, version: file.version, name: file.name ?? file.id, error: error.message });
    }
    completed++; progress('reading');
  }
  progress('merging');
  const data = !sources.length ? null : sources.length === 1 ? sources[0].data : (await runDataJob({ kind: 'merge', local: sources[0].data, remote: sources.slice(1), choices: {} }, options.signal)).data;
  options.signal?.throwIfAborted();
  const result = { exists: true, data, sources, revision: JSON.stringify(files), fileId: files[0].id, fileCount: files.length, files, totalBytes: downloadedBytes + cachedBytes, ...(issues.length ? { issues } : {}) };
  cache?.remember(token, endpoints.api, fetcher, result);
  return result;
}

async function uploadAndVerify(
  token: string,
  input: Data,
  fetcher: Fetcher,
  endpoints: DriveEndpoints,
  options: Pick<RemoteReadOptions, 'signal' | 'onProgress'>,
  priorTotalBytes?: number,
): Promise<string> {
  options.signal?.throwIfAborted();
  options.onProgress?.({ phase: 'preparing', completed: 0, downloadedBytes: 0, cachedBytes: 0 });
  const codec = prepareRemoteUpload(input, options.signal);
  try {
    const bytes = await codec.ready;
    options.signal?.throwIfAborted();
    if (bytes.length > REMOTE_LIMITS.fileBytes || (priorTotalBytes !== undefined && priorTotalBytes + bytes.length > REMOTE_LIMITS.totalBytes)) {
      throw limitError(tr("새 원본을 추가하면 동기화 읽기 용량 한도를 넘어요"));
    }
    const name = `${SYNC_PREFIX}${crypto.randomUUID()}.json`;
    const metadata = JSON.stringify({ name, parents: ['appDataFolder'], mimeType: 'application/json' });
    const progress = (phase: SyncProgress['phase'], completed: number) => options.onProgress?.({ phase, completed, total: bytes.length, downloadedBytes: 0, cachedBytes: 0 });
    progress('uploading', 0);
    options.signal?.throwIfAborted();
    let response: Response;
    if (bytes.length <= 5 * 1024 * 1024) {
      const content = new TextDecoder().decode(bytes);
      const boundary = `molliplog-${crypto.randomUUID()}`;
      const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`
        + `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${content}\r\n--${boundary}--`;
      response = await fetcher(`${endpoints.upload}/files?uploadType=multipart&fields=id`, {
        method: 'POST', headers: { ...bearer(token), 'Content-Type': `multipart/related; boundary=${boundary}` }, body, signal: options.signal,
      });
    } else {
      const started = await fetcher(`${endpoints.upload}/files?uploadType=resumable&fields=id`, {
        method: 'POST', headers: { ...bearer(token), 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'application/json', 'X-Upload-Content-Length': String(bytes.length) }, body: metadata, signal: options.signal,
      });
      discardBody(started);
      if (!started.ok) fail(started.status);
      const location = started.headers.get('Location');
      let uploadOrigin: string | null = null;
      if (location) {
        try { uploadOrigin = new URL(location).origin; } catch { uploadOrigin = null; }
      }
      if (!location || uploadOrigin !== new URL(endpoints.upload).origin) throw new Error(tr("안전한 드라이브 업로드 주소를 받지 못했어요."));
      response = started;
      for (let offset = 0; offset < bytes.length; offset += 4 * 1024 * 1024) {
        options.signal?.throwIfAborted();
        const end = Math.min(bytes.length, offset + 4 * 1024 * 1024);
        response = await fetcher(location, { method: 'PUT', headers: { ...bearer(token), 'Content-Type': 'application/json', 'Content-Range': `bytes ${offset}-${end - 1}/${bytes.length}` }, body: bytes.slice(offset, end).buffer, signal: options.signal });
        if (end < bytes.length) {
          discardBody(response);
          if (response.status !== 308) fail(response.status);
          if (response.headers.get('Range') !== `bytes=0-${end - 1}`) throw new Error(tr("드라이브가 업로드 구간을 확인하지 못했어요. 기존 백업은 유지돼요. 다시 동기화해 주세요."));
        }
        progress('uploading', end);
      }
    }
    if (!response.ok) { discardBody(response); fail(response.status); }
    options.signal?.throwIfAborted(); progress('verifying', bytes.length);
    const uploaded = await response.json() as { id?: unknown };
    if (typeof uploaded.id !== 'string' || !/^[\w-]+$/.test(uploaded.id)) throw new Error(tr("업로드 결과를 확인하지 못했어요. 드라이브 상태를 다시 확인해 주세요."));
    const verify = await fetcher(`${endpoints.api}/files/${uploaded.id}?alt=media`, { headers: bearer(token), cache: 'no-store', signal: options.signal });
    if (!verify.ok) { discardBody(verify); fail(verify.status); }
    const verified = await boundedText(verify, bytes.length + 1024 * 1024, options.signal, () => undefined);
    await codec.verify(verified.text);
    options.signal?.throwIfAborted();
    return uploaded.id;
  } finally { codec.dispose(); }
}

/** Every upload creates a new file. A race can add files, but cannot replace another device's data. */
export async function writeRemote(token: string, previous: RemoteBackup, input: Data, fetcher: Fetcher = transport, endpoints: DriveEndpoints = DRIVE, options: Pick<RemoteReadOptions, 'signal' | 'onProgress'> = {}): Promise<void> {
  options.signal?.throwIfAborted();
  if (previous.issues?.length && (!previous.selectedSourceIds?.length || !previous.sources?.length || previous.sources.some(source => !previous.selectedSourceIds!.includes(source.id)))) throw new Error(tr("읽지 못한 원본을 확인하고 정상 백업을 명시적으로 선택해 주세요."));
  await uploadAndVerify(token, input, fetcher, endpoints, options, previous.totalBytes ?? 0);
}

/** Determine which remote files were safely included in the merged snapshot and are eligible for compaction deletion. */
export function compactTargets(previous: RemoteBackup): DriveFile[] {
  const files = previous.files ?? [];
  if (!files.length) return [];
  const hasIssues = Boolean(previous.issues?.length);
  const selected = previous.selectedSourceIds;
  const mergedIds = new Set((previous.sources ?? []).map(source => source.id));
  const hasUnselected = Boolean(selected?.length) || (mergedIds.size > 0 && mergedIds.size < files.length);
  if (hasIssues || hasUnselected) {
    // Never delete unreadable/corrupted or unselected originals excluded from the merge.
    const allowedIds = selected?.length
      ? new Set(selected.filter(id => mergedIds.has(id)))
      : mergedIds;
    return files.filter(file => allowedIds.has(file.id));
  }
  return files;
}

/** User-initiated compaction: uploads and strictly verifies one merged snapshot first, then removes superseded files. */
export async function compactRemote(
  token: string,
  previous: RemoteBackup,
  input: Data,
  fetcher: Fetcher = transport,
  endpoints: DriveEndpoints = DRIVE,
  options: Pick<RemoteReadOptions, 'signal' | 'onProgress'> & { keptId?: string; onUploaded?: (keptId: string) => void } = {},
): Promise<{ keptId: string; deleted: number; failed: number }> {
  options.signal?.throwIfAborted();
  const eligible = compactTargets(previous);
  if (!eligible.length) return { keptId: options.keptId ?? '', deleted: 0, failed: 0 };
  const keptId = options.keptId ?? await uploadAndVerify(token, input, fetcher, endpoints, options, undefined);
  if (!options.keptId) options.onUploaded?.(keptId);
  const targets = eligible.filter(file => file.id !== keptId);
  if (!targets.length) return { keptId, deleted: 0, failed: 0 };
  let deleted = 0, failed = 0;
  for (let i = 0; i < targets.length; i++) {
    options.signal?.throwIfAborted();
    options.onProgress?.({ phase: 'cleaning', completed: i, total: targets.length, downloadedBytes: 0, cachedBytes: 0 });
    try {
      const res = await fetcher(`${endpoints.api}/files/${targets[i].id}`, { method: 'DELETE', headers: bearer(token), signal: options.signal });
      discardBody(res);
      if (res.ok || res.status === 404) deleted++;
      else if (res.status === 401) fail(401);
      else failed++;
    } catch (error) {
      if (error instanceof GoogleAuthExpired || options.signal?.aborted) throw error;
      failed++;
    }
  }
  options.onProgress?.({ phase: 'cleaning', completed: targets.length, total: targets.length, downloadedBytes: 0, cachedBytes: 0 });
  return { keptId, deleted, failed };
}

/** Compatibility helper for two-way merges; the UI supplies choices for each conflicted item. */
export function mergeBackups(local: Data, remote: Data, preference: 'local' | 'remote' | MergeChoices = {}) {
  return mergeMany(local, [{ id: 'remote', data: remote }], preference);
}
