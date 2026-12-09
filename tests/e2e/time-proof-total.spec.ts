import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';
import { MIN } from '../../src/lib/time';
import type { Session } from '../../src/state/types';
import { readStoredData } from './persistence-helpers';

test('stopwatch exports optionally include the recorded laps and splits in newest-first order', async ({ page }, info) => {
  const data = initialData(), timer = data.timers.find(t => t.kind === 'stopwatch')!;
  const laps = [13239, 51942, 81559, 109621, 155560].map(seconds => seconds * 1000);
  Object.assign(timer, { laps, elapsed: laps[4], sessionStart: Date.now() - laps[4] });
  data.activeId = timer.id;
  data.projects.push({ id: 'second', name: '다른 스톱워치', color: '#123456', timerKind: 'stopwatch' });
  data.timers.push({ ...timer, id: 'second-timer', projectId: 'second', name: '다른 스톱워치' });
  await page.addInitScript(({ key, data }) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem(key, JSON.stringify(data)); sessionStorage.setItem('seeded', '1');
    }
    const rows: string[] = []; Object.assign(window, { drawnLapText: rows });
    const draw = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function(...args) {
      if (this.canvas.width === 1080 && args[2] > 1080) rows.push(args[0]);
      draw.apply(this, args);
    };
  }, { key: STORAGE_KEY, data });
  await page.setViewportSize({ width: 300, height: 520 });
  await page.goto('/#settings');
  const toggle = page.getByRole('checkbox', { name: '타임 인증에 랩 시간 포함' });
  await expect(page.locator('.capture-settings')).toBeVisible();
  await expect(toggle).toHaveCount(0);
  await page.locator('.tabbar button').first().click();
  const gear = page.locator('.project-control > .icon-btn');
  const done = page.getByRole('button', { name: '완료', exact: true });
  await gear.click();
  await expect(toggle).not.toBeChecked();
  for (const size of [{ width: 300, height: 520 }, { width: 360, height: 760 }]) {
    await page.setViewportSize(size);
    for (const colorScheme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme });
      await toggle.scrollIntoViewIfNeeded();
      await expect(toggle).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(size.width);
    }
  }
  await toggle.click();
  await done.click();
  await expect.poll(async () => (await readStoredData(page))?.projects.find(p => p.id === timer.projectId)?.captureStopwatchLaps).toBe(true);
  await page.reload();
  await gear.click();
  await expect(toggle).toBeChecked();
  await done.click();
  const capture = async (name: string) => {
    const pending = page.waitForEvent('download');
    await page.getByRole('button', { name: '타임 인증', exact: true }).click();
    const file = await pending;
    await file.saveAs(info.outputPath(name));
    return readFile((await file.path())!);
  };
  const withLaps = await capture('stopwatch-with-laps.png');
  expect(withLaps.readUInt32BE(16)).toBe(1080);
  expect(withLaps.readUInt32BE(20)).toBeGreaterThan(1080);
  const texts = await page.evaluate(() => (window as unknown as { drawnLapText: string[] }).drawnLapText);
  expect(texts).toEqual(['랩', '누적', '구간', '랩 5', '43:12:40', '12:45:39', '랩 4', '30:27:01', '7:47:42',
    '랩 3', '22:39:19', '8:13:37', '랩 2', '14:25:42', '10:45:03', '랩 1', '3:40:39', '3:40:39']);
  const project = page.getByLabel('프로젝트', { exact: true });
  await project.selectOption('second');
  await gear.click();
  await expect(toggle).not.toBeChecked();
  await done.click();
  expect((await capture('other-stopwatch.png')).readUInt32BE(20)).toBe(1080);
  await project.selectOption('p-plan');
  await gear.click();
  await expect(toggle).toHaveCount(0);
  await done.click();
  await project.selectOption(timer.projectId);
  await gear.click();
  await expect(toggle).toBeChecked();
  await toggle.click();
  await done.click();
  expect((await capture('stopwatch-without-laps.png')).readUInt32BE(20)).toBe(1080);
  expect((await readStoredData(page))?.timers.find(t => t.id === timer.id)?.laps).toEqual(laps);
});

