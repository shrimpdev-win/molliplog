import { expect, test, vi } from 'vitest';
import { initialData } from '../src/state/defaults';
import { reducer, toData } from '../src/state/reducer';
import { validateBackup } from '../src/lib/storage';
import { compactRemote, compactTargets, GoogleAuthExpired, mergeBackups, readAccount, readRemote, RemoteCache, REMOTE_LIMITS, selectRemoteSources, SYNC_FILE, SYNC_PREFIX, transport, writeRemote, type RemoteBackup, type SyncProgress } from '../src/lib/sync';
import * as uploadCodec from '../src/lib/syncUpload';
import { mergeMany, prepareMerge, syncDigest, type MergeResult } from '../src/lib/merge';
import type { Data, Session, State } from '../src/state/types';

const token = 'drive-access-token';
const endpoints = { api: 'https://drive.test/drive/v3', upload: 'https://drive.test/upload/drive/v3' };
const missing: RemoteBackup = { exists: false, data: null, revision: null, fileId: null };
function content(id = 'session'): Data {
  const data = initialData();
  data.sessions = [{ id, name: '작업 🍅', projectId: data.projects[0].id, kind: 'manual', start: 1000, end: 61000, duration: 60000, note: '메모', tags: ['개발'] }];
  return data;
}
const state = (data: Data): State => ({ ...data, events: [] });
const project = (result: MergeResult) => validateBackup(JSON.parse(JSON.stringify(result.data)));

test('transport cancellation settles even when fetch ignores its signal and discards a late response', async () => {
  const controller = new AbortController(), cancel = vi.fn();
  let deliver!: (response: Response) => void, receivedSignal!: AbortSignal;
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
    receivedSignal = init!.signal!;
    return new Promise(resolve => { deliver = resolve; });
  });
  try {
    const pending = transport('https://drive.test/delayed', { signal: controller.signal });
    const cleanup = vi.spyOn(receivedSignal, 'removeEventListener');
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(receivedSignal.aborted).toBe(true);
    expect(cleanup).toHaveBeenCalledWith('abort', expect.any(Function));
    deliver(new Response(new ReadableStream({ cancel })));
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
  } finally { fetch.mockRestore(); }
});

test('transport timeout settles an unresponsive fetch and handles its later rejection', async () => {
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
  let rejectFetch!: (error: Error) => void;
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise((_resolve, reject) => { rejectFetch = reject; }));
  try {
    const pending = transport('https://drive.test/unresponsive');
    expect(timeout).toHaveBeenCalledWith(20_000);
    deadline.abort(new DOMException('The request timed out.', 'TimeoutError'));
    await expect(pending).rejects.toMatchObject({ name: 'TimeoutError' });
    rejectFetch(new Error('late adapter failure'));
    await new Promise(resolve => setTimeout(resolve, 0));
  } finally { fetch.mockRestore(); timeout.mockRestore(); }
});

test('transport removes its abort listener on success and never starts an already cancelled request', async () => {
  const controller = new AbortController(), response = new Response('healthy');
  let receivedSignal!: AbortSignal;
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => { receivedSignal = init!.signal!; return Promise.resolve(response); });
  try {
    const pending = transport('https://drive.test/healthy', { signal: controller.signal });
    const cleanup = vi.spyOn(receivedSignal, 'removeEventListener');
    expect(await (await pending).text()).toBe('healthy');
    expect(cleanup).toHaveBeenCalledWith('abort', expect.any(Function));
    controller.abort();
    await expect(transport('https://drive.test/cancelled', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).toHaveBeenCalledOnce();
  } finally { fetch.mockRestore(); }
});

test.each(['abort', 'timeout'] as const)('transport %s rejects a stalled response body and releases its reader even if adapter cancellation never settles', async kind => {
  const caller = new AbortController(), deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
  let source!: ReadableStreamDefaultController<Uint8Array>, signal!: AbortSignal;
  const cancel = vi.fn(() => new Promise<void>(() => undefined));
  const body = new ReadableStream<Uint8Array>({ start(controller) { source = controller; controller.enqueue(new TextEncoder().encode('{')); }, cancel });
  const response = new Response(body, { status: 200, statusText: 'OK', headers: { 'x-probe': 'preserved' } });
  Object.defineProperties(response, { url: { value: 'https://drive.test/body' }, redirected: { value: true } });
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => { signal = init!.signal!; return Promise.resolve(response); });
  try {
    const received = await transport('https://drive.test/body', { signal: caller.signal });
    expect([received.url, received.status, received.statusText, received.type, received.redirected, received.headers.get('x-probe')])
      .toEqual([response.url, 200, 'OK', response.type, true, 'preserved']);
    const cleanup = vi.spyOn(signal, 'removeEventListener');
    const pending = received.json();
    if (kind === 'abort') caller.abort(); else deadline.abort(new DOMException('Deadline', 'TimeoutError'));
    await expect(pending).rejects.toMatchObject({ name: kind === 'abort' ? 'AbortError' : 'TimeoutError' });
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
    expect(cleanup).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(() => source.enqueue(new TextEncoder().encode('}'))).toThrow();
  } finally { fetch.mockRestore(); timeout.mockRestore(); }
});

