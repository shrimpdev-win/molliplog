import { tr } from '../i18n';
import { invoke } from './native';
import { GOOGLE_CLIENT } from '../config/google';
import { isDesktopApp, isTauri } from './platform';
import { DRIVE, GoogleAuthExpired, readAccount, transport, type DriveEndpoints, type Fetcher } from './sync';

/** 앱이 만든 숨은 폴더만 읽고 쓴다. 사용자의 다른 드라이브 파일은 볼 수 없다 */
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
/** 개발 빌드에서만 읽는 테스트용 설정(가짜 구글 서버 주소 · 클라이언트 ID) */
export const TEST_CONFIG_KEY = 'molliplog:test-google';

interface GoogleConfig {
  webClientId: string;
  desktopClientId: string;
  desktopClientSecret: string;
  authUrl: string;
  tokenUrl: string;
  revokeUrl: string;
  endpoints: DriveEndpoints;
}

function config(): GoogleConfig {
  const base: GoogleConfig = {
    ...GOOGLE_CLIENT,
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    revokeUrl: 'https://oauth2.googleapis.com/revoke',
    endpoints: DRIVE,
  };
  if (import.meta.env.DEV) {
    try {
      const test = JSON.parse(localStorage.getItem(TEST_CONFIG_KEY) ?? 'null') as Partial<GoogleConfig> | null;
      if (test && typeof test === 'object') return { ...base, ...test, endpoints: { ...base.endpoints, ...test.endpoints } };
    } catch { /* 테스트 설정이 없으면 실제 구글을 쓴다 */ }
  }
  return base;
}

export type GoogleSupport = 'web' | 'desktop' | 'mobile' | 'unconfigured';

export function googleSupport(): GoogleSupport {
  if (isTauri && !isDesktopApp) return 'mobile';
  const settings = config();
  if (isDesktopApp) return settings.desktopClientId ? 'desktop' : 'unconfigured';
  return settings.webClientId ? 'web' : 'unconfigured';
}

export interface GoogleAccount { email: string; name: string }

interface Session {
  accessToken: string;
  expiresAt: number;
  refreshToken?: string;
  account: GoogleAccount;
}

let session: Session | null = null;
let sessionEpoch = 0;

interface PendingRefresh {
  session: Session;
  fetcher: Fetcher;
  tokenUrl: string;
  epoch: number;
  ownerSignal?: AbortSignal;
  promise: Promise<Session>;
}
let pendingRefresh: PendingRefresh | null = null;
let authStoreQueue: Promise<unknown> = Promise.resolve();

function awaitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException('The request was aborted.', 'AbortError'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException('The request was aborted.', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value); },
      (error) => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}

interface TokenResponse { access_token?: unknown; expires_in?: unknown; refresh_token?: unknown; scope?: unknown; error?: unknown }

function grantedDrive(scope: unknown) {
  if (scope === undefined) return true;
  return typeof scope === 'string' && scope.split(/\s+/).includes(DRIVE_SCOPE);
}

function readToken(body: TokenResponse): { accessToken: string; expiresAt: number; refreshToken?: string } {
  if (typeof body.access_token !== 'string' || !body.access_token) throw new Error(tr("구글 연결을 완료하지 못했어요."));
  if (!grantedDrive(body.scope)) throw new Error(tr("구글 드라이브 권한을 허용해야 동기화할 수 있어요. 다시 연결해서 권한을 체크해 주세요."));
  const seconds = typeof body.expires_in === 'number' ? body.expires_in : Number(body.expires_in) || 3600;
  return {
    accessToken: body.access_token,
    // 만료 직전 요청이 실패하지 않게 1분 일찍 끝난 것으로 본다
    expiresAt: Date.now() + Math.max(0, seconds - 60) * 1000,
    refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : undefined,
  };
}

