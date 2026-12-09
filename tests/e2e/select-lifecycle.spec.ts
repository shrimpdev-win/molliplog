import { expect, test } from '@playwright/test';

test('a changing option list and disabled control never commit removed options or crash', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/tests/fixtures/select-lifecycle.html');
  const select = page.getByRole('combobox', { name: '동적 목록' });
  await select.focus(); await page.keyboard.press('ArrowDown'); await page.keyboard.press('End');
  await page.evaluate(() => (window as unknown as { changeOptions: (v: string[]) => void }).changeOptions(['b']));
  await expect(page.getByRole('option')).toHaveCount(2); // native option plus open list
  await page.keyboard.press('Enter');
  await expect(page.locator('output')).toHaveText('b');
  await select.press('ArrowDown');
  await page.evaluate(() => (window as unknown as { changeOptions: (v: string[]) => void }).changeOptions([]));
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { changeOptions: (v: string[]) => void }).changeOptions(['b', 'c']));
  await select.press('ArrowDown');
  await page.evaluate(() => (window as unknown as { disableSelect: () => void }).disableSelect());
  await expect(page.getByRole('listbox')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('Tab leaves a select in either direction without changing the selected value', async ({ page }) => {
  await page.goto('/tests/fixtures/select-lifecycle.html');
  const select = page.getByRole('combobox', { name: '동적 목록' });
  await select.focus(); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: '다음 버튼' })).toBeFocused();
  await expect(select).toHaveValue('a');
  await select.focus(); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('button', { name: '앞 버튼' })).toBeFocused();
});
