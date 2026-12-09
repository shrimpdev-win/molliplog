import { expect } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs/promises';

async function pixel(page, locator, x, y) {
  const screenshot = await locator.screenshot();
  return page.evaluate(async ({ image, x, y }) => {
    const bitmap = new Image(); bitmap.src = `data:image/png;base64,${image}`; await bitmap.decode();
    const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
    const context = canvas.getContext('2d'); context.drawImage(bitmap, 0, 0);
    return Array.from(context.getImageData(x, y, 1, 1).data).slice(0, 3);
  }, { image: screenshot.toString('base64'), x, y });
}

/** Exercise actual painted pixels and controls, shared by Chromium and native WebView. */
export async function verifyBackgroundSurfaces(page, output) {
  await fs.mkdir(output, { recursive: true });
  await page.locator('.rail').getByRole('button', { name: '설정', exact: true }).click();
  const panel = page.getByRole('region', { name: '배경 꾸미기' });
  const fixture = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 1600; canvas.height = 1000;
    const context = canvas.getContext('2d'); context.fillStyle = '#2080f0'; context.fillRect(0, 0, 1600, 1000);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await panel.getByLabel('배경 이미지 파일').setInputFiles({ name: 'background-fixture.png', mimeType: 'image/png', buffer: Buffer.from(fixture, 'base64') });
  await expect(panel.getByRole('button', { name: '내 이미지', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await panel.getByLabel('배경 밝기', { exact: true }).fill('100');
  await panel.getByLabel('이미지 선명도', { exact: true }).fill('100');
  await panel.getByLabel('배경 음영', { exact: true }).fill('60');
  const choices = page.getByRole('group', { name: '미니 모드 디자인', exact: true });
  await expect(choices).not.toContainText(/원안|1안|2안|380 × 72/);
  await expect(choices.locator('.mini[data-background="custom"] > .workspace-background')).toHaveCount(3);
  await expect.poll(() => page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('molliplog-background');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const read = db.transaction('appearance').objectStore('appearance').get('prefs');
      read.onsuccess = () => {
        db.close();
        const p = read.result;
        resolve(p ? { brightness: p.brightness, imageStrength: p.imageStrength, shade: p.shade } : null);
      };
      read.onerror = () => { db.close(); reject(read.error); };
    };
  }))).toEqual({ brightness: 100, imageStrength: 100, shade: 60 });
  await page.reload();
  await expect(panel.getByRole('button', { name: '내 이미지', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByLabel('이미지 선명도', { exact: true })).toHaveValue('100');
  await expect(choices.locator('.mini[data-background="custom"] > .workspace-background')).toHaveCount(3);

  await page.locator('.rail').getByRole('button', { name: '타이머', exact: true }).click();
  const card = page.locator('.timer-card');
  const size = await card.boundingBox();
  const color = await pixel(page, card, 16, Math.floor(size.height / 2));
  // The blue image remains visible beneath the continuous scrim.
  expect(color[2]).toBeGreaterThan(60); expect(color[0]).toBeLessThan(color[2] / 2);
  await expect(page.locator('.primary-btn')).toBeVisible();
  await expect(page.locator('.tv-mini')).toBeVisible();
  expect(await page.locator('.tv-body').evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  await card.screenshot({ path: path.join(output, 'timer-background.png') });
  await page.locator('.rail').getByRole('button', { name: '설정', exact: true }).click();
  for (const [index, label] of ['슬림 바', '가로 카드', '캐릭터 카드'].entries()) {
    await choices.getByRole('button', { name: new RegExp(label) }).click();
    await page.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
    const mini = page.locator('.mini:not(.mini-embedded)');
    await expect(mini).toHaveAttribute('data-background', 'custom');
    const color = await pixel(page, mini, 12, 8);
    expect(color[2], label).toBeGreaterThan(60); expect(color[0], label).toBeLessThan(color[2] / 2);
    await mini.getByRole('button', { name: '시작', exact: true }).click();
    await mini.getByRole('button', { name: '일시정지', exact: true }).click();
    await mini.screenshot({ path: path.join(output, `mini-background-${index}.png`) });
    if (index > 0) {
      await mini.getByRole('button', { name: '미니 모드 설정', exact: true }).click();
      await expect(mini.getByRole('group', { name: '미니 모드 디자인' }).getByRole('button')).toHaveText(['슬림 바', '가로 카드', '캐릭터 카드']);
      await mini.getByRole('button', { name: '설정 닫기', exact: true }).click();
    }
    await mini.getByRole('button', { name: '큰 창으로' }).click();
  }
  await page.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
  const beforeDimming = await pixel(page, page.locator('.mini:not(.mini-embedded)'), 12, 8);
  await page.getByRole('button', { name: '큰 창으로' }).click();
  await panel.getByLabel('배경 밝기', { exact: true }).fill('75');
  await page.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
  const actualMini = page.locator('.mini:not(.mini-embedded)');
  await expect(actualMini).toBeVisible();
  const dimmed = await pixel(page, actualMini, 12, 8);
  expect(dimmed[2]).toBeGreaterThan(beforeDimming[2] * 0.65); expect(dimmed[2]).toBeLessThan(beforeDimming[2]);
  await page.getByRole('button', { name: '큰 창으로' }).click();
  await panel.getByRole('button', { name: '숲의 아침', exact: true }).click();
  await panel.getByLabel('배경 밝기', { exact: true }).fill('100');
  await page.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
  await expect.poll(() => actualMini.locator('.workspace-background').evaluate(el => getComputedStyle(el, '::before').backgroundImage)).toMatch(/linear-gradient/);
  await actualMini.screenshot({ path: path.join(output, 'mini-forest.png') });
  await page.getByRole('button', { name: '큰 창으로' }).click();
  await panel.getByRole('button', { name: '기본 배경으로', exact: true }).click();
  await expect(page.locator('.workspace-background')).toHaveCount(0);
  await page.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
  await expect(actualMini).toHaveAttribute('data-background', 'default');
  await expect(page.locator('.workspace-background')).toHaveCount(0);
  await page.getByRole('button', { name: '큰 창으로' }).click();
}
