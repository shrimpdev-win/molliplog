import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';
import { MIN } from '../../src/lib/time';
import type { Data } from '../../src/state/types';

const start = Date.parse('2026-10-27T09:00:00+09:00');
function data(): Data {
  const value = initialData();
  value.sessions = [
    { id: 'dev-1', name: '개발 기록 1', kind: 'manual', projectId: 'p-dev', start, end: start + 30 * MIN, duration: 30 * MIN },
    { id: 'dev-2', name: '개발 기록 2', kind: 'manual', projectId: 'p-dev', start: start + HOUR, end: start + HOUR + 20 * MIN, duration: 20 * MIN },
    { id: 'meet-1', name: '회의 기록', kind: 'manual', projectId: 'p-etc', start, end: start + 10 * MIN, duration: 10 * MIN },
  ];
  return value;
}
const HOUR = 60 * MIN;
async function open(page: Page) {
  await page.addInitScript(({ key, value }) => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem(key, value); sessionStorage.setItem('seeded', '1'); } },
    { key: STORAGE_KEY, value: JSON.stringify(data()) });
  await page.goto('/#settings');
  await page.getByRole('button', { name: '스탑워치 삭제', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: "'스탑워치' 프로젝트 지우기" });
  await expect(dialog).toContainText('기록 2개');
  return dialog;
}
async function saved(page: Page): Promise<Data> {
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: '백업 내보내기', exact: true }).click();
  return JSON.parse(await readFile((await (await downloaded).path())!, 'utf8')) as Data;
}

test('removing a project moves its records to the project the user picks', async ({ page }) => {
  const dialog = await open(page);
  await dialog.getByLabel('옮길 프로젝트').selectOption({ label: '타이머' });
  await dialog.getByRole('button', { name: '지우기', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const backup = await saved(page);
  expect(backup.projects.map((p) => p.id)).not.toContain('p-dev');
  expect(backup.sessions.map((s) => [s.id, s.projectId])).toEqual([['dev-1', 'p-etc'], ['dev-2', 'p-etc'], ['meet-1', 'p-etc']]);
});

test('removing a project can delete its records after a second confirmation', async ({ page }) => {
  const dialog = await open(page);
  await dialog.getByRole('radio', { name: '함께 지우기' }).check();
  await expect(dialog.getByLabel('옮길 프로젝트')).toHaveCount(0);
  await dialog.getByRole('button', { name: '지우기', exact: true }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('되돌릴 수 없어요');
  await confirm.getByRole('button', { name: '모두 지우기', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect((await saved(page)).sessions.map((s) => s.id)).toEqual(['meet-1']);
});
