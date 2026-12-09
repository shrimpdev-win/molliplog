import { expect, test } from '@playwright/test';
import { initialData } from '../../src/state/defaults';
import { MIN } from '../../src/lib/time';
import { acceptConfirm, readStoredData } from './persistence-helpers';

test('one records screen offers simple periods, a weekly overview and same-screen drill-down', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await page.clock.setFixedTime(new Date('2026-11-05T12:00:00+09:00'));
  const data = initialData();
  data.sessions = [2, 5].map((day, index) => {
    const start = Date.parse(`2026-11-0${day}T10:00:00+09:00`);
    return { id: `week-${day}`, name: index ? '화면 정리' : '기획 정리', projectId: index ? 'p-dev' : 'p-plan', kind: 'manual' as const,
      start, end: start + (index + 1) * 10 * MIN, duration: (index + 1) * 10 * MIN, segments: [{ start, end: start + (index + 1) * 10 * MIN }] };
  });
  await page.addInitScript(value => localStorage.setItem('molliplog:data:v1', JSON.stringify(value)), data);
  await page.goto('/#stats');
  await expect(page).toHaveURL(/#log$/);
  await expect(page.locator('.tabbar button')).toHaveText(['타이머', '기록', '설정']);
  await expect(page.locator('.record-total')).toHaveText('30분');
  await expect(page.locator('.record-analysis')).toHaveCount(0);
  await expect(page.getByRole('searchbox')).toHaveCount(0);
  await expect(page.locator('.record-tools')).not.toHaveAttribute('open');
  await page.getByRole('button', { name: '이번 주', exact: true }).click();
  await expect(page.locator('.record-week-day')).toHaveCount(7);
  await expect(page.locator('.record-total')).toHaveText('30분');
  expect(await page.locator('.page').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('records-week-360.png') });
  await page.getByRole('button', { name: /11월 2일.*10분.*기록 보기/ }).click();
  await expect(page.locator('.record-total')).toHaveText('10분');
  await expect(page.locator('.log-row')).toHaveCount(1);
  await expect(page.locator('.log-row')).toContainText('기획 정리');
  await page.getByRole('button', { name: '오늘', exact: true }).click();
  await expect(page.locator('.record-total')).toHaveText('20분');
  await page.getByRole('button', { name: '이번 달', exact: true }).click();
  await page.locator('.record-analysis-toggle > summary').click();
  await expect(page.locator('.cal-h')).toHaveText(['월', '화', '수', '목', '금', '토', '일']);
  await page.getByRole('button', { name: /11월 2일.*원본 기록 보기/ }).click();
  await expect(page.locator('.record-analysis')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '활동 내역', exact: true })).toBeFocused();
  await expect(page.locator('.record-total')).toHaveText('10분');
  await expect(page).toHaveURL(/#log$/);
});

test('adding, editing and undoing deletion keep the visible total in sync', async ({ page }) => {
  await page.goto('/#log');
  await expect(page.locator('.record-total')).toHaveText('0분');
  await page.getByRole('button', { name: '기록 추가', exact: true }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('한 일', { exact: true }).fill('자료 정리');
  await dialog.getByLabel('길이(분)', { exact: true }).fill('10');
  await dialog.getByRole('button', { name: '추가', exact: true }).click();
  await expect(page.locator('.record-total')).toHaveText('10분');
  await page.getByRole('button', { name: '자료 정리 기록 편집', exact: true }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('길이(분)', { exact: true }).fill('20');
  await dialog.getByRole('button', { name: '저장', exact: true }).click();
  await acceptConfirm(page);
  await expect(page.locator('.record-total')).toHaveText('20분');
  await expect.poll(async () => (await readStoredData(page))?.sessions[0]?.duration).toBe(20 * MIN);
  await page.getByRole('button', { name: '자료 정리 기록 지우기', exact: true }).click();
  await expect(page.locator('.record-total')).toHaveText('0분');
  await page.getByRole('button', { name: '되돌리기', exact: true }).click();
  await expect(page.locator('.record-total')).toHaveText('20분');
  await expect.poll(async () => (await readStoredData(page))?.sessions.length).toBe(1);
  await page.reload();
  await expect(page.locator('.record-total')).toHaveText('20분');
});

test('daily totals span all result pages and changing filters returns to the first page', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-05T12:00:00+09:00'));
  const data = initialData();
  const start = Date.parse('2026-11-05T08:00:00+09:00');
  data.sessions = Array.from({ length: 65 }, (_, index) => ({ id: `row-${index}`, name: `작업 ${index}`, projectId: 'p-dev', kind: 'manual' as const,
    start: start + index * MIN, end: start + (index + 1) * MIN, duration: MIN }));
  await page.addInitScript(value => localStorage.setItem('molliplog:data:v1', JSON.stringify(value)), data);
  await page.goto('/#log');
  await expect(page.locator('.log-row')).toHaveCount(50);
  await expect(page.locator('.day-group h2')).toContainText('1시간 5분');
  await page.getByRole('button', { name: '다음 기록', exact: true }).click();
  await expect(page.locator('.log-row')).toHaveCount(15);
  await expect(page.locator('.day-group h2')).toContainText('1시간 5분');
  await page.getByRole('button', { name: /^기록 찾기/ }).click();
  await page.getByRole('searchbox', { name: '작업 이름·메모·태그 검색' }).fill('작업 6');
  await expect(page.locator('.log-row')).toHaveCount(6);
  await expect(page.locator('.record-total')).toHaveText('6분');
  await expect(page.locator('.result-pagination')).toHaveCount(0);
  await page.getByRole('button', { name: '검색 초기화', exact: true }).click();
  await expect(page.locator('.result-pagination')).toContainText('1 / 2');
  await expect(page.locator('.log-row')).toHaveCount(50);
});
