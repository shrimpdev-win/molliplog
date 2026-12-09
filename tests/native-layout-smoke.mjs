import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import { BaseDirectory } from '@tauri-apps/api/path';

// Run only after building embedded assets with the opt-in review-profile feature.
// An explicit executable avoids accidentally testing an old or ordinary release.
if (!process.env.MOLLIPLOG_SMOKE_BINARY) throw new Error('Set MOLLIPLOG_SMOKE_BINARY to the newly built review-profile executable.');
const binary = path.resolve(process.env.MOLLIPLOG_SMOKE_BINARY);
await fs.access(binary);
const output = path.resolve(process.env.AUDIT_OUTPUT_DIR ?? 'output/native-smoke/layout');
await fs.mkdir(output, { recursive: true });
const profile = await fs.mkdtemp(path.join(output, 'native-layout-profile-'));
const runId = path.basename(profile).slice('native-layout-profile-'.length);
const reportFile = path.join(output, `native-layout-${runId}.json`);
const inside = target => {
  const resolved = path.resolve(target);
  const relative = path.relative(profile, resolved);
  if (!relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) {
    throw new Error(`Path escaped the fresh native layout profile: ${resolved}`);
  }
  return resolved;
};
const nativeData = inside(path.join(profile, 'native-data'));
const webview = inside(path.join(profile, 'webview'));
await fs.mkdir(nativeData);
await fs.mkdir(webview);
const probe = net.createServer();
await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
const port = probe.address().port;
await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const report = { started: new Date().toISOString(), binary, profile, port, checks: [], screens: [], pageErrors: [] };
let app, browser, page, spawnError, duplicate;
const childEnvironment = {
  ...process.env,
  MOLLIPLOG_TEST_DATA_DIR: nativeData,
  WEBVIEW2_USER_DATA_FOLDER: webview,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`,
};
let step = 'launch isolated native app';
const record = (name, detail) => report.checks.push({ name, pass: true, ...(detail === undefined ? {} : { detail }) });
const invoke = (command, args = {}) => page.evaluate(({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args), { command, args });
const windowCommand = (command, args = {}) => invoke(`plugin:window|${command}`, { label: 'main', ...args });
const geometry = async () => {
  const [size, scale, maximized, maximizable, minimized, pinned] = await Promise.all([
    windowCommand('inner_size'), windowCommand('scale_factor'), windowCommand('is_maximized'),
    windowCommand('is_maximizable'), windowCommand('is_minimized'), windowCommand('is_always_on_top'),
  ]);
  return { width: size.width / scale, height: size.height / scale, maximized, maximizable, minimized, pinned };
};
const setBounds = async (width, height) => {
  await windowCommand('set_size', { value: { Logical: { width, height } } });
  await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight]), { timeout: 10_000 }).toEqual([width, height]);
};

try {
  app = spawn(binary, [], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: childEnvironment });
  app.once('error', error => { spawnError = error; });
  app.stderr.on('data', chunk => { report.stderr = (report.stderr ?? '') + String(chunk); });
  report.pid = app.pid;
  let connected = false;
  for (let attempt = 0; attempt < 120; attempt++) {
    if (spawnError) throw spawnError;
    if (app.exitCode !== null) throw new Error(`Native app exited before CDP startup: ${app.exitCode}`);
    try { if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) { connected = true; break; } } catch { /* Startup retry. */ }
    await sleep(200);
  }
  if (!connected) throw new Error('Isolated WebView did not expose its loopback CDP endpoint.');
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const context = browser.contexts()[0];
  page = context.pages()[0] ?? await context.waitForEvent('page');
  page.on('pageerror', error => report.pageErrors.push(error.message));
  await expect(page.locator('.app')).toBeVisible({ timeout: 30_000 });

  // Validate both the lexical boundary and actual directory before any UI mutation.
  step = 'native AppData belongs to this fresh profile';
  report.appData = await invoke('plugin:path|resolve_directory', { directory: BaseDirectory.AppData });
  inside(report.appData);
  expect((await fs.realpath(report.appData)).toLowerCase()).toBe((await fs.realpath(nativeData)).toLowerCase());
  record(step, report.appData);
  report.url = page.url();
  report.scripts = await page.locator('script[src]').evaluateAll(nodes => nodes.map(node => node.src));
  await page.evaluate(() => document.fonts.ready);
  await windowCommand('unmaximize');
  await windowCommand('set_position', { value: { Logical: { x: 20, y: 20 } } });

  for (const [width, height] of [[300, 520], [300, 760], [360, 520], [360, 760]]) {
    step = `titlebar controls remain visible and clickable at ${width}x${height}px`;
    await setBounds(width, height);
    const titlebar = page.locator('.titlebar.native-titlebar');
    await expect(titlebar).toBeVisible();
    for (const label of ['항상 위에 고정', '미니 모드', '최소화', '닫기']) {
      const button = titlebar.getByRole('button', { name: label, exact: true });
      await expect(button).toBeVisible();
      await expect(button).toBeEnabled();
      expect(await button.evaluate(element => {
        const rect = element.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return rect.width >= 30 && rect.height >= 30 && rect.left >= 0 && rect.top >= 0
          && rect.right <= innerWidth && rect.bottom <= innerHeight && !!hit && element.contains(hit);
      })).toBe(true);
    }
    await expect(titlebar.getByRole('button', { name: '최대화', exact: true })).toHaveCount(0);
    const screen = await page.evaluate(() => ({
      width: innerWidth, height: innerHeight,
      titlebar: getComputedStyle(document.querySelector('.titlebar')).display,
      controls: [...document.querySelectorAll('.titlebar button')].map(button => {
        const rect = button.getBoundingClientRect();
        return { label: button.getAttribute('aria-label'), left: rect.left, top: rect.top, width: rect.width, height: rect.height };
      }),
    }));
    record(step, screen.controls);
    step = `usable titlebar drag region remains at ${width}x${height}px`;
    const drag = await titlebar.locator('.tb-left[data-tauri-drag-region]').evaluate(element => {
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return { width: rect.width, height: rect.height, top: rect.top, left: rect.left,
        exposed: !!hit?.closest('[data-tauri-drag-region]') && !hit?.closest('button') };
    });
    expect(drag.width).toBeGreaterThanOrEqual(24);
    expect(drag.height).toBeGreaterThanOrEqual(24);
    expect(drag.exposed).toBe(true);
    record(step, drag);
    screen.screenshot = path.join(output, `native-layout-${runId}-${width}x${height}.png`);
    await page.screenshot({ path: screen.screenshot });
    report.screens.push(screen);
  }

  await setBounds(360, 760);
  step = '360px minimize button minimizes the actual native window';
  await page.locator('.titlebar').getByRole('button', { name: '최소화', exact: true }).click();
  await expect.poll(() => windowCommand('is_minimized'), { timeout: 10_000 }).toBe(true);
  record(step);
  step = 'native restore returns the minimized 360px window';
  // The app intentionally does not expose restore/show/focus through WebView
  // IPC. Reopening this exact isolated executable exercises its existing
  // single-instance restore path, also covered by native-smoke.mjs.
  expect(app.exitCode).toBeNull();
  duplicate = spawn(binary, [], { windowsHide: true, stdio: 'ignore', env: childEnvironment });
  const duplicateCode = await Promise.race([
    new Promise((resolve, reject) => { duplicate.once('exit', resolve); duplicate.once('error', reject); }),
    sleep(15_000).then(() => { throw new Error('Isolated second instance did not exit after restoring the original window.'); }),
  ]);
  expect(duplicateCode).toBe(0);
  expect(app.exitCode).toBeNull();
  expect(page.isClosed()).toBe(false);
  expect((await fs.realpath(await invoke('plugin:path|resolve_directory', { directory: BaseDirectory.AppData }))).toLowerCase())
    .toBe((await fs.realpath(nativeData)).toLowerCase());
  report.restore = { originalPid: app.pid, duplicatePid: duplicate.pid, duplicateExitCode: duplicateCode, appData: nativeData };
  await expect.poll(() => windowCommand('is_minimized')).toBe(false);
  await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([360, 760]);
  await expect(page.locator('.native-titlebar')).toBeVisible();
  record(step, await geometry());
  step = 'compact native window is not maximizable and omits the maximize button';
  expect(await windowCommand('is_maximizable')).toBe(false);
  expect(await windowCommand('is_maximized')).toBe(false);
  await expect(page.locator('.titlebar').getByRole('button', { name: '최대화', exact: true })).toHaveCount(0);
  record(step, await geometry());

  step = '360px mini button opens the native 320x176 mini window';
  await page.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
  await expect(page.locator('.mini:not(.preview)')).toBeVisible();
  await expect.poll(async () => { const value = await geometry(); return [value.width, value.height, value.pinned]; }).toEqual([320, 176, true]);
  record(step, await geometry());
  step = 'mini expand button restores the 360px titlebar and bounds';
  await page.getByRole('button', { name: '큰 창으로', exact: true }).click();
  await expect(page.locator('.native-titlebar')).toBeVisible();
  await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([360, 760]);
  record(step, await geometry());

  step = 'a normal UI record is durable before closing the narrow window';
  await page.locator('.tabbar').getByRole('button', { name: '기록', exact: true }).click();
  await page.getByRole('button', { name: '기록 추가', exact: true }).click();
  const sentinel = `native-layout-${runId}`;
  await page.getByRole('dialog').getByLabel('한 일', { exact: true }).fill(sentinel);
  await page.getByRole('dialog').getByRole('button', { name: '추가', exact: true }).click();
  await expect(page.locator('.save-status')).toContainText('기기에 저장됨');
  const primary = inside(path.join(nativeData, 'records', 'current.json'));
  await expect.poll(async () => {
    try { return JSON.parse(await fs.readFile(primary, 'utf8')).current.data.sessions.some(row => row.name === sentinel); }
    catch { return false; }
  }, { timeout: 15_000 }).toBe(true);
  const saved = JSON.parse(await fs.readFile(primary, 'utf8')).current;
  expect(saved.data.settings.closeToTray).not.toBe(true);
  record(step, { revision: saved.revision, sentinel });
  step = 'saved 360px close button exits normally with the record retained';
  const exit = new Promise(resolve => app.once('exit', (code, signal) => resolve({ code, signal })));
  await page.locator('.titlebar').getByRole('button', { name: '닫기', exact: true }).click();
  report.exit = await Promise.race([exit, sleep(15_000).then(() => { throw new Error('Native close did not exit after saving.'); })]);
  expect(report.exit.code).toBe(0);
  expect(JSON.parse(await fs.readFile(primary, 'utf8')).current.data.sessions.some(row => row.name === sentinel)).toBe(true);
  record(step, report.exit);
  step = 'native layout and window operations produce no page errors';
  expect(report.pageErrors).toEqual([]);
  record(step);
  report.complete = true;
} catch (error) {
  report.checks.push({ name: step, pass: false });
  report.error = String(error.stack ?? error);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  if (duplicate?.exitCode === null) {
    const exited = new Promise(resolve => duplicate.once('exit', resolve));
    duplicate.kill();
    await Promise.race([exited, sleep(5000)]);
  }
  if (app?.exitCode === null) {
    const exited = new Promise(resolve => app.once('exit', resolve));
    app.kill();
    await Promise.race([exited, sleep(5000)]);
  }
  report.finished = new Date().toISOString();
  await fs.writeFile(reportFile, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ reportFile, passed: report.checks.filter(check => check.pass).length, complete: report.complete === true }));
}