test('transport body cancellation handles a late rejected native cancellation', async () => {
  let rejectCancel!: (error: Error) => void;
  const cancel = vi.fn(() => new Promise<void>((_resolve, reject) => { rejectCancel = reject; }));
  const body = new ReadableStream<Uint8Array>({ cancel });
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body));
  try {
    const response = await transport('https://drive.test/reader-cancel');
    await response.body!.cancel();
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
    rejectCancel(new Error('late body cancellation failure'));
    await new Promise(resolve => setTimeout(resolve, 0));
  } finally { fetch.mockRestore(); }
});

function drive(initial: { id: string; data: Data; name?: string }[] = [], pageSize = 1000) {
  const files = new Map(initial.map((file) => [file.id, { name: file.name ?? SYNC_FILE, content: JSON.stringify({ format: 'molliplog-sync-v2', data: file.data }), version: '1' }]));
  let serial = 0;
  const chunks: Uint8Array[] = [];
  let largeName = '';
  const fetcher = vi.fn(async (input: string, init?: RequestInit): Promise<Response> => {
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
    const url = new URL(input), method = init?.method ?? 'GET';
    if (method === 'GET' && url.pathname.endsWith('/files')) {
      const offset = Number(url.searchParams.get('pageToken') ?? 0), rows = [...files].map(([id, file]) => ({ id, version: file.version }));
      return Response.json({ files: rows.slice(offset, offset + pageSize), ...(offset + pageSize < rows.length ? { nextPageToken: String(offset + pageSize) } : {}) });
    }
    if (method === 'GET') return new Response(files.get(url.pathname.split('/').at(-1)!)?.content ?? '', { status: files.has(url.pathname.split('/').at(-1)!) ? 200 : 404 });
    if (method === 'POST' && url.searchParams.get('uploadType') === 'resumable') {
      largeName = JSON.parse(String(init?.body)).name;
      return new Response(null, { status: 200, headers: { Location: endpoints.upload + '/resumable-session' } });
    }
    if (method === 'PUT') {
      const chunk = new Uint8Array(init?.body as ArrayBuffer);
      chunks.push(chunk);
      const range = new Headers(init?.headers).get('Content-Range')!.match(/bytes (\d+)-(\d+)\/(\d+)/)!;
      const end = Number(range[2]), size = Number(range[3]);
      if (end + 1 < size) return new Response(null, { status: 308, headers: { Range: `bytes=0-${end}` } });
      const all = new Uint8Array(size); let offset = 0;
      for (const bytes of chunks) { all.set(bytes, offset); offset += bytes.length; }
      const id = `new-${++serial}`;
      files.set(id, { name: largeName, content: new TextDecoder().decode(all), version: '1' });
      return Response.json({ id });
    }
    expect(method).toBe('POST');
    const boundary = new Headers(init?.headers).get('Content-Type')!.match(/boundary=(.+)$/)![1];
    const [metadata, body] = String(init?.body).split(`--${boundary}`).slice(1, 3).map((part) => JSON.parse(part.split('\r\n\r\n')[1]));
    expect(metadata.parents).toEqual(['appDataFolder']);
    expect(metadata.name).toMatch(/^molliplog-sync-v3-.+\.json$/);
    const id = `new-${++serial}`;
    files.set(id, { name: metadata.name, content: JSON.stringify(body), version: '1' });
    return Response.json({ id });
  });
  return { files, fetcher, chunks };
}

