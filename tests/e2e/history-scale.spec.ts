import { expect, test } from '@playwright/test';
import { createTimer, initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';
import { readStoredData } from './persistence-helpers';
import type { Session } from '../../src/state/types';

test('legacy history stays readable in backups but is hidden and does not grow', async ({ page }) => {
  const data = initialData();
  const base = Date.now() - 86400_000;
  data.sessions = Array.from({ length: 200 }, (_, index): Session => ({ id: `bulk-${index}`, name: `수정 후 ${index}`, projectId: data.projects[0].id, kind: 'manual', start: base + index * 60000, end: base + (index + 1) * 60000, duration: 60000 }));
  data.history = [{ id: 'bulk-entry', at: Date.now(), action: 'removeProject', changes: data.sessions.map((session, index) => ({ collection: 'sessions', key: session.id, before: { ...session, name: `수정 전 ${index}` }, after: session })) }];
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
  await page.goto('/#settings');
  await expect(page.locator('#settings-h')).toBeVisible();
  await expect(page.locator('.history-list')).toHaveCount(0);
  await expect(page.getByText('변경 이력', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '다크', exact: true }).click();
  await expect.poll(async () => (await readStoredData(page))?.settings.theme).toBe('dark');
  expect((await readStoredData(page))?.history).toEqual(data.history);
  expect((await readStoredData(page))?.sessions).toEqual(data.sessions);
});

test('a large legacy timer list retains every timer in its own selectable project', async ({ page }) => {
  const data = initialData();
  data.timers = Array.from({ length: 105 }, (_, index) => createTimer('stopwatch', `타이머 ${index}`, data.projects[0].id));
  data.activeId = data.timers[104].id;
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '타이머 104', exact: true })).toBeAttached();
  await expect.poll(async () => (await readStoredData(page))?.timers.length).toBe(107);
  const restored = (await readStoredData(page))!;
  expect(new Set(restored.timers.map(t => t.projectId)).size).toBe(107);
  for (const timer of data.timers) expect(restored.timers.find(t => t.id === timer.id)?.name).toBe(timer.name);
  const earlier = restored.timers.find(t => t.id === data.timers[50].id)!;
  await page.getByLabel('프로젝트', { exact: true }).selectOption(earlier.projectId);
  await expect(page.getByRole('heading', { name: '타이머 50', exact: true })).toBeAttached();
  await expect.poll(async () => (await readStoredData(page))?.activeId).toBe(earlier.id);
  await page.reload();
  await expect(page.getByLabel('프로젝트', { exact: true })).toHaveValue(earlier.projectId);
});
