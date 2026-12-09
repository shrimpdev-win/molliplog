import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';
import { MIN } from '../../src/lib/time';
import { acceptConfirm, readStoredData } from './persistence-helpers';

test('corrupt local data remains untouched and its original bytes can be downloaded', async ({ page }) => {
  await page.addInitScript(({ key }) => localStorage.setItem(key, '{broken original'), { key: STORAGE_KEY });
  await page.goto('/');
  const notice = page.locator('.storage-notice');
  await expect(notice).toContainText('자동 저장을 멈췄어요');
  await page.waitForTimeout(600);
  expect(await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)).toBe('{broken original');
  const downloadEvent = page.waitForEvent('download');
  await notice.getByRole('button', { name: '손상 원본 내보내기' }).click();
  const original = await (await downloadEvent).path();
  expect(await readFile(original!, 'utf8')).toBe('{broken original');
  await notice.getByRole('button', { name: '현재 데이터로 저장 재개' }).click();
  await acceptConfirm(page);
  await expect(notice).toHaveCount(0);
  expect((await readStoredData(page))?.version).toBe(2);
  expect(await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)).toBe('{broken original');
});

test('unrelated JSON is rejected without confirmation or replacing the active data', async ({ page }) => {
  await page.goto('/#settings');
  await expect(page.getByRole('heading', { name: '설정', exact: true })).toBeVisible();
  await expect.poll(() => readStoredData(page)).not.toBeNull();
  const original = await readStoredData(page);
  await page.getByLabel('기록 백업 파일', { exact: true }).setInputFiles({ name: 'not-backup.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
  await expect(page.locator('#backup-transfer [role="alert"]')).toContainText('기존 데이터는 유지돼요');
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect(await readStoredData(page)).toEqual(original);
});

test('quota failure stays visible, supports an unsaved backup, and can be retried', async ({ page }) => {
  await page.addInitScript(() => {
    const write = IDBObjectStore.prototype.put;
    Object.assign(window, { restoreStorage: () => { IDBObjectStore.prototype.put = write; } });
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'state') throw new DOMException('Full', 'QuotaExceededError');
      return write.apply(this, args);
    };
  });
  await page.goto('/');
  const notice = page.locator('.storage-notice');
  await expect(notice).toContainText('변경 사항을 저장하지 못했어요');
  await page.locator('.project-control .icon-btn').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('프로젝트 이름', { exact: true }).fill('저장되지 않은 작업');
  await dialog.getByRole('button', { name: '완료', exact: true }).click();
  const downloadEvent = page.waitForEvent('download');
  await notice.getByRole('button', { name: '현재 데이터 백업' }).click();
  const file = await (await downloadEvent).path();
  const backup = JSON.parse(await readFile(file!, 'utf8'));
  expect(backup.timers.some((t: { name: string }) => t.name === '저장되지 않은 작업')).toBe(true);
  // 타이머를 만든 뒤 300ms 지연 자동 저장이 (실패로) 끝난 다음에 저장소를 되살린다.
  // 먼저 되살리면 자동 저장이 성공해 경고가 사라지고, 다시 시도 버튼을 누를 수 없다.
  await page.waitForTimeout(500);
  await page.evaluate(() => (window as unknown as { restoreStorage: () => void }).restoreStorage());
  await notice.getByRole('button', { name: '저장 다시 시도' }).click();
  await expect(notice).toHaveCount(0);
  expect((await readStoredData(page))?.timers.some((timer) => timer.name === '저장되지 않은 작업')).toBe(true);
});

test('valid backup is persisted before success and old undo actions are removed', async ({ page }) => {
  await page.goto('/#log');
  await page.getByRole('button', { name: '기록 추가', exact: true }).click();
  await page.getByRole('dialog').getByLabel('한 일', { exact: true }).fill('복원 전 작업');
  await page.getByRole('dialog').getByRole('button', { name: '추가', exact: true }).click();
  await page.getByRole('button', { name: '복원 전 작업 기록 지우기' }).click();
  await expect(page.getByRole('button', { name: '되돌리기', exact: true })).toBeVisible();
  await page.locator('.rail').getByRole('button', { name: '설정', exact: true }).click();
  const backup = initialData();
  backup.timers[0].name = '복원된 타이머';
  await page.getByLabel('기록 백업 파일', { exact: true }).setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
  await acceptConfirm(page);
  await expect(page.locator('.toast').filter({ hasText: '백업을 불러왔어요' })).toBeVisible();
  await expect(page.getByRole('button', { name: '되돌리기', exact: true })).toHaveCount(0);
  expect((await readStoredData(page))?.timers.some((timer) => timer.name === '복원된 타이머')).toBe(true);
  await page.reload();
  await page.locator('.rail').getByRole('button', { name: '타이머', exact: true }).click();
  await expect(page.getByRole('heading', { name: '복원된 타이머', exact: true })).toBeVisible();
});

