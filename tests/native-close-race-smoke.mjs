import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';
import crypto from 'node:crypto';
import { chromium, expect } from '@playwright/test';
import { BaseDirectory } from '@tauri-apps/api/path';

// Require a debug or opt-in review-profile build; never point this test at
// an ordinary production executable that uses real user storage.
if (!process.env.MOLLIPLOG_SMOKE_BINARY) throw new Error('Set MOLLIPLOG_SMOKE_BINARY to a debug or review-profile executable.');
const binary = path.resolve(process.env.MOLLIPLOG_SMOKE_BINARY);
const root = process.cwd();
const output = path.resolve(process.env.MOLLIPLOG_EVIDENCE_DIR ?? path.join(root, 'output/native-smoke/close-race'));
fs.mkdirSync(output, { recursive: true });
const profile = fs.mkdtempSync(path.join(output, 'close-race-profile-'));
const report = { started: new Date().toISOString(), binary, profile, checks: [], method: 'Real isolated native commit; only its JavaScript acknowledgment is delayed. Two normal UI theme edits surround the pending close flush.' };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let app, browser, spawnError;
const inside = target => {
  const resolved = path.resolve(target);
  if (!resolved.startsWith(path.resolve(profile) + path.sep)) throw new Error('Path escaped isolated audit profile');
  return resolved;
};
const poll = async predicate => {
  for (let i = 0; i < 150; i++) { if (await predicate()) return; await sleep(100); }
  throw new Error('Audit condition timed out');
};
try {
  const nativeData = inside(path.join(profile, 'native-data'));
  fs.mkdirSync(nativeData, { recursive: true });
  const realProfile = fs.realpathSync(profile), expectedData = fs.realpathSync(nativeData);
  const relativeData = path.relative(realProfile, expectedData);
  if (!relativeData || relativeData === '..' || relativeData.startsWith(`..${path.sep}`) || path.isAbsolute(relativeData)) {
    throw new Error('Expected native data resolves outside the isolated profile');
  }
  report.isolation = { profileRealPath: realProfile, expectedDataPath: nativeData, expectedDataRealPath: expectedData };
  const binaryBytes = fs.readFileSync(binary);
  report.binaryArtifact = { realPath: fs.realpathSync(binary), bytes: binaryBytes.length,
    sha256: crypto.createHash('sha256').update(binaryBytes).digest('hex') };
  const probe = net.createServer();
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
  report.debugPort = port;
  app = spawn(binary, [], { windowsHide: true, stdio: 'ignore', env: {
    ...process.env, WEBVIEW2_USER_DATA_FOLDER: inside(path.join(profile, 'webview')),
    MOLLIPLOG_TEST_DATA_DIR: nativeData,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`,
  } });
  app.once('error', error => { spawnError = error; report.spawnError = String(error?.stack ?? error); });
  report.pid = app.pid;
  await poll(async () => {
    if (spawnError) throw spawnError;
    if (app.exitCode !== null) throw new Error(`Native exited early: ${app.exitCode}`);
    try { return (await fetch(`http://127.0.0.1:${port}/json/version`)).ok; } catch { return false; }
  });
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? await context.waitForEvent('page');
  report.pageErrors = [];
  page.on('pageerror', error => report.pageErrors.push(String(error)));
  await page.waitForSelector('.app');
  const appData = await page.evaluate(directory => window.__TAURI_INTERNALS__.invoke('plugin:path|resolve_directory', { directory }), BaseDirectory.AppData);
  inside(appData);
  const actualData = fs.realpathSync(appData);
  report.isolation.actualDataRealPath = actualData;
  const samePath = process.platform === 'win32' ? actualData.toLowerCase() === expectedData.toLowerCase() : actualData === expectedData;
  if (!samePath) throw new Error('Native AppData realpath does not match the expected isolated data directory');
  report.appData = appData;
  report.url = page.url();
  report.scripts = await page.evaluate(async () => Promise.all([...document.scripts].filter(script => script.src).map(async script => {
    const response = await fetch(script.src);
    if (!response.ok) throw new Error(`Cannot fingerprint embedded script: ${response.status} ${script.src}`);
    const bytes = await response.arrayBuffer();
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return { url: script.src, bytes: bytes.byteLength, sha256: [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('') };
  })));
  if (!report.scripts.length) throw new Error('Native page did not expose an embedded script to fingerprint');
  const primary = inside(path.join(appData, 'records/current.json'));
  await poll(() => fs.existsSync(primary));
  await expect(page.locator('.save-status')).toContainText('기기에 저장됨');
  await page.getByRole('navigation', { name: '메뉴', exact: true }).getByRole('button', { name: '설정', exact: true }).click();
  await page.locator('#settings-h').waitFor();
  // Manual backups replaced the first-run automatic copies.
  await expect(page.locator('.snapshot-row')).toHaveCount(0);
  report.before = JSON.parse(fs.readFileSync(primary, 'utf8')).current;
  if (report.before.data.settings.closeToTray) throw new Error('Fresh profile unexpectedly closes to tray');
  const first = report.before.data.settings.theme === 'dark' ? 'light' : 'dark';
  const second = first === 'dark' ? 'light' : 'dark';
  report.firstTheme = first;
  report.secondTheme = second;
  await page.evaluate(({ first }) => {
    const originalFetch = window.fetch;
    window.closeAudit = { armed: true, held: false, writes: [], destroyed: false };
    window.fetch = async function (...args) {
      const url = String(args[0]);
      const result = await originalFetch.apply(this, args);
      if ((url.endsWith('/records_write') || url.endsWith('/records_write_patch')) && window.closeAudit.armed) {
        window.closeAudit.armed = false;
        window.closeAudit.writes.push({ command: url, status: result.status });
        await new Promise(resolve => { window.closeAudit.release = resolve; window.closeAudit.held = true; });
      }
      return result;
    };
    const themeButton = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === (first === 'dark' ? '다크' : '라이트'));
    themeButton.click();
    document.querySelector('.win-btn.close').click();
  }, { first });
  await page.waitForFunction(() => window.closeAudit?.held === true);
  report.duringClose = { current: JSON.parse(fs.readFileSync(primary, 'utf8')).current,
    ui: await page.evaluate(() => ({ status: document.querySelector('.save-status')?.textContent, closeAudit: { ...window.closeAudit, release: undefined } })) };
  report.secondEdit = await page.evaluate(async ({ second }) => {
    const button = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === (second === 'dark' ? '다크' : '라이트'));
    const enabled = !button.disabled;
    button.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    const acceptedInUi = button.getAttribute('aria-pressed') === 'true';
    const paintedTheme = document.documentElement.dataset.theme;
    const status = document.querySelector('.save-status')?.textContent;
    // Release in a later task so React paints the accepted edit before teardown,
    // well before the ordinary 300 ms autosave debounce can run.
    setTimeout(() => window.closeAudit.release(), 30);
    return { enabled, acceptedInUi, paintedTheme, status, desiredTheme: second, clickedAt: new Date().toISOString() };
  }, { second });
  await poll(() => app.exitCode !== null || app.signalCode !== null);
  report.exitCode = app.exitCode;
  report.after = JSON.parse(fs.readFileSync(primary, 'utf8')).current;
  report.checks.push({ name: 'an ordinary second edit is accepted and painted while native close waits for its first save',
    pass: report.secondEdit.enabled && report.secondEdit.acceptedInUi && report.secondEdit.paintedTheme === second });
  report.checks.push({ name: 'native close persists the second accepted edit before destroying the process',
    pass: report.after.data.settings.theme === second && report.after.revision > report.duringClose.current.revision });
  report.checks.push({ name: 'close uses an isolated fresh native AppData profile and exits normally', pass: app.exitCode === 0 });
  report.ok = report.checks.every(check => check.pass);
  report.completed = true;
  if (!report.ok) throw new Error('Native close-save regression failed');
} catch (error) {
  report.error = String(error?.stack ?? error);
  report.completed = false;
  report.ok = false;
  process.exitCode = 1;
} finally {
  const cleanupFailures = [];
  if (browser) await browser.close().catch(error => { if (browser.isConnected()) cleanupFailures.push(`Browser connection cleanup failed: ${error}`); });
  if (app?.pid && app.exitCode === null && app.signalCode === null) {
    const exited = new Promise(resolve => app.once('exit', resolve));
    try { app.kill(); await Promise.race([exited, sleep(5000)]); }
    catch (error) { cleanupFailures.push(`Native process cleanup failed: ${error}`); }
  }
  report.browserClosed = !browser?.isConnected();
  report.processClosed = !app?.pid || app.exitCode !== null || app.signalCode !== null;
  if (!report.processClosed) cleanupFailures.push('The owned native process did not exit during cleanup');
  if (!report.browserClosed && !cleanupFailures.length) cleanupFailures.push('The browser connection remains open');
  if (cleanupFailures.length) {
    report.cleanupError = cleanupFailures.join('; ');
    report.ok = false; report.completed = false; process.exitCode = 1;
  }
  report.finished = new Date().toISOString();
  const reportFile = path.join(output, `native-close-save-${path.basename(profile).slice('close-race-profile-'.length)}.json`);
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ reportFile, ok: report.ok, checks: report.checks, completed: report.completed, processClosed: report.processClosed, error: report.error }, null, 2));
}
