import { expect, test, type Page, type Request, type Route } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';
import { MIN } from '../../src/lib/time';
import type { Data } from '../../src/state/types';
import { acceptConfirm, readStoredData } from './persistence-helpers';
import { reducer, toData } from '../../src/state/reducer';
import { E2E_BASE_URL } from './environment';

const api = 'https://drive.test/drive/v3';
const upload = 'https://drive.test/upload/drive/v3';
const revoke = 'https://oauth.test/revoke';
const accessToken = 'e2e-drive-access-token';
/** src/lib/google.ts 의 TEST_CONFIG_KEY. 개발 서버에서만 읽는다 */
const TEST_CONFIG_KEY = 'molliplog:test-google';
const now = Date.parse('2026-10-27T12:00:00+09:00');
const cors = {
  'Access-Control-Allow-Origin': E2E_BASE_URL,
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
};

function dataWithRecord(id: string, name: string): Data {
  const data = initialData();
  data.sessions = [{ id, name, projectId: 'p-dev', kind: 'manual', start: now - 60 * MIN, end: now - 30 * MIN,
    duration: 30 * MIN, segments: [{ start: now - 60 * MIN, end: now - 30 * MIN }] }];
  return data;
}

/** 구글 로그인 팝업 대신 바로 토큰을 돌려주는 가짜 Google Identity Services */
async function seed(page: Page, data: Data, google = true) {
  await page.clock.setFixedTime(now);
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
  if (!google) return;
  await page.addInitScript(({ key, config, token }) => {
    localStorage.setItem(key, JSON.stringify(config));
    (window as unknown as { google: unknown }).google = { accounts: { oauth2: {
      initTokenClient: (options: { callback: (response: object) => void }) => ({
        requestAccessToken: () => setTimeout(() => options.callback({ access_token: token, expires_in: 3600, scope: 'https://www.googleapis.com/auth/drive.appdata' })),
      }),
    } } };
  }, { key: TEST_CONFIG_KEY, config: { webClientId: 'e2e-web-client', revokeUrl: revoke, endpoints: { api, upload } }, token: accessToken });
}

interface FakeDrive { files: { id: string; version: string }[]; content: Data | null; values: Map<string, Data>; writes: Request[]; revokes: number }

/** 앱 전용 폴더에 백업 하나가 있는 가짜 드라이브. 업로드하면 버전이 오른다 */
async function fakeDrive(page: Page, initial: Data | null, hooks: { beforeWrite?: (drive: FakeDrive) => Promise<void> | void } = {}) {
  const drive: FakeDrive = { files: initial ? [{ id: 'backup-file', version: '7' }] : [], content: initial, values: new Map(initial ? [['backup-file', initial]] : []), writes: [], revokes: 0 };
  const reply = (route: Route, status: number, body?: unknown) =>
    route.fulfill({ status, headers: { ...cors, 'Content-Type': 'application/json' }, body: body === undefined ? '' : JSON.stringify(body) });
  await page.route(`${revoke}*`, async (route) => { drive.revokes += 1; await reply(route, 200, {}); });
  await page.route('https://drive.test/**', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') { await route.fulfill({ status: 204, headers: cors }); return; }
    expect(request.headers().authorization).toBe(`Bearer ${accessToken}`);
    const url = new URL(request.url());
    if (url.pathname.endsWith('/about')) { await reply(route, 200, { user: { emailAddress: 'molly@example.test', displayName: '몰리' } }); return; }
    if (request.method() === 'GET' && url.pathname.endsWith('/files')) {
      expect(url.searchParams.get('spaces')).toBe('appDataFolder');
      await reply(route, 200, { files: drive.files });
      return;
    }
    if (request.method() === 'GET') { await reply(route, 200, { format: 'molliplog-sync-v3', data: drive.values.get(url.pathname.split('/').at(-1)!) }); return; }
    drive.writes.push(request);
    await hooks.beforeWrite?.(drive);
    expect(request.method()).toBe('POST');
    drive.content = (JSON.parse(request.postData()!.split('\r\n\r\n')[2].split('\r\n--')[0]) as { data: Data }).data;
    const id = `created-file-${drive.writes.length}`;
    drive.values.set(id, drive.content);
    drive.files.push({ id, version: '1' });
    await reply(route, 200, { id });
  });
  return drive;
}

async function connect(page: Page) {
  await page.goto('/#settings');
  await page.getByRole('button', { name: '구글로 로그인', exact: true }).click();
  await expect(page.getByText('molly@example.test', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '드라이브 상태 확인', exact: true }).click();
}

