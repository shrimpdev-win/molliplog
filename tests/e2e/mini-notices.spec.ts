import { expect, test, type Locator } from '@playwright/test';
import { initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';
import { MINI_LAYOUTS } from '../../src/lib/miniLayout';

async function uncovered(notice: Locator, target: Locator) {
  const a = (await notice.boundingBox())!;
  const b = (await target.boundingBox())!;
  expect(a.x >= b.x + b.width || a.x + a.width <= b.x || a.y >= b.y + b.height || a.y + a.height <= b.y).toBe(true);
}

for (const layout of ['classic', 'balanced', 'companion'] as const) {
  for (const phase of ['focus', 'short', 'long'] as const) {
    test(`${layout}: ${phase} completion uses the status row without covering the character or controls`, async ({ page }, testInfo) => {
      const at = Date.parse('2026-11-05T10:00:00+09:00');
      await page.clock.install({ time: new Date(at) });
      await page.clock.pauseAt(new Date(at + 60_000));
      const data = initialData();
      Object.assign(data.settings, { miniLayout: layout, focusMin: 1, shortMin: 1, longMin: 1, autoStartBreak: true, autoStartFocus: true, sound: false, notifications: false });
      Object.assign(data.timers[0], { phase, elapsed: 59000, sessionStart: at - 59000 });
      await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
      await page.goto('/');
      await page.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
      const { width, height } = MINI_LAYOUTS[layout];
      await page.setViewportSize({ width, height });
      await page.locator('.mini').evaluate(el => el.classList.remove('preview'));
      const clockBefore = (await page.locator('.mini-clock').boundingBox())!;
      const controlsBefore = (await page.locator('.mini-actions').boundingBox())!;
      await page.getByRole('button', { name: '시작', exact: true }).click();
      await page.clock.fastForward(1500);
      const notice = page.locator('.mini-inline-notice');
      await expect(notice).toHaveCount(1);
      await expect(notice.locator('.mini-notice-text')).toHaveText(phase === 'focus' ? '집중 끝' : '휴식 끝');
      await expect(notice).toHaveAttribute('title', /집중|휴식/);
      await expect(page.locator('body > .toasts .toast')).toHaveCount(0);
      const box = (await notice.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0); expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width); expect(box.y + box.height).toBeLessThanOrEqual(height);
      expect(box.height).toBe(22);
      await uncovered(notice, page.locator('.mini-molly'));
      await uncovered(notice, page.locator('.mini-clock'));
      await uncovered(notice, page.locator('.mini-actions'));
      await uncovered(notice, page.getByRole('button', { name: '미니 모드 설정', exact: true }));
      const clockAfter = (await page.locator('.mini-clock').boundingBox())!;
      const controlsAfter = (await page.locator('.mini-actions').boundingBox())!;
      expect(clockAfter.y).toBe(clockBefore.y);
      expect(controlsAfter).toEqual(controlsBefore);
      for (const button of await page.locator('.mini-actions button').all()) {
        expect(await button.evaluate(el => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })).toBe(true);
      }
      await page.screenshot({ path: testInfo.outputPath(`${layout}-${phase}-notice.png`) });
      await page.getByRole('button', { name: '일시정지', exact: true }).click();
      await expect(page.getByRole('button', { name: '시작', exact: true })).toBeVisible();
      await page.clock.fastForward(6500);
      await expect(notice).toHaveCount(0);
      await expect(page.locator(layout === 'classic' ? '.mini-name' : '.mini-status')).toBeVisible();
    });
  }
}
