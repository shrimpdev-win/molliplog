import { expect, test } from '@playwright/test';
import { initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';
import { readStoredData } from './persistence-helpers';

test('settings structure precedes repository data and saved values replace it without default writes', async ({ page }) => {
  const data = initialData(); data.settings.theme = 'dark'; data.settings.dailyGoalMin = 123;
  await page.addInitScript(({ key, data }) => {
    localStorage.setItem(key, JSON.stringify(data));
    const open = IDBFactory.prototype.open;
    let release: (() => void) | undefined;
    IDBFactory.prototype.open = function (...args) {
      const request = open.apply(this, args);
      if (args[0] === 'molliplog-v2') {
        Object.defineProperty(request, 'onsuccess', { set(handler) {
          request.addEventListener('success', event => { release = () => handler.call(request, event); });
        } });
      }
      return request;
    };
    Object.assign(window, { releaseSettings: () => { IDBFactory.prototype.open = open; release?.(); }, settingsReadHeld: () => Boolean(release) });
  }, { key: STORAGE_KEY, data });
  await page.goto('/#settings');
  await expect.poll(() => page.evaluate(() => (window as unknown as { settingsReadHeld: () => boolean }).settingsReadHeld())).toBe(true);
  await expect(page.locator('.settings-placeholder')).toBeVisible();
  for (const label of ['모양', '사진 저장', '프로젝트']) await expect(page.getByRole('heading', { name: label, exact: true })).toBeAttached();
  await expect(page.getByText('설정을 불러오는 중', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '설정 항목 이동', exact: true })).toBeDisabled();
  await page.evaluate(() => (window as unknown as { releaseSettings: () => void }).releaseSettings());
  await expect(page.locator('.settings-placeholder')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '다크', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await readStoredData(page))?.settings.dailyGoalMin).toBe(123);
});

test('lazy settings code has the same immediate structure while the module loads', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/src/components/SettingsView.tsx*', async route => { await held; await route.continue(); });
  await page.goto('/'); await page.locator('.tabbar').getByRole('button', { name: '설정', exact: true }).click();
  await expect(page.locator('.settings-placeholder')).toBeVisible();
  await expect(page.getByRole('heading', { name: '모양', exact: true })).toBeAttached();
  release();
  await expect(page.locator('.settings-placeholder')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '다크', exact: true })).toBeAttached();
});