test('a long lap list downloads in full across numbered PNGs', async ({ page }) => {
  const data = initialData(), timer = data.timers.find(t => t.kind === 'stopwatch')!;
  const elapsed = 81 * MIN;
  Object.assign(timer, { laps: Array.from({ length: 81 }, (_, i) => (i + 1) * MIN), elapsed, sessionStart: Date.now() - elapsed });
  data.activeId = timer.id; data.projects.find(p => p.id === timer.projectId)!.captureStopwatchLaps = true;
  await page.addInitScript(({ key, data }) => localStorage.setItem(key, JSON.stringify(data)), { key: STORAGE_KEY, data });
  await page.goto('/');
  const first = page.waitForEvent('download', item => item.suggestedFilename().endsWith('-1-of-2.png'));
  const second = page.waitForEvent('download', item => item.suggestedFilename().endsWith('-2-of-2.png'));
  await page.getByRole('button', { name: '타임 인증', exact: true }).click();
  for (const [download, rows] of [[await first, 80], [await second, 1]] as const) {
    const bytes = await readFile((await download.path())!);
    expect(bytes.readUInt32BE(20)).toBe(1080 + 104 + rows * 80);
  }
});

test('normal and mini PNGs show today focus total through a break and another round', async ({ page }, info) => {
  test.setTimeout(60_000);
  const now = new Date('2026-11-07T10:00:00+09:00').getTime();
  await page.clock.install({ time: now }); await page.clock.pauseAt(now);
  const data = initialData(), timer = data.timers[0];
  Object.assign(timer, { elapsed: 5 * MIN, sessionStart: now - 5 * MIN, segments: [{ start: now - 5 * MIN, end: now }] });
  const saved = (id: string, minutesAgo: number, minutes: number, extra: Partial<Session> = {}): Session => ({
    id, name: timer.name, projectId: timer.projectId, kind: 'pomodoro', start: now - minutesAgo * MIN,
    end: now - (minutesAgo - minutes) * MIN, duration: minutes * MIN, ...extra,
  });
  data.sessions = [saved('round-1', 90, 25), saved('round-2', 50, 25), saved('yesterday', 24 * 60, 25), saved('another-project', 30, 10, { projectId: 'p-dev' })];
  await page.addInitScript(({ key, data }) => {
    if (!localStorage.getItem('proof-seeded')) { localStorage.setItem(key, JSON.stringify(data)); localStorage.setItem('proof-seeded', 'yes'); }
    const texts: string[] = []; Object.assign(window, { proofTexts: texts });
    const draw = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function(text, x, y, maxWidth) {
      if (this.canvas.width === 1080 && this.canvas.height === 1080) texts.push(text);
      if (maxWidth === undefined) draw.call(this, text, x, y); else draw.call(this, text, x, y, maxWidth);
    };
  }, { key: STORAGE_KEY, data });
  await page.setViewportSize({ width: 360, height: 760 }); await page.goto('/');
  const capture = async (label: string, clock: string, filename: string) => {
    await page.evaluate(() => { (window as unknown as { proofTexts: string[] }).proofTexts.length = 0; });
    const download = page.waitForEvent('download'); await page.getByRole('button', { name: label, exact: true }).click();
    const file = await download, bytes = await readFile((await file.path())!);
    expect(bytes.readUInt32BE(16)).toBe(1080); expect(bytes.readUInt32BE(20)).toBe(1080);
    const texts = await page.evaluate(() => (window as unknown as { proofTexts: string[] }).proofTexts);
    expect(texts).toContain('오늘 집중 총합'); expect(texts).toContain(clock); expect(texts).toContain('뽀모도로');
    await file.saveAs(info.outputPath(filename));
  };
  await capture('타임 인증', '55:00', 'focus-total.png');
  // Finishing this phase saves its full 25 minutes, including the five already measured.
  await page.locator('.primary-btn').click(); await page.clock.fastForward(20 * MIN);
  await expect(page.getByRole('button', { name: '짧은 휴식 5분', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.toast')).toContainText('집중 끝');
  await page.clock.runFor(7_000);
  await expect(page.locator('.toast')).toHaveCount(0);
  await capture('타임 인증', '1:15:00', 'rest-keeps-focus-total.png');
  await page.clock.fastForward(2 * MIN); await page.locator('.tv-mini').click();
  await capture('타임 인증 캡처', '1:15:00', 'mini-rest-total.png');
  await expect(page.getByRole('button', { name: '일시정지', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '큰 창으로', exact: true }).click();
  await page.clock.fastForward(3 * MIN);
  await expect(page.locator('.toast')).toContainText('휴식 끝');
  await page.clock.runFor(7_000);
  await page.locator('.primary-btn').click(); await page.clock.fastForward(7 * MIN);
  await capture('타임 인증', '1:22:00', 'next-round-total.png');
  await expect(page.locator('.primary-btn')).toContainText('일시정지');
});