async function tokenRequest(settings: GoogleConfig, form: Record<string, string>, fetcher: Fetcher, signal?: AbortSignal): Promise<TokenResponse> {
  signal?.throwIfAborted();
  const response = await fetcher(settings.tokenUrl, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString(), signal,
  });
  if (signal?.aborted) { void response.body?.cancel().catch(() => undefined); signal.throwIfAborted(); }
  const body = await response.json().catch(error => {
    signal?.throwIfAborted();
    if (error?.name === 'AbortError' || error?.name === 'TimeoutError') throw error;
    return {};
  }) as TokenResponse;
  signal?.throwIfAborted();
  if (response.status === 400 && body.error === 'invalid_grant') throw new GoogleAuthExpired();
  if (!response.ok) throw new Error(tr("구글 연결을 완료하지 못했어요. (HTTP {0})", response.status));
  return body;
}

// ---- 데스크톱: 시스템 브라우저 + 127.0.0.1 로 돌아오기 + PKCE ----

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomText = (length: number) => base64url(crypto.getRandomValues(new Uint8Array(length)));

interface SavedAuth { refreshToken: string; account: GoogleAccount }

function saveAuth(value: SavedAuth | null, epoch?: number): Promise<void> {
  const run = async () => {
    if (epoch !== undefined && epoch !== sessionEpoch) return;
    if (value) await invoke('google_account_save', { auth: value });
    else await invoke('google_account_clear');
  };
  const task = authStoreQueue.then(run, run);
  authStoreQueue = task.catch(() => undefined);
  return task;
}