test('every page and duplicate legacy file is read, with tokens confined to headers', async () => {
  const fake = drive([{ id: 'legacy-a', data: content('a') }, { id: 'legacy-b', data: content('b') }, { id: 'new-c', data: content('c'), name: SYNC_PREFIX + 'c.json' }], 1);
  const remote = await readRemote(token, fake.fetcher, endpoints);
  expect(remote.data?.sessions.map((s) => s.id).sort()).toEqual(['a', 'b', 'c']);
  expect(remote.fileCount).toBe(3);
  const query = new URL(fake.fetcher.mock.calls[0][0]).searchParams;
  expect(query.get('spaces')).toBe('appDataFolder');
  expect(query.get('q')).toContain(SYNC_FILE);
  expect(query.get('q')).toContain(SYNC_PREFIX);
  expect(fake.fetcher.mock.calls.filter(([url]) => new URL(url).searchParams.has('pageToken'))).toHaveLength(2);
  for (const [url] of fake.fetcher.mock.calls) expect(url).not.toContain(token);
});

test('absent remote requires one list read', async () => {
  const fake = drive();
  expect(await readRemote(token, fake.fetcher, endpoints)).toEqual(missing);
  expect(fake.fetcher).toHaveBeenCalledOnce();
});

test('remote cache still lists every file, downloads only changed versions and removes absent files', async () => {
  const fake = drive([{ id: 'a', data: content('a') }, { id: 'b', data: content('b') }]);
  const cache = new RemoteCache();
  await readRemote(token, fake.fetcher, endpoints, cache);
  fake.fetcher.mockClear();
  const same = await readRemote(token, fake.fetcher, endpoints, cache);
  expect(same.sources?.map(source => source.id)).toEqual(['a', 'b']);
  expect(fake.fetcher).toHaveBeenCalledTimes(1);
  fake.files.set('b', { name: SYNC_FILE, version: '2', content: JSON.stringify(content('changed-b')) });
  fake.fetcher.mockClear();
  const changed = await readRemote(token, fake.fetcher, endpoints, cache);
  expect(changed.data?.sessions.map(session => session.id).sort()).toEqual(['a', 'changed-b']);
  expect(fake.fetcher.mock.calls.filter(([url]) => url.includes('alt=media')).map(([url]) => new URL(url).pathname.split('/').at(-1))).toEqual(['b']);
  fake.files.delete('a');
  expect((await readRemote(token, fake.fetcher, endpoints, cache)).sources?.map(source => source.id)).toEqual(['b']);
});

test('remote cache is scoped to the account session and cannot serve a different token', async () => {
  const cache = new RemoteCache();
  let bodyReads = 0;
  const fetcher = async (url: string, init?: RequestInit) => {
    if (!url.includes('alt=media')) return Response.json({ files: [{ id: 'same-id', version: '1' }] });
    bodyReads++;
    return Response.json(content(new Headers(init?.headers).get('Authorization') === 'Bearer first' ? 'alice' : 'bob'));
  };
  expect((await readRemote('first', fetcher, endpoints, cache)).data?.sessions[0].id).toBe('alice');
  expect((await readRemote('second', fetcher, endpoints, cache)).data?.sessions[0].id).toBe('bob');
  expect(bodyReads).toBe(2);
});

test('bounded cache reuses captured hits even when earlier misses cause eviction', async () => {
  const fake = drive([{ id: 'a', data: content('a') }, { id: 'b', data: content('b') }]);
  const cache = new RemoteCache(1024 * 1024, 1);
  await readRemote(token, fake.fetcher, endpoints, cache);
  fake.files.get('a')!.version = '2';
  fake.fetcher.mockClear();
  const second = await readRemote(token, fake.fetcher, endpoints, cache);
  expect(second.data?.sessions.map(session => session.id).sort()).toEqual(['a', 'b']);
  expect(fake.fetcher.mock.calls.filter(([url]) => url.includes('alt=media'))).toHaveLength(1);
});

test('a late response from the previous account cannot replace the current cached result', async () => {
  const cache = new RemoteCache();
  let release!: () => void, started!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const downloading = new Promise<void>(resolve => { started = resolve; });
  const fetcher = async (url: string, init?: RequestInit) => {
    if (!url.includes('alt=media')) return Response.json({ files: [{ id: 'same-id', version: '1' }] });
    const first = new Headers(init?.headers).get('Authorization') === 'Bearer first';
    if (first) { started(); await blocked; }
    return Response.json(content(first ? 'alice' : 'bob'));
  };
  const older = readRemote('first', fetcher, endpoints, cache);
  await downloading;
  const current = await readRemote('second', fetcher, endpoints, cache);
  release();
  expect((await older).data?.sessions[0].id).toBe('alice');
  expect(await readRemote('second', fetcher, endpoints, cache)).toBe(current);
  expect(current.data?.sessions[0].id).toBe('bob');
});

