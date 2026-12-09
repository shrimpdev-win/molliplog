import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { initialData } from '../../src/state/defaults';
import { readStoredData } from './persistence-helpers';

test('retired task routes open timers and legacy task-linked records survive backup and reload', async ({ page }) => {
  const data = initialData();
  data.tasks = [{ id: 'legacy-task', name: '예전 작업', projectId: 'p-dev', day: '2026-10-30', targetMin: 30, targetPomodoros: 0, done: true }];
  data.sessions = [{ id: 'legacy-session', name: '예전 작업 기록', projectId: 'p-dev', taskId: 'legacy-task', kind: 'manual', start: 1000, end: 61000, duration: 60000 }];
  await page.addInitScript(value => localStorage.setItem('molliplog:data:v1', JSON.stringify(value)), data);
  await page.goto('/#tasks');
  await expect(page.locator('.timer-card')).toBeVisible();
  await expect(page.locator('.tasks-page')).toHaveCount(0);
  await expect.poll(async () => (await readStoredData(page))?.sessions).toEqual(data.sessions);
  await page.goto('/#settings');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '백업 내보내기', exact: true }).click();
  const saved = JSON.parse(await readFile((await (await download).path())!, 'utf8'));
  expect(saved.sessions).toEqual(data.sessions);
  expect(saved.tasks).toEqual(data.tasks);
  await page.reload();
  expect((await readStoredData(page))?.sessions).toEqual(data.sessions);
});
