import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import { BaseDirectory } from '@tauri-apps/api/path';
import { verifyBackgroundSurfaces } from './background-surfaces.mjs';

const output = path.resolve('output/background-fix-native');
await fs.mkdir(output, { recursive: true });
const profile = await fs.mkdtemp(path.resolve('.design-review/background-'));
const data = path.join(profile, 'data'); await fs.mkdir(data);
const server = net.createServer();
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
await new Promise(resolve => server.close(resolve));
const binary = path.resolve(process.env.MOLLIPLOG_SMOKE_BINARY ?? 'src-tauri/target/debug/molliplog.exe');
const env = { ...process.env, MOLLIPLOG_TEST_DATA_DIR: data, WEBVIEW2_USER_DATA_FOLDER: path.join(profile, 'webview'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1` };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const report = { profile, binary, checks: [], errors: [] };
let app, browser, page;
async function open() {
  app = spawn(binary, [], { env, windowsHide: true, stdio: 'ignore' });
  for (let i = 0; i < 120; i++) {
    if (app.exitCode !== null) throw new Error('Isolated app exited during startup');
    try { if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) break; } catch {}
    await sleep(200);
  }
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  page = browser.contexts()[0].pages()[0];
  page.on('pageerror', error => report.errors.push(error.message));
  await expect(page.locator('.app')).toBeVisible();
  const actual = await page.evaluate(directory => window.__TAURI_INTERNALS__.invoke('plugin:path|resolve_directory', { directory }), BaseDirectory.AppData);
  expect((await fs.realpath(actual)).toLowerCase()).toBe((await fs.realpath(data)).toLowerCase());
  await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('plugin:window|set_size', { label: 'main', value: { Logical: { width: 1120, height: 760 } } }));
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1120);
}
async function close() {
  if (app?.exitCode === null && page && !page.isClosed()) {
    if (await page.getByRole('button', { name: '큰 창으로', exact: true }).count()) await page.getByRole('button', { name: '큰 창으로', exact: true }).click();
    const exit = new Promise(resolve => app.once('exit', resolve));
    await page.getByRole('button', { name: '닫기', exact: true }).click({ timeout: 3000 }).catch(() => {});
    await Promise.race([exit, sleep(5000)]);
  }
  await browser?.close().catch(() => {}); browser = null;
  if (app?.exitCode === null) app.kill(); // Only this fresh isolated test process.
}
try {
  await open();
  await verifyBackgroundSurfaces(page, output);
  report.checks.push('uploaded wallpaper is visibly painted inside the main timer and all three native mini windows');
  report.checks.push('saved image, brightness, presets, previews, controls and default restoration work');
  report.checks.push('settings and mini picker use descriptive names without proposal numbers');
  await page.getByRole('region', { name: '배경 꾸미기' }).getByRole('button', { name: '숲의 아침', exact: true }).click();
  await page.locator('.rail').getByRole('button', { name: '타이머', exact: true }).click();
  await page.screenshot({ path: path.join(output, 'main-forest.png') });
  await close(); await open();
  await expect(page.locator('.app')).toHaveAttribute('data-background', 'custom');
  await expect.poll(() => page.locator('.app > .workspace-background').evaluate(el => getComputedStyle(el, '::before').backgroundImage)).toMatch(/linear-gradient/);
  await page.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
  await expect.poll(() => page.locator('.mini:not(.mini-embedded) > .workspace-background').evaluate(el => getComputedStyle(el, '::before').backgroundImage)).toMatch(/linear-gradient/);
  report.checks.push('closing and reopening the native app preserves the shared background');
  expect(report.errors).toEqual([]); report.ok = true;
} catch (error) {
  report.ok = false; report.error = String(error.stack ?? error);
  await page?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
} finally {
  await close();
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}
