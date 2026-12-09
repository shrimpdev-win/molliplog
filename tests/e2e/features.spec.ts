import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';
import { HOUR, MIN } from '../../src/lib/time';
import type { Data } from '../../src/state/types';
import { readStoredData } from './persistence-helpers';

async function seed(page: Page, data: Data) {
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
}

test('search and combined filters share their totals and CSV, including editable notes and tags', async ({ page }) => {
  const data = initialData();
  const start = Date.parse('2026-10-27T09:00:00+09:00');
  data.sessions = [
    { id: 'match', name: '고객 설계', note: '회의 피드백', tags: ['urgent'], kind: 'stopwatch', projectId: 'p-dev', start, end: start + 60 * MIN, duration: 60 * MIN },
    { id: 'excluded-project', name: '고객 설계', kind: 'stopwatch', projectId: 'p-plan', start, end: start + 60 * MIN, duration: 60 * MIN },
    { id: 'excluded-kind', name: '고객 설계', kind: 'manual', projectId: 'p-dev', start, end: start + 60 * MIN, duration: 60 * MIN },
  ];
  await seed(page, data);
  await page.goto('/#log');
  await page.getByRole('button', { name: /^기록 찾기/ }).click();
  const search = page.getByRole('searchbox', { name: '작업 이름·메모·태그 검색' });
  await search.fill('#urgent');
  await expect(page.locator('.log-row')).toHaveCount(1);
  await search.fill('고객');
  await page.locator('.filter-picker').filter({ hasText: '프로젝트' }).locator('summary').click();
  await page.getByRole('checkbox', { name: '스탑워치', exact: true }).check();
  await page.keyboard.press('Escape');
  await page.locator('.query-extra > summary').click();
  await page.locator('.filter-picker').filter({ hasText: '도구' }).locator('summary').click();
  await page.getByRole('checkbox', { name: '작업 기록', exact: true }).check();
  await page.getByLabel('조회 시작일', { exact: true }).fill('2026-10-27');
  await page.getByLabel('조회 종료일', { exact: true }).fill('2026-10-27');
  await expect(page.locator('.log-row')).toHaveCount(1);
  await expect(page.locator('.record-total')).toHaveText('1시간');
  await page.getByRole('button', { name: '고객 설계 기록 편집', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('회고 메모', { exact: true }).fill('=1+1');
  await dialog.getByLabel('태그', { exact: true }).fill('#urgent #review #review');
  await dialog.getByRole('button', { name: '저장', exact: true }).click();
  await expect(page.locator('.log-note')).toHaveText('=1+1');
  await page.getByRole('button', { name: 'CSV 형식 더 보기', exact: true }).click();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: '기록 CSV 저장', exact: true }).click();
  const csv = await readFile((await (await downloaded).path())!, 'utf8');
  expect(csv).toContain('"\'=1+1","#urgent #review"');
  expect(csv.trim().split('\r\n')).toHaveLength(2);
  await page.getByRole('button', { name: '검색 초기화', exact: true }).click();
  await expect(page.locator('.log-row')).toHaveCount(3);
});

test('timeline keeps pause gaps empty and drag creates a precisely positioned manual record', async ({ page }) => {
  const from = Date.parse('2026-10-27T00:00:00+09:00');
  await page.clock.setFixedTime(from + 12 * HOUR);
  const data = initialData();
  data.sessions = [{ id: 'split', name: '중간 휴식 작업', projectId: 'p-dev', kind: 'stopwatch', start: from + 9 * HOUR,
    end: from + 10.5 * HOUR, duration: HOUR, segments: [
      { start: from + 9 * HOUR, end: from + 9.5 * HOUR }, { start: from + 10 * HOUR, end: from + 10.5 * HOUR },
    ] }];
  await seed(page, data);
  await page.goto('/#log');
  await page.locator('.record-tools > summary').click();
  await page.getByRole('button', { name: '하루 타임라인', exact: true }).click();
  await expect(page.locator('.timeline-session')).toHaveCount(2);
  await expect(page.locator('.timeline-session').first()).toHaveAttribute('aria-label', /09:00부터 09:30/);
  await page.getByRole('button', { name: '8시에 15분 기록 추가', exact: true }).click();
  let dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('시작', { exact: true })).toHaveValue('08:00');
  await expect(dialog.getByLabel('길이(분)', { exact: true })).toHaveValue('15');
  await page.keyboard.press('Escape');
  // The day timeline scrolls inside its own box; bring 10–12시 into view.
  await page.locator('.timeline-scroll').evaluate((element) => {
    element.scrollIntoView({ block: 'start' });
    element.scrollTop = 10 * 44;
  });
  const bounds = (await page.locator('.timeline').boundingBox())!;
  await page.mouse.move(bounds.x + 90, bounds.y + bounds.height * 11 / 24);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 90, bounds.y + bounds.height * 11.5 / 24, { steps: 8 });
  await page.mouse.up();
  dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('시작', { exact: true })).toHaveValue('11:00');
  await expect(dialog.getByLabel('길이(분)', { exact: true })).toHaveValue('30');
  await dialog.getByLabel('한 일', { exact: true }).fill('드래그 작업');
  await dialog.getByRole('button', { name: '추가', exact: true }).click();
  await expect(page.locator('.timeline-session')).toHaveCount(3);
});

