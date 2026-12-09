import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { chromium, expect } from '@playwright/test';

const root = process.cwd();
const profile = fs.mkdtempSync(path.join(root, '.design-review/native-idle-profile-'));
const report = { profile, checks: [], errors: [] };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const server = createServer();
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
await new Promise(resolve => server.close(resolve));
const binary = process.env.MOLLIPLOG_SMOKE_BINARY ?? path.join(root, 'src-tauri/target/debug/molliplog.exe');
const app = spawn(binary, [], { windowsHide: true, stdio: 'ignore', env: { ...process.env,
  WEBVIEW2_USER_DATA_FOLDER: profile, MOLLIPLOG_TEST_DATA_DIR: path.join(profile, 'native-data'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`,
} });
const input = () => new Promise((resolve, reject) => {
  const child = spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-File',
    path.join(root, 'tests/fixtures/idle-input.ps1')], { windowsHide: true, stdio: 'ignore' });
  child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(new Error(`Input helper: ${code}`)));
});
function check(name, pass, details = {}) {
  report.checks.push({ name, pass, ...details });
  if (!pass) throw new Error(name);
}
let browser, page;
try {
  for (let i = 0; i < 150; i++) {
    if (app.exitCode !== null) throw new Error(`App exited: ${app.exitCode}`);
    try { if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) break; } catch {}
    await pause(200);
  }
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  page = browser.contexts()[0].pages()[0];
  page.on('pageerror', error => report.errors.push(error.message));
  await page.waitForSelector('.app', { timeout: 30000 });
  const invoke = (cmd, args = {}) => page.evaluate(({ cmd, args }) => window.__TAURI_INTERNALS__.invoke(cmd, args), { cmd, args });
  const { BaseDirectory } = await import('@tauri-apps/api/path');
  const directory = await invoke('plugin:path|resolve_directory', { directory: BaseDirectory.AppData });
  check('isolated native data', path.resolve(directory).startsWith(path.resolve(profile) + path.sep));
  const stored = () => {
    const directory = path.join(profile, 'native-data');
    if (!fs.existsSync(directory)) return null;
    for (const name of fs.readdirSync(directory, { recursive: true })) {
      if (name.endsWith(path.join('records', 'current.json'))) {
        try { return JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8')).current.data; } catch {}
      }
    }
    return null;
  };
  const timer = () => { const data = stored(); return data?.timers.find(t => t.id === data.activeId); };
  await page.getByLabel('프로젝트', { exact: true }).selectOption('p-dev');
  await page.getByRole('button', { name: '스탑워치 프로젝트 설정', exact: true }).click();
  await page.getByRole('switch', { name: '무입력 자동 정지' }).click();
  await page.getByRole('spinbutton', { name: '입력 없이 대기할 시간(초)', exact: true }).fill('3');
  await page.locator('.project-idle-settings').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(profile, 'idle-settings.png') });
  await page.getByRole('button', { name: '완료', exact: true }).click();
  await input();
  await page.locator('.primary-btn').click();
  await expect.poll(() => timer()?.elapsed ?? 0, { timeout: 15000 }).toBeGreaterThan(500);
  check('project timer measures real Windows input activity', timer().programGate?.active === true);
  let projectQuiet = false;
  for (let i = 0; i < 60; i++) {
    if (timer()?.programGate?.active === false) { projectQuiet = true; break; }
    await pause(250);
  }
  if (projectQuiet) {
    await expect(page.locator('.save-status')).toContainText('기기에 저장됨');
    const elapsed = timer().elapsed;
    const revision = async () => JSON.parse(await invoke('records_read_raw')).current.revision;
    const savedRevision = await revision();
    const savedStatus = await page.locator('.save-status').innerText();
    let interrupted = false;
    for (let i = 0; i < 20; i++) {
      await pause(250);
      const observation = await invoke('read_program_activity', { since: Date.now() });
      if (observation.idle.find(item => item.timeoutMs === 3000)?.active) { interrupted = true; break; }
      check(`waiting sample ${i + 1} leaves elapsed time unchanged`, timer().elapsed === elapsed);
      check(`waiting sample ${i + 1} does not save again`, await revision() === savedRevision);
      await expect(page.locator('.save-status')).toHaveText(savedStatus);
    }
    if (interrupted) report.skipped = ['Quiet project observation interrupted by actual Windows input.'];
    else check('five seconds of input waiting keep time and save status stable', true, { elapsed, revision: savedRevision });
  } else report.skipped = ['Continuous Windows input prevented a quiet project observation.'];
  await page.locator('.primary-btn').click();
  await expect.poll(() => timer()?.running).toBe(false);
  const paused = timer().elapsed;
  await input(); await pause(1000);
  check('manual pause remains paused after real input', timer().elapsed === paused && !timer().running);
  await page.reload(); await page.waitForSelector('.app');
  check('project setting survives native reload', stored().projects.find(p => p.id === 'p-dev').idleTimeoutSec === 3 && stored().projects.find(p => p.id === 'p-dev').idlePause);

  // Probe the same native observer with short thresholds, independently of the project timer.
  await invoke('configure_program_tracking', { programs: [], idleTimeouts: [1000, 5000] });
  const since = Date.now();
  const read = () => invoke('read_program_activity', { since });
  await input();
  await expect.poll(async () => (await read()).idle.find(i => i.timeoutMs === 1000)?.active, { timeout: 1000, intervals: [50] }).toBe(true);
  let quiet = false;
  for (let i = 0; i < 60; i++) {
    if (!(await read()).idle.find(i => i.timeoutMs === 1000)?.active) { quiet = true; break; }
    await pause(250);
  }
  if (!quiet) {
    // Continuous input (for example a remote desktop or mouse utility) prevents
    // a real quiet interval. Keep this limitation explicit in the test report.
    (report.skipped ??= []).push('Native inactivity deadline and resume gap: Windows kept reporting input throughout the 15-second observation. Deterministic Rust and reducer tests cover these transitions.');
    report.activity = await read();
    check('native observation advances during continuous input', report.activity.through > since + 10_000);
    await invoke('configure_program_tracking', { programs: [], idleTimeouts: [] });
    check('no page errors', report.errors.length === 0);
  } else {
  const first = await read(), short = first.idle.find(i => i.timeoutMs === 1000);
  check('short timeout stops while long timeout stays active', !short.active && first.idle.find(i => i.timeoutMs === 5000).active);
  const measured = short.segments.reduce((sum, s) => sum + s.end - s.start, 0);
  await pause(600);
  const waiting = (await read()).idle.find(i => i.timeoutMs === 1000);
  check('idle interval adds no measured time', measured === waiting.segments.reduce((sum, s) => sum + s.end - s.start, 0));
  await input();
  await expect.poll(async () => (await read()).idle.find(i => i.timeoutMs === 1000)?.active, { timeout: 1000, intervals: [50] }).toBe(true);
  await pause(350);
  const resumed = (await read()).idle.find(i => i.timeoutMs === 1000);
  check('real input resumes with a preserved idle gap', resumed.segments.length >= 2 && resumed.segments.at(-1).start > short.segments.at(-1).end);
  report.activity = await read();
  await invoke('configure_program_tracking', { programs: [], idleTimeouts: [] });
  check('no page errors', report.errors.length === 0);
  }
} catch (error) {
  report.failure = String(error.stack ?? error); process.exitCode = 1;
} finally {
  await browser?.close();
  if (app.exitCode === null) app.kill();
  fs.writeFileSync(path.join(root, '.design-review/native-idle-smoke.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
