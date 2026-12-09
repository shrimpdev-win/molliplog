import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { chromium, expect } from '@playwright/test';
import { BaseDirectory } from '@tauri-apps/api/path';

const root = process.cwd();
fs.mkdirSync(path.join(root, '.design-review'), { recursive: true });
const profile = fs.mkdtempSync(path.join(root, '.design-review/native-capture-profile-'));
const inside = value => {
  const resolved = path.resolve(value);
  if (!resolved.startsWith(profile + path.sep)) throw new Error('Test path escaped isolated profile');
  return resolved;
};
const report = { profile, checks: [], errors: [] };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const port = createServer();
await new Promise(resolve => port.listen(0, '127.0.0.1', resolve));
const debugPort = port.address().port;
await new Promise(resolve => port.close(resolve));
const app = spawn(process.env.MOLLIPLOG_SMOKE_BINARY ?? path.join(root, 'src-tauri/target/debug/molliplog.exe'), [], {
  windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env,
    WEBVIEW2_USER_DATA_FOLDER: inside(path.join(profile, 'webview')),
    MOLLIPLOG_TEST_DATA_DIR: inside(path.join(profile, 'native-data')),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debugPort} --remote-debugging-address=127.0.0.1`,
  },
});
app.stderr.on('data', data => { report.stderr = (report.stderr ?? '') + data; });
let browser, closer;
function check(name, pass) { report.checks.push({ name, pass }); if (!pass) throw new Error(name); }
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
  inside(await invoke('plugin:path|resolve_directory', { directory: BaseDirectory.AppData }));
  const initial = await invoke('capture_save_location');
  const defaultFolder = inside(initial.directory);
  check('default is Pictures/Screenshots, not Downloads', !initial.custom && defaultFolder.endsWith(path.join('Pictures', 'Screenshots')));
  await page.getByLabel('프로젝트', { exact: true }).selectOption('p-dev');
  await page.locator('.primary-btn').click();
  await page.getByRole('button', { name: '랩 기록', exact: true }).click();
  await page.getByRole('button', { name: '타임 인증', exact: true }).click();
  await expect.poll(() => fs.existsSync(defaultFolder) ? fs.readdirSync(defaultFolder).filter(f => f.endsWith('.png')).length : 0).toBe(1);
  const firstFile = fs.readdirSync(defaultFolder).find(f => f.endsWith('.png'));
  const png = fs.readFileSync(path.join(defaultFolder, firstFile));
  check('normal capture writes 1080px PNG to default screenshots', png.readUInt32BE(16) === 1080 && png.readUInt32BE(20) === 1080);
  await expect(page.locator('.primary-btn')).toContainText('일시정지');
  await page.locator('.project-control > .icon-btn').click();
  await page.getByRole('checkbox', { name: '타임 인증에 랩 시간 포함' }).check();
  await page.getByRole('button', { name: '완료', exact: true }).click();
  await page.evaluate(() => { location.hash = 'settings'; });
  await page.getByRole('button', { name: '설정 항목 이동', exact: true }).click();
  await page.getByRole('dialog', { name: '설정 항목', exact: true }).getByRole('button', { name: '사진 저장', exact: true }).click();
  await expect(page.getByLabel('현재 저장 폴더', { exact: true })).toHaveValue(defaultFolder);
  await expect(page.locator('.project-program-settings')).toHaveCount(0);
  const custom = inside(path.join(profile, '내 사진 보관함'));
  fs.mkdirSync(custom);
  const selected = await invoke('set_capture_directory', { directory: custom });
  check('custom folder is selected', selected.custom && selected.directory === custom);
  await page.reload();
  await page.waitForSelector('.capture-settings');
  await expect(page.getByLabel('현재 저장 폴더', { exact: true })).toHaveValue(custom);
  await page.getByRole('button', { name: '저장 폴더 변경', exact: true }).click();
  closer = spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-File', path.join(root, 'tests/fixtures/close-capture-picker.ps1'),
    '-TargetProcessId', String(app.pid), '-DialogTitle', '캡처 저장 폴더 선택'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  closer.stderr.on('data', data => { report.pickerHelperErrors = (report.pickerHelperErrors ?? '') + data; });
  await expect.poll(() => closer.exitCode, { timeout: 30000 }).toBe(0);
  await expect(page.getByRole('button', { name: '저장 폴더 변경', exact: true })).toBeEnabled();
  check('canceling the native folder picker keeps the current folder', (await invoke('capture_save_location')).directory === custom);
  await page.locator('.capture-settings').scrollIntoViewIfNeeded();
  await page.screenshot({ path: inside(path.join(profile, 'capture-settings.png')) });
  await page.evaluate(() => { location.hash = ''; });
  await page.locator('.tv-mini').click();
  await page.getByRole('button', { name: '타임 인증 캡처', exact: true }).click();
  await expect.poll(() => fs.readdirSync(custom).filter(f => f.endsWith('.png')).length).toBe(1);
  check('mini capture uses the same custom folder', fs.readdirSync(defaultFolder).filter(f => f.endsWith('.png')).length === 1);
  const lapImage = fs.readFileSync(path.join(custom, fs.readdirSync(custom).find(f => f.endsWith('.png'))));
  check('mini capture includes the recorded lap below the card', lapImage.readUInt32BE(16) === 1080 && lapImage.readUInt32BE(20) > 1080);
  await expect(page.getByRole('button', { name: '일시정지', exact: true })).toBeVisible();
  const missing = inside(path.join(profile, 'unavailable-capture-folder'));
  fs.mkdirSync(missing);
  await invoke('set_capture_directory', { directory: missing });
  fs.rmdirSync(missing);
  let failed = false;
  try { await invoke('save_time_proof', { fileName: 'molliplog-time-error-test.png', bytes: Array.from(png) }); } catch { failed = true; }
  check('unavailable selected folder reports failure without falling back', failed && fs.readdirSync(defaultFolder).length === 1 && (await invoke('capture_save_location')).directory === missing);
  await page.getByRole('button', { name: '큰 창으로', exact: true }).click();
  await page.evaluate(() => { location.hash = 'settings'; });
  await page.getByRole('button', { name: '기본 폴더로 되돌리기', exact: true }).click();
  await expect(page.getByLabel('현재 저장 폴더', { exact: true })).toHaveValue(defaultFolder);
  await page.reload();
  await expect(page.getByLabel('현재 저장 폴더', { exact: true })).toHaveValue(defaultFolder);
  check('reset persists and old captures remain in their original folder', fs.readdirSync(custom).length === 1 && !(await invoke('capture_save_location')).custom);
  check('no page errors', report.errors.length === 0);
} catch (error) { report.failure = String(error.stack ?? error); process.exitCode = 1; }
finally {
  if (closer?.exitCode === null) closer.kill();
  await browser?.close();
  if (app.exitCode === null) app.kill();
  fs.writeFileSync(path.join(root, '.design-review/native-capture-smoke.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
