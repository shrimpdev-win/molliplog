import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { chromium } from '@playwright/test';
import { BaseDirectory } from '@tauri-apps/api/path';

const root = process.cwd(), output = path.join(root, '.design-review');
fs.mkdirSync(output, { recursive: true });
const profile = fs.mkdtempSync(path.join(output, 'native-icon-'));
const data = path.join(profile, 'data'), characters = path.join(data, 'characters');
fs.mkdirSync(characters, { recursive: true });
const packs = ['character-still', 'character-focus'].map((name, index) => {
  const png = fs.readFileSync(path.join(root, 'tests/fixtures', name + '.png'));
  const id = 'image-' + index;
  fs.writeFileSync(path.join(characters, id + '.png'), png);
  return { id: 'pack-' + index, name: 'Icon ' + index, createdAt: 1, updatedAt: 1,
    images: [{ id, mime: 'image/png', width: png.readUInt32BE(16), height: png.readUInt32BE(20), bytes: png.length, grid: { columns: 1, rows: 1 }, cells: [0], sourceName: name }],
    states: { idle: { imageId: id, frames: [0], fps: 0, loop: true } },
    fit: { scale: 1, offsetX: 0, offsetY: 0, shadow: false, bounce: false, pixelated: false } };
});
fs.writeFileSync(path.join(characters, 'library.json'), JSON.stringify({ version: 1, activeId: 'pack-0', packs }));
const server = createServer();
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
await new Promise(resolve => server.close(resolve));
const binary = process.env.MOLLIPLOG_SMOKE_BINARY ?? path.join(root, 'src-tauri/target/debug/molliplog.exe');
const env = { ...process.env, WEBVIEW2_USER_DATA_FOLDER: path.join(profile, 'webview'), MOLLIPLOG_TEST_DATA_DIR: data,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1` };
const report = { profile, checks: [], errors: [] };
const shortcutName = 'Molliplog icon fixture ' + path.basename(profile);
const shortcutPath = path.join(process.env.APPDATA, 'Microsoft/Windows/Start Menu/Programs', shortcutName + '.lnk');
let shortcutCreated = false;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let app, browser, page;
async function open() {
  app = spawn(binary, [], { windowsHide: true, stdio: 'ignore', env });
  for (let i = 0; i < 150; i++) {
    if (app.exitCode !== null) throw new Error('App exited before debugger connected');
    try { if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) break; } catch {}
    await sleep(200);
  }
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  page = browser.contexts()[0].pages()[0];
  page.on('pageerror', error => report.errors.push(error.message));
  await page.waitForSelector('.app');
  const actual = await page.evaluate(directory => window.__TAURI_INTERNALS__.invoke('plugin:path|resolve_directory', { directory }), BaseDirectory.AppData);
  assert.equal(path.resolve(actual), path.resolve(data), 'test data must be isolated');
}
async function close() {
  if (app?.exitCode === null && page && !page.isClosed()) {
    const exited = new Promise(resolve => app.once('exit', resolve));
    await page.locator('[role="alertdialog"] button').filter({ hasText: '취소' }).click({ timeout: 1000 }).catch(() => {});
    await page.getByRole('button', { name: '닫기', exact: true }).click({ timeout: 3000 }).catch(() => {});
    await Promise.race([exited, sleep(4000)]);
  }
  await browser?.close().catch(() => {}); browser = null;
  if (app?.exitCode === null) app.kill(); // isolated fixture process only
}
function icons(label) {
  return JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'tests/read-window-icons.ps1'), '-AppProcessId', String(app.pid), '-Destination', path.join(profile, label)], { encoding: 'utf8', windowsHide: true }));
}
function shellIcon(label) {
  return execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'tests/read-taskbar-icon.ps1'), '-Label', shortcutName, '-AlternateLabel', '\uBAB0\uC785\uB85C\uADF8', '-Destination', path.join(profile, label + '-taskbar.png')], { encoding: 'utf8', windowsHide: true }).trim();
}
function shortcut(mode, identifier = '') {
  return JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'tests/native-icon-shortcut.ps1'), '-Mode', mode, '-ShortcutPath', shortcutPath, '-Executable', binary, '-Identifier', identifier || 'read', '-WorkingDirectory', profile], { encoding: 'utf8', windowsHide: true }));
}
async function pick(name) {
  const count = await page.evaluate(() => window.iconWrites.length);
  await page.locator('.character-pick').filter({ hasText: name }).click();
  await page.waitForFunction(count => window.iconWrites.length > count, count);
  const result = await page.evaluate(() => window.iconWrites.at(-1));
  assert.equal(result.ok, true, 'window and tray RPC must succeed');
  return result;
}
async function observe() {
  await page.evaluate(() => {
    window.iconWrites = [];
    const original = window.fetch;
    window.fetch = async function (input, init) {
      const response = await original.call(this, input, init);
      if (String(input).endsWith('/update_character_icon')) {
        const payload = await response.clone().text();
        window.iconWrites.push({ ok: response.ok && payload === 'null' });
      }
      return response;
    };
  });
}
try {
  await open();
  const identifier = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('plugin:app|identifier'));
  await close();
  shortcutCreated = true; shortcut('create', identifier);
  await open();
  await page.waitForSelector('.ring-molly[data-character-id="pack-0"]');
  await page.locator('.rail').getByRole('button', { name: '설정', exact: true }).click();
  await page.waitForSelector('.character-settings');
  await sleep(300);
  assert.equal(await page.locator('.character-settings [role=alert]').count(), 0);
  const first = icons('startup');
  const firstShell = shellIcon('startup');
  const initialShortcut = shortcut('read');
  assert.notEqual(initialShortcut.Icon.toLowerCase(), (binary + ',0').toLowerCase(), 'installed-style shortcut must follow the character');
  assert.equal(initialShortcut.Arguments, '--icon-fixture');
  assert.equal(path.resolve(initialShortcut.WorkingDirectory), profile);
  assert.equal(first.small, first.big, 'taskbar and window images should match');
  await observe();
  await pick('몰리'); const original = icons('default');
  const defaultShell = shellIcon('default');
  assert.equal(shortcut('read').Icon.toLowerCase(), (binary + ',0').toLowerCase());
  assert.notEqual(defaultShell, firstShell, 'visible taskbar icon must actually change');
  assert.notEqual(original.big, first.big);
  await pick('Icon 1'); const second = icons('second');
  const secondShell = shellIcon('second');
  assert.notEqual(secondShell, firstShell); assert.notEqual(secondShell, defaultShell);
  assert.notEqual(second.big, first.big); assert.notEqual(second.big, original.big);
  assert.equal(second.big, second.small);
  await pick('Icon 0'); const again = icons('first-again');
  assert.deepEqual(again, first);
  assert.equal(shellIcon('first-again'), firstShell);
  report.checks.push('selected character changes both native window sizes and tray RPC succeeds');
  report.checks.push('visible Windows taskbar pixels change with the selected character and restore correctly');
  report.checks.push('registered Start menu shortcut follows the character while launch arguments and working directory stay intact');
  await close(); await open();
  await page.waitForSelector('.ring-molly[data-character-id="pack-0"]'); await sleep(300);
  assert.deepEqual(icons('restart'), first);
  report.checks.push('restart restores selected character icon');
  await page.locator('.rail').getByRole('button', { name: '설정', exact: true }).click();
  await observe();
  await page.getByRole('button', { name: 'Icon 0 캐릭터 지우기', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '지우기', exact: true }).click();
  await page.waitForFunction(() => window.iconWrites.length > 0);
  assert.deepEqual(icons('deleted'), original);
  report.checks.push('deleting selected character restores bundled icon');
  await pick('Icon 1');
  fs.writeFileSync(path.join(characters, 'image-1.png'), 'corrupt fixture');
  await page.reload();
  await page.waitForSelector('.character-settings [role=alert]');
  assert.deepEqual(icons('corrupt-fallback'), original);
  report.checks.push('unreadable character restores default without blocking timer');
  await page.locator('.rail').getByRole('button', { name: '타이머', exact: true }).click();
  await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('plugin:window|set_size', { label: 'main', value: { Logical: { width: 1120, height: 660 } } }));
  await page.waitForFunction(() => innerWidth === 1120 && innerHeight === 660);
  await page.evaluate(() => document.fonts.ready);
  const dimensions = await page.evaluate(() => ['.timer-screen', '.tv-body'].map(selector => {
    const el = document.querySelector(selector); return { selector, overflow: el.scrollHeight - el.clientHeight };
  }));
  assert.ok(dimensions.every(item => item.overflow <= 1), JSON.stringify(dimensions));
  await page.screenshot({ path: path.join(root, 'output/timer-viewport-native.png') });
  report.checks.push('native 1120×660 layout fits timer controls without scrolling');
  assert.equal(report.errors.length, 0); report.ok = true;
} catch (error) {
  report.ok = false; report.error = String(error.stack ?? error);
  if (page && !page.isClosed()) {
    report.characterSettings = await page.locator('.character-settings').innerText({ timeout: 1000 }).catch(() => 'missing');
    await page.screenshot({ path: path.join(profile, 'failure.png') }).catch(() => {});
  }
}
finally {
  await close();
  if (shortcutCreated && fs.existsSync(shortcutPath)) {
    const owned = shortcut('read');
    if (owned.Target.toLowerCase() === binary.toLowerCase() && owned.Arguments === '--icon-fixture') fs.unlinkSync(shortcutPath);
  }
  fs.writeFileSync(path.join(output, 'native-character-icon-smoke.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}
