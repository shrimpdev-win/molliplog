import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { initialData } from '../../src/state/defaults';
import { acceptConfirm, readStoredData } from './persistence-helpers';

async function storedCopies(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('molliplog-v2');
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    try {
      const keys = (name: string) => new Promise<IDBValidKey[]>((resolve, reject) => {
        const request = db.transaction(name).objectStore(name).getAllKeys();
        request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
      });
      return { current: await keys('state'), snapshots: await keys('snapshots'), index: await keys('backupIndex') };
    } finally { db.close(); }
  });
}

test('startup, edits, day changes and restart create no history or automatic backups', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-05T23:50:00+09:00') });
  await page.goto('/#log');
  await expect.poll(() => readStoredData(page)).not.toBeNull();
  await page.getByRole('button', { name: '기록 추가', exact: true }).click();
  await page.getByRole('dialog').getByLabel('한 일', { exact: true }).fill('직접 기록');
  await page.getByRole('dialog').getByRole('button', { name: '추가', exact: true }).click();
  await page.clock.fastForward(26 * 60 * 60_000);
  await expect.poll(async () => (await readStoredData(page))?.sessions.length).toBe(1);
  expect((await readStoredData(page))?.history ?? []).toEqual([]);
  expect(await storedCopies(page)).toEqual({ current: ['current'], snapshots: [], index: [] });
  await page.reload();
  await expect(page.locator('.log-row')).toContainText('직접 기록');
  await page.goto('/#settings');
  await expect(page.getByRole('heading', { name: '수동 백업', exact: true })).toBeVisible();
  await expect(page.getByText('변경 이력', { exact: true })).toHaveCount(0);
  await expect(page.locator('.snapshot-row')).toHaveCount(0);
  expect(await storedCopies(page)).toEqual({ current: ['current'], snapshots: [], index: [] });
});

test('manual export, reset and import round-trip current data without creating recovery copies', async ({ page }) => {
  const data = initialData();
  data.sessions = [{ id: 'saved', name: '수동 백업할 기록', projectId: data.projects[0].id, kind: 'manual', start: 1000, end: 601000, duration: 600000 }];
  data.settings.dailyGoalMin = 90;
  await page.addInitScript(value => {
    if (!localStorage.getItem('molliplog:data:v1')) localStorage.setItem('molliplog:data:v1', JSON.stringify(value));
  }, data);
  await page.goto('/#settings');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '백업 내보내기', exact: true }).click();
  const backupPath = (await (await download).path())!;
  const exported = JSON.parse(await readFile(backupPath, 'utf8'));
  expect(exported.sessions).toEqual(data.sessions);
  expect(exported.history ?? []).toEqual([]);
  await page.getByRole('button', { name: '기록 · 설정 초기화', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toContainText('먼저 백업');
  await acceptConfirm(page);
  await expect.poll(async () => (await readStoredData(page))?.sessions.length).toBe(0);
  expect(await storedCopies(page)).toEqual({ current: ['current'], snapshots: [], index: [] });
  await page.getByLabel('기록 백업 파일', { exact: true }).setInputFiles(backupPath);
  await expect(page.getByRole('alertdialog')).toContainText('파일 내용으로 바꿔요');
  await acceptConfirm(page);
  await expect.poll(async () => (await readStoredData(page))?.sessions).toEqual(data.sessions);
  expect((await readStoredData(page))?.settings.dailyGoalMin).toBe(90);
  expect(await storedCopies(page)).toEqual({ current: ['current'], snapshots: [], index: [] });
  await page.reload();
  await expect.poll(async () => (await readStoredData(page))?.sessions).toEqual(data.sessions);
});

test('automatic-backup write failures cannot affect ordinary saves because no copy is attempted', async ({ page }) => {
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'snapshots' || (this.name === 'state' && args[1] !== 'current')) throw new DOMException('No backup writes allowed', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
  await page.goto('/#log');
  await page.getByRole('button', { name: '기록 추가', exact: true }).click();
  await page.getByRole('dialog').getByLabel('한 일', { exact: true }).fill('현재 저장 유지');
  await page.getByRole('dialog').getByRole('button', { name: '추가', exact: true }).click();
  await expect.poll(async () => (await readStoredData(page))?.sessions[0]?.name).toBe('현재 저장 유지');
  await expect(page.locator('.storage-notice')).toHaveCount(0);
  await expect(page.getByRole('alert').filter({ hasText: '자동 백업' })).toHaveCount(0);
});
