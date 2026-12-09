import { expect, test } from '@playwright/test';
import { readStoredData } from './persistence-helpers';

for (const artwork of [false, true]) test(`one text color applies to every view and mini, persists, and resets to automatic (image: ${artwork})`, async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto('/#settings');
  if (artwork) {
    await page.getByLabel('배경 이미지 파일').setInputFiles('tests/fixtures/character-still.png');
    await expect(page.locator('.app')).toHaveAttribute('data-artwork', 'true');
  }
  const options = page.getByRole('group', { name: '전체 글자색', exact: true });
  await options.getByRole('button', { name: '흰색', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  for (const node of await page.locator('.page-head h1, .text-color-settings .lbl, .text-color-settings .muted').all()) await expect(node).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect.poll(async () => (await readStoredData(page))?.settings.textColor).toBe('#FFFFFF');
  await page.reload();
  await expect(options.getByRole('button', { name: '흰색', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.locator('.tabbar').getByRole('button', { name: '기록', exact: true }).click();
  await expect(page.locator('.page-head h1')).toHaveCSS('color', 'rgb(255, 255, 255)');
  await page.locator('.tabbar').getByRole('button', { name: '타이머', exact: true }).click();
  for (const node of await page.locator('.tv-title h1, .ring-clock, .ring-sub, .primary-btn').all()) await expect(node).toHaveCSS('color', 'rgb(255, 255, 255)');
  await page.keyboard.press('m');
  await expect(page.locator('.mini-clock')).toHaveCSS('color', 'rgb(255, 255, 255)');
  await page.getByRole('button', { name: '큰 창으로', exact: true }).click();
  await page.locator('.tabbar').getByRole('button', { name: '설정', exact: true }).click();
  await options.getByRole('button', { name: '검정', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('.page-head h1')).toHaveCSS('color', 'rgb(32, 36, 44)');
  await page.getByRole('button', { name: '글자색 직접 고르기', exact: true }).click();
  const picker = page.getByRole('dialog', { name: '글자색 직접 고르기' });
  await picker.getByRole('textbox').fill('#BBDDFF');
  await picker.getByRole('textbox').press('Enter');
  await expect(page.locator('.page-head h1')).toHaveCSS('color', 'rgb(187, 221, 255)');
  await page.keyboard.press('Escape');
  await options.getByRole('button', { name: '자동', exact: true }).click();
  await expect(page.locator('.page-head h1')).not.toHaveCSS('color', 'rgb(187, 221, 255)');
  await expect.poll(async () => (await readStoredData(page))?.settings.textColor).toBe('');
});
