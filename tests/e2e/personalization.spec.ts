import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

test('background presets, uploads and brightness persist; invalid images keep the existing background', async ({ page }) => {
  await page.setViewportSize({ width: 1120, height: 740 });
  await page.goto('/#settings');
  const panel = page.getByRole('region', { name: '배경 꾸미기' });
  await panel.getByRole('button', { name: '숲의 아침', exact: true }).click();
  await expect(page.locator('.app')).toHaveAttribute('data-background', 'custom');
  await panel.getByLabel('배경 밝기', { exact: true }).fill('75');
  await expect.poll(() => page.evaluate(() => new Promise<number>((resolve, reject) => {
    const open = indexedDB.open('molliplog-background');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => { const db = open.result; const read = db.transaction('appearance').objectStore('appearance').get('prefs'); read.onsuccess = () => { db.close(); resolve(read.result.brightness); }; read.onerror = () => { db.close(); reject(read.error); }; };
  }))).toBe(75);
  await page.reload();
  await expect(panel.getByRole('button', { name: '숲의 아침', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByLabel('배경 밝기', { exact: true })).toHaveValue('75');
  await panel.getByLabel('배경 이미지 파일').setInputFiles(resolve('tests/fixtures/character-idle.png'));
  await expect(panel.getByRole('button', { name: '내 이미지', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(panel.getByRole('button', { name: '내 이미지', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await panel.getByLabel('배경 이미지 파일').setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('not a picture') });
  await expect(panel.getByRole('alert')).toContainText('이미지를 읽지 못했어요');
  await expect(panel.getByRole('button', { name: '내 이미지', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await panel.getByRole('button', { name: '내 이미지 삭제' }).click();
  const confirmDelete = page.getByRole('alertdialog');
  await expect(confirmDelete).toBeVisible();
  await confirmDelete.getByRole('button', { name: '취소', exact: true }).click();
  await expect(confirmDelete).toHaveCount(0);
  await expect(panel.getByRole('button', { name: '내 이미지', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await panel.getByRole('button', { name: '내 이미지 삭제' }).click();
  await expect(confirmDelete).toBeVisible();
  await confirmDelete.getByRole('button', { name: '지우기', exact: true }).click();
  await expect(panel.getByRole('button', { name: '내 이미지', exact: true })).toHaveCount(0);
  await expect(page.locator('.app')).toHaveAttribute('data-background', 'default');
  await panel.getByRole('button', { name: '숲의 아침', exact: true }).click();
  await panel.screenshot({ path: 'output/background-settings.png' });
  await page.locator('.rail').getByRole('button', { name: '타이머', exact: true }).click();
  await page.screenshot({ path: 'output/background-timer.png' });
  await page.locator('.tv-foot').getByRole('button', { name: '미니 모드', exact: true }).click();
  await expect(page.locator('.mini > .workspace-background')).toBeVisible();
});

test('one click downloads a 1080px PNG without a dialog and leaves the timer running', async ({ page }) => {
  await page.goto('/');
  await page.locator('.primary-btn').click();
  await page.waitForTimeout(1200);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '타임 인증', exact: true }).click();
  const file = await download;
  const bytes = await readFile((await file.path())!);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(bytes.subarray(1, 4).toString()).toBe('PNG');
  expect(bytes.readUInt32BE(16)).toBe(1080); expect(bytes.readUInt32BE(20)).toBe(1080);
  await file.saveAs('output/time-proof-example.png');
  await expect(page.locator('.primary-btn')).toContainText('일시정지');
  await page.locator('.tv-foot').getByRole('button', { name: '미니 모드', exact: true }).click();
  await expect(page.locator('.workspace-background')).toHaveCount(0);
});

test('downloaded PNG pixels follow the selected custom character and default restoration', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/#settings');
  for (const [name, color] of [['초록 캐릭터', '#00dc78'], ['파랑 캐릭터', '#1955f5']]) {
    const png = await page.evaluate(color => {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 40;
      const ctx = canvas.getContext('2d')!; ctx.fillStyle = color; ctx.fillRect(0, 0, 40, 40);
      return canvas.toDataURL('image/png').split(',')[1];
    }, color);
    await page.getByRole('button', { name: '새 캐릭터 만들기', exact: true }).click();
    const editor = page.getByRole('dialog', { name: '새 캐릭터 만들기' });
    await editor.getByLabel('캐릭터 그림 파일', { exact: true }).setInputFiles({ name: 'idle.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await editor.getByRole('button', { name: '3. 맞추기', exact: true }).click();
    await editor.getByLabel('캐릭터 이름', { exact: true }).fill(name);
    await editor.getByRole('button', { name: '저장하고 쓰기', exact: true }).click();
    await expect(editor).toHaveCount(0);
  }
  for (const [name, expected] of [['초록 캐릭터', [0, 220, 120, 255]], ['파랑 캐릭터', [25, 85, 245, 255]], ['몰리', null]] as const) {
    if (expected) await page.locator('.character-pick').filter({ hasText: name }).click();
    else await page.getByRole('button', { name: /몰리\(기본\)/ }).click();
    await page.locator('.rail').getByRole('button', { name: '타이머', exact: true }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: '타임 인증', exact: true }).click();
    const file = await download; const bytes = await readFile((await file.path())!);
    const pixel = await page.evaluate(async base64 => {
      const image = new Image(); image.src = `data:image/png;base64,${base64}`; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1080;
      const ctx = canvas.getContext('2d')!; ctx.drawImage(image, 0, 0);
      return Array.from(ctx.getImageData(540, 374, 1, 1).data);
    }, bytes.toString('base64'));
    if (expected) expect(pixel).toEqual(expected);
    else {
      expect(pixel).not.toEqual([0, 220, 120, 255]);
      expect(pixel).not.toEqual([25, 85, 245, 255]);
      expect(pixel).not.toEqual([255, 250, 244, 255]);
    }
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.locator('.rail').getByRole('button', { name: '설정', exact: true }).click();
  }
});
