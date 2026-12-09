import { expect, test, type Page } from '@playwright/test';
import { createTimer, initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';
import { readStoredData } from './persistence-helpers';

async function windowsPrograms(page: Page) {
  await page.route('**/src/lib/programTracking.ts*', route => route.fulfill({ contentType: 'application/javascript', body: `
    export const supportsProgramTracking = true;
    export const listRunningPrograms = async () => {
      if (window.programListFails) throw new Error('Unavailable');
      return [
        { executable: 'code.exe', title: 'Visual Studio Code' },
        { executable: 'Photoshop.exe', title: 'Adobe Photoshop' },
        { executable: 'chrome.exe', title: 'Chrome' }
      ];
    };
    export const configureProgramTracking = async programs => { window.programConfiguration = programs; };
    export const findWatchedProcesses = async () => {
      window.launchChecks = (window.launchChecks ?? 0) + 1;
      return window.watchedProcesses ?? [];
    };
    export const readProgramActivity = async since => {
      const through = Date.now(), executable = window.foregroundProgram ?? null;
      return { through, executable, segments: executable ? [{ start: since, end: through, executable }] : [] };
    };
  ` }));
  const data = initialData();
  data.projects[0].focusProgram = 'Code.exe';
  data.activeId = data.timers.find(timer => timer.projectId === data.projects[0].id)!.id;
  await page.addInitScript(({ key, value }) => {
    if (!localStorage.getItem('multiple-programs-seeded')) {
      localStorage.setItem(key, value); localStorage.setItem('multiple-programs-seeded', 'yes');
    }
  }, { key: STORAGE_KEY, value: JSON.stringify(data) });
}

test('launch starts an opted-in project once, even when a different project is selected', async ({ page }) => {
  await windowsPrograms(page);
  await page.goto('/');
  const settings = page.locator('.project-control .icon-btn');
  const monitor = page.getByRole('switch', { name: '프로그램 감시', exact: true });
  const auto = page.getByRole('switch', { name: '프로그램 실행 시 자동 시작' });
  const done = page.getByRole('button', { name: '완료', exact: true });
  await settings.click();
  await expect(monitor).toBeChecked();
  await expect(auto).not.toBeChecked();
  await auto.click();
  await done.click();
  await page.getByLabel('프로젝트', { exact: true }).selectOption('p-plan');
  await settings.click();
  await expect(auto).toBeDisabled();
  await done.click();
  const snapshot = async () => {
    const data = await readStoredData(page);
    return data?.timers.find(t => t.projectId === 'p-dev');
  };
  const processes = (pids: number[]) => page.evaluate(pids => {
    Object.assign(window, { watchedProcesses: pids.map(pid => ({ executable: 'CODE.EXE', pid })) });
  }, pids);
  await processes([101]);
  await expect.poll(snapshot).toMatchObject({ running: true, elapsed: 0, programGate: { active: false } });
  await expect(page.getByLabel('프로젝트', { exact: true })).toHaveValue('p-plan');
  await page.getByLabel('프로젝트', { exact: true }).selectOption('p-dev');
  await page.locator('.primary-btn').click();
  await processes([101, 102]);
  const checks = () => page.evaluate(() => (window as Window & { launchChecks?: number }).launchChecks ?? 0);
  const before = await checks();
  await expect.poll(checks).toBeGreaterThan(before + 1);
  await expect.poll(snapshot).toMatchObject({ running: false });
  await processes([201]);
  await expect.poll(snapshot).toMatchObject({ running: true });
  await settings.click();
  await monitor.click();
  await expect(auto).toBeDisabled();
  await expect(page.getByLabel('측정할 프로그램', { exact: true })).toHaveValue('Code.exe');
  await done.click();
  await page.locator('.primary-btn').click();
  await expect.poll(snapshot).toMatchObject({ running: false });
  await page.reload();
  await processes([301]);
  await settings.click();
  await expect(monitor).not.toBeChecked();
  await expect(auto).toBeDisabled();
  await expect.poll(snapshot).toMatchObject({ running: false });
  await monitor.click();
  await expect(auto).toBeChecked();
  await expect.poll(snapshot).toMatchObject({ running: true });
});

test('plus adds program rows, manual names append, duplicates are rejected and lists survive reload', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 300, height: 520 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await windowsPrograms(page);
  await page.goto('/');
  await page.locator('.project-control .icon-btn').click();
  const dialog = page.getByRole('dialog');
  const program = dialog.getByLabel('측정할 프로그램', { exact: true });
  const add = dialog.getByRole('button', { name: '프로그램 추가', exact: true });
  const storedPrograms = async () => (await readStoredData(page))?.projects[0].focusPrograms;
  await expect(program).toHaveValue('Code.exe');
  await add.click();
  const second = dialog.getByLabel('측정할 프로그램 2', { exact: true });
  await expect(second).toBeFocused();
  await expect(add).toBeDisabled();
  await expect(second.locator('option[value="code.exe"], option[value="Code.exe"]')).toHaveCount(0);
  await second.selectOption('Photoshop.exe');
  await expect.poll(storedPrograms).toEqual(['Code.exe', 'Photoshop.exe']);
  await expect(add).toBeEnabled();
  await add.click();
  await dialog.getByRole('button', { name: '프로그램 추가 취소', exact: true }).click();
  await expect(add).toBeFocused();
  await expect(dialog.locator('.program-selection-row')).toHaveCount(2);
  const manual = dialog.getByLabel('실행 파일 이름 직접 입력', { exact: true });
  await manual.fill('CODE.EXE');
  await dialog.locator('.program-manual').getByRole('button', { name: '추가', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveText('이미 등록된 프로그램이에요.');
  await expect.poll(storedPrograms).toEqual(['Code.exe', 'Photoshop.exe']);
  await manual.fill('C:\\invalid.exe');
  await dialog.locator('.program-manual').getByRole('button', { name: '추가', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('실행 파일 이름을 입력');
  await manual.fill('Blender.exe');
  await dialog.locator('.program-manual').getByRole('button', { name: '추가', exact: true }).click();
  await expect.poll(storedPrograms).toEqual(['Code.exe', 'Photoshop.exe', 'Blender.exe']);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('multiple-programs-300.png') });
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByRole('button', { name: '완료', exact: true }).click();
  await page.reload();
  await page.locator('.project-control .icon-btn').click();
  await expect(dialog.getByLabel('측정할 프로그램 3', { exact: true })).toHaveValue('Blender.exe');
  await page.evaluate(() => { Object.assign(window, { programListFails: true }); });
  await dialog.getByRole('button', { name: '실행 중인 프로그램 새로고침', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('프로그램 목록을 읽지 못했어요');
  await expect.poll(storedPrograms).toEqual(['Code.exe', 'Photoshop.exe', 'Blender.exe']);
  for (const name of ['Photoshop.exe', 'Code.exe', 'Blender.exe']) {
    await dialog.getByRole('button', { name: `${name} 제거`, exact: true }).click();
  }
  await expect.poll(storedPrograms).toEqual([]);
  await expect(program).toHaveValue('');
  await expect(dialog.locator('.program-selection-row')).toHaveCount(1);
  await expect(program).toBeFocused();
  await page.reload();
  await page.locator('.project-control .icon-btn').click();
  await expect(program).toHaveValue('');
});

test('monitor includes every selected executable and counts either app while preserving pause', async ({ page }) => {
  await windowsPrograms(page);
  await page.goto('/');
  await page.locator('.project-control .icon-btn').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '프로그램 추가', exact: true }).click();
  await dialog.getByLabel('측정할 프로그램 2', { exact: true }).selectOption('Photoshop.exe');
  await dialog.getByRole('button', { name: '완료', exact: true }).click();
  await page.clock.install();
  await page.clock.pauseAt(new Date());
  await page.locator('.primary-btn').click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { programConfiguration: string[] }).programConfiguration)).toEqual(['Code.exe', 'Photoshop.exe']);
  const elapsed = async () => {
    // Time is frozen between runFor calls. Flush accepted samples without relying
    // on a debounce that would otherwise require advancing that frozen clock.
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    const data = (await readStoredData(page))!;
    return data.timers.find(timer => timer.id === data.activeId)!.elapsed;
  };
  const foreground = (executable: string) => page.evaluate(executable => { Object.assign(window, { foregroundProgram: executable }); }, executable);
  await foreground('code.exe'); await page.clock.runFor(1500);
  await expect.poll(elapsed).toBeGreaterThan(0);
  const first = await elapsed();
  await foreground('PHOTOSHOP.EXE'); await page.clock.runFor(1500);
  await expect.poll(elapsed).toBeGreaterThan(first);
  await foreground('chrome.exe'); await page.clock.runFor(1500);
  await expect(page.locator('.sw-summary .timer-status')).toHaveText('프로그램 대기');
  // Let the debounced repository save catch up before comparing idle intervals.
  const both = await elapsed();
  expect(both).toBeGreaterThan(first);
  await page.clock.runFor(1500);
  expect(await elapsed()).toBe(both);
  await page.locator('.primary-btn').click();
  await foreground('Photoshop.exe'); await page.clock.runFor(1500);
  expect(await elapsed()).toBe(both);
});

