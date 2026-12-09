import { expect, test } from '@playwright/test';
import { initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';
import { HOUR } from '../../src/lib/time';
import { E2E_EVIDENCE_DIR } from './environment';
import { mkdir } from 'node:fs/promises';

test('360px records, synchronization settings and timeline layouts fit and produce review screenshots', async ({ page }) => {
  await mkdir(E2E_EVIDENCE_DIR, { recursive: true });
  const from = Date.parse('2026-10-27T00:00:00+09:00');
  await page.setViewportSize({ width: 360, height: 800 });
  await page.clock.setFixedTime(from + 12 * HOUR);
  const data = initialData();
  data.tasks = [{ id: 'task-review', name: '고객사 디자인 제안서 작성과 개발 범위 검토', projectId: 'p-dev', day: '2026-10-27', targetMin: 90, targetPomodoros: 0, done: false },
    { id: 'task-focus', name: '오후 집중 작업', projectId: 'p-plan', day: '2026-10-27', targetMin: 0, targetPomodoros: 3, done: false }];
  data.sessions = [{ id: 'segments', name: '기획서 작성', projectId: 'p-dev', kind: 'stopwatch', start: from + 9 * HOUR,
    end: from + 11 * HOUR, duration: 1.5 * HOUR,
    segments: [{ start: from + 9 * HOUR, end: from + 10 * HOUR }, { start: from + 10.5 * HOUR, end: from + 11 * HOUR }] },
    { id: 'parallel', name: '디자인 검토', projectId: 'p-plan', kind: 'manual', start: from + 9.5 * HOUR, end: from + 10.5 * HOUR, duration: HOUR,
      segments: [{ start: from + 9.5 * HOUR, end: from + 10.5 * HOUR }] }];
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
  // 가짜 구글 로그인과 긴 계정 이름으로 동기화 칸이 360px 안에 들어가는지 본다
  await page.addInitScript(() => {
    localStorage.setItem('molliplog:test-google', JSON.stringify({ webClientId: 'layout-client', endpoints: { api: 'https://drive.test/drive/v3', upload: 'https://drive.test/upload/drive/v3' } }));
    (window as unknown as { google: unknown }).google = { accounts: { oauth2: {
      initTokenClient: (options: { callback: (response: object) => void }) => ({ requestAccessToken: () => setTimeout(() => options.callback({ access_token: 'layout-token', expires_in: 3600 })) }),
    } } };
  });
  await page.route('https://drive.test/**', (route) => route.fulfill({
    headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization', 'Content-Type': 'application/json' },
    body: JSON.stringify({ user: { emailAddress: 'a-very-long-google-account-name.for-layout@example.test' } }),
  }));
  await page.goto('/#log');
  await expect(page.getByRole('heading', { name: '기록', exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const fits = async () => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.locator('.page').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  };
  await fits();
  await page.screenshot({ path: `${E2E_EVIDENCE_DIR}/v2-records-mobile.png` });
  await page.locator('.tabbar').getByRole('button', { name: '설정', exact: true }).click();
  await page.getByRole('heading', { name: '구글 드라이브 동기화', exact: true }).scrollIntoViewIfNeeded();
  await page.getByRole('button', { name: '구글로 로그인', exact: true }).click();
  await expect(page.getByText('a-very-long-google-account-name.for-layout@example.test', { exact: true })).toBeVisible();
  await fits();
  await page.screenshot({ path: `${E2E_EVIDENCE_DIR}/v2-settings-mobile.png` });
  await page.locator('.tabbar').getByRole('button', { name: '기록', exact: true }).click();
  await page.locator('.record-tools > summary').click();
  await page.getByRole('button', { name: '하루 타임라인', exact: true }).click();
  await expect(page.locator('.timeline-session')).toHaveCount(3);
  await page.locator('.timeline').evaluate((element) => {
    const scroll = element.closest('.page')!;
    scroll.scrollTop += element.getBoundingClientRect().top - scroll.getBoundingClientRect().top + 7 * 44 - 50;
  });
  await fits();
  await page.screenshot({ path: `${E2E_EVIDENCE_DIR}/v2-timeline-mobile.png` });
});
