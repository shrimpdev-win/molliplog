import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { CHARACTER_LIMITS, type CharacterLibrary, type CharacterPack } from '../../src/state/character';
import { encodeGif, type Rgb } from '../fixtures/gif-encoder';
import { E2E_BASE_URL } from './environment';

const fixture = (name: string) => resolve('tests/fixtures', name);
const editor = (page: Page) => page.getByRole('dialog', { name: /새 캐릭터 만들기|캐릭터 고치기/ });
async function startEditor(page: Page, files = ['character-idle.png']) {
  await page.goto('/#settings');
  await page.getByRole('button', { name: '새 캐릭터 만들기', exact: true }).click();
  await editor(page).getByLabel('캐릭터 그림 파일', { exact: true }).setInputFiles(files.map(fixture));
  await expect(editor(page).locator('.character-image-chip')).toHaveCount(files.filter((file) => !file.endsWith('.json')).length);
}
async function finish(page: Page, name: string, activate = true) {
  await editor(page).getByRole('button', { name: '3. 맞추기', exact: true }).click();
  await editor(page).getByLabel('캐릭터 이름', { exact: true }).fill(name);
  await editor(page).getByRole('button', { name: activate ? '저장하고 쓰기' : '저장만', exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
  await expect(page.locator('.character-card').filter({ hasText: name })).toBeVisible();
}
async function library(page: Page): Promise<CharacterLibrary> {
  return page.evaluate(() => new Promise<CharacterLibrary>((resolve, reject) => {
    const request = indexedDB.open('molliplog-characters', 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const read = db.transaction('library').objectStore('library').get('current');
      read.onsuccess = () => { db.close(); resolve(read.result?.library ?? { version: 1, activeId: null, packs: [] }); };
      read.onerror = () => { db.close(); reject(read.error); };
    };
  }));
}
async function switchView(page: Page, name: string) {
  await page.locator('.rail').getByRole('button', { name, exact: true }).click();
}
/** Picks a motion card for one state on the state board. */
async function link(page: Page, state: string, motion: RegExp) {
  await editor(page).getByRole('tab', { name: new RegExp(`^${state}`) }).click();
  await editor(page).getByRole('group', { name: `${state} 모션 고르기`, exact: true }).getByRole('button', { name: motion }).click();
}
/** The stored sheet behind a visible character, decoded back to RGBA. */
async function sheetPixels(sprite: Locator) {
  return sprite.evaluate(async (node) => {
    const url = getComputedStyle(node).backgroundImage.match(/^url\(["']?(.*?)["']?\)$/)?.[1];
    if (!url) throw new Error('The visible character has no sprite image');
    const image = new Image();
    await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error('The sprite cannot be decoded')); image.src = url; });
    const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
    return { width: canvas.width, height: canvas.height, pixels: Array.from(context.getImageData(0, 0, canvas.width, canvas.height).data) };
  });
}
const spritePixels = (page: Page) => sheetPixels(page.locator('.ring-molly.character .character-sprite'));
const pixelAt = (sheet: { width: number; pixels: number[] }, x: number, y: number) => sheet.pixels.slice((y * sheet.width + x) * 4, (y * sheet.width + x) * 4 + 4);

test('titlebar follows character selection, reload and default restoration even with timer decorations hidden', async ({ page }) => {
  test.setTimeout(60_000);
  await startEditor(page);
  await finish(page, '제목 캐릭터');
  const first = (await library(page)).activeId!;
  await expect(page.locator('.tb-left .logo')).toHaveAttribute('data-character-id', first);
  await startEditor(page, ['character-focus.png']);
  await finish(page, '다른 제목 캐릭터');
  const second = (await library(page)).activeId!;
  expect(first).not.toBe(second);
  await expect(page.locator('.tb-left .logo')).toHaveAttribute('data-character-id', second);
  await page.locator('.character-pick').filter({ hasText: '제목 캐릭터' }).filter({ hasNotText: '다른' }).click();
  await expect(page.locator('.tb-left .logo')).toHaveAttribute('data-character-id', first);
  await page.evaluate(() => localStorage.setItem('molliplog:panels:v1', JSON.stringify({ character: false })));
  await page.reload();
  await expect(page.locator('.tb-left .logo')).toHaveAttribute('data-character-id', first);
  await expect(page.locator('.tb-left .logo')).toBeVisible();
  await page.getByRole('button', { name: /몰리\(기본\)/ }).click();
  await expect(page.locator('.tb-left svg.logo')).toBeVisible();
  await expect(page.locator('.tb-left [data-character-id]')).toHaveCount(0);
});

test('files named by state link themselves, one click maps the rest, and the timer plays and celebrates with them', async ({ page }) => {
  // This complete lifecycle includes import, mapping, playback, reload and two
  // deletion confirmations. Keep each assertion's usual 5s deadline.
  test.setTimeout(60_000);
  await page.clock.install({ time: new Date('2026-10-29T10:00:00+09:00') });
  await startEditor(page, ['character-idle.png', 'character-focus.png', 'character-paused.png']);
  const dialog = editor(page);
  await expect(dialog.getByRole('status')).toContainText('집중 ← character-focus');
  await expect(dialog.getByRole('status')).toContainText('멈춤 ← character-paused');
  await dialog.getByRole('button', { name: '다음', exact: true }).click();
  await expect(dialog.getByRole('tab', { name: /^집중/ })).toContainText('character-focus · 정지 그림');
  await expect(dialog.getByRole('tab', { name: /^휴식/ })).toContainText('대기 모션 사용');
  await link(page, '완료', /^character-focus/);
  await expect(dialog.getByRole('tab', { name: /^완료/ })).toContainText('character-focus · 정지 그림');
  // A single picture has nothing to repeat, so only the speed-free controls remain.
  await expect(dialog.getByRole('checkbox', { name: '반복 재생', exact: true })).toHaveCount(0);
  await finish(page, '세 가지 표정');
  const saved = (await library(page)).packs[0];
  const [idle, focus, paused] = saved.images;
  expect(saved.states).toMatchObject({ idle: { imageId: idle.id }, focus: { imageId: focus.id }, paused: { imageId: paused.id }, cheer: { imageId: focus.id, loop: false } });
  expect(saved.states.rest).toBeUndefined();
  await switchView(page, '타이머');
  const character = page.locator('.ring-molly.character');
  await expect(character).toHaveAttribute('data-image-id', idle.id);
  await page.locator('.primary-btn').click();
  await expect(character).toHaveAttribute('data-image-id', focus.id);
  await page.clock.fastForward(1000);
  await page.locator('.primary-btn').click();
  await expect(character).toHaveAttribute('data-image-id', paused.id);
  await page.getByRole('button', { name: '짧은 휴식 5분', exact: true }).click();
  await page.locator('.primary-btn').click();
  await expect(character).toHaveAttribute('data-mood', 'rest');
  await expect(character).toHaveAttribute('data-image-id', idle.id);
  await page.getByRole('button', { name: '집중 25분', exact: true }).click();
  await page.locator('.primary-btn').click();
  await page.clock.fastForward(25 * 60_000 + 1000);
  // The finished focus session plays the completion motion beside the timer itself, not only in the toast.
  await expect(page.locator('.toast .character[data-mood="cheer"]')).toHaveAttribute('data-image-id', focus.id);
  await expect(character).toHaveAttribute('data-mood', 'cheer');
  await expect(character).toHaveAttribute('data-image-id', focus.id);
  await page.clock.runFor(4200);
  await expect(character).not.toHaveAttribute('data-mood', 'cheer');
  await page.keyboard.press('m');
  await expect(page.locator('.mini .character')).toHaveAttribute('data-character-id', saved.id);
  await page.keyboard.press('m');
  await page.reload();
  await expect(page.locator('.ring-molly.character')).toHaveAttribute('data-character-id', saved.id);
  await switchView(page, '설정');
  await page.getByRole('button', { name: '세 가지 표정 캐릭터 지우기', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toContainText('몰리로 돌아가요');
  await page.getByRole('alertdialog').getByRole('button', { name: '취소', exact: true }).click();
  await expect(page.getByRole('button', { name: '세 가지 표정 캐릭터 지우기', exact: true })).toBeFocused();
  expect((await library(page)).packs).toHaveLength(1);
  await page.getByRole('button', { name: '세 가지 표정 캐릭터 지우기', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '지우기', exact: true }).click();
  await expect(page.getByRole('button', { name: /몰리\(기본\)/ })).toHaveAttribute('aria-pressed', 'true');
  await switchView(page, '타이머');
  await expect(page.locator('.ring-molly.character')).toHaveCount(0);
  await expect(page.locator('svg.ring-molly')).toBeVisible();
});

test('starting the next session ends the completion motion at once', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-29T10:00:00+09:00') });
  await startEditor(page, ['character-idle.png', 'character-focus.png']);
  await editor(page).getByRole('button', { name: '다음', exact: true }).click();
  await link(page, '완료', /^character-focus/);
  await finish(page, '바로 다음');
  await switchView(page, '타이머');
  const character = page.locator('.ring-molly.character');
  await page.getByRole('button', { name: '집중 25분', exact: true }).click();
  await page.locator('.primary-btn').click();
  await page.clock.fastForward(25 * 60_000 + 1000);
  await expect(character).toHaveAttribute('data-mood', 'cheer');
  await page.locator('.primary-btn').click();
  await expect(character).not.toHaveAttribute('data-mood', 'cheer');
});

test('the default Molly also celebrates a finished focus session beside the timer', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-29T10:00:00+09:00') });
  await page.goto('/');
  const molly = page.locator('svg.ring-molly');
  await expect(molly).toBeVisible();
  await page.getByRole('button', { name: '집중 25분', exact: true }).click();
  await page.locator('.primary-btn').click();
  await expect(molly).toHaveAttribute('data-mood', 'focus');
  await page.clock.fastForward(25 * 60_000 + 1000);
  await expect(molly).toHaveAttribute('data-mood', 'cheer');
  await page.clock.runFor(4200);
  await expect(molly).not.toHaveAttribute('data-mood', 'cheer');
});

test('mood changes and view switches never flash the default Molly once a custom character is active', async ({ page }) => {
  await startEditor(page, ['character-idle.png', 'character-focus.png', 'character-paused.png']);
  await finish(page, '깜빡임 없음');
  expect((await library(page)).packs[0].states).toMatchObject({ focus: {}, paused: {} });
  await switchView(page, '타이머');
  await expect(page.locator('.ring-molly.character')).toBeVisible();
  // Record every default-Molly SVG that is ever inserted where the character belongs.
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __mollySeen: string[] }).__mollySeen = seen;
    new MutationObserver((records) => {
      for (const record of records) for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        for (const svg of [node, ...node.querySelectorAll('svg')]) if (svg.matches('svg.ring-molly')) seen.push(svg.getAttribute('class') ?? '');
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  const character = page.locator('.ring-molly.character');
  for (let round = 0; round < 3; round += 1) {
    await page.locator('.primary-btn').click();
    await expect(character).toHaveAttribute('data-mood', 'focus');
    await page.locator('.primary-btn').click();
    await expect(character).toHaveAttribute('data-mood', 'paused');
    await switchView(page, '기록');
    await switchView(page, '타이머');
    await expect(character).toBeVisible();
  }
  expect(await page.evaluate(() => (window as unknown as { __mollySeen: string[] }).__mollySeen)).toEqual([]);
});

test('a long strip opens the cutter, keeps its original file, allows blank cells and saves cell ranges', async ({ page }) => {
  await startEditor(page, ['character-sheet.png']);
  const dialog = editor(page);
  // A 3:1 picture is offered for cutting straight away.
  await expect(dialog.getByRole('heading', { name: 'character-sheet.png 시트 자르기' })).toBeVisible();
  await expect(dialog.getByRole('status')).toContainText('시트 같아요');
  await dialog.getByRole('combobox', { name: '정사각 칸 추천', exact: true }).selectOption('3x1');
  await expect(dialog.getByRole('group', { name: '적용 전 격자 미리보기' })).toBeVisible();
  await dialog.getByRole('button', { name: '격자 적용', exact: true }).click();
  await expect(dialog.getByText('3칸 중 2칸 선택', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '3번 칸', exact: true })).toHaveAttribute('aria-pressed', 'false');
  // Return to one cell, then split again: the original 96px file must survive the first crop.
  await dialog.getByLabel('격자 열 수', { exact: true }).fill('1');
  await dialog.getByRole('button', { name: '격자 적용', exact: true }).click();
  await expect(dialog.getByText('1칸 중 1칸 선택', { exact: true })).toBeVisible();
  await dialog.getByLabel('격자 열 수', { exact: true }).fill('3');
  await dialog.getByRole('button', { name: '격자 적용', exact: true }).click();
  await expect(dialog.getByText('3칸 중 2칸 선택', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '3번 칸', exact: true }).click();
  await expect(dialog.getByText('3칸 중 3칸 선택', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '다음', exact: true }).click();
  await link(page, '집중', /^character-sheet/);
  await dialog.getByLabel('첫 칸', { exact: true }).fill('2');
  await expect(dialog.locator('.character-order')).toContainText('재생 순서: 2 → 3');
  await dialog.getByLabel('초당 프레임', { exact: true }).fill('12');
  await finish(page, '세 칸 시트', false);
  const saved = (await library(page)).packs[0];
  expect(saved.images[0]).toMatchObject({ grid: { columns: 3, rows: 1 }, width: 96, cells: [0, 1, 2] });
  expect(saved.states.focus).toMatchObject({ frames: [1, 2], fps: 12 });
  expect((await library(page)).activeId).toBeNull();
  await page.getByRole('button', { name: '세 칸 시트', exact: true }).click();
  await expect(page.getByRole('button', { name: /세 칸 시트.*사용 중/ })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: '세 칸 시트 캐릭터 고치기', exact: true }).click();
  await expect(editor(page).locator('.character-image-chip')).toHaveCount(1);
  await finish(page, '고친 시트');
  expect((await library(page)).packs).toHaveLength(1);
  expect((await library(page)).packs[0].id).toBe(saved.id);
});

