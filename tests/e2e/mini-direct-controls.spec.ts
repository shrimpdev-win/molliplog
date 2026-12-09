import { expect, test } from '@playwright/test';
import { initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';
import { MINI_LAYOUTS } from '../../src/lib/miniLayout';
import { readStoredData } from './persistence-helpers';

for (const phase of ['focus', 'short'] as const) {
  test(`stop ${phase} without recording work that is excluded from statistics`, async ({ page }) => {
    const data = initialData();
    const timer = data.timers[0]; timer.phase = phase; timer.track = phase !== 'focus';
    timer.elapsed = 65000; timer.sessionStart = Date.now() - 65000;
    await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
    await page.goto('/');
    await page.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
    await page.getByRole('button', { name: '정지', exact: true }).click();
    await expect(page.getByRole('button', { name: '정지', exact: true })).toBeDisabled();
    await expect.poll(async () => (await readStoredData(page))?.timers[0].elapsed).toBe(0);
    expect((await readStoredData(page))?.sessions).toHaveLength(0);
  });
}

for (const layout of ['classic', 'balanced', 'companion'] as const) {
  for (const kind of ['pomodoro', 'stopwatch', 'countdown'] as const) {
    test(`${layout} ${kind}: visible stop saves work, excludes pauses and expand stays in its corner`, async ({ page }, testInfo) => {
      const at = Date.parse('2026-11-02T18:00:00+09:00');
      await page.clock.install({ time: new Date(at) });
      // Geometry checks and screenshots must not add wall-clock time to the session.
      await page.clock.pauseAt(new Date(at + 60_000));
      const data = initialData();
      data.settings.miniLayout = layout;
      data.settings.theme = layout === 'balanced' ? 'dark' : 'light';
      const timer = data.timers.find(item => item.kind === kind)!;
      timer.track = true;
      data.activeId = timer.id;
      if (kind === 'stopwatch') { timer.elapsed = 12 * 3600000; timer.sessionStart = at - timer.elapsed; }
      await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
      await page.goto('/');
      await page.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
      const { width, height } = MINI_LAYOUTS[layout];
      await page.setViewportSize({ width, height });
      await page.locator('.mini').evaluate(el => el.classList.remove('preview'));
      await page.getByRole('button', { name: '시작', exact: true }).click();
      await page.clock.fastForward(65000);
      for (const button of await page.locator('.mini button').all()) {
        const box = (await button.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0); expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width); expect(box.y + box.height).toBeLessThanOrEqual(height);
        expect(await button.evaluate(el => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })).toBe(true);
      }
      const expand = page.getByRole('button', { name: '큰 창으로' });
      const corner = (await expand.boundingBox())!;
      expect(corner.y).toBeLessThanOrEqual(8); expect(width - corner.x - corner.width).toBeLessThanOrEqual(10);
      expect(corner.width).toBe(24);
      const clock = (await page.locator('.mini-clock').boundingBox())!;
      const stop = page.getByRole('button', { name: '정지하고 기록에 저장' });
      expect(clock.x + clock.width).toBeLessThanOrEqual(layout === 'classic' ? (await page.locator('.mini-btn.primary').boundingBox())!.x : width);
      await page.screenshot({ path: testInfo.outputPath(`${layout}-${kind}.png`) });
      await page.getByRole('button', { name: '일시정지', exact: true }).click();
      await page.clock.fastForward(10000);
      await stop.click();
      await expect(page.getByRole('button', { name: '시작', exact: true })).toBeVisible();
      await expect(stop).toBeDisabled();
      await expect.poll(async () => (await readStoredData(page))?.sessions.length).toBe(1);
      const saved = (await readStoredData(page))!;
      const expected = 65000 + (kind === 'stopwatch' ? 12 * 3600000 : 0);
      expect(saved.sessions[0].duration).toBeGreaterThanOrEqual(expected);
      expect(saved.sessions[0].duration).toBeLessThan(expected + 2000);
      expect(saved.timers.find(item => item.id === timer.id)?.running).toBe(false);
      await expand.click();
      await expect(page.locator('.mini')).toHaveCount(0);
    });
  }
}

for (const layout of ['classic', 'balanced', 'companion'] as const) {
  test(`${layout} stopwatch: lap button records a lap without leaving mini mode`, async ({ page }, testInfo) => {
    const data = initialData();
    data.settings.miniLayout = layout;
    const timer = data.timers.find(item => item.kind === 'stopwatch')!;
    data.activeId = timer.id;
    await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
    await page.goto('/');
    await page.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
    const { width, height } = MINI_LAYOUTS[layout];
    await page.setViewportSize({ width, height });
    await page.locator('.mini').evaluate(el => el.classList.remove('preview'));
    const lap = page.getByRole('button', { name: '랩 기록' });
    await expect(lap).toBeDisabled();
    await page.getByRole('button', { name: '시작', exact: true }).click();
    await expect(lap).toBeEnabled();
    const box = (await lap.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    const clock = (await page.locator('.mini-clock').boundingBox())!;
    expect(clock.x + clock.width).toBeLessThanOrEqual((await page.locator('.mini-btn.primary').boundingBox())!.x + (layout === 'companion' ? width : 0));
    await lap.click();
    await expect.poll(async () => (await readStoredData(page))?.timers.find(item => item.id === timer.id)?.laps.length).toBe(1);
    await expect(page.locator('.mini')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`${layout}-lap.png`) });
  });
}
