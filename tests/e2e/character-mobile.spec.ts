import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { E2E_EVIDENCE_DIR } from './environment';

for (const width of [320, 360]) test(`at ${width}px atlas motions, individual frames and state adjustments stay reachable`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 });
  await page.goto('/#settings');
  await page.getByRole('button', { name: '새 캐릭터 만들기', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '새 캐릭터 만들기', exact: true });
  await dialog.getByLabel('캐릭터 그림 파일', { exact: true }).setInputFiles(['character-atlas.png', 'character-atlas.json'].map((file) => resolve('tests/fixtures', file)));
  await expect(dialog.locator('.character-image-chip')).toHaveCount(1);
  await dialog.getByRole('button', { name: '다음', exact: true }).click();
  await dialog.getByRole('tab', { name: /^집중/ }).click();
  const gallery = dialog.getByRole('group', { name: '집중 모션 고르기', exact: true });
  const walk = gallery.getByRole('button', { name: /^walk / });
  await walk.focus(); await page.keyboard.press('Enter');
  await expect(walk).toHaveAttribute('aria-pressed', 'true');
  const fits = async () => {
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  };
  await fits();
  await gallery.scrollIntoViewIfNeeded();
  expect(await gallery.evaluate((element) => { const box = element.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth; })).toBe(true);
  await mkdir(E2E_EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: resolve(E2E_EVIDENCE_DIR, `character-gallery-${width}.png`) });
  const lastFrame = dialog.getByRole('group', { name: '재생할 칸', exact: true }).getByRole('button', { name: '7번 칸', exact: true });
  await lastFrame.scrollIntoViewIfNeeded();
  expect(await lastFrame.evaluate((element) => { const box = element.getBoundingClientRect(); return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)); })).toBe(true);
  await lastFrame.click();
  await expect(dialog.locator('.character-order')).toHaveText('재생 순서: 3 → 4 → 5 → 4 → 7 (5장)');
  await fits();
  await page.screenshot({ path: resolve(E2E_EVIDENCE_DIR, `character-frame-strip-${width}.png`) });
  await dialog.locator('.character-adjust summary').click();
  await dialog.getByLabel('이 상태 크기 (%)', { exact: true }).fill('80');
  await dialog.getByLabel('이 상태 좌우', { exact: true }).fill('-5');
  await dialog.getByLabel('이 상태 위아래', { exact: true }).fill('4');
  await fits();
  await page.screenshot({ path: resolve(E2E_EVIDENCE_DIR, `character-state-adjust-${width}.png`) });
  await dialog.getByRole('button', { name: '3. 맞추기', exact: true }).click();
  await expect(dialog.locator('.character-fit-previews .character')).toHaveCount(3);
  await dialog.locator('.character-fit-previews').scrollIntoViewIfNeeded();
  await fits();
  await page.screenshot({ path: resolve(E2E_EVIDENCE_DIR, `character-fit-${width}.png`) });
  await dialog.getByLabel('캐릭터 이름', { exact: true }).fill(`작은 화면 아틀라스 ${width}`);
  await dialog.getByRole('button', { name: '저장하고 쓰기', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const focus = await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('molliplog-characters', 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result, read = db.transaction('library').objectStore('library').get('current');
      read.onsuccess = () => { db.close(); resolve(read.result.library.packs[0].states.focus); };
      read.onerror = () => { db.close(); reject(read.error); };
    };
  }));
  expect(focus).toMatchObject({ frames: [2, 3, 4, 3, 6], fps: 0, adjust: { scale: 0.8, offsetX: -5, offsetY: 4 } });
});