test('a sheet with one motion per row maps each row to its state and the timer plays exactly those cells', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-29T10:00:00+09:00') });
  await startEditor(page, ['character-rows.png']);
  const dialog = editor(page);
  await dialog.getByRole('button', { name: 'character-rows.png 시트 자르기', exact: true }).click();
  await dialog.getByRole('combobox', { name: '정사각 칸 추천', exact: true }).selectOption('3x3');
  await dialog.getByRole('button', { name: '격자 적용', exact: true }).click();
  await expect(dialog.getByText('9칸 중 8칸 선택', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('status')).toContainText('3줄로 나눴어요');
  await dialog.getByRole('button', { name: '다음', exact: true }).click();
  // The first row is the idle motion by default; every row is offered as its own motion.
  await expect(dialog.getByRole('tab', { name: /^대기/ })).toContainText('character-rows 1행 · 3장 · 8fps · 반복');
  const focusMotions = async () => {
    await dialog.getByRole('tab', { name: /^집중/ }).click();
    return dialog.getByRole('group', { name: '집중 모션 고르기', exact: true }).getByRole('button').allInnerTexts();
  };
  expect((await focusMotions()).map((text) => text.split('\n')[0])).toEqual(['대기 모션 그대로', 'character-rows 1행', 'character-rows 2행', 'character-rows 3행', 'character-rows 전체']);
  await link(page, '집중', /^character-rows 2행/);
  await expect(dialog.locator('.character-order')).toContainText('재생 순서: 4 → 5 → 6');
  await dialog.getByRole('button', { name: '왕복', exact: true }).click();
  await expect(dialog.locator('.character-order')).toContainText('재생 순서: 4 → 5 → 6 → 5');
  // This state's frames are drawn a little smaller than the rest.
  await dialog.getByText('이 상태만 크기 · 위치 보정').click();
  await dialog.getByLabel('이 상태 크기 (%)', { exact: true }).fill('80');
  await link(page, '완료', /^character-rows 3행/);
  await expect(dialog.getByRole('checkbox', { name: '반복 재생', exact: true })).not.toBeChecked();
  await dialog.getByRole('button', { name: '거꾸로', exact: true }).click();
  await expect(dialog.locator('.character-order')).toContainText('재생 순서: 8 → 7');
  await link(page, '휴식', /^character-rows 전체/);
  await dialog.getByRole('button', { name: '1번 칸', exact: true }).click();
  await expect(dialog.locator('.character-order')).toContainText('재생 순서: 2 → 3 → 4 → 5 → 6 → 7 → 8');
  await finish(page, '줄마다 모션');
  const saved = (await library(page)).packs[0];
  expect(saved.images[0]).toMatchObject({ grid: { columns: 3, rows: 3 }, cells: [0, 1, 2, 3, 4, 5, 6, 7] });
  expect(saved.states).toEqual({
    idle: { imageId: saved.images[0].id, frames: [0, 1, 2], fps: 8, loop: true },
    focus: { imageId: saved.images[0].id, frames: [3, 4, 5, 4], fps: 8, loop: true, adjust: { scale: 0.8, offsetX: 0, offsetY: 0 } },
    cheer: { imageId: saved.images[0].id, frames: [7, 6], fps: 8, loop: false },
    rest: { imageId: saved.images[0].id, frames: [1, 2, 3, 4, 5, 6, 7], fps: 8, loop: true },
  });
  await switchView(page, '타이머');
  const character = page.locator('.ring-molly.character');
  const sprite = character.locator('.character-sprite');
  await expect(character).toHaveAttribute('data-frame', '0');
  const idleWidth = await sprite.evaluate((node) => parseFloat(node.style.width));
  await page.locator('.primary-btn').click();
  await expect(character).toHaveAttribute('data-mood', 'focus');
  // Collect actual rendered changes inside the browser. Remote reads every 125ms can
  // alias this 8fps ping-pong clip because the installed clock also advances between calls.
  const seen = await character.evaluate((element) => new Promise<string[]>((resolve, reject) => {
    const expected = new Set(['3', '4', '5']), observed = new Set<string>();
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true; observer.disconnect(); clearTimeout(timeout);
      if (error) reject(error); else resolve([...observed].sort());
    };
    const collect = (value: string | null) => {
      if (settled) return;
      if (value === null || !expected.has(value)) { finish(new Error(`Unexpected rendered frame: ${value}`)); return; }
      observed.add(value);
      if (observed.size === expected.size) finish();
    };
    const observer = new MutationObserver((records) => {
      for (const record of records) collect(record.oldValue);
      collect(element.getAttribute('data-frame'));
    });
    const timeout = setTimeout(() => finish(new Error(`Frames not all rendered within 5s: ${[...observed]}`)), 5000);
    observer.observe(element, { attributes: true, attributeFilter: ['data-frame'], attributeOldValue: true });
    collect(element.getAttribute('data-frame'));
  }));
  expect(seen).toEqual(['3', '4', '5']);
  expect(await sprite.evaluate((node) => parseFloat(node.style.width))).toBeCloseTo(idleWidth * 0.8, 3);
  // The stored sheet holds the drawn cells in place; the blank ninth cell stays transparent.
  const sheet = await spritePixels(page);
  expect(sheet).toMatchObject({ width: 24, height: 24 });
  expect(pixelAt(sheet, 4, 4)).toEqual([220, 60, 60, 255]);
  expect(pixelAt(sheet, 12, 12)).toEqual([35, 175, 35, 255]);
  expect(pixelAt(sheet, 20, 20)[3]).toBe(0);
});