test('project time rules and Flow keep overtime until the user starts a break', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-27T10:00:00+09:00') });
  await page.goto('/');
  await page.getByLabel('프로젝트', { exact: true }).selectOption('p-dev');
  await page.getByRole('button', { name: '스탑워치 프로젝트 설정', exact: true }).click();
  const projectDialog = page.getByRole('dialog');
  await projectDialog.getByLabel('프로젝트 이름', { exact: true }).fill('초과 집중 검증');
  await projectDialog.getByLabel('측정 방식', { exact: true }).selectOption('pomodoro');
  await projectDialog.getByLabel('집중(분)', { exact: true }).fill('1');
  await projectDialog.getByLabel('짧은 휴식(분)', { exact: true }).fill('1');
  await projectDialog.getByLabel('긴 휴식(분)', { exact: true }).fill('30');
  await projectDialog.getByRole('checkbox', { name: /초과 집중/ }).check();
  await projectDialog.getByRole('button', { name: '완료', exact: true }).click();
  await page.locator('.primary-btn').click();
  await page.clock.fastForward(65_000);
  await expect(page.locator('.ring-clock')).toHaveText('+00:05');
  await expect(page.locator('.primary-btn')).toHaveText('일시정지');
  await page.getByRole('button', { name: '집중 마치고 휴식', exact: true }).click();
  await expect(page.getByRole('button', { name: '짧은 휴식 1분', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.primary-btn')).toHaveText('일시정지');
  await page.locator('.rail').getByRole('button', { name: '설정', exact: true }).click();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: '백업 내보내기', exact: true }).click();
  const data = JSON.parse(await readFile((await (await downloaded).path())!, 'utf8')) as Data;
  const session = data.sessions.find((item) => item.name === '초과 집중 검증');
  expect(session?.duration).toBeGreaterThanOrEqual(65_000);
  expect(session?.segments).toHaveLength(1);
  expect(data.projects.find(item => item.id === 'p-dev')?.timerRules).toMatchObject({ focusMin: 1, shortMin: 1, longMin: 30 });
});

test('focus sound settings persist and goal statistics remain available', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-10-28T12:00:00+09:00'));
  const data = initialData();
  data.settings.dailyGoalMin = 30;
  data.sessions = [26, 27, 28].map((day) => {
    const start = Date.parse(`2026-10-${day}T10:00:00+09:00`);
    return { id: `goal-${day}`, name: '목표 작업', projectId: 'p-dev', kind: 'pomodoro' as const,
      start, end: start + 30 * MIN, duration: 30 * MIN, segments: [{ start, end: start + 30 * MIN }] };
  });
  await seed(page, data);
  await page.goto('/#stats');
  await page.locator('.record-analysis-toggle > summary').click();
  const insights = page.getByRole('region', { name: '나의 몰입 인사이트' });
  await expect(insights).toContainText('목표 연속 달성3일');
  await expect(insights).toContainText('10–11시');
  await expect(insights.locator('.molly')).toBeVisible();
  await page.locator('.rail').getByRole('button', { name: '설정', exact: true }).click();
  await page.getByRole('combobox', { name: '집중 배경 소리', exact: true }).selectOption('rain');
  const volume = page.getByRole('slider', { name: /배경 소리 크기/ });
  await volume.focus();
  await page.keyboard.press('Home');
  for (let step = 0; step < 8; step++) await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await readStoredData(page))?.settings).toMatchObject({ focusSound: 'rain', focusVolume: 0.4 });
});

test('mini toast is compact and leaves every mini timer control clickable', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-27T10:00:00+09:00') });
  const data = initialData();
  data.activeId = data.timers[1].id;
  await seed(page, data);
  await page.goto('/');
  await page.locator('.primary-btn').click();
  await page.clock.fastForward(65_000);
  await page.getByRole('button', { name: '멈추고 기록에 저장', exact: true }).click();
  await page.keyboard.press('m');
  const notice = page.locator('.mini-inline-notice');
  await expect(notice).toContainText('기록에 저장했어요');
  const bounds = (await notice.boundingBox())!;
  expect(bounds.height).toBeLessThanOrEqual(64);
  const controlsAreClear = await page.locator('.mini').evaluate((element) => Array.from(element.querySelectorAll('button')).every((button) => {
    const bounds = button.getBoundingClientRect();
    return document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)?.closest('button') === button;
  }));
  expect(controlsAreClear).toBe(true);
});
