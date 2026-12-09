import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';
import { MIN } from '../../src/lib/time';
import type { Data } from '../../src/state/types';
import { acceptConfirm } from './persistence-helpers';

async function seed(page: Page, data: Data) {
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
}

async function backup(page: Page): Promise<Data> {
  await page.locator('.rail').getByRole('button', { name: '설정', exact: true }).click();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: '백업 내보내기', exact: true }).click();
  return JSON.parse(await readFile((await (await downloaded).path())!, 'utf8')) as Data;
}

test('L M work on focused buttons while Space and L leave hidden timers alone', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-27T10:00:00+09:00') });
  const data = initialData();
  data.activeId = data.timers[1].id;
  await seed(page, data);
  await page.goto('/');
  await page.locator('.primary-btn').click();
  await page.clock.fastForward(2000);
  await page.keyboard.press('l');
  await expect(page.locator('.sw-sub')).toContainText('랩 1개');
  await page.keyboard.press('m');
  await expect(page.locator('.mini')).toBeVisible();
  await page.getByRole('button', { name: '일시정지', exact: true }).focus();
  await page.keyboard.press('m');
  await expect(page.locator('.mini')).toHaveCount(0);
  await page.locator('.rail').getByRole('button', { name: '설정', exact: true }).click();
  await page.keyboard.press('n');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
  await page.keyboard.press('Space');
  await page.keyboard.press('l');
  await page.locator('.rail').getByRole('button', { name: '타이머', exact: true }).click();
  await expect(page.locator('.primary-btn')).toHaveText('일시정지');
  await expect(page.locator('.sw-sub')).toContainText('랩 1개');
});

test('zero-duration paused stopwatch remains resettable and paused laps are labelled correctly', async ({ page }) => {
  const now = Date.parse('2026-10-27T10:00:00+09:00');
  await page.clock.setFixedTime(now);
  const data = initialData();
  const timer = data.timers[1];
  data.activeId = timer.id;
  timer.sessionStart = now;
  await seed(page, data);
  await page.goto('/');
  await page.locator('.project-control .icon-btn').click();
  await page.getByRole('dialog').getByRole('button', { name: '초기화', exact: true }).click();
  await expect(page.locator('.sw-sub')).toContainText('시작하면');
  await page.locator('.primary-btn').click();
  await page.clock.setFixedTime(now + 2 * MIN);
  await page.getByRole('button', { name: '랩 기록', exact: true }).click();
  await page.locator('.primary-btn').click();
  await expect(page.locator('.laps .current .lap-status')).toHaveText('일시정지');
});