test('a sheet with margins and gaps is cut by cell size without the guide lines', async ({ page }) => {
  await startEditor(page, ['character-spaced.png']);
  const dialog = editor(page);
  await dialog.getByRole('button', { name: 'character-spaced.png 시트 자르기', exact: true }).click();
  await dialog.getByRole('button', { name: '칸 크기로', exact: true }).click();
  for (const [label, value] of [['칸 너비 (px)', '8'], ['칸 높이 (px)', '8'], ['왼쪽 여백 (px)', '2'], ['위 여백 (px)', '2'], ['가로 간격 (px)', '2'], ['세로 간격 (px)', '2']]) {
    await dialog.getByLabel(label, { exact: true }).fill(value);
  }
  await expect(dialog.getByText(/3열 × 2행 = 6칸 · 칸 8 × 8px · 남는 오른쪽 3px · 아래 0px는 쓰지 않아요/)).toBeVisible();
  await dialog.getByRole('button', { name: '격자 적용', exact: true }).click();
  await expect(dialog.getByText('6칸 중 6칸 선택', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '다음', exact: true }).click();
  await link(page, '집중', /^character-spaced 2행/);
  await finish(page, '여백 시트');
  const saved = (await library(page)).packs[0];
  expect(saved.images[0]).toMatchObject({ width: 24, height: 16, grid: { columns: 3, rows: 2 }, cells: [0, 1, 2, 3, 4, 5] });
  expect(saved.states.focus?.frames).toEqual([3, 4, 5]);
  await switchView(page, '타이머');
  const sheet = await spritePixels(page);
  expect(sheet).toMatchObject({ width: 24, height: 16 });
  for (let index = 0; index < sheet.pixels.length; index += 4) {
    expect(sheet.pixels.slice(index, index + 4), `pixel ${index / 4}`).not.toEqual([255, 0, 255, 255]);
  }
  expect(pixelAt(sheet, 0, 0)).toEqual([240, 120, 40, 255]);
  expect(pixelAt(sheet, 23, 15)).toEqual([40, 220, 170, 255]);
});