async function exportedData(page: Page): Promise<Data> {
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: '백업 내보내기', exact: true }).click();
  return JSON.parse(await readFile((await (await downloaded).path())!, 'utf8')) as Data;
}

test('Google Drive merges records into the app folder backup and never stores the access token', async ({ page }) => {
  const local = dataWithRecord('local-session', '현재 기기 작업');
  local.timers[0].name = '현재 기기 타이머';
  local.settings.focusMin = 25;
  const remote = dataWithRecord('remote-session', '드라이브 작업');
  remote.timers[0].name = '원격 타이머';
  remote.settings.focusMin = 50;
  const drive = await fakeDrive(page, remote);
  await seed(page, local);
  await connect(page);
  await expect(page.getByText('드라이브 기록 1개를 확인했어요.', { exact: true })).toBeVisible();
  await expect(page.getByText('현재 1개 · 합친 기록 2개 · 서로 다른 항목 0개', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '기록 합쳐 동기화', exact: true }).click();
  await acceptConfirm(page);
  await expect(page.locator('.toast').filter({ hasText: '기록을 동기화했어요' })).toBeVisible();
  expect(drive.writes).toHaveLength(1);
  expect(drive.writes[0].method()).toBe('POST');
  expect(drive.writes[0].url()).toBe(`${upload}/files?uploadType=multipart&fields=id`);
  const written = JSON.parse(drive.writes[0].postData()!.split('\r\n\r\n')[2].split('\r\n--')[0]) as { format: string; data: Data };
  expect(written.format).toBe('molliplog-sync-v3');
  expect(drive.values.get('backup-file')).toEqual(remote);
  expect(written.data.sessions.map((session) => session.id).sort()).toEqual(['local-session', 'remote-session']);
  expect(written.data.timers[0].name).toBe('현재 기기 타이머');
  expect(written.data.settings.focusMin).toBe(25);
  expect((await readStoredData(page))?.sessions).toEqual(written.data.sessions);
  const exported = await exportedData(page);
  expect(exported.sessions).toEqual(written.data.sessions);
  const localStorageText = await page.evaluate(() => JSON.stringify(Object.fromEntries(Object.keys(localStorage).map((key) => [key, localStorage.getItem(key)]))));
  expect(localStorageText).not.toContain(accessToken);
  expect(JSON.stringify(exported)).not.toContain(accessToken);
  await page.locator('.rail').getByRole('button', { name: '기록', exact: true }).click();
  await expect(page.locator('.log-row')).toHaveCount(2);
  await page.locator('.rail').getByRole('button', { name: '설정', exact: true }).click();
  // 이 창을 쓰는 동안은 연결이 유지된다
  await expect(page.getByText('molly@example.test', { exact: true })).toBeVisible();
});

