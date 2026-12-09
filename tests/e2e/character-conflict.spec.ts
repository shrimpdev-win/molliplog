import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import type { CharacterLibrary } from '../../src/state/character';

const dialog = (page: Page) => page.getByRole('dialog', { name: /새 캐릭터 만들기|캐릭터 고치기/ });
async function stored(page: Page): Promise<CharacterLibrary> {
  return page.evaluate(() => new Promise<CharacterLibrary>((resolve, reject) => {
    const open = indexedDB.open('molliplog-characters', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const request = db.transaction('library').objectStore('library').get('current');
      request.onsuccess = () => { db.close(); resolve(request.result.library); };
      request.onerror = () => { db.close(); reject(request.error); };
    };
  }));
}
async function create(page: Page) {
  await page.goto('/#settings');
  await page.getByRole('button', { name: '새 캐릭터 만들기', exact: true }).click();
  await dialog(page).getByLabel('캐릭터 그림 파일', { exact: true }).setInputFiles(resolve('tests/fixtures/character-still.png'));
  await expect(dialog(page).locator('.character-image-chip')).toHaveCount(1);
  await dialog(page).getByRole('button', { name: '3. 맞추기', exact: true }).click();
  await dialog(page).getByLabel('캐릭터 이름', { exact: true }).fill('함께 편집할 친구');
  await dialog(page).getByRole('button', { name: '저장하고 쓰기', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
}
async function edit(page: Page) {
  await page.getByRole('button', { name: '함께 편집할 친구 캐릭터 고치기', exact: true }).click();
  await expect(dialog(page).locator('.character-image-chip')).toHaveCount(1);
  await dialog(page).getByRole('button', { name: '3. 맞추기', exact: true }).click();
}

test('a stale editor cannot overwrite another tab after its library has already reloaded', async ({ page, context }) => {
  await create(page);
  const other = await context.newPage();
  try {
    await other.goto('/#settings');
    await edit(page);
    await edit(other);
    await dialog(page).getByLabel('캐릭터 이름', { exact: true }).fill('먼저 저장한 새 이름');
    await dialog(page).getByRole('button', { name: '저장만', exact: true }).click();
    await expect(dialog(page)).toHaveCount(0);
    // The broadcast updates the background library and CAS token, while the editor draft stays old.
    await expect(other.locator('.character-card').filter({ hasText: '먼저 저장한 새 이름' })).toHaveCount(1);
    await expect(dialog(other).getByLabel('캐릭터 이름', { exact: true })).toHaveValue('함께 편집할 친구');
    const firstSave = await stored(page);
    await dialog(other).getByLabel('그림 크기 (%)', { exact: true }).fill('125');
    await dialog(other).getByRole('button', { name: '저장만', exact: true }).click();
    await expect(dialog(other).getByRole('alert')).toContainText(/다른 창|변경|바뀌/);
    await expect(dialog(other)).toBeVisible();
    expect(await stored(other)).toEqual(firstSave);
    expect((await stored(other)).packs[0].fit.scale).toBe(1);
  } finally { await other.close(); }
});

test('a draft whose character was deleted in another tab cannot resurrect it', async ({ page, context }) => {
  await create(page);
  const other = await context.newPage();
  try {
    await other.goto('/#settings');
    await edit(other);
    await page.getByRole('button', { name: '함께 편집할 친구 캐릭터 지우기', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '지우기', exact: true }).click();
    await expect(other.locator('.character-usage')).toContainText('캐릭터 0개');
    await dialog(other).getByLabel('그림 크기 (%)', { exact: true }).fill('125');
    await dialog(other).getByRole('button', { name: '저장하고 쓰기', exact: true }).click();
    await expect(dialog(other).getByRole('alert')).toContainText(/다른 창|삭제|변경|바뀌/);
    expect((await stored(other)).packs).toEqual([]);
    expect((await stored(other)).activeId).toBeNull();
  } finally { await other.close(); }
});