test('an Aseprite atlas brings its tags, timing and a trimmed rotated frame, linked to states by tag name', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-29T10:00:00+09:00') });
  await startEditor(page, ['character-atlas.png', 'character-atlas.json']);
  const dialog = editor(page);
  await expect(dialog.locator('.character-image-chip')).toContainText('움직임 7장 · 모션 3개');
  await expect(dialog.getByRole('status')).toContainText('집중 ← walk, 완료 ← done');
  await dialog.getByRole('button', { name: '다음', exact: true }).click();
  await expect(dialog.getByRole('tab', { name: /^대기/ })).toContainText('idle · 2장 · 원본 시간 · 반복');
  await expect(dialog.getByRole('tab', { name: /^집중/ })).toContainText('walk · 4장 · 원본 시간 · 반복');
  await expect(dialog.getByRole('tab', { name: /^완료/ })).toContainText('done · 2장 · 원본 시간 · 한 번');
  // Every preview and frame thumbnail of the one picture shares a single object URL.
  await expect(dialog.locator('.character-state-preview .character-sprite')).toHaveCount(1);
  const shared = await dialog.evaluate((node) => [...node.querySelectorAll<HTMLElement>('.character-sprite, .character-cell-thumb')].map((element) => getComputedStyle(element).backgroundImage));
  expect(shared.length).toBeGreaterThan(15);
  expect(new Set(shared).size).toBe(1);
  // Rows of the packed sheet are not motions; only the tags are offered.
  await dialog.getByRole('tab', { name: /^휴식/ }).click();
  expect((await dialog.getByRole('group', { name: '휴식 모션 고르기', exact: true }).getByRole('button').allInnerTexts()).map((text) => text.split('\n')[0]))
    .toEqual(['대기 모션 그대로', 'idle', 'walk', 'done', 'character-atlas 전체']);
  await finish(page, '아틀라스 친구');
  const saved = (await library(page)).packs[0];
  expect(saved.images[0]).toMatchObject({ grid: { columns: 3, rows: 3 }, durations: [100, 100, 150, 150, 150, 200, 200] });
  expect(saved.states).toMatchObject({ idle: { frames: [0, 1], fps: 0 }, focus: { frames: [2, 3, 4, 3], fps: 0 }, cheer: { frames: [5, 6], fps: 0, loop: false } });
  await switchView(page, '타이머');
  const character = page.locator('.ring-molly.character');
  await expect(character).toHaveAttribute('data-mood', 'idle');
  const seen = new Set<string>();
  for (let step = 0; step < 6; step += 1) {
    seen.add((await character.getAttribute('data-frame'))!);
    await page.clock.runFor(70);
  }
  expect([...seen].sort()).toEqual(['0', '1']);
  const sheet = await spritePixels(page);
  expect(sheet).toMatchObject({ width: 24, height: 24 });
  expect(pixelAt(sheet, 3, 3)).toEqual([220, 60, 60, 255]);
  expect(pixelAt(sheet, 11, 11)).toEqual([20, 100, 20, 255]);
  // Frame 7 was stored turned and cut to its lower half: upright again, standing on the floor line.
  expect(pixelAt(sheet, 1, 21)).toEqual([230, 200, 40, 255]);
  expect(pixelAt(sheet, 6, 21)).toEqual([150, 60, 200, 255]);
  expect(pixelAt(sheet, 1, 17)[3]).toBe(0);
});

