import { expect, test } from '@playwright/test';
import { initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';

test('stopwatch keeps its centre and aligned lap columns with long times and narrow windows', async ({ page }, testInfo) => {
  const data = initialData();
  const timer = data.timers[1];
  data.activeId = timer.id;
  timer.elapsed = (2 * 3600 + 4 * 60 + 6) * 1000;
  timer.sessionStart = Date.now() - timer.elapsed;
  timer.laps = [(3600 + 19 * 60 + 1) * 1000];
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
  for (const [width, height] of [[1120, 660], [1120, 760], [360, 740]]) {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await expect(page.locator('.sw-clock')).toHaveText('2:04:06');
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator('.laps .current td')).toHaveText(['2:04:06', '45:05']);
    const centres = await page.locator('.sw-summary, .sw-actions, .laps').evaluateAll(nodes => nodes.map(el => {
      const box = el.getBoundingClientRect(); return box.x + box.width / 2;
    }));
    expect(Math.max(...centres) - Math.min(...centres)).toBeLessThan(1);
    const columns = await page.locator('.laps tr').evaluateAll(rows => rows.map(row => Array.from(row.children).map(el => el.getBoundingClientRect().right)));
    for (const row of columns.slice(1)) expect(row).toEqual(columns[0]);
    expect(await page.locator('.laps').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    if (width >= 900) expect(await page.locator('.tv-body').evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: testInfo.outputPath(`stopwatch-${width}-${height}.png`) });
  }
});

test('mini design choices stay inside the window when hovered or focused', async ({ page }, testInfo) => {
  for (const [layout, width, height] of [['가로 카드', 348, 112], ['캐릭터 카드', 320, 176]] as const) {
    await page.setViewportSize({ width: 1120, height: 760 });
    await page.goto('/#settings');
    await page.getByRole('group', { name: '미니 모드 디자인', exact: true }).getByRole('button', { name: new RegExp(layout) }).click();
    await page.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
    await page.setViewportSize({ width, height });
    await page.locator('.mini').evaluate(el => el.classList.remove('preview'));
    await page.getByRole('button', { name: '미니 모드 설정', exact: true }).click();
    const buttons = page.getByRole('group', { name: '미니 모드 디자인', exact: true }).getByRole('button');
    for (const button of await buttons.all()) {
      await button.hover();
      await button.focus();
      const box = (await button.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0); expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y + box.height).toBeLessThanOrEqual(height);
      expect(await button.evaluate(el => {
        const b = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(b.x + b.width / 2, b.bottom - 2));
      })).toBe(true);
    }
    await page.screenshot({ path: testInfo.outputPath(`picker-${width}.png`) });
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: '미니 모드 설정' })).toHaveCount(0);
    // Tauri resizes to the selected character layout; emulate that in the browser.
    await page.setViewportSize({ width: 320, height: 176 });
    await page.locator('.mini').evaluate(el => el.classList.remove('preview'));
    await page.getByRole('button', { name: '큰 창으로' }).click();
  }
});