test('failed backup persistence keeps current timers and never claims success', async ({ page }) => {
  await page.goto('/#settings');
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'state') throw new DOMException('Full', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
  const backup = initialData();
  backup.timers[0].name = '불러오면 안 되는 타이머';
  await page.getByLabel('기록 백업 파일', { exact: true }).setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
  await acceptConfirm(page);
  await expect(page.locator('.storage-notice')).toBeVisible();
  await expect(page.locator('.toast').filter({ hasText: '백업을 불러왔어요' })).toHaveCount(0);
  await page.locator('.rail').getByRole('button', { name: '타이머', exact: true }).click();
  await expect(page.getByRole('heading', { name: '뽀모도로', exact: true })).toBeVisible();
});

test('an expired countdown is recovered once at its real end after reopening', async ({ page }) => {
  const time = new Date('2026-10-27T12:00:00+09:00').getTime();
  const data = initialData();
  const timer = data.timers.find((t) => t.kind === 'countdown')!;
  Object.assign(timer, { track: true, running: true, startedAt: time - 2 * MIN, sessionStart: time - 2 * MIN, duration: MIN, segments: [] });
  data.activeId = timer.id;
  await page.clock.install({ time });
  await page.addInitScript(({ key, data }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(data));
  }, { key: STORAGE_KEY, data });
  await page.goto('/#log');
  await expect(page.locator('.log-row')).toHaveCount(1);
  await page.clock.fastForward(1000);
  await expect.poll(async () => (await readStoredData(page))?.sessions.length).toBe(1);
  const stored = (await readStoredData(page))!;
  expect(stored.sessions[0].end).toBe(time - MIN);
  expect(stored.sessions[0].duration).toBe(MIN);
  await page.reload();
  await expect(page.locator('.log-row')).toHaveCount(1);
});

test('today total updates across midnight even without a running timer', async ({ page }) => {
  const time = new Date('2026-10-27T23:59:50+09:00').getTime();
  const data = initialData();
  data.sessions = [{ id: 'today', name: '오늘 작업', projectId: data.projects[0].id, kind: 'manual', start: time - 60 * MIN, end: time, duration: 60 * MIN }];
  await page.clock.install({ time });
  await page.addInitScript(({ key, data }) => localStorage.setItem(key, JSON.stringify(data)), { key: STORAGE_KEY, data });
  await page.goto('/#log');
  await page.getByRole('button', { name: '오늘', exact: true }).click();
  await expect(page.locator('.record-total')).toHaveText('1시간');
  await page.clock.fastForward(20_000);
  await expect(page.locator('.record-total')).toHaveText('0분');
});

test('a legacy timer longer than a day can be renamed without shortening it', async ({ page }) => {
  const data = initialData();
  data.timers[2].duration = 1441 * MIN;
  data.activeId = data.timers[2].id;
  await page.addInitScript(({ key, data }) => localStorage.setItem(key, JSON.stringify(data)), { key: STORAGE_KEY, data });
  await page.goto('/');
  await page.locator('.project-control .icon-btn').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('타이머 시간(분)', { exact: true })).toHaveValue('1441');
  await dialog.getByLabel('프로젝트 이름', { exact: true }).fill('기존 긴 타이머');
  await dialog.getByRole('button', { name: '완료', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name: '기존 긴 타이머' })).toBeVisible();
  await expect(page.locator('.ring-clock')).toHaveText('24:01:00');
  await expect.poll(async () => (await readStoredData(page))?.timers[2].name).toBe('기존 긴 타이머');
  expect((await readStoredData(page))?.timers[2].duration).toBe(1441 * MIN);
});

test('focus return immediately settles a timer before the next interval runs', async ({ page }) => {
  const time = new Date('2026-10-27T12:00:00+09:00').getTime();
  const data = initialData();
  const timer = data.timers[2];
  Object.assign(timer, { track: true, running: true, startedAt: time, sessionStart: time, duration: MIN, segments: [] });
  await page.clock.install({ time });
  await page.addInitScript(({ key, data }) => localStorage.setItem(key, JSON.stringify(data)), { key: STORAGE_KEY, data });
  await page.goto('/#log');
  // A zero-row assertion also succeeds while the lazy Log view is unmounted.
  // Finish loading it before pausing timers used by React's Suspense transition.
  await expect(page.getByRole('button', { name: '기록 추가', exact: true })).toBeVisible();
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 5000);
  await expect(page.locator('.log-row')).toHaveCount(0);
  await page.clock.setSystemTime(time + 2 * MIN);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('.log-row')).toHaveCount(1);
  await expect(page.locator('.log-row')).toContainText('12:00–12:01');
});
