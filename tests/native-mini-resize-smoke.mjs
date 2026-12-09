import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { chromium, expect } from '@playwright/test';

const root = process.cwd();
const keyboardOnly = process.argv.includes('--keyboard');
const binary = path.resolve(process.env.MOLLIPLOG_SMOKE_BINARY ?? path.join(root, 'src-tauri/target/debug/molliplog.exe'));
fs.mkdirSync(path.join(root, '.design-review'), { recursive: true });
const profile = fs.mkdtempSync(path.join(root, '.design-review/native-mini-resize-'));
const server = createServer();
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
await new Promise(resolve => server.close(resolve));
const environment = { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile, MOLLIPLOG_TEST_DATA_DIR: path.join(profile, 'native-data'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1` };
let app, browser, page;
const report = { profile, mode: keyboardOnly ? 'keyboard' : 'pointer', checks: [], errors: [] };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const layouts = { classic: ['슬림 바', 280, 72], balanced: ['가로 카드', 348, 112], companion: ['캐릭터 카드', 320, 176] };
const MINI_SCALE_MIN = 50;
const MINI_SCALE_MAX = 200;
const MINI_SCALE_DEFAULT = 100;
const check = (name, details = {}) => { report.checks.push({ name, ...details }); console.log(name); };
const invoke = (command, args = {}) => page.evaluate(({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args), { command, args });
const readData = async () => JSON.parse(await invoke('records_read_raw')).current.data;
const handle = () => page.getByRole('separator', { name: '미니 창 크기 조절' });
const expectedCap = (width, height) => page.evaluate(({ width, height, max, fallback }) => {
  const fit = Math.floor(Math.min(window.screen.availWidth * .9 / width, window.screen.availHeight * .9 / height) * 100);
  return Math.min(max, Math.max(fallback, fit));
}, { width, height, max: MINI_SCALE_MAX, fallback: MINI_SCALE_DEFAULT });
async function launch() {
  app = spawn(binary, [], { windowsHide: true, stdio: 'ignore', env: environment });
  for (let i = 0; i < 150; i++) {
    if (app.exitCode !== null) throw new Error(`App exited: ${app.exitCode}`);
    try { if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) break; } catch {}
    await pause(200);
  }
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const context = browser.contexts()[0];
  page = context.pages()[0] ?? await context.waitForEvent('page');
  page.on('pageerror', e => report.errors.push(e.message));
  await page.waitForSelector('.project-control, .mini-resize-handle', { timeout: 30000 });
}
async function quit() {
  await invoke('plugin:event|emit', { event: 'native-action', payload: 'quit' }).catch(() => {});
  await expect.poll(() => app.exitCode, { timeout: 15000 }).not.toBeNull();
  await browser.close(); browser = null;
  for (let i = 0; i < 50; i++) {
    try { await fetch(`http://127.0.0.1:${port}/json/version`); }
    catch { break; }
    await pause(100);
  }
}
async function drag(dx, dy) {
  const percent = Number(await handle().getAttribute('aria-valuenow'));
  const dpi = await invoke('plugin:window|scale_factor', { label: 'main' });
  const horizontal = await handle().evaluate(element => element.classList.contains('horizontal'));
  // Visual handle stays 18px square inside the scaled container at right/bottom 2px * scale.
  const cornerInset = Math.round((9 + 2 * percent / 100) * dpi);
  const helper = spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-File', path.join(root, 'tests/fixtures/resize-window.ps1'),
    '-TargetProcessId', String(app.pid), '-ExpectedExecutablePath', binary, '-Direction', horizontal ? 'East' : 'SouthEast', '-DeltaX', String(dx), '-DeltaY', String(dy), '-CornerInset', String(cornerInset)], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let error = ''; helper.stderr.on('data', data => { error += data; });
  const code = await new Promise(resolve => helper.once('exit', resolve));
  if (code !== 0) throw new Error(error || `Resize helper: ${code}`);
}
async function verify(layout) {
  const [, width, height] = layouts[layout];
  const percent = Number(await handle().getAttribute('aria-valuenow'));
  await expect.poll(async () => page.evaluate(({ width, height, percent }) => Math.max(Math.abs(innerWidth - width * percent / 100), Math.abs(innerHeight - height * percent / 100)), { width, height, percent })).toBeLessThanOrEqual(1);
  const rect = await page.locator('.mini-proportional').boundingBox();
  assert.ok(Math.abs(rect.width - width * percent / 100) < .1);
  assert.ok(Math.abs(rect.height - height * percent / 100) < .1);
  await expect.poll(async () => (await readData()).settings.miniScale).toBe(percent);
  return percent;
}
try {
  await launch();
  const { BaseDirectory } = await import('@tauri-apps/api/path');
  const directory = await invoke('plugin:path|resolve_directory', { directory: BaseDirectory.AppData });
  assert.ok(path.resolve(directory).startsWith(path.resolve(profile) + path.sep));
  await page.locator('.tabbar').getByRole('button', { name: '설정', exact: true }).click();
  await page.locator('#settings-h').waitFor();
  await page.getByRole('group', { name: '시작 모드', exact: true }).getByRole('button', { name: '미니 모드', exact: true }).click();
  await page.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
  await expect(handle()).toBeVisible();
  const dpi = await invoke('plugin:window|scale_factor', { label: 'main' });
  let companionCap = MINI_SCALE_DEFAULT;
  for (const [layout, [label, width, height]] of Object.entries(layouts)) {
    await page.getByRole('button', { name: '미니 모드 설정', exact: true }).click();
    await page.getByRole('group', { name: '미니 모드 디자인', exact: true }).getByRole('button', { name: label, exact: true }).click();
    const cap = await expectedCap(width, height);
    assert.ok(cap >= MINI_SCALE_DEFAULT && cap <= MINI_SCALE_MAX, `Expected cap in [${MINI_SCALE_DEFAULT}, ${MINI_SCALE_MAX}], got ${cap}`);
    if (layout === 'companion') companionCap = cap;
    await handle().focus();
    await handle().press('Home');
    await expect(handle()).toHaveAttribute('aria-valuenow', String(MINI_SCALE_MIN));
    await handle().press('End');
    await expect(handle()).toHaveAttribute('aria-valuenow', String(cap));
    assert.equal(await verify(layout), cap);
    await invoke('plugin:window|set_position', { label: 'main', value: { Physical: { x: 20, y: 20 } } });
    if (keyboardOnly) {
      if (layout !== 'companion') {
        await handle().focus(); await handle().press('ArrowUp');
        await expect(handle()).toHaveAttribute('aria-valuenow', String(cap));
        assert.equal(await verify(layout), cap);
        check(`${layout}: vertical arrow leaves horizontal bar size unchanged`, { cap });
      }
      await handle().focus();
      for (let step = 1; step <= 3; step++) {
        await handle().press('ArrowLeft');
        await expect(handle()).toHaveAttribute('aria-valuenow', String(cap - step * 5));
      }
      const percent = await verify(layout);
      assert.equal(percent, cap - 15);
      check(`${layout}: keyboard resize preserves proportions`, { percent, cap, dpi });
      await handle().focus(); await handle().press('Home');
      await expect(handle()).toHaveAttribute('aria-valuenow', String(MINI_SCALE_MIN));
      assert.equal(await verify(layout), MINI_SCALE_MIN);
      await page.screenshot({ path: path.join(profile, `${layout}-50.png`) });
      await page.getByRole('button', { name: '시작', exact: true }).click();
      await page.getByRole('button', { name: '일시정지', exact: true }).click();
      await handle().focus(); await handle().press('End');
      await expect(handle()).toHaveAttribute('aria-valuenow', String(cap));
      const restored = await verify(layout);
      assert.equal(restored, cap);
      assert.ok(restored >= MINI_SCALE_MIN && restored <= cap);
      check(`${layout}: minimum (${MINI_SCALE_MIN}%) and screen-capped maximum (${cap}%) enforced`, { cap });
    } else {
      if (layout !== 'companion') {
        await drag(0, Math.round(25 * dpi));
        assert.equal(await verify(layout), cap);
        check(`${layout}: vertical dragging leaves the size unchanged`, { cap });
      }
      await drag(-Math.round(width * dpi * .15), layout === 'companion' ? -Math.round(height * dpi * .15) : 0);
      const percent = await verify(layout);
      assert.ok(percent >= cap - 16 && percent <= cap - 14, `Expected about ${cap - 15}%, got ${percent}`);
      check(`${layout}: real mouse drag preserves proportions`, { percent, cap, dpi });
      const shrinkRatio = (percent - 35) / 100;
      await drag(-Math.round(width * dpi * shrinkRatio), -Math.round(height * dpi * shrinkRatio));
      assert.equal(await verify(layout), MINI_SCALE_MIN);
      await page.screenshot({ path: path.join(profile, `${layout}-50.png`) });
      await page.getByRole('button', { name: '시작', exact: true }).click();
      await page.getByRole('button', { name: '일시정지', exact: true }).click();
      const growRatio = (cap - 35) / 100;
      await drag(Math.round(width * dpi * growRatio), Math.round(height * dpi * growRatio));
      const restored = await verify(layout);
      assert.equal(restored, cap);
      assert.ok(restored >= MINI_SCALE_MIN && restored <= cap);
      check(`${layout}: minimum (${MINI_SCALE_MIN}%) and screen-capped maximum (${cap}%) enforced`, { cap });
    }
  }
  if (keyboardOnly) {
    const steps = companionCap === 120 ? 5 : 4;
    await handle().focus();
    for (let step = 1; step <= steps; step++) {
      await handle().press('ArrowLeft');
      await expect(handle()).toHaveAttribute('aria-valuenow', String(companionCap - step * 5));
    }
  } else {
    const drop = Math.abs(companionCap - 120) <= 2 ? .25 : .2;
    await drag(-Math.round(320 * dpi * drop), -Math.round(176 * dpi * drop));
  }
  const savedPercent = await verify('companion');
  assert.ok(savedPercent >= MINI_SCALE_MIN && savedPercent <= companionCap && savedPercent !== MINI_SCALE_DEFAULT,
    `Expected persisted non-default scale within [${MINI_SCALE_MIN}, ${companionCap}], got ${savedPercent}`);
  await quit();
  await launch();
  assert.equal(await verify('companion'), savedPercent);
  check('saved dimensions restored after quitting and relaunching', { savedPercent });
  await page.getByRole('button', { name: '큰 창으로', exact: true }).click();
  await expect(page.locator('.project-control')).toBeVisible();
  check('normal window restored');
  assert.equal(report.errors.length, 0);
  await quit();
  report.ok = true;
} catch (error) { report.ok = false; report.failure = String(error.stack ?? error); process.exitCode = 1; }
finally {
  await browser?.close();
  if (app && app.exitCode === null) app.kill();
  fs.writeFileSync(path.join(root, '.design-review/native-mini-resize-smoke.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