test('prepared conflict choices do not mutate original sources or contaminate later choices', () => {
  const original = content();
  const left = toData(reducer(state(original), { type: 'updateSession', id: 'session', patch: { note: 'left' } }));
  const right = toData(reducer(state(original), { type: 'updateSession', id: 'session', patch: { note: 'right' } }));
  const before = JSON.stringify([left, right]);
  const apply = prepareMerge(left, [{ id: 'right', data: right }]);
  const preview = apply();
  const choice = preview.details[0].variants.find(variant => (variant.value as Session)?.note === 'right')!;
  expect(apply({ 'sessions:session': choice.token }).data.sessions[0].note).toBe('right');
  expect(apply().unresolved).toBe(1);
  expect(apply('local').data.sessions[0].note).toBe('left');
  expect(JSON.stringify([left, right])).toBe(before);
});

test.each([false, true])('concurrent %s uploads preserve both writers without any PATCH', async (existing) => {
  const fake = drive(existing ? [{ id: 'old', data: content('old') }] : []);
  const before = await readRemote(token, fake.fetcher, endpoints);
  await Promise.all([writeRemote(token, before, content('first'), fake.fetcher, endpoints), writeRemote(token, before, content('second'), fake.fetcher, endpoints)]);
  expect(fake.files.size).toBe(existing ? 3 : 2);
  expect(fake.fetcher.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
  const after = await readRemote(token, fake.fetcher, endpoints);
  expect(after.data?.sessions.map((s) => s.id).sort()).toEqual(existing ? ['first', 'old', 'second'] : ['first', 'second']);
});

test('large backups use verified 4 MiB resumable chunks and preserve Unicode', async () => {
  const data = content();
  data.sessions = Array.from({ length: 1800 }, (_, i) => ({ ...data.sessions[0], id: String(i), note: '한'.repeat(1200) }));
  const fake = drive();
  await writeRemote(token, missing, data, fake.fetcher, endpoints);
  expect(fake.chunks.length).toBeGreaterThan(1);
  expect(fake.chunks[0].length).toBe(4 * 1024 * 1024);
  expect((await readRemote(token, fake.fetcher, endpoints)).data?.sessions).toEqual(data.sessions);
});

test('mismatched uploaded content is never reported as successfully verified', async () => {
  const fake = drive();
  const fetcher = async (url: string, init?: RequestInit) => {
    const response = await fake.fetcher(url, init);
    return url.includes('?alt=media') ? Response.json(content('wrong')) : response;
  };
  await expect(writeRemote(token, missing, content(), fetcher, endpoints)).rejects.toThrow('일치하지');
  expect(fake.files.size).toBe(1);
});

test('malformed backup on any page stops the read instead of silently dropping it', async () => {
  const fake = drive([{ id: 'good', data: content() }, { id: 'bad', data: content('bad') }], 1);
  fake.files.get('bad')!.content = '{broken';
  await expect(readRemote(token, fake.fetcher, endpoints)).rejects.toThrow('JSON');
});

test('invalid UTF-8 inside a record is reported as an unreadable archive and counts towards the byte limit', async () => {
  const fake = drive([{ id: 'invalid', data: content() }]);
  const [prefix, suffix] = fake.files.get('invalid')!.content.split('작업 🍅');
  const body = new Blob([prefix, Uint8Array.of(0xff), suffix]);
  const fetcher = (url: string, init?: RequestInit) => url.includes('alt=media') ? Promise.resolve(new Response(body)) : fake.fetcher(url, init);
  const report = await readRemote(token, fetcher, endpoints, undefined, { inspect: true });
  expect(report.issues?.map(issue => issue.id)).toEqual(['invalid']);
  expect(report.totalBytes).toBe(body.size);
  expect(report.sources).toEqual([]);
  await expect(readRemote(token, fetcher, endpoints)).rejects.toThrow();
});

test('inspection preserves malformed identities and requires explicit valid-source selection before recovery', async () => {
  const fake = drive([{ id: 'good', data: content('good') }, { id: 'bad', data: content('bad') }, { id: 'other-good', data: content('other') }]);
  fake.files.get('bad')!.content = '{broken';
  const report = await readRemote(token, fake.fetcher, endpoints, undefined, { inspect: true });
  expect(report.issues).toEqual([{ id: 'bad', name: 'bad', version: '1', error: expect.stringContaining('JSON') }]);
  expect(report.sources?.map(source => source.id)).toEqual(['good', 'other-good']);
  await expect(writeRemote(token, report, content('local'), fake.fetcher, endpoints)).rejects.toThrow('명시적으로');
  expect(fake.files.size).toBe(3);
  expect(() => selectRemoteSources(report, [])).toThrow('하나 이상');
  expect(() => selectRemoteSources(report, ['bad'])).toThrow('하나 이상');
  const chosen = selectRemoteSources(report, ['good']);
  expect(chosen.sources?.map(source => source.id)).toEqual(['good']);
  await writeRemote(token, chosen, mergeMany(content('local'), chosen.sources!).data, fake.fetcher, endpoints);
  expect(fake.files.size).toBe(4);
  expect(fake.files.get('bad')!.content).toBe('{broken');
  expect(fake.fetcher.mock.calls.some(([, init]) => init?.method === 'DELETE' || init?.method === 'PATCH')).toBe(false);
  const uploaded = JSON.parse(fake.files.get('new-1')!.content).data as Data;
  expect(uploaded.sessions.map(session => session.id).sort()).toEqual(['good', 'local']);
});

test('all malformed archives remain a visible blocked report and validation failures count as issues', async () => {
  const invalid = content(); invalid.sessions[0].duration = -1;
  const fake = drive([{ id: 'invalid', data: invalid }]);
  const report = await readRemote(token, fake.fetcher, endpoints, undefined, { inspect: true });
  expect(report.data).toBeNull(); expect(report.sources).toEqual([]); expect(report.issues).toHaveLength(1);
  await expect(writeRemote(token, report, content(), fake.fetcher, endpoints)).rejects.toThrow('명시적으로');
});

test.each([401, 403, 503])('inspection never labels HTTP %s as an invalid archive', async status => {
  const fake = drive([{ id: 'good', data: content() }]);
  const fetcher = (url: string, init?: RequestInit) => url.includes('alt=media') ? Promise.resolve(new Response(null, { status })) : fake.fetcher(url, init);
  await expect(readRemote(token, fetcher, endpoints, undefined, { inspect: true })).rejects.toThrow();
});

test('streaming capacity limits stop the whole read without silently accepting a valid prefix', async () => {
  const fake = drive([{ id: 'a', data: content('a') }, { id: 'b', data: content('b') }]);
  const size = new TextEncoder().encode(fake.files.get('a')!.content).length;
  const cache = new RemoteCache();
  await expect(readRemote(token, fake.fetcher, endpoints, cache, { inspect: true, limits: { totalBytes: size + 10 } })).rejects.toThrow('전체 확인을 중단');
  await expect(readRemote(token, fake.fetcher, endpoints, cache, { limits: { fileBytes: 10 } })).rejects.toThrow('읽기 용량 한도');
  expect(fake.files.size).toBe(2);
  const recovered = await readRemote(token, fake.fetcher, endpoints, cache);
  expect(recovered.data?.sessions.map(session => session.id)).toEqual(['a', 'b']);
});

test('read progress separates downloaded bytes from cache and cancellation stops further bodies', async () => {
  const fake = drive([{ id: 'a', data: content('a') }, { id: 'b', data: content('b') }]);
  const progress: SyncProgress[] = [], cache = new RemoteCache();
  await readRemote(token, fake.fetcher, endpoints, cache, { onProgress: value => progress.push(value) });
  expect(progress.at(-1)?.downloadedBytes).toBeGreaterThan(0);
  expect(progress.at(-1)?.cachedBytes).toBe(0);
  progress.length = 0;
  await readRemote(token, fake.fetcher, endpoints, cache, { onProgress: value => progress.push(value) });
  expect(progress.at(-1)?.downloadedBytes).toBe(0);
  expect(progress.at(-1)?.cachedBytes).toBeGreaterThan(0);
  const controller = new AbortController(); fake.fetcher.mockClear();
  await expect(readRemote(token, fake.fetcher, endpoints, undefined, { signal: controller.signal, onProgress: value => { if (value.phase === 'reading' && value.completed === 1) controller.abort(); } })).rejects.toMatchObject({ name: 'AbortError' });
  expect(fake.fetcher.mock.calls.filter(([url]) => url.includes('alt=media'))).toHaveLength(1);
});

test('cancelling a pending stream cancels its reader and returns no partial report', async () => {
  const controller = new AbortController(), cancelled = vi.fn();
  let requested!: () => void;
  const streaming = new Promise<void>(resolve => { requested = resolve; });
  const fetcher = async (url: string) => {
    if (!url.includes('alt=media')) return Response.json({ files: [{ id: 'a', version: '1' }] });
    return new Response(new ReadableStream({ start(stream) { stream.enqueue(new TextEncoder().encode('{')); requested(); }, cancel: cancelled }));
  };
  const result = readRemote(token, fetcher, endpoints, undefined, { inspect: true, signal: controller.signal });
  await streaming; controller.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  expect(cancelled).toHaveBeenCalledOnce();
});

test('cancellation after upload leaves the created original but never reports verification success', async () => {
  const fake = drive(), controller = new AbortController();
  const fetcher = async (url: string, init?: RequestInit) => {
    const response = await fake.fetcher(url, init);
    if (init?.method === 'POST') controller.abort();
    return response;
  };
  await expect(writeRemote(token, missing, content(), fetcher, endpoints, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  expect(fake.files.size).toBe(1);
  expect(fake.fetcher.mock.calls.some(([url]) => url.includes('alt=media'))).toBe(false);
});

test('upload cannot create an archive that its own reader rejects by file or known aggregate size', async () => {
  const fake = drive();
  await expect(writeRemote(token, { ...missing, totalBytes: REMOTE_LIMITS.totalBytes }, content(), fake.fetcher, endpoints)).rejects.toThrow('새 원본');
  expect(fake.fetcher).not.toHaveBeenCalled();
  const dispose = vi.fn();
  const mock = vi.spyOn(uploadCodec, 'prepareRemoteUpload').mockReturnValue({ ready: Promise.resolve(new Uint8Array(REMOTE_LIMITS.fileBytes + 1)), verify: async () => undefined, dispose });
  try {
    await expect(writeRemote(token, missing, content(), fake.fetcher, endpoints)).rejects.toThrow('읽기 용량 한도');
    expect(fake.fetcher).not.toHaveBeenCalled(); expect(dispose).toHaveBeenCalledOnce();
  } finally { mock.mockRestore(); }
});

test.each([NaN, Infinity, -1])('invalid custom limit %s cannot disable the application read bound', async invalid => {
  const fake = drive([{ id: 'huge', data: content() }]);
  const fetcher = (url: string, init?: RequestInit) => url.includes('alt=media')
    ? Promise.resolve(new Response('{}', { headers: { 'Content-Length': String(REMOTE_LIMITS.fileBytes + 1) } })) : fake.fetcher(url, init);
  await expect(readRemote(token, fetcher, endpoints, undefined, { limits: { fileBytes: invalid, totalBytes: invalid } })).rejects.toThrow('읽기 용량 한도');
});

test.each([401, 403, 503])('HTTP %s is surfaced to the caller', async (status) => {
  const fetcher = async () => new Response(null, { status });
  const result = readRemote(token, fetcher, endpoints);
  if (status === 401) await expect(result).rejects.toBeInstanceOf(GoogleAuthExpired);
  else await expect(result).rejects.toThrow(status === 403 ? '권한' : '잠시');
});

test('account lookup uses only Drive account metadata', async () => {
  const fetcher = vi.fn(async () => Response.json({ user: { emailAddress: 'me@example.test', displayName: '나' } }));
  expect(await readAccount(token, fetcher, endpoints)).toEqual({ email: 'me@example.test', name: '나' });
});

test('invalid local data is rejected before network access', async () => {
  const data = content(); data.sessions[0].duration = Infinity;
  const fake = drive();
  await expect(writeRemote(token, missing, data, fake.fetcher, endpoints)).rejects.toThrow();
  expect(fake.fetcher).not.toHaveBeenCalled();
});

test('causally newer edits dominate stale copies without a conflict', () => {
  const base = content();
  const edited = toData(reducer(state(base), { type: 'updateSession', id: 'session', patch: { note: '새 메모' } }));
  const merged = mergeMany(base, [{ id: 'new', data: edited }]);
  expect(merged.conflicts).toBe(0);
  expect(project(merged).sessions[0].note).toBe('새 메모');
  expect(mergeBackups(edited, base, 'remote').data.sessions[0].note).toBe('새 메모');
});

test('deletion tombstones survive JSON round trips and suppress stale record resurrection', () => {
  const base = content();
  const deleted = validateBackup(JSON.parse(JSON.stringify(toData(reducer(state(base), { type: 'removeSession', id: 'session' })))));
  const merged = mergeMany(deleted, [{ id: 'stale', data: base }]);
  expect(merged.conflicts).toBe(0);
  expect(merged.data.sessions).toEqual([]);
  expect(mergeBackups(base, deleted, 'local').data.sessions).toEqual([]);
});

test.each(['delete', 'edit'])('concurrent deletion and edit require a per-item choice: %s', (choice) => {
  const base = content();
  const deleted = toData(reducer(state(base), { type: 'removeSession', id: 'session' }));
  const edited = toData(reducer(state(base), { type: 'updateSession', id: 'session', patch: { note: '동시 수정' } }));
  const preview = mergeMany(deleted, [{ id: 'edited', data: edited }]);
  expect(preview.unresolved).toBe(1);
  expect(preview.details[0].variants.map((v) => v.deleted).sort()).toEqual([false, true]);
  const variant = preview.details[0].variants.find((v) => v.deleted === (choice === 'delete'))!;
  const chosen = mergeMany(deleted, [{ id: 'edited', data: edited }], { 'sessions:session': variant.token });
  expect(chosen.unresolved).toBe(0);
  expect(project(chosen).sessions).toHaveLength(choice === 'delete' ? 0 : 1);
  const later = mergeMany(chosen.data, [{ id: 'base', data: base }, { id: 'edited', data: edited }, { id: 'deleted', data: deleted }]);
  expect(later.unresolved).toBe(0);
  expect(later.data.sessions).toEqual(chosen.data.sessions);
});

test('three concurrent edits remain individually inspectable and selectable', () => {
  const base = content();
  const edited = ['A', 'B', 'C'].map((note) => toData(reducer(state(base), { type: 'updateSession', id: 'session', patch: { note } })));
  const sources = [{ id: 'B', data: edited[1] }, { id: 'C', data: edited[2] }];
  const preview = mergeMany(edited[0], sources);
  expect(preview.details[0].variants).toHaveLength(3);
  const c = preview.details[0].variants.find((v) => (v.value as Session)?.note === 'C')!;
  expect(mergeMany(edited[0], sources, { 'sessions:session': c.token }).data.sessions[0].note).toBe('C');
});

test('merge retains local settings and timers, imports dependencies, and ignores object property order', () => {
  const local = content(), remote = content('remote');
  remote.projects.push({ id: 'remote-project', name: '원격', color: '#123456' });
  remote.sessions[0].projectId = 'remote-project';
  remote.settings.dailyGoalMin = 120;
  remote.timers[0].name = '원격 타이머';
  const merged = mergeBackups(local, remote, 'remote');
  expect(project(merged).settings).toEqual(local.settings);
  expect(merged.data.timers).toEqual(local.timers);
  expect(merged.data.sessions).toHaveLength(2);
  const reordered = structuredClone(local);
  reordered.sessions[0] = Object.fromEntries(Object.entries(reordered.sessions[0]).reverse()) as unknown as Session;
  expect(mergeBackups(local, reordered).conflicts).toBe(0);
});

test('sync receipt digest ignores device controls but detects actual record edits', async () => {
  const data = content(), changed = structuredClone(data);
  changed.settings.dailyGoalMin = 60; changed.timers[0].name = '개인 타이머';
  expect(await syncDigest(changed)).toBe(await syncDigest(data));
  changed.sessions[0].note = '변경';
  expect(await syncDigest(changed)).not.toBe(await syncDigest(data));
});

test('resumable upload surfaces 401 on non-final chunks as GoogleAuthExpired and cancels unused bodies', async () => {
  const bytes = new Uint8Array(6 * 1024 * 1024);
  const dispose = vi.fn();
  const mock = vi.spyOn(uploadCodec, 'prepareRemoteUpload').mockReturnValue({ ready: Promise.resolve(bytes), verify: async () => undefined, dispose });
  const startedCancel = vi.fn();
  const chunkCancel = vi.fn();
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      return new Response(new ReadableStream({ cancel: startedCancel }), { status: 200, headers: { Location: endpoints.upload + '/session-1' } });
    }
    return new Response(new ReadableStream({ cancel: chunkCancel }), { status: 401 });
  });
  try {
    await expect(writeRemote(token, missing, content(), fetcher, endpoints)).rejects.toBeInstanceOf(GoogleAuthExpired);
    await vi.waitFor(() => {
      expect(startedCancel).toHaveBeenCalledOnce();
      expect(chunkCancel).toHaveBeenCalledOnce();
    });
    expect(dispose).toHaveBeenCalledOnce();
  } finally { mock.mockRestore(); }
});

