import { expect, test, type Page } from '@playwright/test';
import { initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';
import type { SoundLibrary } from '../../src/state/sound-pack';

function wav(seconds = 2) {
  const samples = seconds * 8000, bytes = Buffer.alloc(44 + samples * 2);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40);
  return bytes;
}
const readLibrary = (page: Page) => page.evaluate(async () => {
  const db = await new Promise<IDBDatabase>(resolve => { const r = indexedDB.open('molliplog-sounds'); r.onsuccess = () => resolve(r.result); });
  try { return await new Promise<SoundLibrary>(resolve => { const r = db.transaction('library').objectStore('library').get('current'); r.onsuccess = () => resolve(r.result); }); }
  finally { db.close(); }
});
const calls = (page: Page) => page.evaluate(() => (window as unknown as { soundCalls: { offset: number; duration: number | null; loop: boolean; stopped: boolean }[] }).soundCalls);
async function instrument(page: Page) {
  await page.addInitScript(() => {
    const soundCalls: { offset: number; duration: number | null; loop: boolean; stopped: boolean }[] = [];
    Object.assign(window, { soundCalls });
    const start = AudioBufferSourceNode.prototype.start, stop = AudioBufferSourceNode.prototype.stop;
    const entries = new WeakMap<AudioBufferSourceNode, typeof soundCalls[number]>();
    AudioBufferSourceNode.prototype.start = function(when = 0, offset = 0, duration?: number) {
      const entry = { offset, duration: duration ?? null, loop: this.loop, stopped: false }; entries.set(this, entry); soundCalls.push(entry);
      start.call(this, when, offset, duration);
    };
    AudioBufferSourceNode.prototype.stop = function(when = 0) { const entry = entries.get(this); if (entry) entry.stopped = true; stop.call(this, when); };
  });
}
async function createPack(page: Page) {
  await page.goto('/#settings');
  await page.getByRole('button', { name: '새 사운드팩 만들기', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '사운드팩 편집', exact: true });
  await dialog.getByLabel('사운드팩 이름', { exact: true }).fill('나의 목소리');
  await dialog.getByLabel('소리 파일', { exact: true }).setInputFiles({ name: '인사.wav', mimeType: 'audio/wav', buffer: wav() });
  await expect(dialog.getByRole('button', { name: '인사 미리듣기' })).toBeEnabled();
  return dialog;
}

