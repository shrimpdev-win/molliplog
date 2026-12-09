import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { chromium, expect } from '@playwright/test';

const root = process.cwd();
fs.mkdirSync(path.join(root, '.design-review'), { recursive: true });
const profile = fs.mkdtempSync(path.join(root, '.design-review/native-program-profile-'));
const report = { profile, checks: [], errors: [] };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const port = createServer();
await new Promise(resolve => port.listen(0, '127.0.0.1', resolve));
const debugPort = port.address().port;
await new Promise(resolve => port.close(resolve));
const binary = process.env.MOLLIPLOG_SMOKE_BINARY ?? path.join(root, 'src-tauri/target/debug/molliplog.exe');
const environment = { ...process.env,
    WEBVIEW2_USER_DATA_FOLDER: profile, MOLLIPLOG_TEST_DATA_DIR: path.join(profile, 'native-data'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debugPort} --remote-debugging-address=127.0.0.1`,
};
const app = spawn(binary, [], {
  windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: environment,
});
app.stderr.on('data', data => { report.stderr = (report.stderr ?? '') + data; });
let browser;
const helpers = [];
async function focusApp() {
  const duplicate = spawn(binary, [], { windowsHide: true, stdio: 'ignore', env: environment });
  try {
    await Promise.race([new Promise(resolve => duplicate.once('exit', resolve)), pause(5000)]);
  } finally { if (duplicate.exitCode === null) duplicate.kill(); }
}
async function externalWindow() {
  const control = path.join(profile, `window-${helpers.length}.txt`);
  const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-WindowStyle', 'Hidden', '-File',
    path.join(root, 'tests/fixtures/program-window.ps1'), '-ControlFile', control], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.on('data', data => { report.helperErrors = (report.helperErrors ?? '') + data; });
  const helper = { child, control }; helpers.push(helper);
  await expect.poll(() => {
    if (child.exitCode !== null) throw new Error(`Foreground fixture exited before opening its window: ${child.exitCode}`);
    return fs.existsSync(control + '.ready');
  }, { timeout: 60000 }).toBe(true);
  return helper;
}
function check(name, pass, details) {
  report.checks.push({ name, pass, ...details });
  if (!pass) throw new Error(name);
}
try {
  let ready = false;
  for (let i = 0; i < 150; i++) {
    if (app.exitCode !== null) throw new Error(`App exited: ${app.exitCode}`);
    try { ready = (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).ok; } catch {}
    if (ready) break;
    await pause(200);
  }
  if (!ready) throw new Error('Native CDP unavailable');
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
  const page = browser.contexts()[0].pages()[0];
  page.on('pageerror', error => report.errors.push(error.message));
  await page.waitForSelector('.app', { timeout: 30000 });
  const invoke = (cmd, args = {}) => page.evaluate(({ cmd, args }) => window.__TAURI_INTERNALS__.invoke(cmd, args), { cmd, args });
  // Refuse any non-isolated native storage before editing through the UI.
  const { BaseDirectory } = await import('@tauri-apps/api/path');
  const directory = await invoke('plugin:path|resolve_directory', { directory: BaseDirectory.AppData });
  check('native profile is isolated', path.resolve(directory).startsWith(path.resolve(profile) + path.sep));
  const stored = () => {
    const nativeData = path.join(profile, 'native-data');
    if (!fs.existsSync(nativeData)) return null;
    for (const name of fs.readdirSync(nativeData, { recursive: true })) {
      if (!name.endsWith(path.join('records', 'current.json'))) continue;
      try { return JSON.parse(fs.readFileSync(path.join(nativeData, name), 'utf8')).current.data; } catch {}
    }
    return null;
  };
  const timer = () => { const data = stored(); return data?.timers.find(t => t.id === data.activeId); };
  await page.evaluate(() => {
    window.programSmokeInputs = [];
    document.addEventListener('click', event => {
      const target = event.target.closest?.('button, select');
      if (target) window.programSmokeInputs.push({ at: Date.now(), target: target.getAttribute('aria-label') ?? target.textContent });
    }, true);
  });
  await page.locator('.project-control .icon-btn').click();
  await page.getByLabel('실행 파일 이름 직접 입력', { exact: true }).fill('molliplog-unopened-test.exe');
  await page.locator('.program-manual').getByRole('button', { name: '추가', exact: true }).click();
  await page.getByRole('button', { name: '프로그램 추가', exact: true }).click();
  await expect(page.getByLabel('측정할 프로그램 2', { exact: true })).toHaveValue('');
  await page.getByLabel('실행 파일 이름 직접 입력', { exact: true }).fill('powershell.exe');
  await page.locator('.program-manual').getByRole('button', { name: '추가', exact: true }).click();
  await expect(page.getByLabel('측정할 프로그램', { exact: true })).toHaveValue('molliplog-unopened-test.exe');
  await expect(page.getByLabel('측정할 프로그램 2', { exact: true })).toHaveValue('powershell.exe');
  await page.locator('.project-program-settings').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(profile, 'settings.png') });
  await page.getByRole('button', { name: '완료', exact: true }).click();
  await page.locator('.primary-btn').click();
  await expect(page.locator('.tv-body .bubble')).toHaveText('프로그램 대기');
  const first = await externalWindow();
  await expect.poll(async () => {
    const list = await invoke('list_running_programs');
    report.programCount = list.length;
    return list.some(p => p.executable.toLowerCase() === 'powershell.exe');
  }, { timeout: 60000 }).toBe(true);
  await expect.poll(() => timer()?.elapsed ?? 0, { timeout: 20000 }).toBeGreaterThan(1500);
  check('second registered foreground program increases elapsed time', timer().programGate.active, { elapsed: timer().elapsed });
  fs.writeFileSync(first.control, 'hide');
  await focusApp();
  await expect.poll(() => timer()?.programGate?.active, { timeout: 10000 }).toBe(false);
  const stoppedAt = timer().elapsed;
  await pause(2000);
  check('different foreground window does not count', timer().elapsed === stoppedAt, { elapsed: timer().elapsed });
  await page.screenshot({ path: path.join(profile, 'waiting.png') });
  const second = await externalWindow();
  await expect.poll(() => timer()?.elapsed ?? 0, { timeout: 20000 }).toBeGreaterThan(stoppedAt + 1000);
  check('returning to the program resumes automatically', timer().running && timer().programGate.active);
  const beforeHidden = timer().elapsed;
  await invoke('plugin:window|hide', { label: 'main' });
  await pause(2500);
  fs.writeFileSync(second.control, 'hide');
  await focusApp();
  await expect.poll(() => timer()?.elapsed ?? 0, { timeout: 10000 }).toBeGreaterThan(beforeHidden + 1000);
  check('hidden app retains foreground work', timer().elapsed > beforeHidden + 1000);
  report.beforePause = timer();
  await expect(page.locator('.primary-btn')).toHaveText('일시정지');
  await page.locator('.primary-btn').click();
  await expect.poll(() => timer()?.running).toBe(false);
  const pausedAt = timer().elapsed;
  await externalWindow();
  await pause(4000);
  report.pauseInputs = await page.evaluate(() => window.programSmokeInputs);
  check('manual pause stays paused while target is foreground', timer().elapsed === pausedAt && !timer().running,
    { pausedAt, actual: timer() });
  await page.reload();
  await page.waitForSelector('.app');
  check('program list and measured intervals survive reload', stored().projects.some(p => JSON.stringify(p.focusPrograms) === JSON.stringify(['molliplog-unopened-test.exe', 'powershell.exe'])) && timer().elapsed === pausedAt);
  check('no page errors', report.errors.length === 0);
} catch (error) {
  report.failure = String(error.stack ?? error); process.exitCode = 1;
} finally {
  for (const helper of helpers) fs.writeFileSync(helper.control, 'close');
  await pause(500);
  for (const { child } of helpers) if (child.exitCode === null) child.kill();
  await browser?.close();
  if (app.exitCode === null) app.kill();
  fs.writeFileSync(path.join(root, '.design-review/native-program-smoke.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
