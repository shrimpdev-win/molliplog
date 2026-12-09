import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { acceptConfirm, readStoredData } from './persistence-helpers';

test('corrupt IndexedDB envelope is protected and exportable', async ({ page }) => {
  await page.goto('/');
  await expect.poll(() => readStoredData(page)).not.toBeNull();
  const corrupt = { revision: 7, writer: 'old', savedAt: 123, data: { version: 2, sessions: ['broken original'] } };
  await page.evaluate((value) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('molliplog-v2');
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('state', 'readwrite');
      tx.objectStore('state').put(value, 'current');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }), corrupt);
  await page.reload();
  const notice = page.locator('.storage-notice');
  await expect(notice).toContainText('자동 저장을 멈췄어요');
  const downloaded = page.waitForEvent('download');
  await notice.getByRole('button', { name: '손상 원본 내보내기' }).click();
  expect(JSON.parse(await readFile((await (await downloaded).path())!, 'utf8'))).toEqual(corrupt);
  expect(await readStoredData(page)).toEqual(corrupt.data);
});

test('reopening a failed database restores cross-tab subscriptions without restarting', async ({ page, context }) => {
  await page.addInitScript(() => {
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = () => { throw new DOMException('Unavailable', 'SecurityError'); };
    Object.assign(window, { restoreDatabase: () => { indexedDB.open = open; } });
  });
  await page.goto('/#log');
  await expect(page.locator('.storage-notice')).toBeVisible();
  await page.evaluate(() => (window as unknown as { restoreDatabase: () => void }).restoreDatabase());
  await page.getByRole('button', { name: '현재 데이터로 저장 재개' }).click();
  await acceptConfirm(page);
  await expect(page.locator('.storage-notice')).toHaveCount(0);
  const other = await context.newPage();
  await other.goto('/#log');
  await other.getByRole('button', { name: '기록 추가', exact: true }).click();
  await other.getByRole('dialog').getByLabel('한 일', { exact: true }).fill('연결 복구 후 다른 탭 기록');
  await other.getByRole('dialog').getByRole('button', { name: '추가', exact: true }).click();
  await expect(page.locator('.log-row')).toContainText('연결 복구 후 다른 탭 기록');
});

test('retry after quota failure cannot overwrite an unseen newer revision', async ({ page, context }) => {
  await page.addInitScript(() => {
    const add = BroadcastChannel.prototype.addEventListener;
    BroadcastChannel.prototype.addEventListener = function (type: string, callback: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) {
      if (type !== 'message') add.call(this, type, callback, options);
    };
    window.addEventListener('focus', (event) => event.stopImmediatePropagation(), true);
  });
  await page.goto('/#log');
  await expect.poll(() => readStoredData(page)).not.toBeNull();
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    Object.assign(window, { restoreWrites: () => { IDBObjectStore.prototype.put = put; } });
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'state') throw new DOMException('Full', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
  await page.getByRole('button', { name: '기록 추가', exact: true }).click();
  await page.getByRole('dialog').getByLabel('한 일', { exact: true }).fill('저장 실패 중 편집');
  await page.getByRole('dialog').getByRole('button', { name: '추가', exact: true }).click();
  await expect(page.locator('.storage-notice')).toContainText('변경 사항을 저장하지 못했어요');
  const other = await context.newPage();
  await other.goto('/#log');
  await other.getByRole('button', { name: '기록 추가', exact: true }).click();
  await other.getByRole('dialog').getByLabel('한 일', { exact: true }).fill('보존할 최신 기록');
  await other.getByRole('dialog').getByRole('button', { name: '추가', exact: true }).click();
  await expect.poll(async () => (await readStoredData(other))?.sessions[0]?.name).toBe('보존할 최신 기록');
  await page.evaluate(() => (window as unknown as { restoreWrites: () => void }).restoreWrites());
  await page.getByRole('button', { name: '저장 다시 시도' }).dispatchEvent('click');
  await expect(page.locator('.storage-notice')).toContainText('다른 창에서 데이터가 변경');
  expect((await readStoredData(other))?.sessions.map((session) => session.name)).toEqual(['보존할 최신 기록']);
  await expect(page.locator('.log-row')).toContainText('저장 실패 중 편집');
});