test('program controls live only in each project dialog and stay independent', async ({ page }, testInfo) => {
  const data = initialData();
  data.projects.find(p => p.id === 'p-dev')!.focusProgram = 'Code.exe';
  data.projects.find(p => p.id === 'p-plan')!.focusProgram = 'Photoshop.exe';
  const timer = createTimer('stopwatch', '프로그램 집중', 'p-dev');
  data.timers = [timer]; data.activeId = timer.id;
  await page.addInitScript(({ key, value }) => {
    if (!localStorage.getItem('program-test-seeded')) {
      localStorage.setItem(key, value); localStorage.setItem('program-test-seeded', 'yes');
    }
  }, { key: STORAGE_KEY, value: JSON.stringify(data) });
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto('/');
  await page.locator('.primary-btn').click();
  await expect(page.locator('.sw-summary .timer-status')).toHaveText('프로그램 대기');
  await expect(page.locator('.recording-status, .program-status, .tv-shortcut')).toHaveCount(0);
  await expect.poll(async () => (await readStoredData(page))?.timers[0].programGate?.active).toBe(false);
  await page.locator('.tv-mini').click();
  await expect(page.locator('.mini')).toContainText('프로그램 대기');
  await page.getByRole('button', { name: '큰 창으로', exact: true }).click();
  await page.goto('/#settings');
  await expect(page.locator('.project-program-settings')).toHaveCount(0);
  await expect(page.getByLabel('측정할 프로그램', { exact: true })).toHaveCount(0);
  await page.goto('/');
  await page.getByRole('button', { name: '스탑워치 프로젝트 설정', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveAccessibleName('스탑워치 프로젝트 설정');
  const project = page.getByLabel('프로젝트', { exact: true });
  const program = page.getByLabel('측정할 프로그램', { exact: true });
  await expect(program).toHaveValue('Code.exe');
  await page.getByRole('button', { name: '완료', exact: true }).click();
  await project.selectOption('p-plan');
  await page.getByRole('button', { name: '뽀모도로 프로젝트 설정', exact: true }).click();
  await expect(program).toHaveValue('Photoshop.exe');
  await page.getByRole('button', { name: '완료', exact: true }).click();
  await project.selectOption('p-dev');
  await page.getByRole('button', { name: '스탑워치 프로젝트 설정', exact: true }).click();
  await expect(program).toHaveValue('Code.exe');
  await page.locator('.project-program-settings').scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('project-program-settings.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await program.selectOption('');
  await expect.poll(async () => (await readStoredData(page))?.projects.find(p => p.id === 'p-dev')?.focusProgram).toBeUndefined();
  await expect.poll(async () => (await readStoredData(page))?.timers[0].programGate).toBeUndefined();
  const stored = (await readStoredData(page))!;
  expect(stored.timers[0].elapsed).toBe(0);
  expect(stored.timers[0].running).toBe(true);
  expect(stored.projects.find(p => p.id === 'p-plan')?.focusProgram).toBe('Photoshop.exe');
  await page.reload();
  await page.getByRole('button', { name: '스탑워치 프로젝트 설정', exact: true }).click();
  await expect(program).toHaveValue('');
});

test('photo storage has its own settings entry and explains browser downloads', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto('/#settings');
  await page.getByRole('button', { name: '설정 항목 이동', exact: true }).click();
  await page.getByRole('dialog', { name: '설정 항목', exact: true }).getByRole('button', { name: '사진 저장', exact: true }).click();
  await expect(page.locator('#capture-settings')).toBeFocused();
  await expect(page.locator('.capture-settings')).toContainText('브라우저의 다운로드 설정');
  await expect(page.locator('.capture-settings')).toContainText('스크린샷 폴더');
  await expect(page.locator('.project-program-settings')).toHaveCount(0);
});
