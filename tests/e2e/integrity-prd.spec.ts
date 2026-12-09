import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { initialData } from '../../src/state/defaults';
import { acceptConfirm, readStoredData } from './persistence-helpers';

test('switching projects preserves the running project and reset records only its own work', async ({ page }) => {
  const at = new Date('2026-10-30T09:00:00+09:00');
  await page.clock.install({ time: at });
  await page.goto('/');
  await page.getByRole('button', { name: '시작', exact: true }).click();
  await page.clock.fastForward(10 * 60_000);
  await page.locator('.tv-actions').getByRole('combobox', { name: '프로젝트' }).selectOption('p-dev');
  await page.locator('.primary-btn').click();
  await page.clock.fastForward(10 * 60_000);
  await page.locator('.project-control .icon-btn').click();
  await page.getByRole('dialog').getByRole('button', { name: '초기화', exact: true }).click();
  await page.locator('.tv-actions').getByRole('combobox', { name: '프로젝트' }).selectOption('p-plan');
  await page.getByRole('button', { name: '현재 단계 초기화', exact: true }).click();
  await expect.poll(async () => (await readStoredData(page))?.sessions.length).toBe(2);
  const data = (await readStoredData(page))!;
  const work = data.sessions.find(s => s.projectId === 'p-dev')!;
  const focus = data.sessions.find(s => s.projectId === 'p-plan')!;
  expect(work.duration).toBeGreaterThanOrEqual(600_000); expect(work.duration).toBeLessThan(602_000);
  expect(focus.duration).toBeGreaterThanOrEqual(1_200_000); expect(focus.duration).toBeLessThan(1_202_000);
  expect(focus.start).toBeLessThan(work.start);
  expect(data.timers.find(timer => timer.id === data.activeId)?.track).toBe(true);
  await page.reload();
  expect((await readStoredData(page))?.sessions.length).toBe(2);
});

test('quota error never reports record added; retry saves it once', async ({ page }) => {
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
  await page.getByRole('dialog').getByLabel('한 일', { exact: true }).fill('실패 후 보존');
  await page.getByRole('dialog').getByRole('button', { name: '추가', exact: true }).click();
  await expect(page.locator('.storage-notice')).toBeVisible();
  await expect(page.getByText('기록을 추가했어요', { exact: true })).toHaveCount(0);
  expect((await readStoredData(page))?.sessions).toEqual([]);
  await page.evaluate(() => (window as unknown as { restoreWrites: () => void }).restoreWrites());
  await page.getByRole('button', { name: '저장 다시 시도', exact: true }).click();
  await expect(page.locator('.save-status')).toContainText('기기에 저장됨');
  expect((await readStoredData(page))?.sessions.map((s) => s.name)).toEqual(['실패 후 보존']);
});

test('duration change asks for rebuilding consent without adding history', async ({ page }) => {
  const data = initialData();
  const at = Date.now() - 100_000;
  data.sessions = [{ id: 's', name: '구간 보존', projectId: data.projects[0].id, kind: 'stopwatch', start: at, end: at + 90_000, duration: 60_000, segments: [{ start: at, end: at + 30_000 }, { start: at + 60_000, end: at + 90_000 }], laps: [30_000] }];
  await page.addInitScript((value) => localStorage.setItem('molliplog:data:v1', JSON.stringify(value)), data);
  await page.goto('/#log');
  await page.getByRole('button', { name: '구간 보존 기록 편집' }).click();
  await page.getByRole('dialog').getByRole('spinbutton', { name: '길이(분)' }).fill('2');
  await page.getByRole('dialog').getByRole('button', { name: '저장', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toContainText('작업 길이를 다시 작성');
  await acceptConfirm(page);
  await expect.poll(async () => (await readStoredData(page))?.sessions[0].duration).toBe(120_000);
  expect((await readStoredData(page))?.history ?? []).toEqual([]);
  await page.reload();
  expect((await readStoredData(page))?.sessions[0].duration).toBe(120_000);
});

test('emergency export retains the running time when writes fail', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-30T10:00:00+09:00') });
  const data = initialData();
  const timer = data.timers.find((item) => item.kind === 'stopwatch')!;
  data.activeId = timer.id;
  await page.addInitScript((value) => localStorage.setItem('molliplog:data:v1', JSON.stringify(value)), data);
  await page.goto('/');
  await expect.poll(() => readStoredData(page)).not.toBeNull();
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'state') throw new DOMException('Full', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
  await page.getByRole('button', { name: '시작', exact: true }).click();
  await page.clock.fastForward(5 * 60_000);
  await expect(page.locator('.storage-notice')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '현재 데이터 백업', exact: true }).click();
  const exported = JSON.parse(await readFile((await (await download).path())!, 'utf8'));
  const backedUpTimer = exported.timers.find((item: { id: string }) => item.id === timer.id);
  expect(backedUpTimer.running).toBe(false);
  expect(backedUpTimer.elapsed).toBeGreaterThanOrEqual(5 * 60_000);
  expect(backedUpTimer.elapsed).toBeLessThan(5 * 60_000 + 2_000);
  expect((await readStoredData(page))?.timers.find((item) => item.id === timer.id)?.elapsed).toBe(0);
});
