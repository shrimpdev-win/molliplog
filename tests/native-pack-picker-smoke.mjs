import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { chromium, expect } from '@playwright/test';
const directory = path.resolve(process.env.MOLLIPLOG_EVIDENCE_DIR ?? 'output/native-smoke/pack-picker');
fs.mkdirSync(directory, { recursive: true });
const binary = path.resolve(process.env.MOLLIPLOG_SMOKE_BINARY ?? 'src-tauri/target/debug/molliplog.exe');
const profile = fs.mkdtempSync(path.join(directory, 'profile-'));
const png = fs.readFileSync('tests/fixtures/character-idle.png');
const pack = { id: 'probe-character', name: '가져오기 진단', createdAt: 1, updatedAt: 1,
  images: [{ id: 'probe-image', mime: 'image/png', width: png.readUInt32BE(16), height: png.readUInt32BE(20), bytes: png.length,
    grid: { columns: 1, rows: 1 }, cells: [0], sourceName: 'character-idle.png' }],
  states: { idle: { imageId: 'probe-image', frames: [0], fps: 8, loop: true } },
  fit: { scale: 1, offsetX: 0, offsetY: 0, shadow: true, bounce: true, pixelated: false } };
const characterFile = path.join(profile, '캐릭터 테스트.molli-character.json');
fs.writeFileSync(characterFile, JSON.stringify({ format: 'molliplog-character-v1', pack, images: { 'probe-image': `data:image/png;base64,${png.toString('base64')}` } }));
const wav = Buffer.alloc(44 + 16000);
wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(16000, 40);
const soundFile = path.join(profile, '사운드 테스트.molli-sound.json');
fs.writeFileSync(soundFile, JSON.stringify({ format: 'molliplog-sound-pack', version: 1, pack: { id: 'probe-sound', name: '가져오기 진단',
  clips: [{ id: 'probe-clip', name: '진단', mime: 'audio/wav', bytes: wav.length, duration: 1, data: wav.toString('base64') }], cues: {} } }));
const server = createServer(); await new Promise(r => server.listen(0, '127.0.0.1', r)); const port = server.address().port; await new Promise(r => server.close(r));
const pause = ms => new Promise(r => setTimeout(r, ms));
const app = spawn(binary, [], { windowsHide: true, stdio: 'ignore', env: { ...process.env,
  WEBVIEW2_USER_DATA_FOLDER: profile, MOLLIPLOG_TEST_DATA_DIR: path.join(profile, 'native-data'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`,
} });
const report = { profile, checks: [], errors: [] }; let browser, page;
async function inspectDialog(title, files) {
  const reportPath = path.join(profile, `dialog-${report.checks.length}.json`);
  const args = ['-NoProfile', '-WindowStyle', 'Hidden', '-File', path.resolve('tests/fixtures/pack-picker.ps1'),
    '-TargetProcessId', String(app.pid), '-ExpectedExecutablePath', binary, '-DialogTitle', title, '-ReportFile', reportPath];
  if (files) {
    const selection = path.join(profile, 'selection.json'); fs.writeFileSync(selection, JSON.stringify(files));
    args.push('-SelectionFile', selection);
  }
  await new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', args, { windowsHide: true }); let output = '';
    child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; });
    child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(new Error(`Native dialog helper ${code}: ${output}`)));
  });
  const dialog = JSON.parse(fs.readFileSync(reportPath, 'utf8').replace(/^\uFEFF/, ''));
  expect(dialog.visible && dialog.ownedByApp && dialog.ownerDisabled).toBe(true);
  report.checks.push(dialog);
}
try {
  for (let i = 0; i < 150; i++) {
    if (app.exitCode !== null) throw new Error(`App exited ${app.exitCode}`);
    try { if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) break; } catch {}
    await pause(200);
  }
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); page = browser.contexts()[0].pages()[0];
  page.on('pageerror', e => report.errors.push(e.message));
  await page.waitForSelector('.app');
  const invoke = (cmd, args = {}) => page.evaluate(({ cmd, args }) => window.__TAURI_INTERNALS__.invoke(cmd, args), { cmd, args });
  const { BaseDirectory } = await import('@tauri-apps/api/path');
  const data = await invoke('plugin:path|resolve_directory', { directory: BaseDirectory.AppData });
  expect(path.resolve(data).startsWith(path.resolve(profile) + path.sep)).toBe(true);
  await invoke('plugin:window|set_always_on_top', { label: 'main', value: true });
  report.environment = await page.evaluate(() => ({ agent: navigator.userAgent, secure: isSecureContext, uuid: typeof crypto.randomUUID }));
  await page.getByRole('button', { name: '설정', exact: true }).click();
  for (const [name, file, dialogName] of [['캐릭터 팩 가져오기', characterFile, '새 캐릭터 만들기'], ['사운드팩 가져오기', soundFile, '사운드팩 편집']]) {
    const button = page.getByRole('button', { name, exact: true });
    await button.click();
    await inspectDialog(name);
    await expect(button).toBeEnabled();
    await button.click();
    await inspectDialog(name, [file]);
    const dialog = page.getByRole('dialog', { name: dialogName, exact: true });
    await expect(dialog).toBeVisible({ timeout: 15000 });
    if (dialogName === '새 캐릭터 만들기') {
      await dialog.getByRole('button', { name: '3. 맞추기', exact: true }).click();
      await dialog.getByRole('button', { name: '저장만', exact: true }).click();
    } else await dialog.getByRole('button', { name: '사운드팩 저장', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    report.checks.push(`${name}: file selection, decode, editor and save passed`);
  }
  await page.reload(); await page.waitForSelector('.app');
  const characters = JSON.parse(await invoke('character_list'));
  const sounds = JSON.parse(await invoke('sound_library_read'));
  expect(characters.packs).toHaveLength(1); expect(sounds.packs).toHaveLength(1);
  report.checks.push('Both libraries survived native reload');
  expect(report.errors).toEqual([]);
} catch (e) {
  report.failure = String(e.stack ?? e); process.exitCode = 1;
  if (page) { report.alerts = await page.getByRole('alert').allTextContents().catch(() => []); await page.screenshot({ path: path.join(directory, 'failure.png') }).catch(() => {}); }
} finally {
  await browser?.close(); if (app.exitCode === null) app.kill();
  fs.writeFileSync(path.join(directory, 'native-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
