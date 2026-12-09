import { expect, test, type Page } from '@playwright/test';
import { initialData } from '../../src/state/defaults';
import { MINI_LAYOUTS } from '../../src/lib/miniLayout';
import { STORAGE_KEY } from '../../src/lib/storage';
import { readStoredData } from './persistence-helpers';

async function dragCorner(page: Page, dx: number, dy: number) {
  const box = (await page.getByRole('separator', { name: '미니 창 크기 조절' }).boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 12 });
  await page.mouse.up();
}

for (const layout of ['classic', 'balanced', 'companion'] as const) {
  test(`${layout}: dragging scales the whole window in both directions and survives reopening`, async ({ page, context }, testInfo) => {
    const data = initialData();
    Object.assign(data.settings, { startupMode: 'mini', miniLayout: layout });
    await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
    await page.goto('/');
    const mini = page.locator('.mini-proportional');
    const { width, height } = MINI_LAYOUTS[layout];
    await expect(mini).toBeVisible();
    await mini.evaluate(el => el.classList.remove('preview'));
    const baseline = (await mini.locator('.mini-molly').boundingBox())!;
    const handle = page.getByRole('separator', { name: '미니 창 크기 조절' });
    if (layout !== 'companion') {
      await expect(handle).toHaveCSS('cursor', 'ew-resize');
      await dragCorner(page, 0, -40);
      await expect(handle).toHaveAttribute('aria-valuenow', '100');
      await handle.focus(); await handle.press('ArrowUp');
      await expect(handle).toHaveAttribute('aria-valuenow', '100');
    }
    await dragCorner(page, -width * .15, layout === 'companion' ? -height * .15 : 0);
    await expect(handle).toHaveAttribute('aria-valuenow', '85');
    for (const percent of [85, 70, 100]) {
      if (percent === 70) await dragCorner(page, -width * .15, layout === 'companion' ? -height * .15 : 0);
      if (percent === 100) await dragCorner(page, width * .3, layout === 'companion' ? height * .3 : 0);
      await expect(handle).toHaveAttribute('aria-valuenow', String(percent));
      const ratio = percent / 100;
      const bounds = (await mini.boundingBox())!;
      expect(bounds.width).toBeCloseTo(width * ratio, 2);
      expect(bounds.height).toBeCloseTo(height * ratio, 2);
      expect((await mini.locator('.mini-molly').boundingBox())!.width).toBeCloseTo(baseline.width * ratio, 2);
      await page.setViewportSize({ width: Math.ceil(width * ratio), height: Math.ceil(height * ratio) });
      for (const button of await mini.locator('button').all()) {
        await expect(button).toBeInViewport({ ratio: .99999 });
        expect(await button.evaluate(el => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })).toBe(true);
      }
      await page.getByRole('button', { name: '시작', exact: true }).click();
      await page.getByRole('button', { name: '일시정지', exact: true }).click();
      await page.screenshot({ path: testInfo.outputPath(`${layout}-${percent}.png`) });
      await page.setViewportSize({ width: 800, height: 600 });
    }
    await handle.focus(); await handle.press('ArrowRight');
    await expect(handle).toHaveAttribute('aria-valuenow', '105');
    await dragCorner(page, -width * .25, -height * .25);
    await expect.poll(async () => (await readStoredData(page))?.settings.miniScale).toBe(80);
    await page.reload();
    await expect(handle).toHaveAttribute('aria-valuenow', '80');
    await page.close();
    const reopened = await context.newPage();
    await reopened.goto('/');
    await expect(reopened.getByRole('separator', { name: '미니 창 크기 조절' })).toHaveAttribute('aria-valuenow', '80');
    expect((await reopened.locator('.mini-proportional').boundingBox())!.width).toBeCloseTo(width * .8, 2);
    await reopened.getByRole('button', { name: '미니 모드 설정', exact: true }).click();
    await expect(reopened.getByRole('slider')).toHaveCount(0);
    await reopened.getByRole('button', { name: '설정 닫기', exact: true }).click();
    await reopened.getByRole('button', { name: '큰 창으로', exact: true }).click();
    await reopened.getByRole('button', { name: '설정', exact: true }).click();
    await expect(reopened.locator('section[aria-labelledby="mini-layout-settings"] input')).toHaveCount(1); // 크기 슬라이더
  });
}
