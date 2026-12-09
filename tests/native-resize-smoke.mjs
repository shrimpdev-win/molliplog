import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { chromium, expect } from '@playwright/test';

const root = process.cwd();
const profile = fs.mkdtempSync(path.join(root, '.design-review/native-resize-profile-'));
const report = { profile, checks: [], errors: [] };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const server = createServer();
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
await new Promise(resolve => server.close(resolve));
const app = spawn(path.join(root, 'src-tauri/target/debug/molliplog.exe'), [], { windowsHide: true, stdio: 'ignore', env: { ...process.env,
  WEBVIEW2_USER_DATA_FOLDER: profile, MOLLIPLOG_TEST_DATA_DIR: path.join(profile, 'native-data'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`,
} });
let browser;
function check(name, pass, details = {}) { report.checks.push({ name, pass, ...details }); if (!pass) throw new Error(name); }
async function drag(direction, dx, dy) {
  const helper = spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-File', path.join(root, 'tests/fixtures/resize-window.ps1'),
    '-TargetProcessId', String(app.pid), '-Direction', direction, '-DeltaX', String(dx), '-DeltaY', String(dy)], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let error = ''; helper.stderr.on('data', data => { error += data; });
  const code = await new Promise(resolve => helper.once('exit', resolve));
  if (code !== 0) throw new Error(error || `Resize helper: ${code}`);
}
try {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (app.exitCode !== null) throw new Error(`App exited: ${app.exitCode}`);
    try { if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) break; } catch {}
    await pause(200);
  }
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const page = browser.contexts()[0].pages()[0];
  page.on('pageerror', e => report.errors.push(e.message));
  await page.waitForSelector('.project-control', { timeout: 30000 });
  const invoke = (command, args = {}) => page.evaluate(({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args), { command, args });
  const { BaseDirectory } = await import('@tauri-apps/api/path');
  const directory = await invoke('plugin:path|resolve_directory', { directory: BaseDirectory.AppData });
  check('isolated native data', path.resolve(directory).startsWith(path.resolve(profile) + path.sep));
  await invoke('plugin:window|set_always_on_top', { label: 'main', value: true });
  const size = () => page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const setSize = async (width, height) => {
    await invoke('plugin:window|set_position', { label: 'main', value: { Physical: { x: 180, y: 80 } } });
    await invoke('plugin:window|set_size', { label: 'main', value: { Logical: { width, height } } });
    await expect.poll(size).toEqual({ width, height });
  };
  await expect(page.locator('.resize-handle')).toHaveCount(8);
  for (const direction of process.env.MOLLIPLOG_RESIZE_QUICK ? [] : ['North', 'South', 'East', 'West', 'NorthEast', 'NorthWest', 'SouthEast', 'SouthWest']) {
    await setSize(340, 640);
    const dx = direction.includes('East') ? -20 : direction.includes('West') ? 20 : 0;
    const dy = direction.includes('North') ? 30 : direction.includes('South') ? -30 : 0;
    await drag(direction, dx, dy);
    const after = await size();
    check(`${direction} edge drag`, (!dx || after.width < 340) && (!dy || after.height < 640), { after });
  }
  await setSize(340, 640); await drag('SouthEast', -300, -400);
  check('minimum normal size enforced', JSON.stringify(await size()) === JSON.stringify({ width: 300, height: 520 }), { size: await size() });
  for (const project of ['p-plan', 'p-dev', 'p-etc']) {
    await page.getByLabel('프로젝트', { exact: true }).selectOption(project);
    await expect(page.locator('.primary-btn')).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.tv-mini')).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: path.join(profile, `${project}-300x520.png`) });
    const boxes = await page.locator('.native-titlebar, .tv-head, .tv-body, .tv-foot, .ring, .controls, .dots').evaluateAll(els => els.map(el => ({ name: el.className, height: el.clientHeight, scroll: el.scrollHeight, y: el.getBoundingClientRect().y })));
    check(`minimum size has no overflow: ${project}`, await page.locator('.tv-body').evaluate(el => el.scrollHeight <= el.clientHeight + 1), { boxes });
  }
  await page.locator('.tv-mini').click(); await expect(page.locator('.mini')).toBeVisible();
  await page.getByRole('button', { name: '큰 창으로', exact: true }).click();
  await expect.poll(size).toEqual({ width: 300, height: 520 });
  await expect(page.locator('.resize-handle')).toHaveCount(8);
  check('mini restores compact normal dimensions', await page.locator('.resize-handle').count() === 8);
  // Leave enough space above the taskbar for the cursor to reach the maximum.
  await invoke('plugin:window|set_position', { label: 'main', value: { Physical: { x: 180, y: 0 } } });
  await drag('SouthEast', 400, 400);
  const maximum = await size();
  // Cursor travel is also limited by the monitor at the current Windows DPI.
  check('maximum normal size enforced', maximum.width === 360 && maximum.height > 520 && maximum.height <= 760,
    { size: maximum, display: await page.evaluate(() => ({ availableHeight: screen.availHeight, scale: devicePixelRatio })) });
  check('no page errors', report.errors.length === 0);
} catch (error) { report.failure = String(error.stack ?? error); process.exitCode = 1; }
finally {
  await browser?.close(); if (app.exitCode === null) app.kill();
  fs.writeFileSync(path.join(root, '.design-review/native-resize-smoke.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