test('GIFs named after states link themselves and GIF timing is kept, replayed and stilled for reduced motion', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-29T10:00:00+09:00') });
  // Two-second frames leave room for the real time that passes between steps.
  const gif = Buffer.from(encodeGif(2, 1, [[220, 80, 60], [60, 100, 220]], [{ width: 2, height: 1, indices: [0, 0], delay: 200 }, { width: 2, height: 1, indices: [1, 1], delay: 200 }]));
  await page.goto('/#settings');
  await page.getByRole('button', { name: '새 캐릭터 만들기', exact: true }).click();
  const dialog = editor(page);
  await dialog.getByLabel('캐릭터 그림 파일', { exact: true }).setInputFiles(['cat_idle.gif', 'cat_typing.gif', 'cat_coffee.gif', 'cat_yay.gif', 'cat_zzz.gif']
    .map((name) => ({ name, mimeType: 'image/gif', buffer: gif })));
  await expect(dialog.locator('.character-image-chip')).toHaveCount(5);
  await expect(dialog.locator('.character-image-chip').first()).toContainText('움직임 2장');
  await expect(dialog.getByRole('status')).toContainText('집중 ← cat_typing, 휴식 ← cat_coffee, 완료 ← cat_yay, 빈 화면 ← cat_zzz');
  await dialog.getByRole('button', { name: '다음', exact: true }).click();
  await expect(dialog.getByRole('checkbox', { name: '원본 시간 유지', exact: true })).toBeChecked();
  await expect(dialog.getByLabel('초당 프레임', { exact: true })).toBeDisabled();
  const preview = dialog.locator('.character-state-preview .character');
  await expect(preview).toHaveAttribute('data-frame', '0');
  await page.clock.runFor(2100);
  await expect(preview).toHaveAttribute('data-frame', '1');
  // The completion motion plays once and holds its last frame; replay starts it from the first frame.
  await dialog.getByRole('tab', { name: /^완료/ }).click();
  await expect(preview).toHaveAttribute('data-mood', 'cheer');
  await page.clock.runFor(6000);
  await expect(preview).toHaveAttribute('data-frame', '1');
  await dialog.getByRole('button', { name: '처음부터 재생', exact: true }).click();
  await expect(preview).toHaveAttribute('data-frame', '0');
  await page.clock.runFor(2100);
  await expect(preview).toHaveAttribute('data-frame', '1');
  await finish(page, '움직이는 친구');
  const saved = (await library(page)).packs[0];
  const ids = saved.images.map((image) => image.id);
  expect(saved.states).toMatchObject({ idle: { imageId: ids[0], frames: [0, 1], fps: 0 }, focus: { imageId: ids[1] }, rest: { imageId: ids[2] },
    cheer: { imageId: ids[3], loop: false }, sleepy: { imageId: ids[4] } });
  expect(saved.images[0].durations).toEqual([2000, 2000]);
  await switchView(page, '타이머');
  const character = page.locator('.ring-molly.character');
  await expect(character).toHaveAttribute('data-frame', '0');
  await page.clock.runFor(2100);
  await expect(character).toHaveAttribute('data-frame', '1');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(character).toHaveAttribute('data-frame', '0');
  await page.clock.runFor(5000);
  await expect(character).toHaveAttribute('data-frame', '0');
});

test('the built-in GIF reader preserves reference pixels and matches native decoding when available', async ({ page }) => {
  // 64 colours of noise fill the code table; later frames cover disposal, transparency, local palettes and interlacing.
  const palette = Array.from({ length: 64 }, (_, index) => [index * 4, 255 - index * 3, index * 7 % 256] as Rgb);
  let seed = 7;
  const noise = (count: number, colors: number) => Array.from({ length: count }, () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % colors; });
  const local = Array.from({ length: 16 }, (_, index) => [255 - index * 16, index * 16, 128] as Rgb);
  const bytes = encodeGif(120, 90, palette, [
    { width: 120, height: 90, indices: noise(120 * 90, 64), delay: 5, disposal: 1 },
    { left: 5, top: 4, width: 20, height: 12, indices: noise(240, 4), delay: 1, disposal: 2, transparent: 0 },
    { left: 10, top: 10, width: 25, height: 15, indices: noise(375, 16), delay: 0, disposal: 3, palette: local, interlaced: true },
    { width: 12, height: 12, indices: noise(144, 8), delay: 20, transparent: 3 },
    { width: 120, height: 90, indices: noise(120 * 90, 64), delay: 7, deferClear: true },
  ]);
  await page.goto('/#settings');
  const result = await page.evaluate(async (data) => {
    const module = '/src/lib/characterImport.ts';
    const importer = await import(/* @vite-ignore */ module) as typeof import('../../src/lib/characterImport');
    const file = new File([new Uint8Array(data)], 'complex.gif', { type: 'image/gif' });
    const rgba = async (blob: Blob) => {
      const bitmap = await createImageBitmap(blob);
      try {
        // A page canvas exposes the same RGBA pixels on every tested engine,
        // including WebKit builds without OffscreenCanvas.
        const canvas = Object.assign(document.createElement('canvas'), { width: bitmap.width, height: bitmap.height });
        const context = canvas.getContext('2d')!;
        context.drawImage(bitmap, 0, 0);
        return Array.from(context.getImageData(0, 0, bitmap.width, bitmap.height).data);
      } finally { bitmap.close(); }
    };
    const native = await importer.importCharacterImage(file);
    const Decoder = (globalThis as { ImageDecoder?: unknown }).ImageDecoder;
    (globalThis as { ImageDecoder?: unknown }).ImageDecoder = undefined;
    let software: Awaited<ReturnType<typeof importer.importCharacterImage>>;
    try { software = await importer.importCharacterImage(file); } finally { (globalThis as { ImageDecoder?: unknown }).ImageDecoder = Decoder; }
    return { hadDecoder: typeof Decoder === 'function', native: { ...native.image, pixels: await rgba(native.blob) }, software: { ...software.image, pixels: await rgba(software.blob) } };
  }, Array.from(bytes));
  expect(result.software.durations).toEqual([50, 100, 100, 200, 70]);
  expect([result.software.width, result.software.height, result.software.cells]).toEqual([360, 180, [0, 1, 2, 3, 4]]);
  if (result.hadDecoder) {
  expect(result.native.durations).toEqual(result.software.durations);
  expect([result.software.width, result.software.height, result.software.cells]).toEqual([result.native.width, result.native.height, result.native.cells]);
  let different = 0;
  for (let index = 0; index < result.native.pixels.length; index += 4) {
    const a = result.native.pixels.slice(index, index + 4), b = result.software.pixels.slice(index, index + 4);
    if (a[3] !== b[3] || (a[3] > 0 && (a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2]))) different += 1;
  }
  expect(different).toBe(0);
  }
  const normalized = Uint8Array.from(result.software.pixels);
  for (let index = 0; index < normalized.length; index += 4) if (normalized[index + 3] === 0) normalized.fill(0, index, index + 3);
  // Chromium's actual ImageDecoder produced this atlas, verified byte-for-byte against the software path.
  // The fixed reference stays mandatory even without ImageDecoder; no browser case is skipped.
  expect(createHash('sha256').update(normalized).digest('hex')).toBe('d705cdb54f80a0e2e4d17a9a7cdcd1d92dc4db39df72713ade572468ac81e4d3');
});

