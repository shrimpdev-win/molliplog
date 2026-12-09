import { expect, test } from '@playwright/test';
import { initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';

// Flow overtime shows '+53:07'. The sign is wider than a colon and must not cover the first digit.
for (const extraMinutes of [53, 122]) {
  test(`overtime clock +${extraMinutes}m keeps its sign clear of the digits and inside the ring`, async ({ page }) => {
    const data = initialData();
    const timer = data.timers.find(item => item.kind === 'pomodoro')!;
    const worked = (25 + extraMinutes) * 60_000 + 7_000;
    Object.assign(timer, { flow: true, running: true, phase: 'focus', elapsed: 0, startedAt: Date.now() - worked, sessionStart: Date.now() - worked });
    data.activeId = timer.id;
    await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
    for (const [width, height] of [[360, 760], [300, 520]]) {
      await page.setViewportSize({ width, height });
      await page.goto('/');
      await expect(page.locator('.ring-clock')).toContainText('+');
      await page.evaluate(() => document.fonts.ready);
      const layout = await page.locator('.ring-clock').evaluate(clock => {
        const glyphs = [...clock.children].map(child => child.getBoundingClientRect());
        const ring = clock.closest('.ring')!.querySelector('svg')!.getBoundingClientRect();
        return { overlap: glyphs.slice(1).some((box, i) => box.left < glyphs[i].right - 0.5), clock: clock.getBoundingClientRect().width, ring: ring.width };
      });
      expect(layout.overlap, `${width}x${height}`).toBe(false);
      expect(layout.clock, `${width}x${height}`).toBeLessThan(layout.ring * 0.8);
    }
  });
}
