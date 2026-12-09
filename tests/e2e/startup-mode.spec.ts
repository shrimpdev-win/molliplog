import { expect, test } from '@playwright/test';
import { initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';
import { readStoredData } from './persistence-helpers';

test('startup preference takes effect on launch and survives returning to the normal window', async ({ page, context }) => {
  await page.goto('/#settings');
  const modes = page.getByRole('group', { name: '시작 모드', exact: true });
  await expect(modes.getByRole('button', { name: '일반 모드', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await modes.getByRole('button', { name: '미니 모드', exact: true }).click();
  await expect.poll(async () => (await readStoredData(page))?.settings.startupMode).toBe('mini');
  await expect(page.getByRole('heading', { name: '설정', exact: true })).toBeVisible();

  await page.reload();
  await expect(page.locator('.companion-mini')).toBeVisible();
  await page.getByRole('button', { name: '큰 창으로', exact: true }).click();
  await expect(modes.getByRole('button', { name: '미니 모드', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.close();

  // A fresh page has no previous window session to restore.
  const reopened = await context.newPage();
  await reopened.goto('/#settings');
  await expect(reopened.locator('.companion-mini')).toBeVisible();
  await reopened.getByRole('button', { name: '큰 창으로', exact: true }).click();
  await reopened.getByRole('group', { name: '시작 모드', exact: true }).getByRole('button', { name: '일반 모드', exact: true }).click();
  await expect.poll(async () => (await readStoredData(reopened))?.settings.startupMode).toBe('normal');
  await reopened.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
  await expect(reopened.locator('.companion-mini')).toBeVisible();
  await reopened.reload();
  await expect(reopened.getByRole('heading', { name: '설정', exact: true })).toBeVisible();
  await expect(reopened.getByRole('group', { name: '시작 모드', exact: true }).getByRole('button', { name: '일반 모드', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

for (const layout of ['classic', 'balanced', 'companion'] as const) {
  test(`launches directly into the saved ${layout} mini design`, async ({ page }) => {
    const data = initialData();
    Object.assign(data.settings, { startupMode: 'mini', miniLayout: layout });
    await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
    await page.goto('/');
    await expect(page.locator(`.${layout}-mini`)).toBeVisible();
    await page.getByRole('button', { name: '큰 창으로', exact: true }).click();
    await expect(page.locator('.titlebar')).toBeVisible();
  });
}

test('older data without a startup preference opens in normal mode', async ({ page }) => {
  const data = initialData();
  delete data.settings.startupMode;
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
  await page.goto('/#settings');
  await expect(page.getByRole('group', { name: '시작 모드', exact: true }).getByRole('button', { name: '일반 모드', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('startup mini preference keeps storage recovery visible when the repository cannot open', async ({ page }) => {
  const data = initialData();
  data.settings.startupMode = 'mini';
  await page.addInitScript(({ key, value }) => {
    localStorage.setItem(key, value);
    indexedDB.open = () => { throw new DOMException('Storage unavailable', 'SecurityError'); };
  }, { key: STORAGE_KEY, value: JSON.stringify(data) });
  await page.goto('/');
  await expect(page.locator('.storage-notice')).toBeVisible();
  await expect(page.locator('.titlebar')).toBeVisible();
  await expect(page.getByRole('button', { name: '큰 창으로', exact: true })).toHaveCount(0);
});