test('GIF without ImageDecoder preserves software-decoded pixels, timing and visible animation', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-29T10:00:00+09:00') });
  await page.addInitScript(() => Object.defineProperty(window, 'ImageDecoder', { value: undefined, configurable: true }));
  await startEditor(page, ['character-animated.gif']);
  expect(await page.evaluate(() => typeof (window as unknown as { ImageDecoder?: unknown }).ImageDecoder)).toBe('undefined');
  await expect(editor(page).getByRole('status')).toHaveCount(0);
  await expect(editor(page).locator('.character-image-chip')).toContainText('움직임 2장');
  await finish(page, '소프트웨어 GIF 친구');
  const saved = (await library(page)).packs[0];
  expect(saved.images[0]).toMatchObject({ width: 2, height: 1, cells: [0, 1], durations: [100, 200] });
  expect(saved.states.idle).toMatchObject({ frames: [0, 1], fps: 0, loop: true });
  await switchView(page, '타이머');
  const character = page.locator('.ring-molly.character');
  const sprite = character.locator('.character-sprite');
  await expect(character).toHaveAttribute('data-frame', '0');
  expect(await spritePixels(page)).toEqual({ width: 2, height: 1, pixels: [220, 80, 60, 255, 60, 100, 220, 255] });
  await expect(sprite).toHaveCSS('background-position', '0% 0%');
  await page.clock.runFor(150);
  await expect(character).toHaveAttribute('data-frame', '1');
  await expect(sprite).toHaveCSS('background-position', '100% 0%');
  await page.clock.runFor(100);
  await expect(character).toHaveAttribute('data-frame', '1');
  await page.clock.runFor(100);
  await expect(character).toHaveAttribute('data-frame', '0');
  await expect(sprite).toHaveCSS('background-position', '0% 0%');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.runFor(500);
  await expect(character).toHaveAttribute('data-frame', '0');
});

test('animated PNG imports its animation when supported and a usable first frame otherwise', async ({ page }) => {
  await startEditor(page, ['character-animated.png']);
  const supported = await page.evaluate(async () => {
    const Decoder = (window as unknown as { ImageDecoder?: { isTypeSupported(type: string): Promise<boolean> } }).ImageDecoder;
    return !!Decoder && await Decoder.isTypeSupported('image/png');
  });
  if (!supported) {
    await expect(editor(page).getByRole('status')).toContainText('첫 장만 넣었어요');
    await expect(editor(page).locator('.character-image-chip')).toContainText('그림 1장');
    await finish(page, 'PNG 첫 장 친구');
    const saved = (await library(page)).packs[0];
    expect(saved.images[0].cells).toEqual([0]);
    expect(saved.images[0].durations).toBeUndefined();
    expect(saved.states.idle.frames).toEqual([0]);
    await switchView(page, '타이머');
    expect(await spritePixels(page)).toEqual({ width: 1, height: 1, pixels: [220, 80, 60, 255] });
    return;
  }
  await expect(editor(page).locator('.character-image-chip')).toContainText('움직임 2장');
  await expect(editor(page).getByRole('status')).toHaveCount(0);
  await finish(page, '움직이는 PNG 친구');
  const saved = (await library(page)).packs[0];
  expect(saved.images[0]).toMatchObject({ cells: [0, 1], durations: [100, 200] });
  expect(saved.states.idle).toMatchObject({ frames: [0, 1], fps: 0, loop: true });
  await switchView(page, '타이머');
  expect(await spritePixels(page)).toEqual({ width: 2, height: 1, pixels: [220, 80, 60, 255, 60, 100, 220, 255] });
});

test('there-and-back is offered only while the result still fits in one state', async ({ page }) => {
  const frames = Array.from({ length: 62 }, (_, index) => ({ width: 1, height: 1, indices: [index % 2], delay: 10 }));
  await page.goto('/#settings');
  await page.getByRole('button', { name: '새 캐릭터 만들기', exact: true }).click();
  await editor(page).getByLabel('캐릭터 그림 파일', { exact: true })
    .setInputFiles({ name: 'long.gif', mimeType: 'image/gif', buffer: Buffer.from(encodeGif(1, 1, [[220, 80, 60], [60, 100, 220]], frames)) });
  await expect(editor(page).locator('.character-image-chip')).toContainText('움직임 62장');
  await editor(page).getByRole('button', { name: '다음', exact: true }).click();
  const bounce = editor(page).getByRole('button', { name: '왕복', exact: true });
  await expect(bounce).toBeDisabled();
  await expect(editor(page).locator('.character-frames')).toContainText('왕복하면 122장이 되어 한 상태의 한도 120장을 넘어요. 칸을 61장 이하로');
  await editor(page).getByRole('group', { name: '재생할 칸', exact: true }).getByRole('button', { name: '62번 칸', exact: true }).click();
  await expect(bounce).toBeEnabled();
  await bounce.click();
  await expect(editor(page).locator('.character-order')).toContainText('(120장)');
  await finish(page, '긴 왕복');
  expect((await library(page)).packs[0].states.idle?.frames).toHaveLength(120);
});

test('animated PNG without ImageDecoder explains its usable and saved first-frame fallback', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-29T10:00:00+09:00') });
  await page.addInitScript(() => Object.defineProperty(window, 'ImageDecoder', { value: undefined, configurable: true }));
  await startEditor(page, ['character-animated.png']);
  await expect(editor(page).getByRole('status')).toContainText('첫 장만 넣었어요');
  await expect(editor(page).locator('.character-image-chip')).toContainText('그림 1장');
  await finish(page, '정지 친구');
  const saved = (await library(page)).packs[0];
  expect(saved.images[0].durations).toBeUndefined();
  expect(saved.states.idle.frames).toEqual([0]);
  await switchView(page, '타이머');
  const character = page.locator('.ring-molly.character');
  await expect(character).toHaveAttribute('data-frame', '0');
  expect(await spritePixels(page)).toEqual({ width: 1, height: 1, pixels: [220, 80, 60, 255] });
  await page.clock.runFor(500);
  await expect(character).toHaveAttribute('data-frame', '0');
});

