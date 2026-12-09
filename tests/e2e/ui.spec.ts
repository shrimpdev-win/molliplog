import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { readStoredData } from './persistence-helpers';

test('project dialog traps focus, restores it, and changes mode by keyboard', async ({ page }) => {
  await page.goto('/');
  const trigger = page.locator('.project-control .icon-btn');
  await trigger.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(page.locator('#root')).toHaveJSProperty('inert', true);
  await dialog.getByLabel('측정 방식', { exact: true }).focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(dialog.getByLabel('측정 방식', { exact: true })).toHaveValue('countdown');
  await dialog.getByRole('button', { name: '닫기', exact: true }).focus();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: '완료', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: '닫기', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await page.getByRole('alertdialog').getByRole('button', { name: '저장하지 않고 닫기', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(page.locator('#root')).toHaveJSProperty('inert', false);
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
});

test('manual-entry dialog blocks app shortcuts and uses the previous date after midnight', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-10-27T00:30:00+09:00'));
  await page.goto('/#log');
  const trigger = page.getByRole('button', { name: '기록 추가', exact: true });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: '기록 직접 추가' });
  await expect(dialog.getByLabel('날짜', { exact: true })).toHaveValue('2026-10-26');
  await expect(dialog.getByLabel('시작', { exact: true })).toHaveValue('23:30');
  await dialog.focus();
  await page.keyboard.press('n');
  await page.keyboard.press('m');
  await page.keyboard.press('Space');
  await expect(dialog).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(page.locator('.mini')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await page.locator('.rail').getByRole('button', { name: '타이머', exact: true }).click();
  await expect(page.locator('.primary-btn')).toHaveText('시작');
});

test('creates a stopwatch, records paused work, and supports deletion and undo', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-27T10:00:00+09:00') });
  await page.goto('/');
  await page.getByLabel('프로젝트', { exact: true }).selectOption('p-dev');
  await page.locator('.project-control .icon-btn').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('프로젝트 이름', { exact: true }).fill('브라우저 검증 작업');
  await dialog.getByRole('button', { name: '완료', exact: true }).click();
  await expect(page.getByRole('heading', { name: '브라우저 검증 작업', exact: true })).toBeVisible();
  // Loading and modal transitions can run naturally. From this point onward,
  // browser action latency must not add time to the exact 65-second session.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 5000);
  const startedAt = await page.evaluate(() => Date.now());
  await page.locator('.primary-btn').click();
  await page.clock.fastForward(65_000);
  await page.locator('.primary-btn').click();
  await expect(page.locator('.sw-clock')).toHaveText('01:05');
  await page.clock.fastForward(120_000);
  await expect(page.locator('.sw-clock')).toHaveText('01:05');
  await page.getByRole('button', { name: '멈추고 기록에 저장', exact: true }).click();
  // The completed session is now immutable; let lazy views and their React
  // scheduling run naturally for the remaining persistence/undo checks.
  await page.clock.resume();
  await page.locator('.rail').getByRole('button', { name: '기록', exact: true }).click();
  const record = page.locator('.log-row').filter({ hasText: '브라우저 검증 작업' });
  await expect(record).toBeVisible();
  await expect(record.locator('.log-dur')).toHaveText('1분');
  await record.getByRole('button', { name: '브라우저 검증 작업 기록 지우기' }).click();
  await expect(record).toHaveCount(0);
  await page.getByRole('button', { name: '되돌리기', exact: true }).click();
  await expect(record).toBeVisible();
  await page.clock.fastForward(500);
  // Fake time advances the debounce, but IndexedDB finishes on the real event
  // loop. Verify the undo is durable before replacing this page with a reload.
  await expect(page.locator('.save-status')).toContainText('기기에 저장됨');
  expect((await readStoredData(page))?.sessions.find(session => session.name === '브라우저 검증 작업')).toMatchObject({
    duration: 65_000, start: startedAt, end: startedAt + 65_000,
    segments: [{ start: startedAt, end: startedAt + 65_000 }],
  });
  await page.reload();
  await expect(page.locator('.log-row').filter({ hasText: '브라우저 검증 작업' })).toBeVisible();
  expect((await readStoredData(page))?.sessions.find(session => session.name === '브라우저 검증 작업')).toMatchObject({
    duration: 65_000, segments: [{ start: startedAt, end: startedAt + 65_000 }],
  });
});

test('navigation follows hash and browser history while preserving query parameters', async ({ page }) => {
  await page.goto('/?source=ui-check#log');
  await expect(page.getByRole('heading', { name: '기록', exact: true })).toBeVisible();
  await page.evaluate(() => { location.hash = 'stats'; });
  await expect(page).toHaveURL(/\?source=ui-check#log$/);
  await page.locator('.rail').getByRole('button', { name: '설정', exact: true }).click();
  await expect(page).toHaveURL(/\?source=ui-check#settings$/);
  await page.goBack();
  await expect(page.getByRole('heading', { name: '기록', exact: true })).toBeVisible();
  await page.goForward();
  await expect(page.getByRole('heading', { name: '설정', exact: true })).toBeVisible();
  await page.evaluate(() => { window.location.hash = '#log'; });
  await expect(page.getByRole('heading', { name: '기록', exact: true })).toBeVisible();
  await page.locator('.rail').getByRole('button', { name: '타이머', exact: true }).click();
  await expect(page).toHaveURL(/\?source=ui-check$/);
});

test('360px mobile pages and manual-entry dialog fit the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/');
  const tabs = page.locator('.tabbar');
  await expect(tabs).toBeVisible();
  for (const name of ['타이머', '기록', '설정']) {
    await tabs.getByRole('button', { name, exact: true }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await page.locator('.content').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  }
  await tabs.getByRole('button', { name: '기록', exact: true }).click();
  await page.getByRole('button', { name: '기록 추가', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const bounds = await dialog.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(360);
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test('downloads CSV with safe formula text and both dates for overnight work', async ({ page }) => {
  await page.goto('/#log');
  await page.getByRole('button', { name: '기록 추가', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('한 일', { exact: true }).fill('=1+1');
  await dialog.getByLabel('날짜', { exact: true }).fill('2026-10-26');
  await dialog.getByLabel('시작', { exact: true }).fill('23:30');
  await dialog.getByLabel('길이(분)', { exact: true }).fill('60');
  await dialog.getByRole('button', { name: '추가', exact: true }).click();
  await expect(page.locator('.log-row')).toContainText('=1+1');
  await page.locator('.rail').getByRole('button', { name: '설정', exact: true }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'CSV 내보내기', exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^molliplog-\d{8}\.csv$/);
  const path = await download.path();
  expect(path).not.toBeNull();
  const csv = await readFile(path!, 'utf8');
  expect(csv.startsWith('\uFEFF시작 날짜')).toBe(true);
  expect(csv).toContain('"2026-10-26","23:30","2026-10-27","00:30","60","\'=1+1"');
});
