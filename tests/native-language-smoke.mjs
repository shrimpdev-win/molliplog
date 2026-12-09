import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { chromium, expect } from '@playwright/test';
import { BaseDirectory } from '@tauri-apps/api/path';

// Run after `cargo build` in src-tauri, with `npm run dev` on localhost:1420.
const root = process.cwd();
fs.mkdirSync(path.join(root, '.design-review'), { recursive: true });
const profile = fs.mkdtempSync(path.join(root, '.design-review/native-language-'));
const server = createServer();
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
await new Promise(resolve => server.close(resolve));
const report = { profile, checks: [], errors: [] };
const app = spawn(path.join(root, 'src-tauri/target/debug/molliplog.exe'), [], {
  windowsHide: true, stdio: 'ignore', env: {
    ...process.env,
    WEBVIEW2_USER_DATA_FOLDER: profile,
    MOLLIPLOG_TEST_DATA_DIR: path.join(profile, 'native-data'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`,
  },
});
let browser, launchError;
app.once('error', error => { launchError = error; });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
try {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (launchError) throw launchError;
    if (app.exitCode !== null) throw new Error(`Native exit ${app.exitCode}`);
    try { if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) break; } catch { /* Wait for WebView2. */ }
    await pause(200);
  }
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const page = browser.contexts()[0].pages()[0];
  page.on('pageerror', error => report.errors.push(error.message));
  await page.waitForSelector('.primary-btn', { timeout: 30_000 });
  const invoke = (command, args = {}) => page.evaluate(({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args), { command, args });
  const directory = await invoke('plugin:path|resolve_directory', { directory: BaseDirectory.AppData });
  if (!path.resolve(directory).startsWith(path.resolve(profile) + path.sep)) throw new Error('Native data is not isolated');
  report.systemLocale = await invoke('system_locale');
  expect(report.systemLocale).toMatch(/^[a-z]{2,3}(?:-[A-Za-z0-9]+)*$/);
  await invoke('plugin:window|set_position', { label: 'main', value: { Logical: { x: 20, y: 20 } } });
  for (const [locale, light, dark, start] of [
    ['ko', '라이트', '다크', '시작'], ['en', 'Light', 'Dark', 'Start'],
    ['ja', 'ライト', 'ダーク', '開始'], ['zh', '浅色', '深色', '开始'],
  ]) {
    await page.locator('.tabbar button').last().click();
    await page.locator('.language-settings select').selectOption(locale);
    await expect(page.locator('html')).toHaveAttribute('lang', new RegExp('^' + locale));
    await invoke('update_native_language', { locale });
    for (const [theme, label] of [['light', light], ['dark', dark]]) {
      await page.getByRole('button', { name: label, exact: true }).click();
      await page.locator('.tabbar button').first().click();
      for (const [width, height] of [[300, 520], [360, 760]]) {
        await invoke('plugin:window|set_size', { label: 'main', value: { Logical: { width, height } } });
        await expect.poll(() => page.evaluate(() => ({ width: innerWidth, height: innerHeight }))).toEqual({ width, height });
        await expect(page.locator('.native-titlebar')).toBeVisible();
        await expect(page.locator('.primary-btn')).toHaveText(start);
        await expect(page.locator('.primary-btn')).toBeInViewport({ ratio: 1 });
        await expect(page.locator('.tv-mini')).toBeInViewport({ ratio: 1 });
        const geometry = await page.evaluate(() => ({
          overflow: document.documentElement.scrollWidth > innerWidth,
          buttons: [...document.querySelectorAll('.tv button, .native-titlebar button')]
            .filter(element => element.scrollWidth > element.clientWidth + 2).map(element => element.textContent),
        }));
        expect(geometry).toEqual({ overflow: false, buttons: [] });
        await page.screenshot({ path: path.join(profile, `${locale}-${theme}-${width}.png`) });
        report.checks.push({ locale, theme, width, height, pass: true });
      }
      await page.locator('.tabbar button').last().click();
    }
  }
  await page.reload();
  await expect(page.locator('.language-settings select')).toHaveValue('zh');
  expect(report.errors).toEqual([]);
} catch (error) {
  report.failure = String(error.stack ?? error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (app.exitCode === null) app.kill();
  fs.writeFileSync(path.join(profile, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