test('invalid SVG, oversized images, lonely atlases and corrupt packs leave the existing library unchanged', async ({ page }) => {
  await startEditor(page);
  await finish(page, '안전한 친구');
  const before = await library(page);
  await page.getByRole('button', { name: '새 캐릭터 만들기', exact: true }).click();
  const input = editor(page).getByLabel('캐릭터 그림 파일', { exact: true });
  await input.setInputFiles({ name: 'pretend.png', mimeType: 'image/png', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>') });
  await expect(editor(page).getByRole('alert')).toContainText('SVG');
  await input.setInputFiles({ name: 'too-big.png', mimeType: 'image/png', buffer: Buffer.alloc(8 * 1024 * 1024 + 1) });
  await expect(editor(page).getByRole('alert')).toContainText('8MB');
  await input.setInputFiles(fixture('character-oversized.png'));
  await expect(editor(page).getByRole('alert')).toContainText('4096px');
  await input.setInputFiles(fixture('character-empty.png'));
  await expect(editor(page).getByRole('alert')).toContainText('투명');
  await input.setInputFiles(fixture('character-atlas.json'));
  await expect(editor(page).getByRole('alert')).toContainText('짝이 되는 그림 파일(character-atlas.png)을 함께 골라 주세요');
  await expect(editor(page).locator('.character-image-chip')).toHaveCount(0);
  await editor(page).getByRole('button', { name: '취소', exact: true }).click();
  await page.getByLabel('캐릭터 팩 파일', { exact: true }).setInputFiles({ name: 'broken.molli-character.json', mimeType: 'application/json', buffer: Buffer.from('{"format":"molliplog-character-v1","pack":{}}') });
  await expect(page.locator('.character-settings').getByRole('alert')).toBeVisible();
  expect(await library(page)).toEqual(before);
});

test('a character pack round trip in a new profile preserves mapping and excludes it from record backups', async ({ page, browser }) => {
  // This cross-profile workflow also verifies cancellation, two exports and a mixed batch import.
  // Firefox completed every functional assertion just beyond 30s; per-assertion limits stay at 5s.
  test.setTimeout(60_000);
  await startEditor(page, ['character-idle.png', 'character-focus.png']);
  // The focus picture is drawn larger than idle, so it gets its own size and position.
  await editor(page).getByRole('button', { name: '다음', exact: true }).click();
  await editor(page).getByRole('tab', { name: /^집중/ }).click();
  await editor(page).getByText('이 상태만 크기 · 위치 보정').click();
  await editor(page).getByLabel('이 상태 크기 (%)', { exact: true }).fill('70');
  await editor(page).getByLabel('이 상태 위아래', { exact: true }).fill('-6');
  await finish(page, '옮길 친구');
  const original = (await library(page)).packs[0];
  expect(original.states.focus).toMatchObject({ imageId: original.images[1].id, adjust: { scale: 0.7, offsetX: 0, offsetY: -6 } });
  const packDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: '옮길 친구 캐릭터 내보내기', exact: true }).click();
  const packFile = (await (await packDownload).path())!;
  const exported = JSON.parse(await readFile(packFile, 'utf8')) as { format: string; pack: CharacterPack; images: Record<string, string> };
  expect(exported.format).toBe('molliplog-character-v1');
  expect(Object.keys(exported.images)).toHaveLength(2);
  const recordDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: '백업 내보내기', exact: true }).click();
  const backup = await readFile((await (await recordDownload).path())!, 'utf8');
  expect(backup).not.toContain('옮길 친구');
  expect(backup).not.toContain('data:image');

  const context = await browser.newContext({ baseURL: E2E_BASE_URL, timezoneId: 'Asia/Seoul' });
  try {
    const other = await context.newPage();
    await other.goto('/#settings');
    const importButton = other.getByRole('button', { name: '캐릭터 팩 가져오기', exact: true });
    const firstChooser = other.waitForEvent('filechooser');
    await importButton.click();
    await (await firstChooser).setFiles(packFile);
    await expect(editor(other)).toBeVisible();
    await editor(other).getByRole('button', { name: '닫기', exact: true }).click();
    await other.getByRole('alertdialog').getByRole('button', { name: '편집 닫기', exact: true }).click();
    await expect(editor(other)).toHaveCount(0);
    await expect(importButton).toBeFocused();
    expect((await library(other)).packs).toHaveLength(0);
    const secondChooser = other.waitForEvent('filechooser');
    await importButton.click();
    await (await secondChooser).setFiles(packFile);
    await expect(editor(other)).toBeVisible();
    // The imported pack opens on the state board with the focus adjustment intact.
    await editor(other).getByRole('tab', { name: /^집중/ }).click();
    await editor(other).getByText('이 상태만 크기 · 위치 보정 · 적용 중').click();
    await expect(editor(other).getByLabel('이 상태 크기 (%)', { exact: true })).toHaveValue('70');
    await finish(other, '옮긴 친구');
    const imported = (await library(other)).packs[0];
    expect(imported.id).not.toBe(original.id);
    expect(imported.images.map((image) => image.sourceName)).toEqual(original.images.map((image) => image.sourceName));
    expect(imported.states.focus).toMatchObject({ imageId: imported.images[1].id, adjust: original.states.focus!.adjust });
    expect(imported.fit).toEqual(original.fit);
    await switchView(other, '타이머');
    await expect(other.locator('.ring-molly.character')).toHaveAttribute('data-image-id', imported.images[0].id);
    await other.locator('.primary-btn').click();
    await expect(other.locator('.ring-molly.character')).toHaveAttribute('data-image-id', imported.images[1].id);
    // Several packs at once go straight into the library and leave the character in use alone;
    // a broken one is named and skipped.
    await switchView(other, '설정');
    const activeId = (await library(other)).activeId;
    const packBytes = await readFile(packFile);
    await other.getByLabel('캐릭터 팩 파일', { exact: true }).setInputFiles([
      { name: 'first.molli-character.json', mimeType: 'application/json', buffer: packBytes },
      { name: 'broken.molli-character.json', mimeType: 'application/json', buffer: Buffer.from('{"format":"molliplog-character-v1","pack":{}}') },
      { name: 'second.molli-character.json', mimeType: 'application/json', buffer: packBytes },
    ]);
    await expect(other.locator('.character-settings').getByRole('status')).toContainText('캐릭터 2개를 보관함에 넣었어요');
    await expect(other.locator('.character-settings').getByRole('alert')).toContainText('1개는 넣지 못했어요');
    await expect(other.locator('.character-settings').getByRole('alert')).toContainText('broken.molli-character.json:');
    const after = await library(other);
    expect(after.packs).toHaveLength(3);
    expect(after.activeId).toBe(activeId);
    expect(new Set(after.packs.map((pack) => pack.id)).size).toBe(3);
    expect(after.packs.every((pack) => pack.states.focus?.adjust?.scale === 0.7)).toBe(true);
  } finally { await context.close(); }
});

test('the editor works with keyboard tabs and fits all three previews at 360px', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await startEditor(page);
  const dialog = editor(page);
  const fits = async () => {
    expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  };
  await fits();
  await dialog.getByRole('button', { name: '다음', exact: true }).focus();
  await page.keyboard.press('Enter');
  await dialog.getByRole('tab', { name: /^대기/ }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(dialog.getByRole('tab', { name: /^집중/ })).toBeFocused();
  await expect(dialog.getByRole('tab', { name: /^집중/ })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('End');
  await expect(dialog.getByRole('tab', { name: /^빈 화면/ })).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await expect(dialog.getByRole('tab', { name: /^집중/ })).toBeFocused();
  await expect(dialog.getByRole('tab', { name: /^집중/ })).toContainText('대기 모션 사용');
  await dialog.getByRole('group', { name: '집중 모션 고르기', exact: true }).getByRole('button', { name: /^character-idle/ }).focus();
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('tab', { name: /^집중/ })).toContainText('character-idle · 정지 그림');
  await fits();
  await page.screenshot({ path: testInfo.outputPath('character-states-mobile.png'), fullPage: false });
  await dialog.getByRole('button', { name: '다음', exact: true }).focus();
  await page.keyboard.press('Enter');
  await dialog.getByLabel('그림 크기 (%)', { exact: true }).fill('150');
  await dialog.getByLabel('좌우 위치', { exact: true }).fill('-12');
  await dialog.getByLabel('위아래 위치', { exact: true }).fill('8');
  await dialog.getByRole('checkbox', { name: '도트 그림 선명하게', exact: true }).check();
  await expect(dialog.getByRole('checkbox', { name: '도트 그림 선명하게', exact: true })).toBeChecked();
  await expect(dialog.locator('.character-fit-previews .character')).toHaveCount(3);
  await fits();
  await dialog.getByRole('button', { name: '다크', exact: true }).click();
  await dialog.locator('.character-fit-previews').scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('character-editor-mobile.png') });
  await dialog.getByLabel('캐릭터 이름', { exact: true }).fill('작은 화면 친구');
  await dialog.getByRole('button', { name: '저장하고 쓰기', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  const saved = (await library(page)).packs[0];
  expect(saved.fit).toMatchObject({ scale: 1.5, offsetX: -12, offsetY: 8, pixelated: true });
  expect(saved.states.focus?.imageId).toBe(saved.images[0].id);
});

