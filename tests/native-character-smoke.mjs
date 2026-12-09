import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { chromium } from '@playwright/test';
import { BaseDirectory } from '@tauri-apps/api/path';

// Requires embedded assets and either a debug build or the review-profile feature.
const root = process.cwd();
const output = path.join(root, '.design-review');
fs.mkdirSync(output, { recursive: true });
const profile = fs.mkdtempSync(path.join(output, 'native-smoke-profile-character-'));
const dataDirectory = path.join(profile, 'native-data');
const characters = path.join(dataDirectory, 'characters');
fs.mkdirSync(characters, { recursive: true });
const png = fs.readFileSync(path.join(root, 'tests/fixtures/character-still.png'));
const sheet = fs.readFileSync(path.join(root, 'tests/fixtures/character-sheet.png'));
const image = { id: 'kept-image', mime: 'image/png', width: png.readUInt32BE(16), height: png.readUInt32BE(20), bytes: png.length,
  grid: { columns: 1, rows: 1 }, cells: [0], sourceName: 'native-fixture.png' };
const initial = { version: 1, activeId: 'native-pack', packs: [{ id: 'native-pack', name: 'Native character', createdAt: 1, updatedAt: 1,
  images: [image], states: { idle: { imageId: image.id, frames: [0], fps: 0, loop: true } },
  fit: { scale: 1, offsetX: 0, offsetY: 0, shadow: true, bounce: false, pixelated: false },
}] };
fs.writeFileSync(path.join(characters, 'library.json'), JSON.stringify(initial));
fs.writeFileSync(path.join(characters, 'kept-image.png'), png);
fs.writeFileSync(path.join(characters, 'startup-orphan.png'), png);
fs.writeFileSync(path.join(characters, 'notes.txt'), 'unmanaged file');

