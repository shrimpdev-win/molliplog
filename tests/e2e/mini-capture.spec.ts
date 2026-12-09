import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('all mini layouts capture the selected character directly without pausing the timer', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await page.goto('/#settings');
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 40;
    const ctx = canvas.getContext('2d')!; ctx.fillStyle = '#1955f5'; ctx.fillRect(0, 0, 40, 40);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.getByRole('button', { name: '새 캐릭터 만들기', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '새 캐릭터 만들기' });
  await editor.getByLabel('캐릭터 그림 파일', { exact: true }).setInputFiles({ name: 'idle.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await editor.getByRole('button', { name: '3. 맞추기', exact: true }).click();
  await editor.getByLabel('캐릭터 이름', { exact: true }).fill('캡처 확인');
  await editor.getByRole('button', { name: '저장하고 쓰기', exact: true }).click();
  await expect(editor).toHaveCount(0);
  for (const [name, width, height] of [['슬림 바', 280, 72], ['가로 카드', 348, 112], ['캐릭터 카드', 320, 176]] as const) {
    await page.getByRole('group', { name: '미니 모드 디자인', exact: true }).getByRole('button', { name: new RegExp(name) }).click();
    await page.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
    await page.setViewportSize({ width, height });
    await page.locator('.mini').evaluate(el => el.classList.remove('preview'));
    const start = page.getByRole('button', { name: '시작', exact: true });
    if (await start.count()) await start.click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: '타임 인증 캡처', exact: true }).click();
    const file = await download;
    const bytes = await readFile((await file.path())!);
    expect(bytes.subarray(1, 4).toString()).toBe('PNG');
    expect(bytes.readUInt32BE(16)).toBe(1080); expect(bytes.readUInt32BE(20)).toBe(1080);
    const pixel = await page.evaluate(async base64 => {
      const image = new Image(); image.src = `data:image/png;base64,${base64}`; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1080;
      const ctx = canvas.getContext('2d')!; ctx.drawImage(image, 0, 0);
      return Array.from(ctx.getImageData(540, 374, 1, 1).data);
    }, bytes.toString('base64'));
    expect(pixel).toEqual([25, 85, 245, 255]);
    await file.saveAs(testInfo.outputPath(`capture-${width}.png`));
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '일시정지', exact: true })).toBeVisible();
    // Settings remains reachable in the 72px slim window too.
    await page.getByRole('button', { name: '미니 모드 설정', exact: true }).click();
    const choice = page.getByRole('group', { name: '미니 모드 디자인', exact: true }).getByRole('button', { name, exact: true });
    expect(await choice.evaluate(el => { const b = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(b.x + b.width / 2, b.bottom - 2)); })).toBe(true);
    await choice.click();
    await page.locator('.mini').evaluate(el => el.classList.remove('preview'));
    await page.getByRole('button', { name: '큰 창으로' }).click();
    await page.setViewportSize({ width: 1120, height: 760 });
  }
});
