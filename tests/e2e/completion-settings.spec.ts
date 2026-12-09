import { expect, test } from '@playwright/test';
import { initialData } from '../../src/state/defaults';
import { readStoredData } from './persistence-helpers';
import { readFile } from 'node:fs/promises';

test('mobile settings shortcuts reach backup actions and reset explains manual backup', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/#settings');
  await page.getByRole('button', { name: '설정 항목 이동', exact: true }).click();
  await page.getByRole('dialog', { name: '설정 항목', exact: true }).getByRole('button', { name: '백업 · 초기화', exact: true }).click();
  await expect(page.locator('#backup-transfer h2')).toBeFocused();
  await expect(page.getByRole('button', { name: '백업 내보내기', exact: true })).toBeInViewport();
  await page.getByRole('button', { name: '기록 · 설정 초기화', exact: true }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('먼저 백업');
  await expect(confirm).toContainText('캐릭터와 구글 드라이브 사본은 그대로 남');
  await confirm.getByRole('button', { name: '취소', exact: true }).click();
});

test('background import validates before replacement and does not create automatic restore copies', async ({ page }) => {
  await page.goto('/#settings');
  await expect.poll(() => readStoredData(page)).not.toBeNull();
  const original = await readStoredData(page);
  await page.getByLabel('기록 백업 파일', { exact: true }).setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{bad') });
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '백업 불러오기', exact: true })).toBeEnabled();
  expect(await readStoredData(page)).toEqual(original);
  const data = initialData();
  data.sessions = [{ id: 'imported', name: '백그라운드 검증 후 복원', projectId: 'p-dev', kind: 'manual', start: 1000, end: 61000, duration: 60000 }];
  await page.getByLabel('기록 백업 파일', { exact: true }).setInputFiles({ name: 'valid.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
  await expect(page.getByRole('alertdialog')).toContainText('먼저 백업 내보내기를 해 주세요');
  await page.getByRole('alertdialog').getByRole('button', { name: '불러오기', exact: true }).click();
  await expect.poll(async () => (await readStoredData(page))?.sessions[0]?.name).toBe('백그라운드 검증 후 복원');
  await expect(page.locator('.snapshot-row')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '백업 목록 새로고침' })).toHaveCount(0);
  expect((await readStoredData(page))?.sessions[0]?.name).toBe('백그라운드 검증 후 복원');
});

test('blocked notification permission explains recovery and updates when returning', async ({ page }) => {
  // Notification is not exposed by this Windows WebKit build.
  await page.addInitScript(() => {
    if (!('Notification' in window)) return;
    Object.defineProperty(Notification, 'permission', { configurable: true, get: () => 'denied' });
  });
  await page.goto('/#settings');
  const supported = await page.evaluate(() => 'Notification' in window);
  if (!supported) {
    await expect(page.getByRole('button', { name: '허용하기', exact: true })).toHaveCount(0);
    return;
  }
  await expect(page.locator('.permission-state')).toHaveText('차단됨');
  await expect(page.getByRole('button', { name: '허용하기', exact: true })).toHaveCount(0);
  await expect(page.getByRole('switch', { name: '타이머가 끝나면 시스템 알림', exact: true })).toBeDisabled();
  await expect(page.getByText('브라우저 주소창의 사이트 정보', { exact: false })).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(Notification, 'permission', { configurable: true, get: () => 'granted' });
    window.dispatchEvent(new Event('focus'));
  });
  await expect(page.locator('.permission-state')).toHaveText('허용됨');
  await expect(page.getByRole('switch', { name: '타이머가 끝나면 시스템 알림', exact: true })).toBeEnabled();
});

test('blocked workers still allow file recovery and cancel returns focus to the real file opener', async ({ page }) => {
  await page.addInitScript(() => {
    window.Worker = new Proxy(Worker, { construct() { throw new DOMException('Blocked worker infrastructure', 'SecurityError'); } });
  });
  await page.goto('/#settings');
  await expect.poll(() => readStoredData(page)).not.toBeNull();
  const original = await readStoredData(page);
  const opener = page.getByRole('button', { name: '백업 불러오기', exact: true });
  const chooser = page.waitForEvent('filechooser');
  await opener.click();
  const data = initialData(); data.projects[0].name = '가져오기 취소하면 반영되지 않음';
  await (await chooser).setFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
  await page.getByRole('alertdialog').getByRole('button', { name: '취소', exact: true }).click();
  await expect(opener).toBeFocused();
  expect(await readStoredData(page)).toEqual(original);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '백업 내보내기', exact: true }).click();
  const exported = JSON.parse(await readFile((await (await download).path())!, 'utf8'));
  expect(exported.projects).toEqual(original!.projects);
});

test('manual backup remains available without the retired storage diagnostics', async ({ page }) => {
  await page.goto('/#settings');
  await expect(page.getByRole('button', { name: '백업 내보내기', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: '백업 불러오기', exact: true })).toBeEnabled();
  await expect(page.getByText('저장소 진단', { exact: true })).toHaveCount(0);
});