const portProbe = createServer();
await new Promise(resolve => portProbe.listen(0, '127.0.0.1', resolve));
const port = portProbe.address().port;
await new Promise(resolve => portProbe.close(resolve));
const binary = process.env.MOLLIPLOG_SMOKE_BINARY ?? path.join(output, 'molliplog-character-smoke.exe');
const env = { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile, MOLLIPLOG_TEST_DATA_DIR: dataDirectory,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1` };
const report = { started: new Date().toISOString(), binary, profile, checks: [], pageErrors: [] };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let app;
let browser;
let page;
let secondary;
async function openApp() {
  app = spawn(binary, [], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env });
  report.pids ??= []; report.pids.push(app.pid);
  app.stderr.on('data', chunk => { report.stderr = (report.stderr ?? '') + chunk; });
  for (let attempt = 0; attempt < 150; attempt++) {
    if (app.exitCode !== null) throw new Error('Native application exited early');
    try { if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) break; } catch {}
    await sleep(200);
  }
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const context = browser.contexts()[0];
  page = context.pages()[0] ?? await context.waitForEvent('page');
  page.on('pageerror', error => report.pageErrors.push(error.message));
  await page.waitForSelector('.app');
  const actual = await page.evaluate(directory => window.__TAURI_INTERNALS__.invoke('plugin:path|resolve_directory', { directory }), BaseDirectory.AppData);
  if (path.resolve(actual) !== path.resolve(dataDirectory)) throw new Error('Native storage is not isolated');
  report.url = page.url();
  report.scripts = await page.locator('script[src]').evaluateAll(nodes => nodes.map(node => node.src));
}
async function closeApp() {
  if (browser) { await browser.close().catch(() => {}); browser = null; }
  if (app && app.exitCode === null) {
    const exited = new Promise(resolve => app.once('exit', resolve));
    app.kill();
    await Promise.race([exited, sleep(3000)]);
  }
  for (let attempt = 0; attempt < 50; attempt++) {
    try { await fetch(`http://127.0.0.1:${port}/json/version`); }
    catch { break; }
    await sleep(100);
  }
}
const invoke = (command, args = {}) => page.evaluate(({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args), { command, args });
async function rejects(command, args) { try { await invoke(command, args); return false; } catch { return true; } }
async function showExistingApp() {
  secondary = spawn(binary, [], { windowsHide: true, stdio: 'ignore', env });
  const code = await Promise.race([new Promise(resolve => secondary.once('exit', resolve)), sleep(15000).then(() => 'timeout')]);
  if (code !== 0) throw new Error('Second instance did not restore the existing app');
  await page.waitForFunction(() => document.querySelector('.ring-molly.character')?.dataset.motion === 'on', undefined, { polling: 100 });
  await page.waitForFunction(() => document.querySelector('.ring-molly.character')?.dataset.frame !== '0', undefined, { polling: 100 });
}
async function verifyFrontendBinaryTransfer() {
  // Observe the real IPC fetch without replacing Tauri's immutable invoke hook.
  // Only the dedicated fixture upload bytes and character transport metadata are kept.
  await page.evaluate(() => {
    const original = window.fetch;
    const probe = { writes: [], reads: [] };
    window.characterBinaryProbe = probe;
    window.restoreCharacterFetch = () => { window.fetch = original; };
    window.fetch = async function (input, init) {
      const url = String(input);
      if (url.endsWith('/character_write_image')) {
        const headers = new Headers(init?.headers);
        probe.writes.push({ id: headers.get('x-character-id'), contentType: headers.get('content-type'),
          uint8: init?.body instanceof Uint8Array,
          bytes: init?.body instanceof Uint8Array ? Array.from(init.body) : [] });
      }
      const response = await original.call(this, input, init);
      if (url.endsWith('/character_read_image')) {
        const request = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        probe.reads.push({ id: request.id, binary: request.binary === true,
          contentType: response.headers.get('content-type'), ok: response.headers.get('Tauri-Response') === 'ok' });
      }
      return response;
    };
  });
  try {
    await page.locator('.tabbar').getByRole('button', { name: '설정', exact: true }).click();
    await page.getByRole('button', { name: '새 캐릭터 만들기', exact: true }).click();
    const editor = page.getByRole('dialog', { name: '새 캐릭터 만들기', exact: true });
    await editor.getByLabel('캐릭터 그림 파일', { exact: true }).setInputFiles(path.join(root, 'tests/fixtures/character-idle.png'));
    await editor.locator('.character-image-chip').waitFor();
    await editor.getByRole('button', { name: '3. 맞추기', exact: true }).click();
    await editor.getByLabel('캐릭터 이름', { exact: true }).fill('Native binary UI probe');
    await editor.getByRole('button', { name: '저장하고 쓰기', exact: true }).click();
    await editor.waitFor({ state: 'hidden' });
    const library = JSON.parse(await invoke('character_list'));
    const pack = library.packs.find(item => item.name === 'Native binary UI probe');
    if (!pack) throw new Error('UI upload did not save its character pack');
    await page.waitForSelector(`.character[data-character-id="${pack.id}"]`);
    const probe = await page.evaluate(() => window.characterBinaryProbe);
    const write = probe.writes.find(item => item.id === pack.images[0].id);
    const read = probe.reads.find(item => item.id === pack.images[0].id && item.ok);
    const stored = fs.readFileSync(path.join(characters, `${pack.images[0].id}.png`));
    report.checks.push({ name: 'frontend UI uploads raw Uint8Array bytes with an image-id header',
      pass: Boolean(write?.uint8 && write.contentType === 'application/octet-stream'
        && stored.equals(Buffer.from(write.bytes)) && stored.length === pack.images[0].bytes) });
    report.checks.push({ name: 'frontend UI reads the saved image through a binary IPC response',
      pass: Boolean(read?.binary && read.contentType?.startsWith('application/octet-stream')) });
    await page.getByRole('button', { name: 'Native binary UI probe 캐릭터 지우기', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '지우기', exact: true }).click();
    await page.locator(`.character-card[data-pack-id="${pack.id}"]`).waitFor({ state: 'hidden' });
    await page.locator('.character-card[data-pack-id="native-pack"] .character-pick').click();
    await page.waitForFunction(() => document.querySelector('.character-card[data-pack-id="native-pack"] .character-pick')?.getAttribute('aria-pressed') === 'true');
    const restored = JSON.parse(await invoke('character_list'));
    report.checks.push({ name: 'UI upload probe removes only its temporary pack and restores selection',
      pass: restored.activeId === initial.activeId && restored.packs.length === 1
        && restored.packs[0].id === initial.packs[0].id && !fs.existsSync(path.join(characters, `${pack.images[0].id}.png`)) });
    await page.locator('.tabbar').getByRole('button', { name: '타이머', exact: true }).click();
  } finally { await page.evaluate(() => window.restoreCharacterFetch()); }
}
try {
  await openApp();
  await page.waitForSelector('.character[data-image-id="kept-image"]');
  report.checks.push({ name: 'native PNG is rendered from the isolated character library', pass: true });
  report.checks.push({ name: 'startup cleanup preserves live and unmanaged files', pass: !fs.existsSync(path.join(characters, 'startup-orphan.png')) && fs.existsSync(path.join(characters, 'kept-image.png')) && fs.existsSync(path.join(characters, 'notes.txt')) });
  const timerFile = path.join(dataDirectory, 'records', 'current.json');
  for (let attempt = 0; attempt < 50; attempt++) {
    try { if (JSON.parse(fs.readFileSync(timerFile, 'utf8')).current?.data) break; } catch {}
    await sleep(100);
  }
  const timerBefore = JSON.stringify(JSON.parse(fs.readFileSync(timerFile, 'utf8')).current.data);
  await verifyFrontendBinaryTransfer();
  report.checks.push({ name: 'native command rejects path traversal', pass:
    await rejects('character_write_image', { id: '../escape', bytes: [...png] }) &&
    await rejects('character_read_image', { id: '../escape' }) &&
    await rejects('character_delete_image', { id: '../escape' }) });
  report.checks.push({ name: 'native command rejects non-image bytes', pass: await rejects('character_write_image', { id: 'invalid-image', bytes: [60, 115, 118, 103, 62] }) });
  report.checks.push({ name: 'native command protects referenced files', pass: await rejects('character_delete_image', { id: 'kept-image' }) });
  report.checks.push({ name: 'native command rejects immutable image replacement', pass: await rejects('character_write_image', { id: 'kept-image', bytes: [...png, 0] }) });
  const previous = await invoke('character_list');
  await invoke('character_write_image', { id: 'second-image', bytes: [...sheet] });
  const next = structuredClone(initial);
  next.packs[0].images = [{ ...image, id: 'second-image', width: 96, height: 32, bytes: sheet.length, grid: { columns: 3, rows: 1 }, cells: [0, 1, 2] }];
  next.packs[0].states.idle.imageId = 'second-image';
  next.packs[0].states.idle.frames = [0, 1, 2];
  next.packs[0].states.idle.fps = 8;
  const json = JSON.stringify(next);
  await invoke('character_save_library', { json, expected: previous });
  report.checks.push({ name: 'native atomic library save persists image bytes', pass: (await invoke('character_list')) === json && Buffer.from(await invoke('character_read_image', { id: 'second-image' })).equals(sheet) });
  report.checks.push({ name: 'native list rejects stale writers', pass: await rejects('character_save_library', { json: previous, expected: previous }) && (await invoke('character_list')) === json });
  const broken = structuredClone(next); broken.packs[0].images[0].id = 'missing-image'; broken.packs[0].states.idle.imageId = 'missing-image';
  report.checks.push({ name: 'missing image save keeps the previous list', pass: await rejects('character_save_library', { json: JSON.stringify(broken), expected: json }) && (await invoke('character_list')) === json });
  await page.reload();
  await page.waitForSelector('.character[data-image-id="second-image"]');
  report.checks.push({ name: 'saved PNG character survives WebView reload', pass: true });
  report.checks.push({ name: 'character operations leave timer records unchanged', pass: timerBefore === JSON.stringify(JSON.parse(fs.readFileSync(timerFile, 'utf8')).current.data) });
  await page.waitForFunction(() => Number(document.querySelector('.ring-molly.character')?.dataset.frame) > 0);
  report.checks.push({ name: 'native visible sprite advances animation frames', pass: true });
  await page.getByRole('button', { name: '최소화', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.ring-molly.character')?.dataset.motion === 'off', undefined, { polling: 100 });
  await sleep(400);
  const minimized = await invoke('plugin:window|is_minimized', { label: 'main' });
  const minimizedFrame = await page.locator('.ring-molly.character').getAttribute('data-frame');
  await showExistingApp();
  report.checks.push({ name: 'native minimize pauses at first frame and restore resumes', pass: minimized && minimizedFrame === '0' });
  await invoke('plugin:window|hide', { label: 'main' });
  await page.waitForFunction(() => document.querySelector('.ring-molly.character')?.dataset.motion === 'off', undefined, { polling: 100 });
  await sleep(400);
  const hidden = !await invoke('plugin:window|is_visible', { label: 'main' });
  const hiddenFrame = await page.locator('.ring-molly.character').getAttribute('data-frame');
  await showExistingApp();
  report.checks.push({ name: 'native hidden window pauses at first frame and showing resumes', pass: hidden && hiddenFrame === '0' });
  await invoke('character_write_image', { id: 'restart-orphan', bytes: [...png] });
  await closeApp();
  await openApp();
  await page.waitForSelector('.character[data-image-id="second-image"]');
  report.checks.push({ name: 'process restart restores the selected character and cleans only orphans', pass: !fs.existsSync(path.join(characters, 'restart-orphan.png')) && !fs.existsSync(path.join(characters, 'kept-image.png')) && fs.existsSync(path.join(characters, 'second-image.png')) });
  await page.screenshot({ path: path.join(output, 'native-character-smoke.png') });
  // This file belongs exclusively to this test's profile. Simulate disk corruption.
  fs.writeFileSync(path.join(characters, 'second-image.png'), 'corrupt image');
  await page.reload();
  await page.waitForSelector('.app');
  await page.waitForFunction(() => document.querySelector('.ring-molly')?.tagName.toLowerCase() === 'svg');
  report.checks.push({ name: 'unreadable selected image falls back to Molly', pass: await page.locator('.character[data-character-id="native-pack"]').count() === 0 });
  report.checks.push({ name: 'no runtime page errors', pass: report.pageErrors.length === 0 });
  report.ok = report.checks.every(check => check.pass);
} catch (error) { report.ok = false; report.error = String(error.stack ?? error); }
finally {
  if (secondary && secondary.exitCode === null) secondary.kill();
  await closeApp();
  report.finished = new Date().toISOString();
  fs.writeFileSync(path.join(output, 'native-character-smoke.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  // Profiles are intentionally retained: deletion was rejected by approval policy.
  if (!report.ok) process.exitCode = 1;
}
