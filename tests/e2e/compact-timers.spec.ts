import { expect, test, type Page } from '@playwright/test';
import { initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';
import { readStoredData } from './persistence-helpers';

test('creating a project creates its own timer and the removed features stay absent', async ({ page }) => {
  await page.goto('/#settings');
  await expect(page.getByRole('heading', { name: '설정', exact: true })).toBeVisible();
  await expect(page.getByText('저장소 진단', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '할 일', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '프로젝트 추가', exact: true }).click();
  const input = page.getByRole('textbox', { name: /새 프로젝트 프로젝트 이름/ });
  await input.fill('개인 작업'); await input.press('Enter');
  await expect.poll(async () => (await readStoredData(page))?.projects.length).toBe(4);
  await expect.poll(async () => (await readStoredData(page))?.projects.some(p => p.name === '개인 작업')).toBe(true);
  const saved = (await readStoredData(page))!;
  expect(saved.timers).toHaveLength(4);
  const project = saved.projects.find(p => p.name === '개인 작업')!;
  expect(saved.timers.filter(t => t.projectId === project.id)).toHaveLength(1);
  await page.goto('/#tasks');
  await expect(page.locator('.project-control option:checked')).toHaveText('개인 작업');
  await expect(page.locator('.tasks-page')).toHaveCount(0);
});

async function seed(page: Page, data = initialData()) {
  await page.addInitScript(({ key, value }) => {
    if (!localStorage.getItem('project-mode-seed')) {
      localStorage.setItem(key, value); localStorage.setItem('project-mode-seed', 'yes');
    }
  }, { key: STORAGE_KEY, value: JSON.stringify(data) });
}

test('project settings open directly from settings and protect an unfinished edit', async ({ page }) => {
  await page.setViewportSize({ width: 300, height: 520 });
  await page.goto('/#settings');
  await page.getByRole('button', { name: '스탑워치 프로젝트 설정', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('프로젝트 이름', { exact: true }).fill('저장할 이름');
  await page.keyboard.press('Escape');
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('저장되지 않아요');
  await confirm.getByRole('button', { name: '취소', exact: true }).click();
  await expect(dialog.getByLabel('프로젝트 이름', { exact: true })).toHaveValue('저장할 이름');
  await dialog.getByRole('button', { name: '완료', exact: true }).click();
  await expect.poll(async () => (await readStoredData(page))?.projects[0].name).toBe('저장할 이름');
  await expect(page.getByRole('button', { name: '저장할 이름 프로젝트 설정', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: '저장할 이름 프로젝트 설정', exact: true })).toBeVisible();
});

test('countdown settings live in its project, retain work on changes, and keep the simple name', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await page.clock.install({ time: new Date('2026-11-05T10:00:00+09:00') });
  await page.clock.pauseAt(new Date('2026-11-05T10:00:01+09:00'));
  const data = initialData();
  data.timers[2].track = true; data.timers[2].name = '15분 타이머'; data.activeId = data.timers[2].id;
  await seed(page, data); await page.goto('/');
  await expect(page.locator('.project-control option:checked')).toHaveText('타이머');
  await expect(page.getByRole('group', { name: '시간 빠르게 정하기' })).toHaveCount(0);
  await page.getByRole('button', { name: '타이머 프로젝트 설정', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('측정 방식', { exact: true })).toHaveValue('countdown');
  await dialog.getByLabel('타이머 시간(분)', { exact: true }).fill('40');
  await page.screenshot({ path: testInfo.outputPath('project-countdown-settings.png') });
  await dialog.getByRole('button', { name: '완료', exact: true }).click();
  await expect(page.locator('.ring-clock')).toHaveText('40:00');
  await expect(page.locator('.project-control option:checked')).toHaveText('타이머');
  await page.locator('.primary-btn').click(); await page.clock.fastForward(20_000);
  await page.getByRole('button', { name: '타이머 프로젝트 설정', exact: true }).click();
  await dialog.getByLabel('타이머 시간(분)', { exact: true }).fill('0');
  await dialog.getByRole('button', { name: '완료', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('1~1440');
  await expect(dialog).toBeVisible();
  expect((await readStoredData(page))?.timers[2].duration).toBe(40 * 60_000);
  await dialog.getByLabel('타이머 시간(분)', { exact: true }).fill('25');
  await dialog.getByRole('button', { name: '완료', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.clock.runFor(400);
  await expect.poll(async () => (await readStoredData(page))?.timers[2].duration).toBe(25 * 60_000);
  expect((await readStoredData(page))?.sessions.map(s => s.duration)).toEqual([20_000]);
  await page.reload();
  await expect(page.locator('.ring-clock')).toHaveText('25:00');
  await expect(page.locator('.project-control option:checked')).toHaveText('타이머');
});

test('project modes and focus rules stay independent across main, mini, and reload', async ({ page }, testInfo) => {
  await seed(page); await page.setViewportSize({ width: 360, height: 760 }); await page.goto('/');
  const open = (name: string) => page.getByRole('button', { name: `${name} 프로젝트 설정`, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await open('뽀모도로');
  await dialog.getByLabel('집중(분)', { exact: true }).fill('10');
  await dialog.getByRole('checkbox', { name: '휴식 자동 시작', exact: true }).uncheck();
  await page.screenshot({ path: testInfo.outputPath('project-focus-settings.png') });
  await dialog.getByRole('button', { name: '완료', exact: true }).click();
  await expect(page.locator('.ring-clock')).toHaveText('10:00');
  const project = page.getByLabel('프로젝트', { exact: true });
  await project.selectOption('p-dev'); await open('스탑워치');
  await dialog.getByLabel('측정 방식', { exact: true }).selectOption('stopwatch');
  await dialog.getByRole('button', { name: '완료', exact: true }).click();
  await expect(page.locator('.sw-clock')).toHaveText('00:00');
  await page.locator('.tv-mini').click(); await expect(page.locator('.mini-clock')).toContainText('00:00');
  await page.getByRole('button', { name: '큰 창으로', exact: true }).click();
  await project.selectOption('p-plan');
  await expect(page.locator('.ring-clock')).toHaveText('10:00');
  await expect.poll(async () => { const saved = await readStoredData(page); return saved?.timers.find(t => t.id === saved.activeId)?.projectId; }).toBe('p-plan');
  await expect.poll(async () => (await readStoredData(page))?.projects.find(p => p.id === 'p-dev')?.timerKind).toBe('stopwatch');
  await page.reload(); await open('뽀모도로');
  await expect(dialog.getByLabel('측정 방식', { exact: true })).toHaveValue('pomodoro');
  await expect(dialog.getByLabel('집중(분)', { exact: true })).toHaveValue('10');
  await expect(dialog.getByRole('checkbox', { name: '휴식 자동 시작', exact: true })).not.toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await dialog.getByRole('button', { name: '완료', exact: true }).click();
  await page.goto('/#settings');
  await expect(page.locator('#timer-settings')).toHaveCount(0);
  await expect(page.getByLabel('측정 방식', { exact: true })).toHaveCount(0);
});