test('sound packs import audio, trim, preview, persist, export and play across main and mini actions', async ({ page }, info) => {
  await page.setViewportSize({ width: 300, height: 520 }); await instrument(page);
  const dialog = await createPack(page);
  const value = await dialog.getByLabel('타이머 시작', { exact: true }).locator('option', { hasText: '인사' }).getAttribute('value');
  for (const label of ['타이머 시작', '다시 시작', '일시정지', '랩 기록', '스톱워치 저장', '초기화']) await dialog.getByLabel(label, { exact: true }).selectOption(value!);
  await dialog.getByLabel('타이머 시작 시작(초)', { exact: true }).fill('0.25');
  await dialog.getByLabel('타이머 시작 끝(초)', { exact: true }).fill('0.75');
  await dialog.getByRole('button', { name: '타이머 시작 연결 미리듣기', exact: true }).click();
  await expect.poll(async () => (await calls(page)).length).toBe(1);
  expect((await calls(page))[0]).toMatchObject({ offset: 0.25, duration: 0.5, loop: false });
  await dialog.getByRole('button', { name: '미리듣기 중지', exact: true }).click();
  expect((await calls(page))[0].stopped).toBe(true);
  expect(await dialog.evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
  await dialog.getByLabel('타이머 시작', { exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('sound-cue-editor.png') });
  await dialog.getByRole('button', { name: '사운드팩 저장', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => (await readLibrary(page))?.packs[0]?.name).toBe('나의 목소리');
  await page.reload();
  await expect(page.getByLabel('사용할 사운드팩', { exact: true }).locator('option:checked')).toHaveText('나의 목소리');
  const exported = page.waitForEvent('download'); await page.getByRole('button', { name: '사운드팩 내보내기', exact: true }).click();
  const file = await exported; expect(file.suggestedFilename()).toBe('나의 목소리.molli-sound.json');
  await page.goto('/'); await page.getByLabel('프로젝트', { exact: true }).selectOption('p-dev');
  await page.locator('.primary-btn').click(); await expect.poll(async () => (await calls(page)).length).toBe(1);
  expect((await calls(page))[0]).toMatchObject({ offset: 0.25, duration: 0.5 });
  await page.locator('.primary-btn').click(); await expect.poll(async () => (await calls(page)).length).toBe(2);
  await page.locator('.tv-mini').click(); await page.getByRole('button', { name: '시작', exact: true }).click();
  await expect.poll(async () => (await calls(page)).length).toBe(3);
  await page.getByRole('button', { name: '큰 창으로', exact: true }).click();
  await page.getByRole('button', { name: '랩 기록', exact: true }).click(); await expect.poll(async () => (await calls(page)).length).toBe(4);
  await expect(page.getByRole('button', { name: '멈추고 기록에 저장', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '멈추고 기록에 저장', exact: true }).click(); await expect.poll(async () => (await calls(page)).length).toBe(5);
  await page.goto('/#settings');
  await page.getByRole('button', { name: '사운드팩 삭제', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '지우기', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page))?.packs.length).toBe(0);
  await page.getByLabel('사운드팩 파일', { exact: true }).setInputFiles((await file.path())!);
  await expect(page.getByRole('dialog', { name: '사운드팩 편집' })).toBeVisible();
  await page.getByRole('button', { name: '사운드팩 저장', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page))?.packs[0]?.cues.start?.start).toBe(0.25);
});

test('focus loops stop when paused and custom completion plays once, including silence', async ({ page }) => {
  await instrument(page); await page.clock.install();
  const data = initialData(); data.settings.focusMin = 1; data.settings.autoStartBreak = false; data.settings.notifications = false;
  await page.addInitScript(({ key, data }) => { if (!localStorage.getItem('sound-seed')) { localStorage.setItem(key, JSON.stringify(data)); localStorage.setItem('sound-seed', 'yes'); } }, { key: STORAGE_KEY, data });
  const dialog = await createPack(page);
  const value = await dialog.getByLabel('집중 완료', { exact: true }).locator('option', { hasText: '인사' }).getAttribute('value');
  await dialog.getByLabel('집중 완료', { exact: true }).selectOption(value!);
  await dialog.getByLabel('집중 중 반복', { exact: true }).selectOption(value!);
  await dialog.getByRole('button', { name: '사운드팩 저장', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.goto('/'); await page.locator('.primary-btn').click();
  await expect.poll(async () => (await calls(page)).filter(c => c.loop).length).toBe(1);
  await page.locator('.primary-btn').click(); expect((await calls(page))[0].stopped).toBe(true);
  await page.locator('.primary-btn').click();
  await expect.poll(async () => (await calls(page)).filter(c => c.loop).length).toBe(2);
  await page.clock.fastForward(61_000);
  await expect.poll(async () => (await calls(page)).filter(c => !c.loop).length).toBe(1);
  expect((await calls(page)).filter(c => c.loop).every(c => c.stopped)).toBe(true);
  await page.clock.fastForward(10_000); expect((await calls(page)).filter(c => !c.loop)).toHaveLength(1);
  await page.goto('/#settings'); await page.getByRole('switch', { name: '사운드팩 재생', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page))?.enabled).toBe(false);
  await page.goto('/'); await page.getByRole('button', { name: '집중 1분', exact: true }).click();
  await page.locator('.primary-btn').click(); await page.clock.fastForward(61_000);
  expect(await calls(page)).toHaveLength(0);
});

test('bad sound files and invalid trim leave saved packs intact', async ({ page }) => {
  const dialog = await createPack(page);
  const value = await dialog.getByLabel('타이머 시작', { exact: true }).locator('option', { hasText: '인사' }).getAttribute('value');
  await dialog.getByLabel('타이머 시작', { exact: true }).selectOption(value!);
  await dialog.getByLabel('타이머 시작 끝(초)', { exact: true }).fill('10');
  await dialog.getByRole('button', { name: '사운드팩 저장', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('재생 구간');
  await dialog.getByLabel('타이머 시작 끝(초)', { exact: true }).fill('1');
  await dialog.getByLabel('소리 파일', { exact: true }).setInputFiles({ name: 'broken.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('not an audio file') });
  await expect(dialog.getByRole('alert')).toContainText('재생할 수 없어요');
  await dialog.getByRole('button', { name: '사운드팩 저장', exact: true }).click(); await expect(dialog).toHaveCount(0);
  const before = await readLibrary(page);
  await page.getByLabel('사운드팩 파일', { exact: true }).setInputFiles({ name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{broken') });
  await expect(page.locator('.sound-settings [role=alert]')).toContainText('읽지 못했어요');
  expect(await readLibrary(page)).toEqual(before);
});

test('an editor cannot restore a sound pack deleted in another window', async ({ page, context }) => {
  const dialog = await createPack(page);
  await dialog.getByRole('button', { name: '사운드팩 저장', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: '사운드팩 편집', exact: true }).click();
  await dialog.getByLabel('사운드팩 이름', { exact: true }).fill('오래된 편집');
  const other = await context.newPage();
  await other.goto('/#settings');
  await other.getByRole('button', { name: '사운드팩 삭제', exact: true }).click();
  await other.getByRole('alertdialog').getByRole('button', { name: '지우기', exact: true }).click();
  await expect.poll(async () => (await readLibrary(other)).packs.length).toBe(0);
  await page.bringToFront();
  await expect(page.getByLabel('사용할 사운드팩', { exact: true })).toHaveValue('default');
  await dialog.getByRole('button', { name: '사운드팩 저장', exact: true }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('alert')).toContainText('다른 창');
  expect((await readLibrary(page)).packs).toEqual([]);
});
