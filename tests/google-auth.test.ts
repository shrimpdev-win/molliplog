import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Fetcher } from '../src/lib/sync';

const saved = vi.hoisted(() => ({ value: null as unknown, get: vi.fn(), set: vi.fn(), delete: vi.fn() }));
vi.mock('../src/config/google', () => ({ GOOGLE_CLIENT: { desktopClientId: 'fixture-client', desktopClientSecret: 'fixture-secret', webClientId: '' } }));
vi.mock('../src/lib/platform', () => ({ isDesktopApp: true, isTauri: true }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const account = { email: 'isolated@example.test', name: 'Isolated fixture' };
const tokenResponse = (token: string, extra: Record<string, unknown> = {}) => Response.json({ access_token: token, expires_in: 3600, ...extra });
beforeEach(async () => {
  vi.resetModules();
  saved.value = { refreshToken: 'fixture-refresh-token', account };
  saved.get.mockReset().mockImplementation(async () => saved.value);
  saved.set.mockReset().mockImplementation(async (value) => { saved.value = value; });
  saved.delete.mockReset().mockImplementation(async () => { saved.value = null; });
  const { invoke } = await import('@tauri-apps/api/core');
  vi.mocked(invoke).mockReset().mockImplementation(async (command: string, args?: unknown) => {
    if (command === 'google_account_load') return saved.get();
    if (command === 'google_account_save') return saved.set((args as { auth?: unknown })?.auth);
    if (command === 'google_account_clear') return saved.delete();
    return undefined;
  });
});
afterEach(() => { vi.restoreAllMocks(); });
async function restored() {
  const api = await import('../src/lib/google');
  expect(await api.restoreGoogle()).toEqual(account);
  return api;
}
const abortingFetch = () => vi.fn<Fetcher>((_input, init) => new Promise((_resolve, reject) => {
  init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
}));

test('a failed browser launch releases the desktop callback listener', async () => {
  const { connectGoogle } = await import('../src/lib/google');
  const { invoke } = await import('@tauri-apps/api/core');
  const native = vi.mocked(invoke).mockResolvedValueOnce(12345).mockRejectedValueOnce(new Error('browser unavailable'));
  await expect(connectGoogle(vi.fn())).rejects.toThrow('browser unavailable');
  expect(native).toHaveBeenCalledWith('google_oauth_cancel', { port: 12345 });
  expect(saved.set).not.toHaveBeenCalled();
});

test('cancelling while a callback port is being allocated closes it before opening the browser', async () => {
  const { connectGoogle } = await import('../src/lib/google');
  const { invoke } = await import('@tauri-apps/api/core');
  const controller = new AbortController();
  const native = vi.mocked(invoke).mockClear().mockImplementationOnce(async () => { controller.abort(); return 12346; });
  await expect(connectGoogle(vi.fn(), controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(native.mock.calls).toEqual([['google_oauth_listen'], ['google_oauth_cancel', { port: 12346 }]]);
});

test('an already cancelled operation neither refreshes nor changes the saved account', async () => {
  const { withGoogle } = await restored();
  const controller = new AbortController(), request = vi.fn<Fetcher>(), operation = vi.fn();
  controller.abort();
  await expect(withGoogle(operation, request, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(request).not.toHaveBeenCalled(); expect(operation).not.toHaveBeenCalled(); expect(saved.delete).not.toHaveBeenCalled();
});

test('cancellation reaches an expired-token refresh and leaves the account usable for a later attempt', async () => {
  const { withGoogle } = await restored();
  const controller = new AbortController(), request = abortingFetch(), operation = vi.fn();
  const pending = withGoogle(operation, request, controller.signal);
  expect(request.mock.calls[0][1]?.signal).toBe(controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(operation).not.toHaveBeenCalled(); expect(saved.delete).not.toHaveBeenCalled();
  const retry = vi.fn<Fetcher>(async () => tokenResponse('fresh-access'));
  expect(await withGoogle(async token => token, retry)).toBe('fresh-access');
  expect(retry).toHaveBeenCalledOnce();
});

test.each([200, 400])('a cancelled refresh ignores a late HTTP %s response without caching its token or deleting credentials', async status => {
  const { withGoogle } = await restored();
  const controller = new AbortController(), operation = vi.fn();
  let deliver!: (response: Response) => void;
  const pending = withGoogle(operation, () => new Promise(resolve => { deliver = resolve; }), controller.signal);
  controller.abort();
  deliver(status === 200 ? tokenResponse('cancelled-access') : Response.json({ error: 'invalid_grant' }, { status }));
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(operation).not.toHaveBeenCalled(); expect(saved.delete).not.toHaveBeenCalled();
  const retry = vi.fn<Fetcher>(async () => tokenResponse('current-access'));
  expect(await withGoogle(async token => token, retry)).toBe('current-access');
  expect(retry).toHaveBeenCalledOnce();
});

test('an abort while reading the token body remains AbortError instead of being normalized into a login error', async () => {
  const { withGoogle } = await restored();
  const controller = new AbortController(), response = new Response('{}');
  const read = vi.spyOn(response, 'json').mockImplementation(() => new Promise((_resolve, reject) => {
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
  }));
  const pending = withGoogle(vi.fn(), async () => response, controller.signal);
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(saved.delete).not.toHaveBeenCalled();
});

test('cancelling the refresh after an operation returns 401 prevents its retry and preserves the previous session', async () => {
  const { withGoogle } = await restored();
  const { GoogleAuthExpired } = await import('../src/lib/sync');
  await withGoogle(async token => token, async () => tokenResponse('existing-access'));
  const controller = new AbortController(), request = abortingFetch();
  const operation = vi.fn(async () => { throw new GoogleAuthExpired(); });
  const pending = withGoogle(operation, request, controller.signal);
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(operation).toHaveBeenCalledOnce(); expect(saved.delete).not.toHaveBeenCalled();
  const unused = vi.fn<Fetcher>();
  expect(await withGoogle(async token => token, unused)).toBe('existing-access');
  expect(unused).not.toHaveBeenCalled();
});

test('cancellation wins over a simultaneous 401 instead of refreshing or clearing the account', async () => {
  const { withGoogle } = await restored();
  const { GoogleAuthExpired } = await import('../src/lib/sync');
  await withGoogle(async token => token, async () => tokenResponse('existing-access'));
  const controller = new AbortController(), request = vi.fn<Fetcher>();
  await expect(withGoogle(async () => { controller.abort(); throw new GoogleAuthExpired(); }, request, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(request).not.toHaveBeenCalled(); expect(saved.delete).not.toHaveBeenCalled();
  expect(await withGoogle(async token => token, request)).toBe('existing-access');
});

test('a late refresh cannot resurrect an account disconnected while it was pending', async () => {
  const { withGoogle, disconnectGoogle, restoreGoogle } = await restored();
  let deliver!: (response: Response) => void;
  const operation = vi.fn();
  const pending = withGoogle(operation, () => new Promise(resolve => { deliver = resolve; }));
  await disconnectGoogle(async () => new Response(null, { status: 204 }));
  deliver(tokenResponse('obsolete-access'));
  await expect(pending).rejects.toMatchObject({ name: 'GoogleAuthExpired' });
  expect(operation).not.toHaveBeenCalled();
  expect(await restoreGoogle()).toBeNull();
});

test('cancellation also takes precedence over a 401 from the second operation attempt', async () => {
  const { withGoogle } = await restored();
  const { GoogleAuthExpired } = await import('../src/lib/sync');
  await withGoogle(async token => token, async () => tokenResponse('initial'));
  const controller = new AbortController();
  const operation = vi.fn(async (token: string) => { if (token === 'retry') controller.abort(); throw new GoogleAuthExpired(); });
  await expect(withGoogle(operation, async () => tokenResponse('retry'), controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(operation).toHaveBeenCalledTimes(2); expect(saved.delete).not.toHaveBeenCalled();
});

test('the existing no-signal API still refreshes and retries a 401 exactly once', async () => {
  const { withGoogle } = await restored();
  const { GoogleAuthExpired } = await import('../src/lib/sync');
  const request = vi.fn<Fetcher>().mockResolvedValueOnce(tokenResponse('first')).mockResolvedValueOnce(tokenResponse('second'));
  const operation = vi.fn(async (token: string) => { if (token === 'first') throw new GoogleAuthExpired(); return token; });
  expect(await withGoogle(operation, request)).toBe('second');
  expect(operation).toHaveBeenCalledTimes(2); expect(request).toHaveBeenCalledTimes(2);
});

test('different operation signals preserve the original fetcher identity and reuse the remote body cache', async () => {
  const { withGoogle } = await restored();
  const { RemoteCache, readRemote } = await import('../src/lib/sync');
  const { initialData } = await import('../src/state/defaults');
  const cache = new RemoteCache(), data = initialData();
  let bodies = 0;
  const fetcher: Fetcher = async input => {
    if (input.includes('/token')) return tokenResponse('stable-access');
    if (input.includes('alt=media')) { bodies++; return Response.json({ format: 'molliplog-sync-v3', data }); }
    return Response.json({ files: [{ id: 'cached-backup', version: '1' }] });
  };
  const check = (signal: AbortSignal) => withGoogle(async (token, request, endpoints) => {
    expect(request).toBe(fetcher);
    return readRemote(token, request, endpoints, cache, { signal });
  }, fetcher, signal);
  const first = await check(new AbortController().signal);
  expect(await check(new AbortController().signal)).toBe(first);
  expect(bodies).toBe(1);
});

test('a stale restoreGoogle resolution cannot resurrect a disconnected session', async () => {
  let deliverSaved!: (value: unknown) => void;
  saved.get.mockImplementationOnce(() => new Promise(resolve => { deliverSaved = resolve; }));
  const { restoreGoogle, disconnectGoogle, withGoogle } = await import('../src/lib/google');
  const restoring = restoreGoogle();
  await vi.waitFor(() => expect(deliverSaved).toBeTypeOf('function'));
  await disconnectGoogle(async () => new Response(null, { status: 204 }));
  deliverSaved({ refreshToken: 'stale-refresh', account });
  expect(await restoring).toBeNull();
  await expect(withGoogle(async token => token, vi.fn())).rejects.toMatchObject({ name: 'GoogleAuthExpired' });
});

test('a stale connectGoogle resolution cannot resurrect a disconnected session', async () => {
  const { connectGoogle, disconnectGoogle, withGoogle } = await import('../src/lib/google');
  const { invoke } = await import('@tauri-apps/api/core');
  let capturedState = '';
  let deliverCallback!: (query: string) => void;
  vi.mocked(invoke).mockImplementation(async (command: string, args?: unknown) => {
    if (command === 'google_account_load') return saved.get();
    if (command === 'google_account_save') return saved.set((args as { auth?: unknown })?.auth);
    if (command === 'google_account_clear') return saved.delete();
    if (command === 'google_oauth_listen') return 45678;
    if (command === 'google_oauth_open') {
      capturedState = new URL(String((args as Record<string, unknown>).url)).searchParams.get('state')!;
      return undefined;
    }
    if (command === 'google_oauth_wait') {
      expect((args as Record<string, unknown>).expectedState).toBe(capturedState);
      return new Promise<string>(resolve => { deliverCallback = resolve; });
    }
    return undefined;
  });
  const fetcher: Fetcher = async (url) => {
    if (url.includes('/token')) return Response.json({ access_token: 'late-token', expires_in: 3600, refresh_token: 'late-refresh' });
    return Response.json({ user: { emailAddress: account.email, displayName: account.name } });
  };
  const connecting = connectGoogle(fetcher);
  await vi.waitFor(() => expect(deliverCallback).toBeTypeOf('function'));
  await disconnectGoogle(async () => new Response(null, { status: 204 }));
  deliverCallback(`state=${capturedState}&code=oauth-code`);
  await expect(connecting).rejects.toMatchObject({ name: 'GoogleAuthExpired' });
  await expect(withGoogle(async token => token, vi.fn())).rejects.toMatchObject({ name: 'GoogleAuthExpired' });
  expect(saved.value).toBeNull();
});

test('concurrent refreshes coalesce into one token request while honoring independent caller aborts', async () => {
  const { withGoogle } = await restored();
  let deliver!: (response: Response) => void;
  const fetcher = vi.fn<Fetcher>(() => new Promise(resolve => { deliver = resolve; }));
  const firstController = new AbortController();
  const secondController = new AbortController();
  const first = withGoogle(async token => `a:${token}`, fetcher, firstController.signal);
  const second = withGoogle(async token => `b:${token}`, fetcher, secondController.signal);
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  // Aborting the non-owner waiter does not affect the shared refresh.
  secondController.abort();
  await expect(second).rejects.toMatchObject({ name: 'AbortError' });
  deliver(tokenResponse('shared-access'));
  expect(await first).toBe('a:shared-access');
  expect(fetcher).toHaveBeenCalledOnce();
});

test('when the owner caller aborts a coalesced refresh, remaining callers still succeed', async () => {
  const { withGoogle } = await restored();
  const ownerController = new AbortController();
  const waiterController = new AbortController();
  let calls = 0;
  const fetcher = vi.fn<Fetcher>((_url, init) => {
    calls += 1;
    if (calls === 1) {
      return new Promise((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
      });
    }
    return Promise.resolve(tokenResponse('recovered-access'));
  });
  const owner = withGoogle(async token => token, fetcher, ownerController.signal);
  const waiter = withGoogle(async token => token, fetcher, waiterController.signal);
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  ownerController.abort();
  await expect(owner).rejects.toMatchObject({ name: 'AbortError' });
  expect(await waiter).toBe('recovered-access');
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test('refresh token rotation persists the new token and non-string scopes fail closed', async () => {
  const { withGoogle, disconnectGoogle } = await restored();
  const rotated = vi.fn<Fetcher>(async () => tokenResponse('rotated-access', { refresh_token: 'rotated-refresh' }));
  expect(await withGoogle(async token => token, rotated)).toBe('rotated-access');
  expect(saved.value).toEqual({ refreshToken: 'rotated-refresh', account });

  const badScope = vi.fn<Fetcher>(async () => tokenResponse('bad', { scope: 123 }));
  const { GoogleAuthExpired } = await import('../src/lib/sync');
  await expect(withGoogle(async () => { throw new GoogleAuthExpired(); }, badScope)).rejects.toThrow('권한');

  const offline = await disconnectGoogle(async () => { throw new TypeError('Failed to fetch'); });
  expect(offline).toEqual({ revoked: false });
});
