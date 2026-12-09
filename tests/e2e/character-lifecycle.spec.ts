import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import type { CharacterLibrary } from '../../src/state/character';

async function createCharacter(page: Page, name = '기기 캐릭터') {
  await page.goto('/#settings');
  await page.getByRole('button', { name: '새 캐릭터 만들기', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '새 캐릭터 만들기', exact: true });
  await dialog.getByLabel('캐릭터 그림 파일', { exact: true }).setInputFiles(resolve('tests/fixtures/character-idle.png'));
  await expect(dialog.locator('.character-image-chip')).toHaveCount(1);
  await dialog.getByRole('button', { name: '3. 맞추기', exact: true }).click();
  await dialog.getByLabel('캐릭터 이름', { exact: true }).fill(name);
  await dialog.getByRole('button', { name: '저장하고 쓰기', exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

test('missing character bytes fall back to Molly while the saved library remains recoverable', async ({ page }) => {
  await createCharacter(page);
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('molliplog-characters');
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(['library', 'images'], 'readwrite');
      const read = tx.objectStore('library').get('current');
      read.onsuccess = () => {
        const library = read.result.library as CharacterLibrary;
        for (const image of library.packs[0].images) tx.objectStore('images').delete(image.id);
      };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }));
  await page.reload();
  await expect(page.locator('.character-card[data-pack-id]')).toHaveCount(1);
  await page.locator('.rail').getByRole('button', { name: '타이머', exact: true }).click();
  await expect(page.locator('svg.ring-molly')).toBeVisible();
  await expect(page.locator('.ring-molly.character')).toHaveCount(0);
  await page.locator('.primary-btn').click();
  await expect(page.locator('.primary-btn')).toContainText('일시정지');
});

test('a character database failure does not block timers and can reconnect without restarting', async ({ page }) => {
  await page.addInitScript(() => {
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = (name: string, version?: number) => {
      if (name === 'molliplog-characters') throw new DOMException('Characters unavailable', 'SecurityError');
      return open(name, version);
    };
    Object.assign(window, { restoreCharacters: () => { indexedDB.open = open; } });
  });
  await page.goto('/');
  await expect(page.locator('svg.ring-molly')).toBeVisible();
  await page.locator('.primary-btn').click();
  await expect(page.locator('.primary-btn')).toContainText('일시정지');
  await page.locator('.primary-btn').click();
  await page.locator('.rail').getByRole('button', { name: '설정', exact: true }).click();
  await expect(page.locator('.character-settings [role=alert]')).toBeVisible();
  await page.evaluate(() => (window as unknown as { restoreCharacters: () => void }).restoreCharacters());
  await page.getByRole('button', { name: '캐릭터 다시 불러오기', exact: true }).click();
  await expect(page.locator('.character-settings [role=alert]')).toHaveCount(0);
  // Continue in the same document so addInitScript does not simulate a new failure.
  await page.getByRole('button', { name: '새 캐릭터 만들기', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '새 캐릭터 만들기', exact: true });
  await dialog.getByLabel('캐릭터 그림 파일', { exact: true }).setInputFiles(resolve('tests/fixtures/character-idle.png'));
  await expect(dialog.locator('.character-image-chip')).toHaveCount(1);
  await dialog.getByRole('button', { name: '3. 맞추기', exact: true }).click();
  await dialog.getByLabel('캐릭터 이름', { exact: true }).fill('연결 복구 캐릭터');
  await dialog.getByRole('button', { name: '저장하고 쓰기', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.character-card[data-pack-id]')).toContainText('연결 복구 캐릭터');
});

test('selection changes propagate to another tab and release the previous object URL', async ({ page, context }) => {
  await page.addInitScript(() => {
    const revoke = URL.revokeObjectURL.bind(URL);
    const released: string[] = [];
    URL.revokeObjectURL = (url: string) => { released.push(url); revoke(url); };
    Object.assign(window, { releasedCharacterUrls: released });
  });
  await createCharacter(page);
  await page.locator('.rail').getByRole('button', { name: '타이머', exact: true }).click();
  await expect(page.locator('.ring-molly.character')).toBeVisible();
  const oldUrl = await page.locator('.ring-molly .character-sprite').evaluate((element) => (element as HTMLElement).style.backgroundImage.slice(5, -2));
  const follower = await context.newPage();
  await follower.goto('/');
  await expect(follower.locator('.ring-molly.character')).toBeVisible();
  await page.locator('.rail').getByRole('button', { name: '설정', exact: true }).click();
  await page.getByRole('button', { name: /몰리\(기본\)/ }).click();
  await expect(follower.locator('svg.ring-molly')).toBeVisible();
  await expect(follower.locator('.ring-molly.character')).toHaveCount(0);
  expect(await page.evaluate((url) => (window as unknown as { releasedCharacterUrls: string[] }).releasedCharacterUrls.includes(url), oldUrl)).toBe(true);
});

test('a broadcast during startup reuses the pending character database connection', async ({ page }) => {
  await page.addInitScript(() => {
    const open = indexedDB.open.bind(indexedDB);
    const probe = { opens: 0, broadcast: false };
    Object.assign(window, { characterStartupProbe: probe });
    indexedDB.open = (name: string, version?: number) => {
      const request = open(name, version);
      if (name !== 'molliplog-characters') return request;
      probe.opens += 1;
      // Keep the first open pending while another tab announces a change.
      Object.defineProperty(request, 'onsuccess', {
        set(handler: (event: Event) => void) {
          request.addEventListener('success', (event) => {
            const channel = new BroadcastChannel('molliplog-characters');
            channel.postMessage('changed');
            probe.broadcast = true;
            channel.close();
            setTimeout(() => handler.call(request, event), 150);
          }, { once: true });
        },
      });
      return request;
    };
  });
  await page.goto('/#settings');
  await expect(page.getByRole('button', { name: '새 캐릭터 만들기', exact: true })).toBeEnabled();
  await expect.poll(() => page.evaluate(() => (window as unknown as {
    characterStartupProbe: { opens: number; broadcast: boolean };
  }).characterStartupProbe)).toEqual({ opens: 1, broadcast: true });
  await expect(page.locator('.character-settings [role=alert]')).toHaveCount(0);
});
