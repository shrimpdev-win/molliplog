import { expect, test } from '@playwright/test';
import { initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';
import { readStoredData } from './persistence-helpers';

test('work count settings and full reset keep saved work and survive reopening', async ({ page }, testInfo) => {
  const data = initialData();
  const timer = data.timers.find(t => t.kind === 'pomodoro')!;
  const now = Date.now();
  Object.assign(timer, { round: 2, elapsed: 60_000, sessionStart: now - 60_000, segments: [{ start: now - 60_000, end: now }] });
  data.activeId = timer.id;
  data.sessions = [{ id: 'retained', name: timer.name, kind: 'pomodoro', projectId: timer.projectId, start: now - 120_000, end: now - 60_000, duration: 60_000 }];
  await page.addInitScript(({ key, value }) => {
    if (!localStorage.getItem('pomodoro-reset-seed')) {
      localStorage.setItem(key, value); localStorage.setItem('pomodoro-reset-seed', 'yes');
    }
  }, { key: STORAGE_KEY, value: JSON.stringify(data) });
  await page.setViewportSize({ width: 350, height: 650 });
  await page.goto('/');
  await page.evaluate(() => document.querySelector('.titlebar')!.classList.add('native-titlebar'));
  await expect(page.locator('.dots')).toContainText('작업 3 / 4');
  const reset = page.getByRole('button', { name: '완전 초기화', exact: true });
  await expect(reset).toBeInViewport({ ratio: .999 });
  await page.screenshot({ path: testInfo.outputPath('pomodoro-work-count.png') });
  await reset.click();
  const confirmation = page.getByRole('alertdialog');
  await expect(confirmation).toContainText('기존 기록과 프로젝트 설정은 유지');
  await confirmation.getByRole('button', { name: '취소', exact: true }).click();
  await expect(page.locator('.dots')).toContainText('작업 3 / 4');
  await expect(page.locator('.ring-clock')).toHaveText('24:00');
  await reset.click();
  await confirmation.getByRole('button', { name: '완전 초기화', exact: true }).click();
  await expect(page.locator('.dots')).toContainText('작업 1 / 4');
  await expect(page.locator('.ring-clock')).toHaveText('25:00');
  await expect(page.locator('.primary-btn')).toHaveText('시작');
  await expect.poll(async () => (await readStoredData(page))?.sessions.length).toBe(2);
  const saved = (await readStoredData(page))!;
  expect(saved.sessions[0]).toEqual(data.sessions[0]);
  expect(saved.sessions[1].duration).toBe(60_000);
  expect(saved.timers.find(t => t.id === timer.id)).toMatchObject({ phase: 'focus', round: 0, running: false, elapsed: 0 });
  await page.getByRole('button', { name: '뽀모도로 프로젝트 설정', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('작업 횟수(회)', { exact: true })).toHaveValue('4');
  await dialog.getByLabel('작업 횟수(회)', { exact: true }).fill('3');
  await page.screenshot({ path: testInfo.outputPath('pomodoro-project-settings.png') });
  await dialog.getByRole('button', { name: '완료', exact: true }).click();
  await expect(page.locator('.dots')).toContainText('작업 1 / 3');
  await expect.poll(async () => (await readStoredData(page))?.projects.find(p => p.id === timer.projectId)?.timerRules?.longEvery).toBe(3);
  await page.reload();
  await expect(page.locator('.dots')).toContainText('작업 1 / 3');
  await expect(page.locator('.ring-clock')).toHaveText('25:00');
  await expect(page.locator('.primary-btn')).toHaveText('시작');
  await page.setViewportSize({ width: 300, height: 520 });
  await reset.scrollIntoViewIfNeeded();
  await expect(reset).toBeInViewport();
  await reset.click();
  await confirmation.getByRole('button', { name: '취소', exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('full reset during a rest returns to first focus without adding rest to records', async ({ page }) => {
  const data = initialData();
  const timer = data.timers.find(t => t.kind === 'pomodoro')!;
  Object.assign(timer, { phase: 'long', round: 4 });
  data.activeId = timer.id;
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
  await page.goto('/');
  await expect(page.locator('.dots')).toContainText('작업 4 / 4');
  await page.getByRole('button', { name: '완전 초기화', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '완전 초기화', exact: true }).click();
  await expect(page.locator('.dots')).toContainText('작업 1 / 4');
  await expect(page.getByRole('button', { name: '집중 25분', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await readStoredData(page))?.timers.find(t => t.id === timer.id)?.round).toBe(0);
  expect((await readStoredData(page))?.sessions).toEqual([]);
});

for (const workCount of [4, 12]) {
  test(`compact pomodoro controls fit without scrolling with ${workCount} work rounds`, async ({ page }, testInfo) => {
    const data = initialData();
    data.settings.longEvery = workCount;
    await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
    await page.goto('/');
    await page.waitForSelector('.pomodoro-details');
    await page.evaluate(() => document.documentElement.classList.add('touch'));
    await page.addStyleTag({ content: '.titlebar { display: flex !important; height: 42px; min-height: 42px; }' });
    for (const [width, height] of [[300, 520], [320, 600], [350, 650], [360, 760]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => document.fonts.ready);
      const details = page.locator('.pomodoro-details');
      expect(await details.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
      expect(await details.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await expect(page.locator('.tomato')).toHaveCount(workCount);
      for (const button of await details.getByRole('button').all()) {
        expect((await button.boundingBox())!.height).toBeLessThanOrEqual(22);
        await expect(button).toBeInViewport({ ratio: .999 });
        expect(await button.evaluate(el => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })).toBe(true);
        expect(await button.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      }
      await page.screenshot({ path: testInfo.outputPath(`compact-${workCount}-${width}x${height}.png`) });
    }
  });
}
