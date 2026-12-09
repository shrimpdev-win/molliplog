import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import type { CharacterPack } from '../../src/state/character';
import { initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';

for (const size of [{ width: 300, height: 520 }, { width: 320, height: 600 }, { width: 350, height: 650 }, { width: 360, height: 760 }]) {
  test(`custom character stays readable beside the clock at ${size.width}x${size.height}`, async ({ page }, testInfo) => {
    const image = await readFile('tests/fixtures/character-still.png');
    const pack: CharacterPack = { id: 'readable-character', name: '캐릭터', createdAt: 1, updatedAt: 1,
      images: [{ id: 'readable-image', mime: 'image/png', width: 24, height: 24, bytes: image.length, grid: { columns: 1, rows: 1 }, cells: [0], sourceName: 'character-still.png' }],
      states: { idle: { imageId: 'readable-image', frames: [0], fps: 1, loop: false } },
      fit: { scale: 1.22, offsetX: 0, offsetY: 2, shadow: true, bounce: false, pixelated: false } };
    const data = initialData();
    data.timers[1].elapsed = 120_000;
    data.timers[1].sessionStart = Date.now() - 120_000;
    data.timers[1].laps = [60_000];
    await page.addInitScript(({ key, value }) => {
      if (localStorage.getItem('timer-layout-seeded')) return;
      localStorage.setItem(key, value);
      localStorage.setItem('timer-layout-seeded', 'true');
    }, { key: STORAGE_KEY, value: JSON.stringify(data) });
    await page.setViewportSize(size); await page.goto('/');
    await page.waitForSelector('.tv');
    await page.evaluate(async ({ pack, base64 }) => {
      const modulePath = '/src/lib/characterStore.ts';
      const { CharacterRepository } = await import(modulePath);
      const repository = await CharacterRepository.open(); await repository.load();
      await repository.commit({ version: 1, activeId: pack.id, packs: [pack] }, new Map([['readable-image', new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], { type: 'image/png' })]]));
      repository.close();
    }, { pack, base64: image.toString('base64') });
    await page.reload();
    await page.waitForSelector('.tv');
    // Include the Windows titlebar and larger touch targets in the height budget.
    await page.evaluate(() => { document.querySelector('.titlebar')!.classList.add('native-titlebar'); document.documentElement.classList.add('touch'); });
    const positions: { character: number; characterX: number; characterSize: number; clock: number; clockX: number; clockSize: number; start: number; startX: number }[] = [];
    for (const project of ['p-plan', 'p-dev', 'p-etc']) {
      await page.getByLabel('프로젝트', { exact: true }).selectOption(project);
      const character = page.locator('.tv-body .character');
      await expect(character).toHaveAttribute('data-character-id', pack.id);
      const rect = (await character.boundingBox())!;
      expect(Math.min(rect.width, rect.height)).toBeGreaterThanOrEqual(80);
      await expect(character).toBeInViewport({ ratio: 1 });
      const clock = (await page.locator('.ring-clock, .sw-clock').boundingBox())!;
      const start = (await page.locator('.primary-btn').boundingBox())!;
      positions.push({ character: rect.y + rect.height / 2, characterX: rect.x, characterSize: rect.width, clock: clock.y + clock.height / 2, clockX: clock.x + clock.width / 2, clockSize: clock.height, start: start.y, startX: start.x });
      if (project === 'p-plan') {
        const phases = (await page.getByRole('group', { name: '단계', exact: true }).boundingBox())!;
        expect(phases.y - start.y - start.height).toBeGreaterThanOrEqual(12);
      }
      const intersection = Math.max(0, Math.min(rect.x + rect.width, clock.x + clock.width) - Math.max(rect.x, clock.x))
        * Math.max(0, Math.min(rect.y + rect.height, clock.y + clock.height) - Math.max(rect.y, clock.y));
      expect(intersection).toBe(0);
      expect(await page.locator('.tv-body').evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
      await expect(page.locator('.primary-btn')).toBeInViewport({ ratio: 1 });
      await expect(page.getByText('저장 확인이 필요해요', { exact: true })).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath(`character-${project}.png`) });
    }
    for (const key of ['character', 'characterX', 'characterSize', 'clock', 'clockX', 'clockSize', 'start', 'startX'] as const) {
      const values = positions.map(position => position[key]);
      expect(Math.max(...values) - Math.min(...values), `${key} stays identical across timer modes, including stopwatch laps`).toBeLessThanOrEqual(1);
    }
  });
}

for (const size of [{ width: 360, height: 760 }, { width: 320, height: 600 }, { width: 300, height: 520 }]) {
  test(`all project timers fit at ${size.width}x${size.height}`, async ({ page }, testInfo) => {
    await page.setViewportSize(size);
    await page.goto('/');
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator('.today-card, .recent, .panel-options, .timer-list, .tl-row, .side, .recording-status, .program-status, .tv-shortcut')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '새 타이머', exact: true })).toHaveCount(0);
    await expect(page.locator('.tv-head h1')).toHaveCount(0);
    for (const project of ['p-plan', 'p-dev', 'p-etc']) {
      await page.getByLabel('프로젝트', { exact: true }).selectOption(project);
      for (const selector of ['.timer-screen', '.timer-card', '.tv-body']) {
        expect(await page.locator(selector).evaluate(el => el.scrollHeight - el.clientHeight), selector).toBeLessThanOrEqual(1);
      }
      for (const selector of ['.primary-btn', '.tv-mini', '.tv-proof', '.project-control']) await expect(page.locator(selector)).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`${project}-${size.width}x${size.height}.png`) });
    }
  });
}

test('narrow project settings remain usable and a custom name does not push controls out', async ({ page }) => {
  await page.setViewportSize({ width: 300, height: 520 }); await page.goto('/');
  await page.getByRole('button', { name: '뽀모도로 프로젝트 설정', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('프로젝트 이름', { exact: true }).fill('아주 긴 프로젝트 이름 '.repeat(5));
  await dialog.getByRole('button', { name: '완료', exact: true }).click();
  await expect(page.locator('.primary-btn')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.tv-mini')).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('mini mode never overlays the timer with persistent save status', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.save-status')).toContainText('기기에 저장됨');
  await page.keyboard.press('m');
  await expect(page.locator('.mini')).toBeVisible();
  await page.setViewportSize({ width: 380, height: 72 });
  await page.locator('.mini').evaluate(el => el.classList.remove('preview'));
  await expect(page.locator('.save-status')).toHaveCount(0);
  await page.getByRole('button', { name: '시작', exact: true }).click();
  await expect(page.getByRole('button', { name: '일시정지', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '큰 창으로', exact: true }).click();
  await page.setViewportSize({ width: 360, height: 760 });
  await expect(page.locator('.save-status')).toBeVisible();
});