test('resumable upload rejects malformed Location header with localized error', async () => {
  const bytes = new Uint8Array(6 * 1024 * 1024);
  const dispose = vi.fn();
  const mock = vi.spyOn(uploadCodec, 'prepareRemoteUpload').mockReturnValue({ ready: Promise.resolve(bytes), verify: async () => undefined, dispose });
  const fetcher = vi.fn(async () => new Response(null, { status: 200, headers: { Location: 'not a valid url' } }));
  try {
    await expect(writeRemote(token, missing, content(), fetcher, endpoints)).rejects.toThrow('안전한 드라이브 업로드 주소');
    expect(dispose).toHaveBeenCalledOnce();
  } finally { mock.mockRestore(); }
});

test('compactRemote preserves unreadable and unselected backups and avoids duplicate uploads on 401 delete retry', async () => {
  const fake = drive([
    { id: 'good-1', data: content('good-1') },
    { id: 'good-2', data: content('good-2') },
    { id: 'unselected', data: content('unselected') },
    { id: 'bad', data: content('bad') },
  ]);
  fake.files.get('bad')!.content = '{broken';
  const report = await readRemote(token, fake.fetcher, endpoints, undefined, { inspect: true });
  const selected = selectRemoteSources(report, ['good-1', 'good-2']);
  expect(compactTargets(selected).map((f) => f.id)).toEqual(['good-1', 'good-2']);

  let failSecondDelete = true;
  let uploads = 0;
  const deletedIds: string[] = [];
  const customFetcher = async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') uploads += 1;
    if (init?.method === 'DELETE') {
      const id = url.split('/').pop()!;
      if (id === 'good-2' && failSecondDelete) {
        failSecondDelete = false;
        return new Response(null, { status: 401 });
      }
      deletedIds.push(id);
      fake.files.delete(id);
      return new Response(null, { status: 204 });
    }
    return fake.fetcher(url, init);
  };

  let keptId: string | undefined;
  const merged = mergeMany(content('local'), selected.sources!).data;
  await expect(compactRemote(token, selected, merged, customFetcher, endpoints, {
    keptId,
    onUploaded: (id) => { keptId = id; },
  })).rejects.toBeInstanceOf(GoogleAuthExpired);
  expect(keptId).toBe('new-1');
  expect(uploads).toBe(1);

  const retry = await compactRemote(token, selected, merged, customFetcher, endpoints, {
    keptId,
    onUploaded: (id) => { keptId = id; },
  });
  expect(uploads).toBe(1);
  expect(retry).toEqual({ keptId: 'new-1', deleted: 2, failed: 0 });
  expect(fake.files.has('bad')).toBe(true);
  expect(fake.files.has('unselected')).toBe(true);
  expect(fake.files.has('good-1')).toBe(false);
  expect(fake.files.has('good-2')).toBe(false);
  expect(fake.files.has('new-1')).toBe(true);
  expect(deletedIds).toContain('good-1');
  expect(deletedIds).toContain('good-2');
});

