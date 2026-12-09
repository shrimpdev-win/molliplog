import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createPortProbe } from 'node:net';
import { chromium, expect } from '@playwright/test';
import { BaseDirectory } from '@tauri-apps/api/path';

const root = process.cwd();
// Use a debug binary or an optimized build with the opt-in review-profile feature.
// --production means embedded assets via tauri/custom-protocol, without OAuth mocks.
// Both the WebView2 profile and native plugin-store directory are isolated.
fs.mkdirSync(path.join(root, '.design-review'), { recursive: true });
const production = process.argv.includes('--production');
const profile = fs.mkdtempSync(path.join(root, '.design-review', 'native-smoke-profile-'));
const reportName = production ? 'native-production-smoke' : 'native-smoke';
const reportPath = path.join(root, '.design-review', `${reportName}.json`);
const report = { profile, started: new Date().toISOString(), checks: [], pageErrors: [], consoleErrors: [] };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const binaryPath = process.env.MOLLIPLOG_SMOKE_BINARY ?? path.join(root, production ? '.design-review/molliplog-production-smoke.exe' : 'src-tauri/target/debug/molliplog.exe');
report.binary = path.resolve(binaryPath);
const portProbe = createPortProbe();
await new Promise(resolve => portProbe.listen(0, '127.0.0.1', resolve));
const debugPort = portProbe.address().port;
await new Promise(resolve => portProbe.close(resolve));
report.debugPort = debugPort;
const childEnvironment = { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile,
  MOLLIPLOG_TEST_DATA_DIR: path.join(profile, 'native-data'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debugPort} --remote-debugging-address=127.0.0.1` };
const app = spawn(binaryPath, [], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: childEnvironment,
});
report.pid = app.pid;
app.stderr.on('data', chunk => { report.stderr = (report.stderr ?? '') + chunk; });
let browser;
let duplicate;
let syncServer;
let restoreFixtureFile;
try {
  let connected = false;
  for (let i = 0; i < 150; i++) {
    if (app.exitCode !== null) throw new Error('App exited early: ' + app.exitCode);
    try { const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`); if (response.ok) { connected = true; break; } } catch {}
    await sleep(200);
  }
  if (!connected) throw new Error('Native CDP unavailable');
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? await context.waitForEvent('page', { timeout: 15000 });
  page.on('pageerror', error => report.pageErrors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') report.consoleErrors.push(message.text()); });
  // Wait for the app's initial navigation before requesting a reload. WebView2
  // can replace its startup target while CDP already exposes the first page.
  await page.waitForSelector('.app', { timeout: 90000 });
  const response = await page.reload();
  report.cspHeader = (await response?.allHeaders())?.['content-security-policy'] ?? null;
  await page.waitForSelector('.app', { timeout: 30000 });
  report.url = page.url();
  report.scripts = await page.locator('script[src]').evaluateAll(scripts => scripts.map(script => script.src));
  report.native = await page.evaluate(() => Boolean(window.__TAURI_INTERNALS__));
  const appDataDirectory = await page.evaluate(directory => window.__TAURI_INTERNALS__.invoke('plugin:path|resolve_directory', { directory }), BaseDirectory.AppData);
  if (!path.resolve(appDataDirectory).startsWith(path.resolve(profile) + path.sep)) throw new Error('Native app data directory is not isolated');
  const reopenUsingSecondInstance = async () => {
    await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('plugin:window|hide', { label: 'main' }));
    duplicate = spawn(binaryPath, [], { windowsHide: true, stdio: 'ignore', env: childEnvironment });
    const code = await Promise.race([
      new Promise(resolve => duplicate.once('exit', resolve)),
      sleep(15000).then(() => 'timeout'),
    ]);
    await page.waitForFunction(() => window.__TAURI_INTERNALS__.invoke('plugin:window|is_visible', { label: 'main' }));
    return code;
  };
  const duplicateCode = await reopenUsingSecondInstance();
  report.checks.push({ name: 'second native instance exits and restores existing window', pass: duplicateCode === 0 && !page.isClosed(), exitCode: duplicateCode });
  await page.locator('.project-control .select').click();
  await page.getByRole('button', { name: '새 프로젝트', exact: true }).click();
  const createDialog = page.getByRole('dialog');
  await createDialog.getByLabel('프로젝트 이름', { exact: true }).fill('Native storage smoke');
  await createDialog.getByRole('button', { name: '완료', exact: true }).click();
  const storedFile = path.join(appDataDirectory, 'records', 'current.json');
  let stored;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (fs.existsSync(storedFile)) {
      const candidate = JSON.parse(fs.readFileSync(storedFile, 'utf8'));
      const data = candidate.current.data;
      const project = data.projects.find(project => project.name === 'Native storage smoke');
      if (project && data.timers.some(timer => timer.projectId === project.id && timer.id === data.activeId)) {
        stored = candidate;
        break;
      }
    }
    await sleep(100);
  }
  if (!stored) throw new Error('Project and its active timer were not persisted to ' + storedFile);
  report.storage = { file: storedFile, revision: stored.current.revision };
  report.checks.push({ name: 'native atomic record store saves the new project and its active timer to the isolated app directory', pass: stored.current.revision > 0 });
  await page.reload();
  await page.waitForSelector('.app');
  report.checks.push({ name: 'native store restores the selected project after reload', pass: await page.locator('.project-control option:checked').textContent() === 'Native storage smoke' });
  if (!production) {
  // Google Drive sync through a local fake Google (token, Drive, revoke). It sends no CORS headers,
  // so success proves the native HTTP transport; the OAuth redirect goes to the Rust loopback listener.
  const syncRequests = [];
  let uploadedBackup;
  let driveVersion = 7;
  const accessTokens = new Set();
  syncServer = createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      const url = new URL(request.url, 'http://127.0.0.1');
      const entry = { method: request.method, path: url.pathname, authorization: request.headers.authorization ?? null };
      syncRequests.push(entry);
      const json = (status, value) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)); };
      if (url.pathname === '/token') {
        const form = new URLSearchParams(body);
        entry.form = Object.fromEntries(form);
        const token = `smoke-access-${accessTokens.size + 1}`;
        accessTokens.add(token);
        // 61초짜리 토큰: 앱은 1분 일찍 만료로 보므로 다음 요청에서 새로 고침 토큰을 쓴다
        json(200, { access_token: token, expires_in: 61, scope: 'https://www.googleapis.com/auth/drive.appdata', ...(form.get('grant_type') === 'authorization_code' ? { refresh_token: 'smoke-refresh-token' } : {}) });
        return;
      }
      if (url.pathname === '/revoke') { json(200, {}); return; }
      if (!accessTokens.has(request.headers.authorization?.replace('Bearer ', ''))) { json(401, {}); return; }
      if (url.pathname === '/drive/v3/about') { json(200, { user: { emailAddress: 'smoke@example.test', displayName: 'Smoke' } }); return; }
      if (url.pathname === '/drive/v3/files' && request.method === 'GET') {
        entry.spaces = url.searchParams.get('spaces');
        json(200, { files: [{ id: 'smoke-file', version: String(driveVersion) }, ...(uploadedBackup ? [{ id: 'smoke-upload', version: '1' }] : [])] });
        return;
      }
      if (url.pathname === '/drive/v3/files/smoke-file' && url.searchParams.get('alt') === 'media') { json(200, { format: 'molliplog-sync-v2', data: stored.current.data }); return; }
      if (url.pathname === '/drive/v3/files/smoke-upload' && url.searchParams.get('alt') === 'media') { json(200, uploadedBackup); return; }
      if (url.pathname === '/upload/drive/v3/files' && request.method === 'POST') {
        try { uploadedBackup = JSON.parse(body.split('\r\n\r\n')[2].split('\r\n--')[0]); json(200, { id: 'smoke-upload' }); }
        catch { json(400, {}); }
        return;
      }
      json(404, {});
    });
  });
  await new Promise(resolve => syncServer.listen(0, '127.0.0.1', resolve));
  const googleBase = `http://127.0.0.1:${syncServer.address().port}`;
  await page.evaluate(({ base }) => {
    localStorage.setItem('molliplog:test-google', JSON.stringify({
      desktopClientId: 'smoke-client.apps.googleusercontent.com', desktopClientSecret: 'smoke-secret',
      tokenUrl: `${base}/token`, revokeUrl: `${base}/revoke`, endpoints: { api: `${base}/drive/v3`, upload: `${base}/upload/drive/v3` },
    }));
    const invoke = window.__TAURI_INTERNALS__.invoke;
    globalThis.__smokeNativeFailures = [];
    window.__TAURI_INTERNALS__.invoke = async (...args) => {
      try { return await invoke(...args); }
      catch (error) { globalThis.__smokeNativeFailures.push({ command: args[0], error: String(error) }); throw error; }
    };
  }, { base: googleBase });
  await page.locator('.tabbar').getByRole('button', { name: '설정', exact: true }).click();
  await page.getByRole('button', { name: '구글로 로그인', exact: true }).click();
  // 테스트 실행에서는 앱이 브라우저를 여는 대신 동의 화면 주소를 격리 폴더에 남긴다
  const oauthUrlFile = path.join(childEnvironment.MOLLIPLOG_TEST_DATA_DIR, 'oauth-url.txt');
  for (let attempt = 0; attempt < 100 && !fs.existsSync(oauthUrlFile); attempt++) {
    const status = await page.locator('.sync-fields [role="status"]').textContent({ timeout: 100 }).catch(() => null);
    if (status) throw new Error(status);
    await sleep(100);
  }
  const authUrl = new URL(fs.readFileSync(oauthUrlFile, 'utf8'));
  const redirect = authUrl.searchParams.get('redirect_uri');
  report.oauth = { host: authUrl.host, redirect, scope: authUrl.searchParams.get('scope'), challengeMethod: authUrl.searchParams.get('code_challenge_method') };
  // 브라우저 대신 테스트가 돌아오기 요청을 보낸다. 다른 경로(파비콘)는 무시돼야 한다
  const favicon = await fetch(`${redirect}/favicon.ico`).then(r => r.status).catch(error => String(error));
  const landing = await fetch(`${redirect}/?code=smoke-code&state=${encodeURIComponent(authUrl.searchParams.get('state'))}&scope=${encodeURIComponent('https://www.googleapis.com/auth/drive.appdata')}`);
  report.oauth.favicon = favicon;
  report.oauth.landing = { status: landing.status, text: (await landing.text()).includes('몰입로그로 돌아가 주세요') };
  await page.getByText('smoke@example.test', { exact: true }).waitFor({ timeout: 15000 });
  const authFiles = fs.readdirSync(profile, { recursive: true }).filter(file => file.endsWith('google-account.json'));
  const authText = authFiles.map(file => fs.readFileSync(path.join(profile, file), 'utf8')).join('');
  const dataText = fs.readFileSync(storedFile, 'utf8');
  report.checks.push({ name: 'Google loopback sign-in uses PKCE, drive.appdata only, and ignores stray requests',
    pass: report.oauth.host === 'accounts.google.com' && /^http:\/\/127\.0\.0\.1:\d+$/.test(redirect ?? '') && report.oauth.scope === 'https://www.googleapis.com/auth/drive.appdata'
      && report.oauth.challengeMethod === 'S256' && favicon === 404 && report.oauth.landing.text });
  const exchange = syncRequests.find(request => request.form?.grant_type === 'authorization_code');
  report.checks.push({ name: 'authorization code exchange carries the PKCE verifier and loopback redirect',
    pass: exchange?.form.code === 'smoke-code' && Boolean(exchange?.form.code_verifier) && exchange?.form.redirect_uri === redirect });
  report.checks.push({ name: 'refresh token is kept outside work records and backups',
    pass: authText.includes('smoke-refresh-token') && !dataText.includes('smoke-refresh-token') && !dataText.includes('smoke-access') });
  await sleep(1500);
  await page.getByRole('button', { name: '드라이브 상태 확인', exact: true }).click();
  await page.waitForFunction(() => /드라이브 기록|아직 백업|못했|만료|권한|바뀌었/.test(document.querySelector('.sync-fields [role="status"]')?.textContent ?? ''));
  report.syncReadStatus = await page.locator('.sync-fields [role="status"]').textContent();
  report.nativeHttpFailures = await page.evaluate(() => globalThis.__smokeNativeFailures);
  if (!report.syncReadStatus.includes('드라이브 기록')) throw new Error(report.syncReadStatus);
  await page.getByRole('button', { name: '기록 합쳐 동기화', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '동기화', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.sync-fields [role="status"]')?.textContent.includes('업로드한 파일을 다시 읽어 확인했어요'));
  report.sync = { requests: syncRequests.map(({ form, ...request }) => ({ ...request, grant: form?.grant_type })), uploadedFormat: uploadedBackup?.format };
  report.checks.push({ name: 'expired access token is refreshed with the stored refresh token',
    pass: syncRequests.some(request => request.form?.grant_type === 'refresh_token' && request.form.refresh_token === 'smoke-refresh-token') });
  report.checks.push({ name: 'native HTTP transport reads the Drive app folder without browser CORS',
    pass: syncRequests.some(request => request.path === '/drive/v3/files' && request.spaces === 'appDataFolder' && request.authorization?.startsWith('Bearer ')) });
  report.checks.push({ name: 'native Drive upload creates and verifies an independent backup',
    pass: syncRequests.some(request => request.method === 'POST' && request.path === '/upload/drive/v3/files') && uploadedBackup?.format === 'molliplog-sync-v3' && driveVersion === 7 });
  } else report.checks.push({ name: 'Google Drive sync (dev build only: needs the test Google hook)', pass: true, skipped: true });
  await page.locator('.tabbar').getByRole('button', { name: '타이머', exact: true }).click();
  await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('plugin:event|emit', { event: 'native-action', payload: 'toggle' }));
  await page.waitForFunction(() => document.querySelector('.primary-btn')?.textContent.includes('일시정지'));
  await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('plugin:event|emit', { event: 'native-action', payload: 'toggle' }));
  await page.waitForFunction(() => document.querySelector('.primary-btn')?.textContent.includes('계속하기'));
  report.checks.push({ name: 'native action bridge starts and pauses selected timer', pass: true });
  report.integrations = await page.evaluate(async () => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const tray = await invoke('plugin:tray|get_by_id', { id: 'main-tray' });
    const shortcuts = await invoke('configure_native_shortcuts', { enabled: true });
    const notificationPermission = await invoke('plugin:notification|is_permission_granted');
    let trayTooltip = { available: true };
    try { await invoke('update_tray_tooltip', { title: '몰입로그 기능 점검' }); }
    catch (error) { trayTooltip = { available: false, error: String(error) }; }
    for (const status of ['normal', 'paused', 'none']) {
      await invoke('plugin:window|set_progress_bar', { label: 'main', value: { status, progress: 50 } });
    }
    return { tray, shortcuts, notificationPermission, trayTooltip };
  });
  report.checks.push({ name: 'native tray registered', pass: Number.isInteger(report.integrations.tray) });
  report.checks.push({ name: 'OS tray tooltip update', pass: report.integrations.trayTooltip.available,
    ...(report.integrations.trayTooltip.available ? {} : {
      skipped: report.integrations.trayTooltip.error.includes('os error 1460'), reason: report.integrations.trayTooltip.error,
    }) });
  report.checks.push({ name: 'OS global shortcuts register successfully', pass: report.integrations.shortcuts.length === 0 });
  report.checks.push({ name: 'native notification and taskbar APIs available', pass: typeof report.integrations.notificationPermission === 'boolean' });
  await page.evaluate(async () => {
    const invoke = (command, args = {}) => window.__TAURI_INTERNALS__.invoke(`plugin:window|${command}`, { label: 'main', ...args });
    globalThis.__nativeSmoke = { w: {
      innerSize: () => invoke('inner_size'), outerPosition: () => invoke('outer_position'),
      isMaximized: () => invoke('is_maximized'), isAlwaysOnTop: () => invoke('is_always_on_top'),
      scaleFactor: () => invoke('scale_factor'), unmaximize: () => invoke('unmaximize'),
    } };
    await invoke('set_size', { value: { Logical: { width: 340, height: 660 } } });
    await invoke('set_position', { value: { Logical: { x: 120, y: 90 } } });
    await invoke('set_always_on_top', { value: false });
  });
  const geometry = () => page.evaluate(async () => {
    const invoke = command => window.__TAURI_INTERNALS__.invoke(`plugin:window|${command}`, { label: 'main' });
    const [size, position, maximized, pinned, scale] = await Promise.all([
      invoke('inner_size'), invoke('outer_position'), invoke('is_maximized'), invoke('is_always_on_top'), invoke('scale_factor'),
    ]);
    return { width: size.width / scale, height: size.height / scale, x: position.x, y: position.y, maximized, pinned, scale };
  });
  await page.waitForFunction(async () => {
    const invoke = command => window.__TAURI_INTERNALS__.invoke(`plugin:window|${command}`, { label: 'main' });
    const [size, position, scale] = await Promise.all([invoke('inner_size'), invoke('outer_position'), invoke('scale_factor')]);
    return Math.abs(size.width / scale - 340) <= 1 && Math.abs(size.height / scale - 660) <= 1 && Math.abs(position.x / scale - 120) <= 1 && Math.abs(position.y / scale - 90) <= 1;
  });
  const baseline = await geometry();
  report.baseline = baseline;
  await page.locator('.tv-mini').click();
  await page.waitForSelector('.mini:not(.preview)');
  const mini = await geometry();
  report.checks.push({ name: 'native mini dimensions and pin', pass: mini.width === 320 && mini.height === 176 && mini.pinned && !mini.maximized, actual: mini });
  const miniDuplicateCode = await reopenUsingSecondInstance();
  await expect.poll(async () => {
    const { width, height, pinned } = await geometry();
    return { width, height, pinned };
  }, { timeout: 15000 }).toEqual({ width: 320, height: 176, pinned: true });
  const reopenedMini = await geometry();
  report.checks.push({ name: 'reopening a hidden mini window preserves dimensions', pass: miniDuplicateCode === 0 && reopenedMini.width === 320 && reopenedMini.height === 176 && reopenedMini.pinned, actual: reopenedMini });
  for (let reload = 1; reload <= 3; reload++) {
    await page.reload();
    await page.waitForSelector('.mini:not(.preview)');
    await page.waitForFunction(async () => {
      const invoke = command => window.__TAURI_INTERNALS__.invoke(`plugin:window|${command}`, { label: 'main' });
      const [size, scale, pinned] = await Promise.all([invoke('inner_size'), invoke('scale_factor'), invoke('is_always_on_top')]);
      return size.width / scale === 320 && size.height / scale === 176 && pinned;
    }, undefined, { timeout: 5000 });
    const hydrationSamples = [];
    for (let sample = 0; sample < 5; sample++) { await sleep(100); hydrationSamples.push(await geometry()); }
    (report.hydrationSamples ??= []).push(hydrationSamples);
    const reloadedMini = await geometry();
    report.checks.push({ name: `mini survives WebView reload ${reload}`, pass: reloadedMini.width === 320 && reloadedMini.height === 176 && reloadedMini.pinned, actual: reloadedMini });
  }
  await page.getByRole('button', { name: '큰 창으로', exact: true }).click();
  await page.waitForSelector('.app');
  const restored = await geometry();
  report.checks.push({ name: 'normal bounds and pin restored', pass: JSON.stringify(restored) === JSON.stringify(baseline), actual: restored });
  report.checks.push({ name: 'compact native window stays non-maximizable', pass: !await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('plugin:window|is_maximizable', { label: 'main' })) });
  report.csp = await page.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? null);
  await page.screenshot({ path: path.join(root, '.design-review', `${reportName}.png`) });
  report.checks.push({ name: 'no runtime page errors', pass: report.pageErrors.length === 0 });
  if (production) {
    report.checks.push({ name: 'embedded app origin', pass: new URL(report.url).hostname === 'tauri.localhost' });
    report.cspProbe = await page.evaluate(() => new Promise(resolve => {
      const listener = event => {
        document.removeEventListener('securitypolicyviolation', listener);
        resolve({ blockedURI: event.blockedURI, directive: event.effectiveDirective, policy: event.originalPolicy, executed: Boolean(globalThis.__cspProbeExecuted) });
      };
      document.addEventListener('securitypolicyviolation', listener);
      const script = document.createElement('script');
      script.src = 'data:text/javascript,globalThis.__cspProbeExecuted=true';
      document.head.append(script);
      setTimeout(() => { document.removeEventListener('securitypolicyviolation', listener); resolve({ executed: Boolean(globalThis.__cspProbeExecuted) }); }, 1500);
    }));
    const scriptPolicy = report.cspProbe.policy?.split(';').find(part => part.trim().startsWith('script-src '));
    report.checks.push({ name: 'production CSP present', pass: Boolean(scriptPolicy?.includes("'self'")) && !scriptPolicy.includes("'unsafe-inline'") });
    report.checks.push({ name: 'production CSP blocks untrusted script', pass: report.cspProbe.directive === 'script-src-elem' && !report.cspProbe.executed });
  } else {
    const preserved = storedFile + '.smoke-preserved';
    fs.renameSync(storedFile, preserved);
    fs.mkdirSync(storedFile);
    restoreFixtureFile = () => {
      fs.rmdirSync(storedFile);
      fs.renameSync(preserved, storedFile);
    };
    await page.locator('.primary-btn').click();
    await page.locator('.storage-notice').waitFor();
    // 저장에 실패하면 앱 안의 확인 창이 뜨고, 취소하면 창이 남는다
    const closePrompt = page.getByRole('alertdialog', { name: '저장되지 않은 변경 사항이 있어요' });
    await page.locator('.titlebar .win-btn.close').click();
    await closePrompt.getByRole('button', { name: '취소', exact: true }).click();
    await closePrompt.waitFor({ state: 'hidden' });
    await page.evaluate(async () => await window.__TAURI_INTERNALS__.invoke('plugin:window|close', { label: 'main' }));
    await closePrompt.getByRole('button', { name: '취소', exact: true }).click();
    await closePrompt.waitFor({ state: 'hidden' });
    report.checks.push({ name: 'titlebar and native close offer cancel on save failure', pass: !page.isClosed() });
    const closed = page.waitForEvent('close', { timeout: 15000 });
    await page.locator('.titlebar .win-btn.close').click();
    await closePrompt.getByRole('button', { name: '닫기', exact: true }).click();
    await closed;
    report.checks.push({ name: 'confirmed unsaved close exits successfully', pass: page.isClosed() });
  }
  // Preserve explicit unavailable-OS checks instead of abandoning the remaining
  // window checks. A skipped capability is never reported as a successful check.
  report.ok = report.checks.every(check => check.pass || check.skipped);
} catch (error) {
  report.error = error.stack;
  report.ok = false;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (syncServer) await new Promise(resolve => { syncServer.close(resolve); syncServer.closeAllConnections(); });
  if (duplicate && duplicate.exitCode === null) duplicate.kill();
  if (app.exitCode === null) app.kill();
  await Promise.race([new Promise(resolve => app.once('exit', resolve)), sleep(3000)]);
  restoreFixtureFile?.();
  report.finished = new Date().toISOString();
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}
