import type { Locale } from '../i18n';
import { invoke } from './native';
import { isDesktopApp } from './platform';

declare const __APP_VERSION__: string | undefined;

export const CURRENT_APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0';
export const UPDATE_PREFS_KEY = 'molliplog:update:v1';
export const UPDATE_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;
export const UPDATE_FETCH_TIMEOUT_MS = 6_000;
export const UPDATE_MAX_RESPONSE_BYTES = 256 * 1024;
export const RELEASE_API_URL = 'https://shrimpdev.win/api/version/molliplog';
const OFFICIAL_ORIGIN = 'https://shrimpdev.win';
const ALLOWED_LOCALES: readonly Locale[] = ['ko', 'en', 'ja', 'zh'];

export interface ReleaseInfo {
  version: string;
  date: string;
  notes: string[];
  pageUrl: string;
  lang: Locale;
}

export interface UpdatePrefs {
  autoCheck: boolean;
  skippedVersion: string | null;
  lastCheckedAt: number | null;
  cachedRelease: ReleaseInfo | null;
}

export const DEFAULT_UPDATE_PREFS: UpdatePrefs = {
  autoCheck: true,
  skippedVersion: null,
  lastCheckedAt: null,
  cachedRelease: null,
};

export function releasePageUrl(lang: Locale): string {
  const safe = ALLOWED_LOCALES.includes(lang) ? lang : 'ko';
  return `${OFFICIAL_ORIGIN}/${safe}/programs/molliplog/`;
}

export function isOfficialReleaseUrl(url: string): boolean {
  return ALLOWED_LOCALES.some((lang) => url === releasePageUrl(lang));
}

export function parseSemver(raw: string): [number, number, number] | null {
  const cleaned = raw.trim().replace(/^v/i, '').split(/[-+]/, 1)[0];
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(cleaned);
  if (!match) return null;
  const parts: [number, number, number] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return parts.every((n) => Number.isSafeInteger(n) && n >= 0) ? parts : null;
}

export function compareVersions(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

export function isNewerVersion(latest: string, current = CURRENT_APP_VERSION): boolean {
  return compareVersions(latest, current) > 0;
}

export function parseVersionPayload(raw: unknown, fallbackLang: Locale): ReleaseInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const data = raw as Record<string, unknown>;
  const version = typeof data.version === 'string' ? data.version.trim().replace(/^v/i, '') : '';
  if (!parseSemver(version)) return null;
  const lang = typeof data.lang === 'string' && ALLOWED_LOCALES.includes(data.lang as Locale)
    ? (data.lang as Locale)
    : fallbackLang;
  const date = typeof data.date === 'string' ? data.date.trim().slice(0, 32) : '';
  const notes = Array.isArray(data.notes)
    ? data.notes
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, 6)
    : [];
  const rawUrl = typeof data.pageUrl === 'string' ? data.pageUrl.trim() : '';
  const pageUrl = isOfficialReleaseUrl(rawUrl) ? rawUrl : releasePageUrl(lang);
  return { version, date, notes, pageUrl, lang };
}

export function loadUpdatePrefs(): UpdatePrefs {
  try {
    const raw = localStorage.getItem(UPDATE_PREFS_KEY);
    if (!raw) return { ...DEFAULT_UPDATE_PREFS };
    const parsed = JSON.parse(raw) as Partial<Record<keyof UpdatePrefs, unknown>>;
    const autoCheck = typeof parsed.autoCheck === 'boolean' ? parsed.autoCheck : true;
    const skippedVersion = typeof parsed.skippedVersion === 'string' && parseSemver(parsed.skippedVersion)
      ? parsed.skippedVersion.trim().replace(/^v/i, '')
      : null;
    const lastCheckedAt = typeof parsed.lastCheckedAt === 'number' && Number.isFinite(parsed.lastCheckedAt) && parsed.lastCheckedAt > 0
      ? parsed.lastCheckedAt
      : null;
    const cachedRelease = parseVersionPayload(parsed.cachedRelease, 'ko');
    return { autoCheck, skippedVersion, lastCheckedAt, cachedRelease };
  } catch {
    return { ...DEFAULT_UPDATE_PREFS };
  }
}

export function saveUpdatePrefs(prefs: UpdatePrefs): boolean {
  try {
    localStorage.setItem(UPDATE_PREFS_KEY, JSON.stringify(prefs));
    return true;
  } catch {
    return false;
  }
}

async function readBoundedText(response: Response, maxBytes: number, signal?: AbortSignal): Promise<string> {
  const contentLength = response.headers.get('content-length');
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      void response.body?.cancel().catch(() => {});
      throw new Error('Response too large');
    }
  }
  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    const onAbort = () => { void reader.cancel().catch(() => {}); };
    if (signal?.aborted) {
      onAbort();
      reader.releaseLock();
      signal.throwIfAborted();
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      while (true) {
        signal?.throwIfAborted();
        const { done, value } = await reader.read();
        signal?.throwIfAborted();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new Error('Response too large');
          }
          chunks.push(value);
        }
      }
    } finally {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) onAbort();
      reader.releaseLock();
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(merged);
  }
  signal?.throwIfAborted();
  const text = await response.text();
  signal?.throwIfAborted();
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    throw new Error('Response too large');
  }
  return text;
}

export async function fetchLatestRelease(options: {
  lang: Locale;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetcher?: typeof globalThis.fetch;
}): Promise<ReleaseInfo> {
  const { lang, signal, timeoutMs = UPDATE_FETCH_TIMEOUT_MS, fetcher } = options;
  const safeLang = ALLOWED_LOCALES.includes(lang) ? lang : 'ko';
  const url = `${RELEASE_API_URL}?lang=${encodeURIComponent(safeLang)}`;
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = globalThis.setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  try {
    let response: Response;
    if (fetcher) {
      response = await fetcher(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
        redirect: 'error',
      });
    } else if (isDesktopApp) {
      const { fetch: tauriFetch } = await import('@tauri-apps/plugin-http');
      controller.signal.throwIfAborted();
      response = await tauriFetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
        maxRedirections: 0,
        connectTimeout: timeoutMs,
      });
    } else {
      response = await globalThis.fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
        redirect: 'error',
      });
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = await readBoundedText(response, UPDATE_MAX_RESPONSE_BYTES, controller.signal);
    const payload = parseVersionPayload(JSON.parse(text), safeLang);
    if (!payload) throw new Error('Invalid version payload');
    return payload;
  } finally {
    globalThis.clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function openReleasePage(lang: Locale): Promise<void> {
  const url = releasePageUrl(lang);
  if (isDesktopApp) {
    await invoke<void>('open_release_page', { url });
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}
