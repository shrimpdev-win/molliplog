import { expect, test, type Locator } from '@playwright/test';

async function geometry(mini: Locator) {
  return mini.evaluate(el => {
    const box = el.getBoundingClientRect();
    const scale = box.width / (el as HTMLElement).offsetWidth;
    return Array.from(el.querySelectorAll('.mini-molly, .mini-clock, .mini-btn')).map(node => {
      const rect = node.getBoundingClientRect();
      return [rect.x - box.x, rect.y - box.y, rect.width, rect.height].map(value => Math.round(value / scale * 10) / 10);
    });
  });
}

test('settings previews use the real layout at one uniform scale and cannot operate the timer', async ({ page }) => {
  for (const viewportWidth of [1120, 360]) {
    await page.setViewportSize({ width: viewportWidth, height: 900 });
    await page.goto('/#settings');
    const choices = page.getByRole('group', { name: '미니 모드 디자인', exact: true });
    await expect(choices.getByRole('button')).toHaveCount(3);
    for (const [index, width, height] of [[0, 380, 72], [1, 420, 112], [2, 320, 176]]) {
      const preview = choices.locator('.mini-embedded').nth(index);
      const expected = await geometry(preview);
      const card = choices.locator('.mini-layout-card').nth(index);
      // Click where the preview's start button is drawn: it selects a design only.
      await card.scrollIntoViewIfNeeded();
      const point = (await preview.locator('.mini-btn.primary').boundingBox())!;
      await page.mouse.click(point.x + point.width / 2, point.y + point.height / 2);
      await expect(choices.getByRole('button').nth(index)).toHaveAttribute('aria-pressed', 'true');
      // The titlebar is hidden in the smallest web layout; use the existing shortcut.
      await page.keyboard.press('m');
      await expect(page.locator('.mini:not(.mini-embedded)')).toBeVisible();
      await page.setViewportSize({ width, height });
      const actual = page.locator('.mini:not(.mini-embedded)');
      await actual.evaluate(el => el.classList.remove('preview'));
      await expect(actual.getByRole('button', { name: '시작', exact: true })).toBeVisible();
      const actualGeometry = await geometry(actual);
      expect(actualGeometry).toHaveLength(expected.length);
      actualGeometry.forEach((box, i) => box.forEach((value, j) => expect(Math.abs(value - expected[i][j]), JSON.stringify({ viewportWidth, index, expected, actualGeometry })).toBeLessThanOrEqual(0.2)));
      await actual.getByRole('button', { name: '큰 창으로' }).click();
      await page.setViewportSize({ width: viewportWidth, height: 900 });
      await expect(choices).toBeVisible();
    }
  }
});

test('main omits summary cards and statistics adapt without horizontal overflow', async ({ page }) => {
  for (const width of [1120, 800, 360]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await expect(page.getByRole('region', { name: '오늘의 집중', exact: true })).toHaveCount(0);
    await expect(page.getByRole('region', { name: '최근 기록', exact: true })).toHaveCount(0);
    await expect(page.locator('.panel-options')).toHaveCount(0);
    await page.goto('/#stats');
    await page.locator('.record-analysis-toggle > summary').click();
    await expect(page.locator('.kpi')).toHaveCount(2);
    const columns = await page.locator('.kpis').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length);
    expect(columns).toBe(2);
    expect(await page.locator('.kpis').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
});
