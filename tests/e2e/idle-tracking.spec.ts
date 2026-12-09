import { expect, test, type Page } from '@playwright/test';
import { initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';
import { readStoredData } from './persistence-helpers';

async function setup(page: Page, windows = true, enabled = false) {
  if (windows) await page.route('**/src/lib/programTracking.ts*', route => route.fulfill({ contentType: 'application/javascript', body: `
    export const supportsProgramTracking = true;
    export const listRunningPrograms = async () => [];
    export const findWatchedProcesses = async () => [];
    export const configureProgramTracking = async (programs, idleTimeouts) => { window.idleTimeouts = idleTimeouts; };
    export const readProgramActivity = async since => {
      const through = Date.now(), active = window.inputActive !== false;
      return { through, executable: null, segments: [], idle: (window.idleTimeouts ?? []).map(timeoutMs => ({
        timeoutMs, active, segments: active ? [{ start: since, end: through }] : []
      })) };
    };
  ` }));
  const data = initialData();
  data.activeId = data.timers.find(t => t.projectId === 'p-dev')!.id;
  if (enabled) data.projects[0] = { ...data.projects[0], idlePause: true, idleTimeoutSec: 3 };
  await page.addInitScript(({ key, value }) => {
    if (!localStorage.getItem('idle-seeded')) {
      localStorage.setItem(key, value); localStorage.setItem('idle-seeded', 'yes');
    }
  }, { key: STORAGE_KEY, value: JSON.stringify(data) });
  await page.goto('/');
}

test('per-project idle switch saves timeout, defaults OFF, and survives reload at narrow width', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 300, height: 520 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await setup(page);
  const open = () => page.locator('.project-control .icon-btn').click();
  const toggle = page.getByRole('switch', { name: '무입력 자동 정지' });
  const seconds = page.getByRole('spinbutton', { name: '입력 없이 대기할 시간(초)', exact: true });
  await open();
  await expect(toggle).not.toBeChecked();
  await expect(seconds).toHaveCount(0);
  await toggle.click();
  await expect(seconds).toHaveValue('300');
  await seconds.fill('7');
  await page.locator('.project-idle-settings').scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('idle-settings-300.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: '완료', exact: true }).click();
  await expect.poll(async () => (await readStoredData(page))?.projects[0].idleTimeoutSec).toBe(7);
  await page.getByLabel('프로젝트', { exact: true }).selectOption('p-plan');
  await open(); await expect(toggle).not.toBeChecked();
  await page.getByRole('button', { name: '완료', exact: true }).click();
  await page.getByLabel('프로젝트', { exact: true }).selectOption('p-dev');
  await expect.poll(async () => {
    const data = await readStoredData(page);
    return data?.timers.find(t => t.id === data.activeId)?.projectId;
  }).toBe('p-dev');
  await page.reload(); await open();
  await expect(page.getByRole('dialog')).toHaveAccessibleName('스탑워치 프로젝트 설정');
  await expect(toggle).toBeChecked(); await expect(seconds).toHaveValue('7');
  await toggle.click();
  await page.getByRole('button', { name: '완료', exact: true }).click();
  await expect.poll(async () => (await readStoredData(page))?.projects[0].idlePause).toBe(false);
  await open(); await toggle.click(); await expect(seconds).toHaveValue('7');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('alertdialog')).toContainText('저장되지 않아요');
  await page.getByRole('alertdialog').getByRole('button', { name: '저장하지 않고 닫기' }).click();
  await open(); await expect(toggle).not.toBeChecked();
});

test('input waiting freezes elapsed time, new input resumes, and manual pause remains paused', async ({ page }) => {
  await setup(page, true, true);
  await page.clock.install({ time: new Date('2030-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2030-01-01T00:01:00Z'));
  await page.locator('.primary-btn').click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { idleTimeouts: number[] }).idleTimeouts)).toEqual([3000]);
  const elapsed = async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    const data = (await readStoredData(page))!;
    return data.timers.find(t => t.id === data.activeId)!.elapsed;
  };
  await page.clock.runFor(1500);
  const measured = await elapsed(); expect(measured).toBeGreaterThan(0);
  await page.evaluate(() => { Object.assign(window, { inputActive: false }); });
  await page.clock.runFor(1500);
  await expect(page.locator('.sw-summary .timer-status')).toHaveText('입력 대기');
  const stopped = await elapsed();
  await expect(page.locator('.save-status')).toContainText('기기에 저장됨');
  const savedStatus = await page.locator('.save-status').innerText();
  await page.clock.runFor(8000); expect(await elapsed()).toBe(stopped);
  await expect(page.locator('.save-status')).toHaveText(savedStatus);
  await page.evaluate(() => { Object.assign(window, { inputActive: true }); });
  await page.clock.runFor(1500); expect(await elapsed()).toBeGreaterThan(stopped);
  await page.locator('.primary-btn').click();
  const paused = await elapsed();
  await page.clock.runFor(2000); expect(await elapsed()).toBe(paused);
  await expect(page.locator('.primary-btn')).toHaveText('계속하기');
});

test('unsupported browsers explain the restriction and allow disabling a restored setting', async ({ page }) => {
  await setup(page, false, true);
  await page.locator('.project-control .icon-btn').click();
  const toggle = page.getByRole('switch', { name: '무입력 자동 정지' });
  await expect(toggle).toBeChecked(); await expect(toggle).toBeEnabled();
  await expect(page.locator('.project-idle-settings')).toContainText('Windows 앱에서 사용할 수 있어요');
  await toggle.click(); await expect(toggle).toBeDisabled();
  await page.getByRole('button', { name: '완료', exact: true }).click();
  await expect.poll(async () => (await readStoredData(page))?.projects[0].idlePause).toBe(false);
});
