import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import { BaseDirectory } from '@tauri-apps/api/path';

// Use a debug build or opt-in review-profile, never an ordinary production build.
if (!process.env.MOLLIPLOG_SMOKE_BINARY) throw new Error('Set MOLLIPLOG_SMOKE_BINARY to a debug or review-profile executable.');
const root = process.cwd();
const binary = path.resolve(process.env.MOLLIPLOG_SMOKE_BINARY);
const output = path.resolve(process.env.MOLLIPLOG_EVIDENCE_DIR ?? path.join(root, 'output/native-smoke/integrity'));
fs.mkdirSync(output, { recursive: true });
const profile = fs.mkdtempSync(path.join(output, 'native-integrity-'));
const report = { started: new Date().toISOString(), binary, profile, checks: [] };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let app, browser;
let port = 9241;

function inside(target) {
  const resolved = path.resolve(target);
  if (!resolved.startsWith(path.resolve(profile) + path.sep)) throw new Error('test path escaped isolated profile');
  return resolved;
}

async function launch() {
  const currentPort = port++;
  app = spawn(binary, [], { windowsHide: true, stdio: 'ignore', env: {
    ...process.env, WEBVIEW2_USER_DATA_FOLDER: inside(path.join(profile, `webview-${currentPort}`)),
    MOLLIPLOG_TEST_DATA_DIR: inside(path.join(profile, 'native-data')),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${currentPort} --remote-debugging-address=127.0.0.1`,
  } });
  for (let i = 0; i < 120; i++) {
    if (app.exitCode !== null) throw new Error(`native test exited ${app.exitCode}`);
    try { if ((await fetch(`http://127.0.0.1:${currentPort}/json/version`)).ok) break; } catch {}
    await sleep(250);
  }
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${currentPort}`);
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? await context.waitForEvent('page');
  await page.waitForSelector('.app', { timeout: 30000 });
  const appData = await page.evaluate(directory => window.__TAURI_INTERNALS__.invoke('plugin:path|resolve_directory', { directory }), BaseDirectory.AppData);
  inside(appData);
  return { page, appData };
}

async function stop() {
  if (browser) { await browser.close().catch(() => {}); browser = undefined; }
  if (app?.exitCode === null) {
    const exited = new Promise(resolve => app.once('exit', resolve));
    app.kill(); await Promise.race([exited, sleep(5000)]);
  }
}

function check(name, pass, extra = {}) {
  report.checks.push({ name, pass, ...extra });
  if (!pass) throw new Error(name);
}

async function poll(predicate) {
  for (let i = 0; i < 100; i++) { if (await predicate()) return; await sleep(100); }
  throw new Error('condition did not become true');
}

try {
  let { page, appData } = await launch();
  report.url = page.url();
  report.scripts = await page.evaluate(() => [...document.scripts].map(script => script.src));
  const primary = inside(path.join(appData, 'records/current.json'));
  const previous = inside(path.join(appData, 'records/previous.json'));
  const recoveryDir = inside(path.join(appData, 'records/recovery'));
  await poll(() => fs.existsSync(primary));
  await page.locator('.tabbar').getByRole('button', { name: '기록', exact: true }).click();
  await page.getByRole('button', { name: '기록 추가', exact: true }).click();
  await page.getByRole('dialog').getByLabel('한 일', { exact: true }).fill('integrity-sentinel');
  await page.getByRole('dialog').getByRole('button', { name: '추가', exact: true }).click();
  await poll(() => JSON.parse(fs.readFileSync(primary, 'utf8')).current.data.sessions.some(s => s.name === 'integrity-sentinel'));
  await page.locator('.tabbar').getByRole('button', { name: '설정', exact: true }).click();
  await page.locator('#settings-h').waitFor();
  const backupDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: '백업 내보내기', exact: true }).click();
  const manualBackup = inside(path.join(profile, 'manual-backup.json'));
  fs.copyFileSync(await (await backupDownload).path(), manualBackup);
  check('manual backup export contains the saved record', JSON.parse(fs.readFileSync(manualBackup, 'utf8')).sessions.some(s => s.name === 'integrity-sentinel'));
  const saved = JSON.parse(fs.readFileSync(primary, 'utf8')).current;
  const race = await page.evaluate(async (saved) => {
    const args = { data: JSON.stringify(saved.data), expectedRevision: saved.revision };
    const results = await Promise.allSettled([
      window.__TAURI_INTERNALS__.invoke('records_write', { ...args, writer: 'test-a' }),
      window.__TAURI_INTERNALS__.invoke('records_write', { ...args, writer: 'test-b' }),
    ]);
    return results.map(result => result.status === 'fulfilled' ? 'saved' : String(result.reason));
  }, saved);
  check('native concurrent writers commit exactly one revision', race.filter(x => x === 'saved').length === 1 && race.some(x => x.includes('STORAGE_CONFLICT')), { result: race });
  check('ordinary saves create no automatic previous copy or snapshot rows', !fs.existsSync(previous) && await page.locator('.snapshot-row').count() === 0);
  await stop();
  const broken = '{"current":{"revision":100,"data":{"sessions":["preserve-raw"]';
  fs.writeFileSync(primary, broken);
  ({ page } = await launch());
  await page.waitForSelector('.storage-notice');
  await sleep(500);
  check('malformed primary stays byte-for-byte intact after startup', fs.readFileSync(primary, 'utf8') === broken);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '손상 원본 내보내기', exact: true }).click();
  check('recovery export contains original unescaped bytes', fs.readFileSync(await (await download).path(), 'utf8') === broken);
  await page.locator('.storage-notice').getByRole('button', { name: '현재 데이터로 저장 재개', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '저장 재개', exact: true }).click();
  await poll(() => {
    try { return JSON.parse(fs.readFileSync(primary, 'utf8')).current.revision >= 1; } catch { return false; }
  });
  await expect(page.locator('.storage-notice')).toHaveCount(0);
  check('explicit resume replaces corrupt primary without creating automatic recovery copies', !fs.existsSync(previous) && !fs.existsSync(recoveryDir));
  await page.locator('.tabbar').getByRole('button', { name: '설정', exact: true }).click();
  await page.locator('#settings-h').waitFor();
  await expect(page.getByRole('button', { name: '백업 불러오기', exact: true })).toBeVisible();
  await page.getByLabel('기록 백업 파일', { exact: true }).setInputFiles(manualBackup);
  await page.getByRole('alertdialog').getByRole('button', { name: '불러오기', exact: true }).click();
  await poll(() => {
    try { return JSON.parse(fs.readFileSync(primary, 'utf8')).current.data.sessions.some(s => s.name === 'integrity-sentinel'); } catch { return false; }
  });
  await expect(page.locator('.storage-notice')).toHaveCount(0);
  check('manual backup import restores records through the settings UI', !fs.existsSync(recoveryDir));
  await stop();
  ({ page } = await launch());
  await page.locator('.tabbar').getByRole('button', { name: '기록', exact: true }).click();
  // Log is lazy loaded; a click can finish before its first rows are mounted.
  await page.locator('.log-row').filter({ hasText: 'integrity-sentinel' }).waitFor({ state: 'visible' });
  check('restored record survives a fresh native process', await page.locator('.log-row').filter({ hasText: 'integrity-sentinel' }).count() === 1);
  report.largeData = await page.evaluate(async () => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const current = JSON.parse(await invoke('records_read_raw')).current;
    const base = new Date(2026, 0, 1).getTime();
    const sessions = Array.from({ length: 49999 }, (_, index) => {
      const start = base + index * 60000;
      return { id: `native-large-${index}`, name: `native record ${index}`, projectId: current.data.projects[0].id,
        kind: 'manual', start, end: start + 29000, duration: 29000, segments: [{ start, end: start + 29000 }] };
    });
    const data = { ...current.data, sessions: [...current.data.sessions, ...sessions] };
    const serialized = JSON.stringify(data);
    let started = performance.now();
    let writing = true;
    let writeMs = 0;
    let receipt;
    let windowRequestsDuringWrite = 0;
    const windowRoundTrips = [];
    const write = invoke('records_write', { data: serialized, writer: 'native-benchmark', expectedRevision: current.revision })
      .then(value => { receipt = value; writeMs = performance.now() - started; }).finally(() => { writing = false; });
    const probeWindow = async () => {
      while (writing) {
        const probeStarted = performance.now();
        await invoke('plugin:window|is_visible', { label: 'main' });
        windowRoundTrips.push(performance.now() - probeStarted);
        if (writing) windowRequestsDuringWrite++;
        await new Promise(resolve => setTimeout(resolve, 16));
      }
    };
    await Promise.all([write, probeWindow()]);
    started = performance.now();
    const reread = JSON.parse(await invoke('records_read_raw')).current;
    return { writeMs, readMs: performance.now() - started, jsonBytes: new Blob([serialized]).size, count: reread.data.sessions.length,
      windowRequestsDuringWrite, maxWindowRoundTripMs: Math.max(0, ...windowRoundTrips),
      receiptBytes: new Blob([JSON.stringify(receipt)]).size, receiptHasData: 'data' in receipt };
  });
  check('native atomic save and read retain all 50000 records', report.largeData.count === 50000);
  check('native save acknowledges the commit without returning the full record set', report.largeData.receiptBytes < 512 && !report.largeData.receiptHasData);
  await stop();
  ({ page } = await launch());
  await page.locator('.tabbar').getByRole('button', { name: '기록', exact: true }).click();
  await expect(page.locator('.log-row')).toHaveCount(50, { timeout: 30000 });
  check('native restart preserves 50000 records with bounded list rendering', JSON.parse(fs.readFileSync(primary, 'utf8')).current.data.sessions.length === 50000 && await page.locator('.log-row').count() === 50);
  await page.screenshot({ path: path.join(output, 'native-integrity-50000.png') });
  await page.locator('.tabbar').getByRole('button', { name: '설정', exact: true }).click();
  await page.locator('#settings-h').waitFor();
  const beforeUiSave = JSON.parse(fs.readFileSync(primary, 'utf8')).current;
  const nextTheme = beforeUiSave.data.settings.theme === 'dark' ? 'light' : 'dark';
  const finalTheme = nextTheme === 'dark' ? 'light' : 'dark';
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage, fetch = window.fetch;
    window.commitProbe = { encodedJobs: 0, writes: [] };
    Worker.prototype.postMessage = function (message, ...options) {
      if (message?.kind === 'encode-save') window.commitProbe.encodedJobs++;
      return post.call(this, message, ...options);
    };
    window.fetch = function (input, init) {
      const url = String(input);
      const kind = url.endsWith('/records_write_patch') ? 'patch' : url.endsWith('/records_write') ? 'full' : null;
      if (kind) {
        const binary = init?.body instanceof Uint8Array;
        const bytes = binary ? init.body.byteLength : new Blob([init?.body ?? '']).size;
        const patch = kind === 'patch' && binary ? JSON.parse(new TextDecoder().decode(init.body)) : null;
        window.commitProbe.writes.push({ kind, binary, bytes,
          tokenChecked: typeof patch?.expectedToken === 'string' && patch.expectedToken.length > 0 });
      }
      return fetch.call(this, input, init);
    };
    window.restoreCommitProbe = () => { Worker.prototype.postMessage = post; window.fetch = fetch; };
  });
  await page.getByRole('button', { name: nextTheme === 'dark' ? '다크' : '라이트', exact: true }).click();
  await poll(() => {
    const current = JSON.parse(fs.readFileSync(primary, 'utf8')).current;
    return current.revision > beforeUiSave.revision && current.data.settings.theme === nextTheme;
  });
  await expect(page.locator('.save-status')).toContainText('기기에 저장됨');
  const afterFirstUiSave = JSON.parse(fs.readFileSync(primary, 'utf8')).current;
  const firstWriteCount = await page.evaluate(() => window.commitProbe.writes.length);
  // A legacy fixture may need one full normalized save before its immutable
  // baseline is eligible for patches. The next ordinary edit must be small.
  await page.getByRole('button', { name: finalTheme === 'dark' ? '다크' : '라이트', exact: true }).click();
  await poll(() => {
    const current = JSON.parse(fs.readFileSync(primary, 'utf8')).current;
    return current.revision > afterFirstUiSave.revision && current.data.settings.theme === finalTheme;
  });
  await expect(page.locator('.save-status')).toContainText('기기에 저장됨');
  const commitProbe = await page.evaluate(() => { window.restoreCommitProbe(); return window.commitProbe; });
  const fullWrites = commitProbe.writes.filter(write => write.kind === 'full');
  const patchWrites = commitProbe.writes.filter(write => write.kind === 'patch');
  const secondWrites = commitProbe.writes.slice(firstWriteCount);
  check('large native UI edits use bounded token-checked binary patches after normalization',
    fullWrites.length <= 1 && commitProbe.encodedJobs === fullWrites.length
      && commitProbe.writes.every(write => write.binary && write.bytes > 0)
      && patchWrites.length >= 1 && patchWrites.every(write => write.bytes < 64 * 1024 && write.tokenChecked)
      && secondWrites.length >= 1 && secondWrites.every(write => write.kind === 'patch'),
    { ...commitProbe, firstWriteCount, fullWrites: fullWrites.length, patchWrites: patchWrites.length,
      maxPatchBytes: Math.max(0, ...patchWrites.map(write => write.bytes)) });
  await stop();
  ({ page } = await launch());
  await page.locator('.tabbar').getByRole('button', { name: '설정', exact: true }).click();
  await expect(page.getByRole('button', { name: finalTheme === 'dark' ? '다크' : '라이트', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const afterUiRestart = JSON.parse(fs.readFileSync(primary, 'utf8')).current;
  check('both large native UI edits preserve 50000 records and the final theme after restart',
    afterUiRestart.data.sessions.length === 50000 && afterUiRestart.data.settings.theme === finalTheme
      && afterUiRestart.revision > afterFirstUiSave.revision,
    { records: afterUiRestart.data.sessions.length, finalTheme });
  report.backupPerformance = await page.evaluate(async () => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const current = JSON.parse(await invoke('records_read_raw')).current;
    const data = JSON.stringify(current.data);
    const samples = [];
    const now = Date.now();
    for (let i = 0; i < 12; i++) {
      const started = performance.now();
      await invoke('records_checkpoint', { data, day: '2026-10-30', createdAt: now + i, reason: 'checkpoint' });
      samples.push(performance.now() - started);
    }
    let started = performance.now();
    const summaries = await invoke('records_list_snapshot_summaries');
    const listMs = performance.now() - started;
    const chosen = summaries.find(row => row.sessions === 50000 && row.reason === 'checkpoint');
    started = performance.now();
    const restored = await invoke('records_read_snapshot', { key: chosen.key });
    const restoreReadMs = performance.now() - started;
    const canonical = value => value && typeof value === 'object'
      ? Array.isArray(value) ? value.map(canonical) : Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
    return { copies: summaries.length, listMs, restoreReadMs,
      listBytes: new Blob([JSON.stringify(summaries)]).size, maxCheckpointMs: Math.max(...samples),
      exactRestore: JSON.stringify(canonical(restored.data.sessions)) === JSON.stringify(canonical(current.data.sessions)),
      payloadInList: summaries.some(row => 'data' in row), key: chosen.key };
  });
  check('native backup list transfers summaries only and selected full backup is exact', report.backupPerformance.exactRestore && !report.backupPerformance.payloadInList && report.backupPerformance.listBytes < 50_000);
  const damagedKey = report.backupPerformance.key;
  const archiveStem = path.join(appData, 'records/checkpoints', damagedKey.slice('backup:'.length));
  const archivePaths = ['.json.gz', '.json'].map(extension => inside(`${archiveStem}${extension}`)).filter(file => fs.existsSync(file));
  if (archivePaths.length !== 1) throw new Error('damaged backup fixture must target exactly one existing archive');
  const damagedPath = archivePaths[0];
  fs.writeFileSync(damagedPath, 'damaged isolated recovery fixture');
  const recovery = await page.evaluate(async (key) => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const summaries = await invoke('records_list_snapshot_summaries');
    const damaged = summaries.find(row => row.key === key);
    const healthy = summaries.find(row => row.key !== key && row.sessions === 50000);
    const restored = await invoke('records_read_snapshot', { key: healthy.key });
    return { damaged: !!damaged?.error, healthyRecords: restored.data.sessions.length };
  }, damagedKey);
  check('native damaged backup invalidates cache without hiding other recovery copies', recovery.damaged && recovery.healthyRecords === 50000,
    { ...recovery, archiveExtension: damagedPath.endsWith('.json.gz') ? '.json.gz' : '.json' });
  report.ok = true;
} catch (error) {
  report.ok = false; report.error = String(error.stack ?? error); process.exitCode = 1;
} finally {
  await stop();
  report.finished = new Date().toISOString();
  fs.writeFileSync(path.join(output, 'native-integrity-result.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