test('modal keeps storage recovery actions reachable by mouse and keyboard', async ({ page }) => {
  await page.addInitScript((key) => localStorage.setItem(key, '{broken'), STORAGE_KEY);
  await page.goto('/');
  await page.locator('.project-control .icon-btn').click();
  const dialog = page.getByRole('dialog');
  await expect(page.locator('#root')).toHaveJSProperty('inert', true);
  await expect(page.locator('body > .toasts')).toHaveJSProperty('inert', false);
  await dialog.getByRole('button', { name: '완료', exact: true }).focus();
  await page.keyboard.press('Tab');
  const downloadButton = page.getByRole('button', { name: '현재 데이터 백업', exact: true });
  await expect(downloadButton).toBeFocused();
  const downloaded = page.waitForEvent('download');
  await downloadButton.click();
  expect((await downloaded).suggestedFilename()).toBe('molliplog-unsaved-backup.json');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('zero countdown cannot start and an untouched fractional goal is preserved', async ({ page }) => {
  const data = initialData();
  data.settings.dailyGoalMin = 100;
  data.timers[2].duration = 0;
  await seed(page, data);
  await page.goto('/');
  await page.getByLabel('프로젝트', { exact: true }).selectOption('p-etc');
  await expect(page.locator('.project-control option:checked')).toHaveText('타이머');
  await expect(page.locator('.primary-btn')).toBeDisabled();
  await page.locator('.tv-mini').click();
  await expect(page.getByRole('button', { name: '시작', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '큰 창으로', exact: true }).click();
  await page.locator('.project-control .icon-btn').click();
  const projectDialog = page.getByRole('dialog', { name: '타이머 프로젝트 설정' });
  await projectDialog.getByLabel('타이머 시간(분)', { exact: true }).fill('15');
  await projectDialog.getByRole('button', { name: '완료', exact: true }).click();
  await expect(projectDialog).toHaveCount(0);
  await page.locator('.project-control .icon-btn').click();
  await projectDialog.getByLabel('타이머 시간(분)', { exact: true }).fill('0');
  await projectDialog.getByRole('button', { name: '완료', exact: true }).click();
  await expect(projectDialog.getByRole('alert')).toContainText('1~1440');
  await expect(projectDialog).toBeVisible();
  await projectDialog.getByRole('button', { name: '취소', exact: true }).click();
  await acceptConfirm(page);
  await expect(projectDialog).toHaveCount(0);
  await page.locator('.rail').getByRole('button', { name: '설정', exact: true }).click();
  const goal = page.getByLabel('하루 목표', { exact: true });
  await expect(goal).toHaveValue('1.67');
  await goal.focus();
  await page.keyboard.press('Tab');
  await page.getByRole('button', { name: '프로젝트 추가', exact: true }).click();
  await expect(page.getByRole('textbox', { name: /새 프로젝트 프로젝트 이름/ })).toBeFocused();
  expect((await backup(page)).settings.dailyGoalMin).toBe(100);
});

test('reset offers undo, break changes need no discard warning, and manual long break has no completed tomatoes', async ({ page }) => {
  const now = Date.parse('2026-10-27T10:00:00+09:00');
  await page.clock.setFixedTime(now);
  const data = initialData();
  const timer = data.timers[0];
  timer.elapsed = 2 * MIN;
  timer.sessionStart = now - 2 * MIN;
  timer.segments = [{ start: timer.sessionStart, end: now }];
  await seed(page, data);
  await page.goto('/');
  await page.getByRole('button', { name: '현재 단계 초기화', exact: true }).click();
  await expect(page.locator('.ring-clock')).toHaveText('25:00');
  await page.getByRole('button', { name: '되돌리기', exact: true }).click();
  await expect(page.locator('.ring-clock')).toHaveText('23:00');
  await page.getByRole('button', { name: '긴 휴식 15분', exact: true }).click();
  await acceptConfirm(page);
  await expect(page.locator('.tomato.done')).toHaveCount(0);
  await page.locator('.primary-btn').click();
  await page.clock.setFixedTime(now + 2 * MIN);
  await page.locator('.primary-btn').click();
  await page.getByRole('button', { name: '짧은 휴식 5분', exact: true }).click();
  await expect(page.getByRole('button', { name: '짧은 휴식 5분', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
});

test('current stats follow midnight and night hour, historical selections stay fixed', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-27T23:59:00+09:00') });
  await page.goto('/#stats');
  await page.getByRole('button', { name: '오늘', exact: true }).click();
  await page.locator('.record-analysis-toggle > summary').click();
  await expect(page.locator('.range-label')).toContainText('2026-10-27');
  await expect(page.locator('.bar-col').filter({ has: page.locator('.bar-fill.cur') })).toHaveAttribute('data-tip', /23시/);
  await expect(page.locator('.grid-line')).toHaveText(['0', '1분', '2분']);
  await page.clock.fastForward(61_000);
  await expect(page.locator('.range-label')).toContainText('2026-10-28');
  await expect(page.locator('.bar-col').filter({ has: page.locator('.bar-fill.cur') })).toHaveAttribute('data-tip', /0시/);
  await page.getByRole('button', { name: '이전 기간', exact: true }).click();
  await page.clock.fastForward(24 * 60 * MIN);
  await expect(page.locator('.range-label')).toContainText('2026-10-27');
});

test('stats count overlapping sessions, show sub-minute breakdowns, and drill down calendar dates', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-10-28T23:00:00+09:00'));
  const data = initialData();
  const overnightStart = Date.parse('2026-10-27T23:00:00+09:00');
  data.sessions = [
    { id: 'overnight', name: '자정 작업', kind: 'stopwatch', projectId: 'p-dev', start: overnightStart, end: overnightStart + 120 * MIN, duration: 120 * MIN },
    ...[26, 27, 28].map((day, index) => {
      const start = new Date(`2026-10-${day}T10:00:00+09:00`).getTime();
      return { id: `short-${day}`, name: '짧은 작업', kind: index === 0 ? 'pomodoro' as const : 'manual' as const,
        projectId: 'p-plan', start, end: start + 30_000, duration: 30_000 };
    }),
  ];
  await seed(page, data);
  await page.goto('/#stats');
  await page.locator('.record-analysis-toggle > summary').click();
  await expect(page.locator('.kpi').filter({ has: page.locator('.kpi-label', { hasText: /^완료 집중$/ }) }).locator('.kpi-value')).toHaveText('1회');
  await page.getByRole('button', { name: '오늘', exact: true }).click();
  await expect(page.locator('.record-summary-head')).toContainText('기록 2개');
  await expect(page.locator('.breakdown')).toContainText('뽀모도로');
  await expect(page.locator('.breakdown')).toContainText('1분 미만');
  await page.getByRole('button', { name: '이번 달', exact: true }).click();
  const day = page.getByRole('button', { name: /10월 26일.*원본 기록 보기/ });
  await day.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: '기록', exact: true })).toBeVisible();
  await expect(page.locator('.range-label')).toContainText('2026-10-26');
  await expect(page.locator('.log-row')).toHaveCount(1);
});

test('record metadata edits preserve precise segments and timing edits rebuild only that record', async ({ page }) => {
  const data = initialData();
  const start = Date.parse('2026-10-27T10:00:05+09:00');
  const segments = [{ start, end: start + 30_000 }, { start: start + 60 * MIN, end: start + 60 * MIN + 35_000 }];
  data.sessions = [{ id: 'editable', name: '원래 작업', projectId: 'p-dev', kind: 'stopwatch', start, end: segments[1].end, duration: 65_000, segments }];
  await seed(page, data);
  await page.goto('/#log');
  await page.getByRole('button', { name: '원래 작업 기록 편집', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: '기록 편집' });
  await dialog.getByLabel('한 일', { exact: true }).fill('수정된 작업');
  await dialog.getByLabel('프로젝트', { exact: true }).selectOption('p-plan');
  await dialog.getByRole('button', { name: '저장', exact: true }).click();
  const metadata = (await backup(page)).sessions[0];
  expect(metadata).toMatchObject({ name: '수정된 작업', projectId: 'p-plan', kind: 'stopwatch', duration: 65_000, start, segments });
  await page.locator('.rail').getByRole('button', { name: '기록', exact: true }).click();
  await page.getByRole('button', { name: '수정된 작업 기록 편집', exact: true }).click();
  dialog = page.getByRole('dialog', { name: '기록 편집' });
  await dialog.getByLabel('길이(분)', { exact: true }).fill('2');
  await dialog.getByRole('button', { name: '저장', exact: true }).click();
  await acceptConfirm(page);
  expect((await backup(page)).sessions[0]).toMatchObject({ kind: 'stopwatch', duration: 2 * MIN, start, end: start + 2 * MIN, segments: [{ start, end: start + 2 * MIN }] });
});
