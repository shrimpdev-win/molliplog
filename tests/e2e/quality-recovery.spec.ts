import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { initialData } from '../../src/state/defaults';
import { readStoredData } from './persistence-helpers';

test('a screen rendering failure keeps navigation and current-work export available', async ({ page }) => {
  await page.goto('/#log');
  await expect.poll(() => readStoredData(page)).not.toBeNull();
  const stored = await readStoredData(page);
  await page.evaluate(() => {
    const original = Intl.DateTimeFormat.prototype.resolvedOptions;
    Intl.DateTimeFormat.prototype.resolvedOptions = function () {
      if (location.hash === '#log') throw new Error('Isolated report render failure');
      return original.call(this);
    };
  });
  await page.getByRole('button', { name: /^기록 찾기/ }).click();
  await expect(page.getByRole('heading', { name: '화면을 표시하지 못했어요' })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '현재 작업 백업', exact: true }).click();
  const backup = JSON.parse(await readFile((await (await download).path())!, 'utf8'));
  expect(backup.sessions).toEqual(stored!.sessions);
  expect(backup.projects).toEqual(stored!.projects);
  await page.getByRole('button', { name: '타이머로 돌아가기' }).click();
  await expect(page.locator('.timer-card')).toBeVisible();
  expect((await readStoredData(page))!.projects).toEqual(stored!.projects);
});

test('editing only a project preserves historical long text and tags after restart', async ({ page }) => {
  const data = initialData();
  data.sessions = [{ id: 'long-original', name: '기록 이름 '.repeat(15), projectId: 'p-dev', kind: 'manual', start: Date.now() - 60_000, end: Date.now(), duration: 60_000,
    note: '메모 원문 '.repeat(700), tags: Array.from({ length: 25 }, (_, i) => `태그${i}`) }];
  await page.addInitScript(value => {
    if (!localStorage.getItem('molliplog:data:v1')) localStorage.setItem('molliplog:data:v1', JSON.stringify(value));
  }, data);
  await page.goto('/#log');
  await page.getByRole('button', { name: `${data.sessions[0].name} 기록 편집`, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('프로젝트', { exact: true }).selectOption('p-plan');
  await dialog.getByRole('button', { name: '저장', exact: true }).click();
  await expect.poll(async () => (await readStoredData(page))?.sessions[0]?.projectId).toBe('p-plan');
  await page.reload();
  const restored = (await readStoredData(page))!.sessions[0];
  expect(restored).toEqual({ ...data.sessions[0], projectId: 'p-plan' });
});

test('an unavailable worker digest keeps settings usable and recovers without misreporting uploaded changes', async ({ page }) => {
  const data = initialData();
  data.syncState = { at: Date.now(), digest: 'previous-upload' };
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(value => {
    localStorage.setItem('molliplog:data:v1', JSON.stringify(value));
  }, data);
  // Worker globals are separate from the page: inject the failure into the real worker module.
  const workerModule = (url: URL) => url.pathname.endsWith('/src/lib/data-worker.ts');
  let failedWorkerLoads = 0;
  await page.route(workerModule, async route => {
    const response = await route.fetch();
    failedWorkerLoads++;
    await route.fulfill({ response, body: `Object.defineProperty(crypto, 'subtle', { value: undefined });\n${await response.text()}` });
  });
  await page.goto('/#settings');
  await expect(page.locator('.sync-status')).toContainText('변경 상태를 확인하지 못했어요');
  expect(failedWorkerLoads).toBeGreaterThan(0);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '백업 내보내기', exact: true }).click();
  const backup = JSON.parse(await readFile((await (await download).path())!, 'utf8'));
  expect(backup.projects).toEqual(data.projects);
  expect(backup.syncState).toEqual(data.syncState);
  await page.unroute(workerModule);
  await page.locator('.rail').getByRole('button', { name: '타이머', exact: true }).click();
  await page.locator('.rail').getByRole('button', { name: '설정', exact: true }).click();
  await expect(page.locator('.sync-status')).toContainText('전송할 변경 있음');
  expect(errors).toEqual([]);
});

test('a failed lazy screen can retry after its network request recovers', async ({ page }) => {
  const module = '**/src/components/LogView.tsx*';
  await page.route(module, route => route.abort('failed'));
  await page.goto('/#stats');
  await expect(page.getByRole('heading', { name: '화면을 표시하지 못했어요' })).toBeVisible();
  await page.unroute(module);
  await page.getByRole('button', { name: '화면 다시 표시', exact: true }).click();
  await expect(page.getByRole('heading', { name: '기록', exact: true })).toBeVisible();
});

test('a failed record dialog module keeps current-work export and navigation available', async ({ page }) => {
  const module = '**/src/components/Dialog.tsx*';
  await page.route(module, route => route.abort('failed'));
  await page.goto('/');
  await expect(page.locator('.timer-card')).toBeVisible();
  await page.locator('.rail').getByRole('button', { name: '기록', exact: true }).click();
  await expect(page.getByRole('heading', { name: '화면을 표시하지 못했어요' })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '현재 작업 백업', exact: true }).click();
  expect(JSON.parse(await readFile((await (await download).path())!, 'utf8')).timers).toHaveLength(3);
  await page.getByRole('button', { name: '타이머로 돌아가기', exact: true }).click();
  await expect(page.locator('.timer-card')).toBeVisible();
});