async function desktopConnect(settings: GoogleConfig, fetcher: Fetcher, epoch: number, signal?: AbortSignal): Promise<Session> {
  signal?.throwIfAborted();
  const verifier = randomText(48);
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const state = randomText(24);
  signal?.throwIfAborted();
  const port = await invoke<number>('google_oauth_listen');
  let cancellation: Promise<unknown> | undefined;
  const cancelListener = () => cancellation ??= invoke('google_oauth_cancel', { port }).catch(() => undefined);
  const onAbort = () => { void cancelListener(); };
  const redirect = `http://127.0.0.1:${port}`;
  let query: string;
  let waiting = false;
  try {
    signal?.throwIfAborted();
    signal?.addEventListener('abort', onAbort, { once: true });
    const url = `${settings.authUrl}?${new URLSearchParams({
      client_id: settings.desktopClientId, redirect_uri: redirect, response_type: 'code', scope: DRIVE_SCOPE,
      code_challenge: challenge, code_challenge_method: 'S256', state,
      // 다시 연결할 때도 새로 고침 토큰을 받도록 동의 화면을 띄운다
      access_type: 'offline', prompt: 'consent',
    })}`;
    await invoke('google_oauth_open', { url });
    signal?.throwIfAborted();
    waiting = true;
    query = await invoke<string>('google_oauth_wait', { port, expectedState: state });
  } catch (error) {
    if (!waiting) await cancelListener();
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
  signal?.throwIfAborted();
  const params = new URLSearchParams(query);
  if (params.get('state') !== state) throw new Error(tr("구글 연결 응답을 확인하지 못했어요. 다시 시도해 주세요."));
  const error = params.get('error');
  if (error) throw new Error(error === 'access_denied' ? tr("구글 연결을 취소했어요.") : tr("구글 연결을 완료하지 못했어요."));
  const code = params.get('code');
  if (!code) throw new Error(tr("구글 연결을 완료하지 못했어요."));
  const token = readToken(await tokenRequest(settings, {
    grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect,
    client_id: settings.desktopClientId, client_secret: settings.desktopClientSecret,
  }, fetcher, signal));
  if (!token.refreshToken) throw new Error(tr("구글이 로그인 유지 정보를 주지 않았어요. 연결을 끊고 다시 연결해 주세요."));
  const account = await readAccount(token.accessToken, fetcher, settings.endpoints, signal);
  signal?.throwIfAborted();
  if (epoch !== sessionEpoch) throw new GoogleAuthExpired();
  await saveAuth({ refreshToken: token.refreshToken, account }, epoch);
  if (epoch !== sessionEpoch) throw new GoogleAuthExpired();
  return { ...token, account };
}

async function desktopRefresh(settings: GoogleConfig, current: Session, fetcher: Fetcher, signal?: AbortSignal): Promise<Session> {
  signal?.throwIfAborted();
  if (!current.refreshToken) throw new GoogleAuthExpired();
  const epoch = sessionEpoch;
  while (true) {
    signal?.throwIfAborted();
    let active = pendingRefresh;
    const reusable = active && active.session === current && active.fetcher === fetcher
      && active.tokenUrl === settings.tokenUrl && active.epoch === epoch && !active.ownerSignal?.aborted;
    if (!reusable) {
      const promise = (async () => {
        try {
          const token = readToken(await tokenRequest(settings, {
            grant_type: 'refresh_token', refresh_token: current.refreshToken!,
            client_id: settings.desktopClientId, client_secret: settings.desktopClientSecret,
          }, fetcher, signal));
          signal?.throwIfAborted();
          const nextRefreshToken = token.refreshToken || current.refreshToken;
          const updated: Session = { ...current, accessToken: token.accessToken, expiresAt: token.expiresAt, refreshToken: nextRefreshToken };
          if (token.refreshToken && token.refreshToken !== current.refreshToken && epoch === sessionEpoch) {
            await saveAuth({ refreshToken: token.refreshToken, account: current.account }, epoch).catch(() => undefined);
          }
          return updated;
        } catch (error) {
          signal?.throwIfAborted();
          // 사용자가 구글 계정에서 접근을 끊었다. 남은 로그인 정보를 지운다
          if (error instanceof GoogleAuthExpired && session === current && epoch === sessionEpoch) {
            session = null;
            await saveAuth(null).catch(() => undefined);
          }
          signal?.throwIfAborted();
          throw error;
        }
      })();
      active = { session: current, fetcher, tokenUrl: settings.tokenUrl, epoch, ownerSignal: signal, promise };
      pendingRefresh = active;
      const clear = () => { if (pendingRefresh === active) pendingRefresh = null; };
      promise.then(clear, clear);
    }
    try {
      const refreshed = await awaitWithSignal(active!.promise, signal);
      signal?.throwIfAborted();
      return refreshed;
    } catch (error) {
      signal?.throwIfAborted();
      // If another caller owned the shared refresh and aborted its own signal, retry with ours.
      if (active!.ownerSignal && active!.ownerSignal !== signal && active!.ownerSignal.aborted) {
        if (session !== current || epoch !== sessionEpoch) throw new GoogleAuthExpired();
        continue;
      }
      throw error;
    }
  }
}

// ---- 웹: 구글 로그인 팝업(Google Identity Services) ----

interface TokenClient { requestAccessToken(options?: { prompt?: string }): void }
interface GoogleIdentity {
  accounts: { oauth2: {
    initTokenClient(options: {
      client_id: string; scope: string;
      callback: (response: TokenResponse & { error_description?: unknown }) => void;
      error_callback?: (error: { type?: string }) => void;
    }): TokenClient;
    revoke?(token: string, done?: () => void): void;
  } };
}
declare global { interface Window { google?: GoogleIdentity } }

let identity: Promise<void> | null = null;

/** 버튼을 누른 순간 바로 팝업을 열 수 있게 미리 불러 둔다(늦게 열면 팝업 차단에 걸린다) */
export function prepareGoogle() {
  if (googleSupport() !== 'web' || window.google?.accounts?.oauth2) return Promise.resolve();
  identity ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => { identity = null; script.remove(); reject(new Error(tr("구글 로그인 도구를 불러오지 못했어요. 네트워크를 확인해 주세요."))); };
    document.head.append(script);
  });
  return identity;
}

async function webConnect(settings: GoogleConfig, fetcher: Fetcher, signal?: AbortSignal): Promise<Session> {
  signal?.throwIfAborted();
  await awaitWithSignal(prepareGoogle(), signal);
  const oauth = window.google?.accounts?.oauth2;
  if (!oauth) throw new Error(tr("구글 로그인 도구를 불러오지 못했어요. 네트워크를 확인해 주세요."));
  const body = await awaitWithSignal(new Promise<TokenResponse>((resolve, reject) => {
    oauth.initTokenClient({
      client_id: settings.webClientId, scope: DRIVE_SCOPE,
      callback: (response) => (response.error ? reject(new Error(response.error === 'access_denied' ? tr("구글 연결을 취소했어요.") : tr("구글 연결을 완료하지 못했어요."))) : resolve(response)),
      error_callback: (error) => reject(new Error(error.type === 'popup_closed' ? tr("구글 로그인 창이 닫혔어요.") : tr("구글 로그인 창을 열지 못했어요. 팝업 차단을 확인해 주세요."))),
    }).requestAccessToken({ prompt: '' });
  }), signal);
  signal?.throwIfAborted();
  const token = readToken(body);
  return { accessToken: token.accessToken, expiresAt: token.expiresAt, account: await readAccount(token.accessToken, fetcher, settings.endpoints, signal) };
}