test('the first sync creates the backup inside the hidden app folder', async ({ page }) => {
  const drive = await fakeDrive(page, null);
  await seed(page, dataWithRecord('first-session', '첫 기기 작업'));
  await connect(page);
  await expect(page.getByText('드라이브에 아직 백업이 없어요. 동기화하면 새로 만들어요.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '기록 합쳐 동기화', exact: true }).click();
  await acceptConfirm(page);
  await expect(page.locator('.toast').filter({ hasText: '기록을 동기화했어요' })).toBeVisible();
  expect(drive.writes).toHaveLength(1);
  expect(drive.writes[0].method()).toBe('POST');
  expect(drive.writes[0].postData()).toContain('"parents":["appDataFolder"]');
  expect(drive.content?.sessions.map((session) => session.name)).toEqual(['첫 기기 작업']);
});

test('a legacy backup changed after inspection is never overwritten by a new upload', async ({ page }) => {
  const local = dataWithRecord('protected-local', '보호해야 할 작업');
  const drive = await fakeDrive(page, dataWithRecord('other-device', '다른 기기 작업'));
  await seed(page, local);
  await connect(page);
  await expect(page.getByText('드라이브 기록 1개를 확인했어요.', { exact: true })).toBeVisible();
  drive.files = [{ id: 'backup-file', version: '8' }];
  await page.getByRole('button', { name: '기록 합쳐 동기화', exact: true }).click();
  await acceptConfirm(page);
  await expect(page.locator('.toast').filter({ hasText: '기록을 동기화했어요' })).toBeVisible();
  expect(drive.writes).toHaveLength(1);
  expect(drive.files.find((f) => f.id === 'backup-file')?.version).toBe('8');
  expect(drive.values.get('backup-file')?.sessions[0].id).toBe('other-device');
  expect((await readStoredData(page))?.sessions.map((s) => s.id).sort()).toEqual(['other-device', 'protected-local']);
});

test('disconnecting revokes access and asks to connect again', async ({ page }) => {
  const drive = await fakeDrive(page, null);
  await seed(page, initialData());
  await connect(page);
  await page.getByRole('button', { name: '연결 끊기', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '연결 끊기', exact: true }).click();
  await expect(page.getByRole('button', { name: '구글로 로그인', exact: true })).toBeVisible();
  await expect(page.getByText('molly@example.test', { exact: true })).toHaveCount(0);
  expect(drive.revokes).toBe(1);
});

test('a build without Google client IDs explains the missing setup instead of showing a broken button', async ({ page }) => {
  await seed(page, initialData(), false);
  // .env 에 클라이언트 ID 가 있어도 비어 있는 빌드처럼 보이게 한다
  await page.addInitScript((key) => localStorage.setItem(key, JSON.stringify({ webClientId: '' })), TEST_CONFIG_KEY);
  await page.goto('/#settings');
  await expect(page.getByRole('heading', { name: '구글 드라이브 동기화', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '구글로 로그인', exact: true })).toHaveCount(0);
  await expect(page.getByText(/이 빌드에는 구글 연결 설정이 없어/)).toBeVisible();
  await page.getByRole('button', { name: '백업 내보내기·불러오기 찾기', exact: true }).click();
  await expect(page.locator('#backup-transfer')).toBeInViewport();
  await expect(page.getByText(/최신 버전으로 업데이트/)).toHaveCount(0);
  await expect(page.getByText(/클라이언트|README/)).toHaveCount(0);
});

test('a damaged original requires explicit healthy selection and merges without automatic backup copies', async ({ page }) => {
  const local = dataWithRecord('local', '기기에 있던 기록');
  const remote = dataWithRecord('remote', '정상 백업의 기록');
  const drive = await fakeDrive(page, remote);
  drive.files.push({ id: 'damaged-file', version: '1' });
  await page.route(`${api}/files/damaged-file?alt=media`, route => route.fulfill({ status: 200, headers: cors, body: '{broken' }));
  await seed(page, local);
  await connect(page);
  const review = page.getByRole('region', { name: '읽지 못한 드라이브 백업 검토' });
  await expect(review).toContainText('damaged-file');
  await expect(review).toContainText('JSON');
  await expect(page.getByRole('button', { name: '기록 합쳐 동기화', exact: true })).toHaveCount(0);
  expect((await readStoredData(page))?.sessions).toEqual(local.sessions);
  await review.getByRole('button', { name: '정상 백업 1개 모두 선택', exact: true }).click();
  await expect(page.getByText('현재 1개 · 합친 기록 2개 · 서로 다른 항목 0개', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '기록 합쳐 동기화', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toContainText('읽지 못한 원본 1개를 남겨 두고');
  await acceptConfirm(page);
  await expect(page.getByText(/선택한 정상 백업을 합쳐 저장했어요/)).toBeVisible();
  expect((await readStoredData(page))?.sessions.map(session => session.id).sort()).toEqual(['local', 'remote']);
  expect(drive.files.some(file => file.id === 'damaged-file')).toBe(true);
  expect(drive.values.get('backup-file')).toEqual(remote);
  expect(drive.writes).toHaveLength(1);
  const before = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open('molliplog-v2'); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    try { return await new Promise<unknown[]>((resolve, reject) => { const request = db.transaction('state').objectStore('state').getAll(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }); } finally { db.close(); }
  });
  const checkpoint = before.find(value => (value as { reason?: string }).reason === 'before-restore') as { data: Data } | undefined;
  expect(checkpoint).toBeUndefined();
  await expect(review).toContainText('정상 백업 2개 중 0개 선택');
});

test('cancelling a slow Drive read keeps local records and allows a fresh check', async ({ page }) => {
  const local = dataWithRecord('local', '취소 중 보존할 기록');
  const remote = dataWithRecord('remote', '늦게 도착한 기록');
  await fakeDrive(page, remote);
  let release!: () => void, started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const requested = new Promise<void>(resolve => { started = resolve; });
  const path = `${api}/files/backup-file?alt=media`;
  await page.route(path, async route => { started(); await gate; await route.fulfill({ status: 200, headers: cors, body: JSON.stringify(remote) }).catch(() => undefined); });
  await seed(page, local);
  await connect(page);
  await requested;
  try {
    // A composed AbortSignal must stay active even after WebKit collects temporaries.
    await page.requestGC();
    await page.getByRole('button', { name: '동기화 작업 취소', exact: true }).click();
    await expect(page.getByText(/작업을 취소했어요/)).toBeVisible();
    await expect(page.getByRole('button', { name: '기록 합쳐 동기화', exact: true })).toHaveCount(0);
    expect((await readStoredData(page))?.sessions).toEqual(local.sessions);
  } finally { release(); await page.unroute(path); }
  await page.getByRole('button', { name: '드라이브 상태 확인', exact: true }).click();
  await expect(page.getByText('현재 1개 · 합친 기록 2개 · 서로 다른 항목 0개', { exact: true })).toBeVisible();
});

test('manual backup restores the earlier records and settings through its UI', async ({ page }) => {
  const original = dataWithRecord('snapshot-original', '수동 백업에 남길 작업');
  original.settings.dailyGoalMin = 60;
  await seed(page, original, false);
  await page.goto('/#settings');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '백업 내보내기', exact: true }).click();
  const backupPath = (await (await download).path())!;
  await page.getByLabel('하루 목표', { exact: true }).fill('2');
  await page.keyboard.press('Tab');
  await page.locator('.rail').getByRole('button', { name: '기록', exact: true }).click();
  await page.getByRole('button', { name: '기록 추가', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('한 일', { exact: true }).fill('백업 이후 추가 작업');
  await dialog.getByRole('button', { name: '추가', exact: true }).click();
  await expect.poll(async () => (await readStoredData(page))?.sessions.length).toBe(2);
  await page.locator('.rail').getByRole('button', { name: '설정', exact: true }).click();
  await expect(page.getByLabel('하루 목표', { exact: true })).toHaveValue('2');
  await page.getByLabel('기록 백업 파일', { exact: true }).setInputFiles(backupPath);
  await acceptConfirm(page);
  await expect(page.locator('.toast').filter({ hasText: '백업을 불러왔어요' })).toBeVisible();
  await expect(page.getByLabel('하루 목표', { exact: true })).toHaveValue('1');
  const restored = await readStoredData(page);
  expect(restored?.sessions).toEqual(original.sessions);
  expect(restored?.settings.dailyGoalMin).toBe(60);
  await page.locator('.rail').getByRole('button', { name: '기록', exact: true }).click();
  await expect(page.locator('.log-row')).toHaveCount(1);
  await expect(page.locator('.log-row')).toContainText('수동 백업에 남길 작업');
});

test('records added in another tab while the upload is pending survive the local synchronization commit', async ({ page, context }) => {
  const local = dataWithRecord('initial-local', '전송 전 작업');
  let releaseUpload!: () => void;
  const uploadGate = new Promise<void>((resolve) => { releaseUpload = resolve; });
  let uploadStarted!: () => void;
  const started = new Promise<void>((resolve) => { uploadStarted = resolve; });
  await fakeDrive(page, dataWithRecord('remote-record', '원격 추가 작업'), { beforeWrite: async () => { uploadStarted(); await uploadGate; } });
  await seed(page, local);
  await connect(page);
  await expect.poll(async () => (await readStoredData(page))?.sessions.length).toBe(1);
  const other = await context.newPage();
  await other.goto('/#log');
  await page.getByRole('button', { name: '기록 합쳐 동기화', exact: true }).click();
  await acceptConfirm(page);
  await started;
  try {
    await other.getByRole('button', { name: '기록 추가', exact: true }).click();
    await other.getByRole('dialog').getByLabel('한 일', { exact: true }).fill('전송 중 다른 탭에서 추가한 작업');
    await other.getByRole('dialog').getByRole('button', { name: '추가', exact: true }).click();
    await expect.poll(async () => (await readStoredData(other))?.sessions.length).toBe(2);
    await expect(page.getByText('현재 2개 · 합친 기록 3개 · 서로 다른 항목 0개', { exact: true })).toBeVisible();
  } finally { releaseUpload(); }
  await expect(page.locator('.toast').filter({ hasText: '기록을 동기화했어요' })).toBeVisible();
  const saved = (await readStoredData(page))!;
  expect(saved.sessions.map((session) => session.name).sort()).toEqual(['전송 전 작업', '전송 중 다른 탭에서 추가한 작업', '원격 추가 작업'].sort());
  expect((await exportedData(page)).sessions).toEqual(saved.sessions);
});

test('per-item edit/delete conflict shows both values and preserves the explicit deletion across another sync', async ({ page }) => {
  const base = dataWithRecord('shared', '공유 작업');
  const local = toData(reducer({ ...base, events: [] }, { type: 'removeSession', id: 'shared' }));
  const remote = toData(reducer({ ...base, events: [] }, { type: 'updateSession', id: 'shared', patch: { note: '다른 기기 메모' } }));
  const drive = await fakeDrive(page, remote);
  await seed(page, local);
  await connect(page);
  await expect(page.locator('.sync-conflicts')).toContainText('삭제된 항목');
  await expect(page.locator('.sync-conflicts')).toContainText('다른 기기 메모');
  await expect(page.getByRole('button', { name: '기록 합쳐 동기화' })).toBeDisabled();
  const deletedVersion = local.versions!['sessions:shared'].id;
  await page.locator('.sync-conflicts').getByRole('combobox').selectOption(deletedVersion);
  await page.getByRole('button', { name: '기록 합쳐 동기화' }).click();
  await acceptConfirm(page);
  await expect(page.locator('.toast').filter({ hasText: '기록을 동기화했어요' })).toBeVisible();
  expect((await readStoredData(page))?.sessions).toEqual([]);
  expect(drive.values.get('backup-file')?.sessions[0].note).toBe('다른 기기 메모');
  await page.getByRole('button', { name: '드라이브 상태 확인' }).click();
  await expect(page.locator('.sync-conflicts')).toHaveCount(0);
  await expect(page.getByText('현재 0개 · 합친 기록 0개 · 서로 다른 항목 0개', { exact: true })).toBeVisible();
  await expect(page.locator('.sync-status')).toContainText('확인된 변경까지 전송됨');
});

test('the upload codec uses one actual worker for encoding and strict readback verification and can cancel before network', async ({ page }) => {
  await seed(page, initialData(), false);
  await page.goto('/');
  const result = await page.evaluate(async original => {
    const path = '/src/lib/sync.ts';
    const { writeRemote } = await import(path) as typeof import('../../src/lib/sync');
    const calls: string[] = [], workers = new Set<Worker>();
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(message: unknown, options?: Transferable[] | StructuredSerializeOptions) {
      const kind = (message as { kind?: string })?.kind;
      if (kind === 'encode' || kind === 'verify') { calls.push(kind); workers.add(this); }
      Reflect.apply(post, this, [message, options]);
    };
    let uploaded = '', requests = 0;
    const blank = { exists: false, data: null, revision: null, fileId: null };
    const targets = { api: 'https://codec.test/api', upload: 'https://codec.test/upload' };
    const fetcher = async (_url: string, init?: RequestInit) => {
      requests++;
      if (init?.method === 'POST') {
        uploaded = String(init.body).split('\r\n\r\n')[2].split('\r\n--')[0];
        return Response.json({ id: 'created' });
      }
      return new Response(uploaded);
    };
    try {
      original.sessions = Array.from({ length: 1000 }, (_, index) => ({ ...original.sessions[0], id: `codec-${index}`, note: '한글 보존 '.repeat(60) }));
      const pending = writeRemote('token', blank, original, fetcher, targets);
      original.sessions[0].note = '호출 뒤 변경은 업로드에 섞이지 않음';
      await pending;
      const saved = JSON.parse(uploaded).data as Data;
      const matching = { calls: [...calls], workerCount: workers.size, requestCount: requests, count: saved.sessions.length, note: saved.sessions[0].note };
      let mismatch = '';
      try { await writeRemote('token', blank, original, async (url, init) => {
        const response = await fetcher(url, init);
        if (!init?.method) { const bad = JSON.parse(uploaded); bad.data.sessions[0].note = '서버의 다른 내용'; return Response.json(bad); }
        return response;
      }, targets); } catch (error) { mismatch = error instanceof Error ? error.message : String(error); }
      const controller = new AbortController(), beforeCancel = requests;
      const cancel = writeRemote('token', blank, original, fetcher, targets, { signal: controller.signal });
      controller.abort();
      let cancelled = '';
      try { await cancel; } catch (error) { cancelled = (error as Error).name; }
      return { matching, mismatch, cancelled, requestsAfterCancel: requests - beforeCancel };
    } finally { Worker.prototype.postMessage = post; }
  }, dataWithRecord('original', '실제 Worker 백업'));
  expect(result.matching.calls).toEqual(['encode', 'verify']);
  expect(result.matching.workerCount).toBe(1);
  expect(result.matching.requestCount).toBe(2);
  expect(result.matching.count).toBe(1000);
  expect(result.matching.note).toBe('한글 보존 '.repeat(60));
  expect(result.mismatch).toContain('일치하지');
  expect(result.cancelled).toBe('AbortError');
  expect(result.requestsAfterCancel).toBe(0);
});