test('mergeMany uses deterministic settle IDs even when recordedMs > 0 or programGate delays first segment', () => {
  const base = initialData();
  const timer = base.timers[0];
  const targetProject = base.projects.find((p) => p.id === timer.projectId)!;
  targetProject.focusPrograms = ['Code.exe'];
  let st = reducer({ ...base, events: [] }, { type: 'start', id: timer.id, now: 1_000_000 });
  // Program becomes active 10s after sessionStart so segments[0].start > sessionStart.
  st = reducer(st, {
    type: 'programActivity',
    activity: {
      through: 1_040_000,
      executable: 'Code.exe',
      segments: [{ start: 1_010_000, end: 1_040_000, executable: 'Code.exe' }],
    },
  });
  const local = toData(st);
  const remote = toData(reducer({ ...base, events: [] }, {
    type: 'updateProject',
    id: targetProject.id,
    patch: { timerKind: timer.kind === 'stopwatch' ? 'pomodoro' : 'stopwatch' },
    now: 1_050_000,
  }));
  const preview = mergeMany(local, [{ id: 'remote', data: remote }]);
  const settled = preview.data.sessions.filter((s) => s.id.startsWith('settle-'));
  expect(settled).toHaveLength(1);
  expect(settled[0].id).toBe(`settle-${timer.id}-1010000`);
  // Applying the uploaded preview back onto local never duplicates the settled session.
  const committed = mergeMany(local, [{ id: 'uploaded', data: preview.data }], 'local');
  expect(committed.data.sessions.filter((s) => s.id.startsWith('settle-'))).toHaveLength(1);
});