test('the character library limit disables creation and deleting one frees a slot', async ({ page }) => {
  await startEditor(page);
  await finish(page, '처음 친구');
  await page.evaluate((limit) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('molliplog-characters', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const transaction = db.transaction(['library', 'images'], 'readwrite');
      const lists = transaction.objectStore('library'), images = transaction.objectStore('images');
      const current = lists.get('current');
      current.onsuccess = () => {
        const original = current.result.library.packs[0] as CharacterPack;
        const picture = images.get(original.images[0].id);
        picture.onsuccess = () => {
          const packs = Array.from({ length: limit }, (_, index) => {
            const pack = structuredClone(original);
            pack.id = `limit-pack-${index}`; pack.name = `친구 ${index + 1}`;
            pack.images[0].id = `limit-image-${index}`; pack.states.idle.imageId = pack.images[0].id;
            images.put(picture.result, pack.images[0].id); return pack;
          });
          lists.put({ token: 'limit-fixture', library: { version: 1, activeId: packs[0].id, packs } }, 'current');
        };
      };
      transaction.oncomplete = () => { db.close(); resolve(); };
      transaction.onerror = () => { db.close(); reject(transaction.error); };
    };
  }), CHARACTER_LIMITS.maxPacks);
  await page.reload();
  await expect(page.locator('.character-usage')).toContainText(`캐릭터 ${CHARACTER_LIMITS.maxPacks}개`);
  await expect(page.getByRole('button', { name: '새 캐릭터 만들기', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: '캐릭터 팩 가져오기', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: `친구 ${CHARACTER_LIMITS.maxPacks} 캐릭터 지우기`, exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '지우기', exact: true }).click();
  await expect(page.locator('.character-usage')).toContainText(`캐릭터 ${CHARACTER_LIMITS.maxPacks - 1}개`);
  await expect(page.getByRole('button', { name: '새 캐릭터 만들기', exact: true })).toBeEnabled();
});

test('a failed character save keeps the previous selection and draft available for retry', async ({ page }) => {
  await startEditor(page);
  await finish(page, '기존 친구');
  const before = await library(page);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    Object.assign(window, { blockCharacterWrite: true });
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (this.name === 'images' && (window as unknown as { blockCharacterWrite: boolean }).blockCharacterWrite) throw new DOMException('Test character quota exceeded', 'QuotaExceededError');
      return put.call(this, value, key);
    };
  });
  await page.getByRole('button', { name: '새 캐릭터 만들기', exact: true }).click();
  await editor(page).getByLabel('캐릭터 그림 파일', { exact: true }).setInputFiles(fixture('character-focus.png'));
  await expect(editor(page).locator('.character-image-chip')).toHaveCount(1);
  await editor(page).getByRole('button', { name: '3. 맞추기', exact: true }).click();
  await editor(page).getByLabel('캐릭터 이름', { exact: true }).fill('새 친구');
  await editor(page).getByRole('button', { name: '저장하고 쓰기', exact: true }).click();
  await expect(editor(page).getByRole('alert')).toContainText('Test character quota exceeded');
  expect(await library(page)).toEqual(before);
  await page.evaluate(() => Object.assign(window, { blockCharacterWrite: false }));
  await editor(page).getByRole('button', { name: '저장하고 쓰기', exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
  const saved = await library(page);
  expect(saved.packs).toHaveLength(2);
  expect(saved.activeId).toBe(saved.packs.find((pack) => pack.name === '새 친구')!.id);
});

test('all three built-in Molly styles switch cleanly, persist across reload, animate pixel frames, and yield to custom packs', async ({ page }) => {
  await page.goto('/#settings');
  const defaultBtn = page.getByRole('button', { name: /몰리\(기본\)/ });
  const tomatoBtn = page.getByRole('button', { name: /선화 몰리/ });
  const pixelBtn = page.getByRole('button', { name: /도트 몰리/ });

  await expect(defaultBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(tomatoBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(pixelBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.tb-left svg.logo')).toHaveAttribute('data-builtin', 'cat');

  await tomatoBtn.click();
  await expect(tomatoBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(defaultBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.tb-left svg.logo')).toHaveAttribute('data-builtin', 'tomato');

  await pixelBtn.click();
  await expect(pixelBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.tb-left svg.logo')).toHaveAttribute('data-builtin', 'pixel');
  // Pixel Molly advances its 24x24 frames through characterClock.
  await page.reload();
  await expect(pixelBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.tb-left svg.logo')).toHaveAttribute('data-builtin', 'pixel');

  await switchView(page, '타이머');
  const ringMolly = page.locator('.ring-molly');
  await expect(ringMolly).toHaveAttribute('data-builtin', 'pixel');
  await expect(ringMolly).toHaveAttribute('data-mood', 'idle');
  await page.waitForFunction(() => document.querySelector('.ring-molly')?.getAttribute('data-frame') !== '0', undefined, { timeout: 3000 });
  await page.locator('.primary-btn').click();
  await expect(ringMolly).toHaveAttribute('data-mood', 'focus');

  // Selecting a custom pack deactivates all three built-in cards; picking a built-in restores activeId=null.
  await startEditor(page);
  await finish(page, '커스텀 친구');
  await expect(pixelBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(defaultBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(tomatoBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.tb-left .logo')).toHaveAttribute('data-character-id', (await library(page)).activeId!);

  await defaultBtn.click();
  await expect(defaultBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.tb-left svg.logo')).toHaveAttribute('data-builtin', 'cat');
  expect((await library(page)).activeId).toBeNull();
});