// ---- 공용 ----

/** 데스크톱은 저장해 둔 연결을 불러온다. 웹은 창을 닫으면 연결이 끝난다 */
export async function restoreGoogle(): Promise<GoogleAccount | null> {
  if (session) return session.account;
  if (googleSupport() !== 'desktop') return null;
  const epoch = sessionEpoch;
  const saved = await invoke<SavedAuth | null>('google_account_load');
  if (epoch !== sessionEpoch) return (session as Session | null)?.account ?? null;
  if (!saved?.refreshToken) return null;
  session = { accessToken: '', expiresAt: 0, refreshToken: saved.refreshToken, account: saved.account ?? { email: '', name: '' } };
  return session.account;
}

export async function connectGoogle(fetcher: Fetcher = transport, signal?: AbortSignal): Promise<GoogleAccount> {
  const support = googleSupport();
  const settings = config();
  const epoch = ++sessionEpoch;
  let next: Session;
  if (support === 'desktop') next = await desktopConnect(settings, fetcher, epoch, signal);
  else if (support === 'web') next = await webConnect(settings, fetcher, signal);
  else throw new Error(tr("이 환경에서는 아직 구글 드라이브에 연결할 수 없어요."));
  if (epoch !== sessionEpoch) throw new GoogleAuthExpired();
  session = next;
  return session.account;
}

export async function disconnectGoogle(fetcher: Fetcher = transport): Promise<{ revoked: boolean }> {
  sessionEpoch += 1;
  pendingRefresh = null;
  const current = session;
  session = null;
  const token = current?.refreshToken || current?.accessToken;
  if (googleSupport() === 'desktop') await saveAuth(null);
  if (!token) return { revoked: true };
  // 구글 쪽 권한도 거둔다. 실패해도 이 기기의 연결은 이미 끊겼다
  try {
    const response = await fetcher(config().revokeUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }).toString(),
    });
    return { revoked: response.ok };
  } catch {
    return { revoked: false };
  }
}

/** 유효한 접근 토큰으로 작업한다. 데스크톱은 만료되면 새로 받아 한 번 다시 시도한다 */
export async function withGoogle<T>(operation: (token: string, fetcher: Fetcher, endpoints: DriveEndpoints) => Promise<T>, fetcher: Fetcher = transport, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const settings = config();
  if (!session) throw new GoogleAuthExpired();
  const epoch = sessionEpoch;
  let current = session;
  const refresh = async () => {
    const refreshed = await desktopRefresh(settings, current, fetcher, signal);
    signal?.throwIfAborted();
    // A late refresh must not resurrect a disconnected or replaced account.
    if (epoch !== sessionEpoch || (session !== current && session !== refreshed)) throw new GoogleAuthExpired();
    session = current = refreshed;
  };
  if (current.expiresAt <= Date.now()) {
    if (googleSupport() !== 'desktop') { session = null; throw new GoogleAuthExpired(); }
    await refresh();
  }
  try {
    signal?.throwIfAborted();
    const result = await operation(current.accessToken, fetcher, settings.endpoints);
    signal?.throwIfAborted();
    return result;
  } catch (error) {
    signal?.throwIfAborted();
    if (!(error instanceof GoogleAuthExpired) || googleSupport() !== 'desktop' || epoch !== sessionEpoch || session !== current) {
      if (error instanceof GoogleAuthExpired && epoch === sessionEpoch && session === current) session = null;
      throw error;
    }
    await refresh();
    signal?.throwIfAborted();
    try {
      const result = await operation(current.accessToken, fetcher, settings.endpoints);
      signal?.throwIfAborted();
      return result;
    } catch (retryError) { signal?.throwIfAborted(); throw retryError; }
  }
}
