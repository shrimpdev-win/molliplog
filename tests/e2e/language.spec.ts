import { expect, test } from '@playwright/test';
import { initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';
import { readStoredData } from './persistence-helpers';

const languages = [
  { locale: 'ko-KR', lang: 'ko-KR', settings: '설정', start: '시작', option: '한국어' },
  { locale: 'en-US', lang: 'en-US', settings: 'Settings', start: 'Start', option: 'English' },
  { locale: 'ja-JP', lang: 'ja-JP', settings: '設定', start: '開始', option: '日本語' },
  { locale: 'zh-TW', lang: 'zh-CN', settings: '设置', start: '开始', option: '简体中文' },
];

for (const language of languages) test.describe(language.locale, () => {
  test.use({ locale: language.locale });
  for (const size of [{ width: 300, height: 520 }, { width: 360, height: 760 }]) for (const theme of ['light', 'dark'] as const) {
    test(`${size.width}×${size.height} ${theme}: system language, timer and settings fit`, async ({ page }, info) => {
      const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('lang', language.lang);
      await expect(page.locator('.primary-btn')).toHaveText(language.start);
      // Reserve the native title bar and touch targets, even in a browser test.
      await page.evaluate(() => {
        document.documentElement.classList.add('desktop-window', 'touch');
        document.querySelector('.titlebar')?.classList.add('native-titlebar');
      });
      await expect(page.locator('.primary-btn')).toBeInViewport();
      const overflow = () => page.evaluate(() => ({
        page: document.documentElement.scrollWidth > innerWidth + 1,
        buttons: Array.from(document.querySelectorAll<HTMLButtonElement>('.tv button, .tabbar button, .language-settings button, .log-page button'))
          .filter(el => el.getBoundingClientRect().width > 0 && el.scrollWidth > el.clientWidth + 2).map(el => el.textContent),
      }));
      expect(await overflow()).toEqual({ page: false, buttons: [] });
      await page.screenshot({ path: info.outputPath('timer.png') });
      await page.locator('.tabbar').getByRole('button', { name: language.settings, exact: true }).click();
      await expect(page.locator('.language-settings')).toBeVisible();
      await expect(page.getByRole('heading', { name: language.settings, exact: true })).toBeVisible();
      expect(await overflow()).toEqual({ page: false, buttons: [] });
      await page.screenshot({ path: info.outputPath('settings.png') });
      await page.locator('.tabbar button').nth(1).click();
      await expect(page.locator('.log-page')).toBeVisible();
      expect(await overflow()).toEqual({ page: false, buttons: [] });
      await page.screenshot({ path: info.outputPath('records.png') });
      expect(errors).toEqual([]);
    });
  }
});

test('switches language live, preserves running timers and names, and restores the selection on reload', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  const data = initialData(); data.projects[0].name = '설정 日本語'; data.timers[0].name = '내 작업 {0}';
  await page.addInitScript(({ key, data }) => { if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(data)); }, { key: STORAGE_KEY, data });
  await page.goto('/'); await page.locator('.primary-btn').click();
  await expect.poll(async () => (await readStoredData(page))?.timers[0].running).toBe(true);
  const before = (await readStoredData(page))!.timers[0];
  await page.locator('.tabbar').getByRole('button', { name: '설정', exact: true }).click();
  for (const language of languages.slice(1).concat(languages[0])) {
    await page.locator('.language-settings select').selectOption({ label: language.option });
    await expect(page.locator('html')).toHaveAttribute('lang', language.lang);
    await expect(page.getByRole('heading', { name: language.settings, exact: true })).toBeVisible();
  }
  await page.locator('.language-settings select').selectOption('ja');
  await expect.poll(async () => (await readStoredData(page))?.settings.language).toBe('ja');
  const after = (await readStoredData(page))!;
  expect(after.timers[0]).toMatchObject({ running: true, startedAt: before.startedAt, name: before.name });
  expect(after.projects[0].name).toBe('설정 日本語');
  await page.reload();
  await expect(page.getByRole('heading', { name: '設定', exact: true })).toBeVisible();
  await expect(page.locator('.language-settings select')).toHaveValue('ja');
  await page.locator('.language-settings select').selectOption('system');
  await expect(page.getByRole('heading', { name: '설정', exact: true })).toBeVisible();
});

test.describe('unsupported system language', () => {
  test.use({ locale: 'fr-FR' });
  test('falls back to English and follows languagechange events', async ({ page }) => {
    await page.goto('/#settings');
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
    await page.evaluate(() => { Object.defineProperty(navigator, 'languages', { configurable: true, value: ['ja-JP'] }); window.dispatchEvent(new Event('languagechange')); });
    await expect(page.getByRole('heading', { name: '設定', exact: true })).toBeVisible();
    await page.locator('.language-settings select').selectOption('ko');
    await page.evaluate(() => { Object.defineProperty(navigator, 'languages', { configurable: true, value: ['en-US'] }); window.dispatchEvent(new Event('languagechange')); });
    await expect(page.getByRole('heading', { name: '설정', exact: true })).toBeVisible();
  });
});
