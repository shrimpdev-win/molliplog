import { beforeEach, describe, expect, it } from 'vitest';
import {
  CURRENT_APP_VERSION,
  DEFAULT_UPDATE_PREFS,
  RELEASE_API_URL,
  UPDATE_PREFS_KEY,
  compareVersions,
  fetchLatestRelease,
  isNewerVersion,
  isOfficialReleaseUrl,
  loadUpdatePrefs,
  parseSemver,
  parseVersionPayload,
  releasePageUrl,
  saveUpdatePrefs,
} from '../src/lib/updateCheck';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear() { map.clear(); },
    getItem(key: string) { return map.has(key) ? map.get(key)! : null; },
    key(index: number) { return [...map.keys()][index] ?? null; },
    removeItem(key: string) { map.delete(key); },
    setItem(key: string, value: string) { map.set(key, String(value)); },
  };
}

describe('updateCheck version comparison and URL guards', () => {
  it('parses and compares semver strings accurately', () => {
    expect(parseSemver('0.2.44')).toEqual([0, 2, 44]);
    expect(parseSemver('v1.10.2-beta.1')).toEqual([1, 10, 2]);
    expect(parseSemver('invalid')).toBeNull();
    expect(compareVersions('0.2.45', '0.2.44')).toBeGreaterThan(0);
    expect(compareVersions('0.2.100', '0.2.44')).toBeGreaterThan(0);
    expect(compareVersions('0.2.44', '0.2.44')).toBe(0);
    expect(compareVersions('0.2.43', '0.2.44')).toBeLessThan(0);
    expect(isNewerVersion('9.9.9', CURRENT_APP_VERSION)).toBe(true);
    expect(isNewerVersion(CURRENT_APP_VERSION, CURRENT_APP_VERSION)).toBe(false);
    expect(isNewerVersion('0.0.1', CURRENT_APP_VERSION)).toBe(false);
  });

  it('allows only official localized shrimpdev.win Molliplog URLs', () => {
    expect(releasePageUrl('ko')).toBe('https://shrimpdev.win/ko/programs/molliplog/');
    expect(releasePageUrl('en')).toBe('https://shrimpdev.win/en/programs/molliplog/');
    expect(releasePageUrl('ja')).toBe('https://shrimpdev.win/ja/programs/molliplog/');
    expect(releasePageUrl('zh')).toBe('https://shrimpdev.win/zh/programs/molliplog/');
    expect(isOfficialReleaseUrl('https://shrimpdev.win/ko/programs/molliplog/')).toBe(true);
    expect(isOfficialReleaseUrl('https://shrimpdev.win/ko/programs/other/')).toBe(false);
    expect(isOfficialReleaseUrl('https://evil.example/ko/programs/molliplog/')).toBe(false);
    expect(isOfficialReleaseUrl('http://shrimpdev.win/ko/programs/molliplog/')).toBe(false);
  });

  it('validates API payloads and overrides untrusted pageUrl values', () => {
    const parsed = parseVersionPayload({
      version: 'v0.2.45',
      date: '2026-12-05',
      notes: ['  변경점 1 ', '', 123, '변경점 2', '3', '4', '5', '6', '7'],
      pageUrl: 'https://evil.example/phish',
      lang: 'en',
    }, 'ko');
    expect(parsed).toEqual({
      version: '0.2.45',
      date: '2026-12-05',
      notes: ['변경점 1', '변경점 2', '3', '4', '5', '6'],
      pageUrl: 'https://shrimpdev.win/en/programs/molliplog/',
      lang: 'en',
    });
    expect(parseVersionPayload({ version: 'not-semver' }, 'ko')).toBeNull();
    expect(parseVersionPayload(null, 'ko')).toBeNull();
  });
});

describe('updateCheck preference persistence and fetch', () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
    });
  });

  it('loads defaults cleanly and round-trips opt-out preferences', () => {
    expect(loadUpdatePrefs()).toEqual(DEFAULT_UPDATE_PREFS);
    localStorage.setItem(UPDATE_PREFS_KEY, '{corrupt json');
    expect(loadUpdatePrefs()).toEqual(DEFAULT_UPDATE_PREFS);

    const saved = {
      autoCheck: false,
      skippedVersion: '0.2.45',
      lastCheckedAt: 1733400000000,
      cachedRelease: {
        version: '0.2.45',
        date: '2026-12-05',
        notes: ['새 버전 안내'],
        pageUrl: 'https://shrimpdev.win/ko/programs/molliplog/',
        lang: 'ko' as const,
      },
    };
    expect(saveUpdatePrefs(saved)).toBe(true);
    expect(loadUpdatePrefs()).toEqual(saved);

    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        ...createMemoryStorage(),
        setItem() { throw new Error('quota exceeded'); },
      },
      configurable: true,
    });
    expect(saveUpdatePrefs(saved)).toBe(false);
  });

  it('fetches localized version JSON and rejects invalid, redirected, oversized, or HTTP error responses', async () => {
    const calls: { url: string; redirect?: RequestRedirect }[] = [];
    const okFetcher: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), redirect: init?.redirect });
      return new Response(JSON.stringify({
        slug: 'molliplog',
        version: '0.2.45',
        date: '2026-12-05',
        notes: ['In-app update alerts'],
        pageUrl: 'https://shrimpdev.win/en/programs/molliplog/',
        lang: 'en',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const info = await fetchLatestRelease({ lang: 'en', fetcher: okFetcher });
    expect(calls).toEqual([{ url: `${RELEASE_API_URL}?lang=en`, redirect: 'error' }]);
    expect(info.version).toBe('0.2.45');
    expect(info.notes).toEqual(['In-app update alerts']);

    const errFetcher: typeof fetch = async () => new Response('fail', { status: 503 });
    await expect(fetchLatestRelease({ lang: 'ko', fetcher: errFetcher })).rejects.toThrow('HTTP 503');

    const badJsonFetcher: typeof fetch = async () => new Response(JSON.stringify({ version: 'bad' }), { status: 200 });
    await expect(fetchLatestRelease({ lang: 'ko', fetcher: badJsonFetcher })).rejects.toThrow('Invalid version payload');

    const headerOversizedFetcher: typeof fetch = async () =>
      new Response('{}', { status: 200, headers: { 'Content-Length': String(300 * 1024) } });
    await expect(fetchLatestRelease({ lang: 'ko', fetcher: headerOversizedFetcher })).rejects.toThrow('Response too large');

    const bodyOversizedFetcher: typeof fetch = async () =>
      new Response('x'.repeat(260 * 1024), { status: 200 });
    await expect(fetchLatestRelease({ lang: 'ko', fetcher: bodyOversizedFetcher })).rejects.toThrow('Response too large');
  });
});
