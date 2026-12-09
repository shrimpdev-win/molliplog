import { expect, test } from '@playwright/test';
import { initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';

test('desktop project timers fit the window without the retired sidebar', async ({ page }) => {
  const data = initialData();
  data.timers[0].elapsed = 5 * 60_000;
  data.timers[0].sessionStart = Date.now() - data.timers[0].elapsed;
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
  for (const [width, height, touch] of [[1120, 660, false], [1120, 660, true], [1120, 760, false], [1000, 700, true], [1440, 900, false]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await expect(page.locator('.tv')).toBeVisible();
    await page.evaluate(touch => document.documentElement.classList.toggle('touch', touch), touch);
    await page.evaluate(() => document.fonts.ready);
    for (let i = 0; i < 3; i++) {
      await page.getByLabel('프로젝트', { exact: true }).selectOption(data.timers[i].projectId);
      const result = await page.evaluate(() => {
        const measure = (selector: string) => {
          const el = document.querySelector(selector)!;
          const b = el.getBoundingClientRect();
          return { top: b.top, bottom: b.bottom, height: b.height, overflow: el.scrollHeight - el.clientHeight };
        };
        return { screen: measure('.timer-screen'), card: measure('.timer-card'), body: measure('.tv-body'), controls: measure('.controls'), footer: measure('.tv-foot') };
      });
      expect(result.body.overflow, JSON.stringify({ width, height, touch, i, result })).toBeLessThanOrEqual(1);
      expect(result.screen.overflow).toBeLessThanOrEqual(1);
      expect(result.controls.bottom).toBeLessThanOrEqual(result.footer.top);
      expect(result.card.bottom).toBeLessThanOrEqual(result.screen.bottom);
    }
    await expect(page.locator('.side, .tl-main')).toHaveCount(0);
  }
});

test('a genuinely short window and narrow layout keep all timer controls reachable', async ({ page }) => {
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(initialData()) });
  for (const [width, height] of [[1120, 520], [800, 660], [360, 640]]) {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    const start = page.locator('.controls .primary-btn');
    await start.click();
    await expect(start).toContainText('일시정지');
    await start.click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.locator('.tv-mini').click();
    await expect(page.locator('.mini:not(.mini-embedded)')).toBeVisible();
  }
});

test('OS icon crops the selected sheet cell, skips blank frames and preserves transparency', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const path = '/src/lib/characterIcon.ts';
    const { renderCharacterIcon } = await import(/* @vite-ignore */ path) as typeof import('../../src/lib/characterIcon');
    const canvas = document.createElement('canvas'); canvas.width = 96; canvas.height = 32;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ff0000'; ctx.fillRect(0, 0, 32, 32);
    ctx.fillStyle = '#0000ff'; ctx.fillRect(74, 4, 12, 24);
    const pack: import('../../src/state/character').CharacterPack = {
      id: 'test', name: 'test', createdAt: 1, updatedAt: 1,
      images: [{ id: 'sheet', mime: 'image/png', width: 96, height: 32, bytes: 1, grid: { columns: 3, rows: 1 }, cells: [0, 1, 2], sourceName: 'test' }],
      states: { idle: { imageId: 'sheet', frames: [1, 2], fps: 8, loop: true } },
      fit: { scale: 1, offsetX: 0, offsetY: 0, shadow: false, bounce: false, pixelated: true },
    };
    const icon = (await renderCharacterIcon(pack, async () => canvas.toDataURL()))!;
    let left = 64, right = -1, top = 64, bottom = -1, red = false;
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
      const i = (y * 64 + x) * 4;
      if (!icon[i + 3]) continue;
      left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
      if (icon[i]) red = true;
    }
    return { length: icon.length, left, right, top, bottom, red, transparent: icon[3] === 0,
      reset: await renderCharacterIcon(undefined, async () => { throw new Error('default should not load'); }) };
  });
  expect(result).toEqual({ length: 64 * 64 * 4, left: 17, right: 46, top: 2, bottom: 61, red: false, transparent: true, reset: null });
});
