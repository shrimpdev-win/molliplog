import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { initialData } from '../../src/state/defaults';
import { E2E_EVIDENCE_DIR } from './environment';

function contrastRatio(foreground: string, background: string) {
  const channels = (color: string) => {
    const match = color.match(/^rgba?\(([^)]+)\)$/);
    if (!match) throw new Error(`Expected a computed RGB color, received ${color}`);
    return match[1].split(/[,\s/]+/).filter(Boolean).map(Number);
  };
  const front = channels(foreground), back = channels(background);
  const alpha = front[3] ?? 1;
  const luminance = (rgb: number[]) => rgb.slice(0, 3).map(value => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  const a = luminance(front.slice(0, 3).map((value, index) => value * alpha + back[index] * (1 - alpha)));
  const b = luminance(back);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function denseRecords() {
  const data = initialData();
  const start = Date.parse('2026-10-30T10:00:00+09:00');
  data.sessions = Array.from({ length: 120 }, (_, index) => ({ id: `dense-${index}`, name: `기록된 작업 ${index}`, projectId: data.projects[0].id,
    kind: 'manual' as const, start: start + index * 300_000, end: start + index * 300_000 + 1_500_000, duration: 1_500_000,
    note: '메모에 포함된 상세한 작업 설명입니다. '.repeat(4), tags: ['긴 기록', '점검'] }));
  return data;
}

for (const width of [320, 360]) test(`at ${width}px the first record is visible and keyboard users can export records and summaries`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 });
  await page.clock.setFixedTime(new Date('2026-10-31T12:00:00+09:00'));
  await page.addInitScript((value) => localStorage.setItem('molliplog:data:v1', JSON.stringify(value)), denseRecords());
  await page.goto('/#log');
  await expect(page.locator('.log-row')).toHaveCount(50);
  await page.evaluate(() => document.fonts.ready);
  expect(await page.locator('.log-row').first().evaluate((element) => {
    const row = element.getBoundingClientRect(), area = document.querySelector('.page')!.getBoundingClientRect();
    return Math.min(row.bottom, area.bottom, innerHeight) - Math.max(row.top, area.top, 0);
  })).toBeGreaterThanOrEqual(48);
  await mkdir(E2E_EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: resolve(E2E_EVIDENCE_DIR, `records-first-visible-${width}.png`) });
  const options = page.getByRole('button', { name: 'CSV 형식 더 보기', exact: true });
  await expect(options).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('button', { name: '기록 CSV 저장', exact: true })).toHaveCount(1);
  await options.focus(); await page.keyboard.press('Enter');
  await expect(options).toHaveAttribute('aria-expanded', 'true');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '기록 CSV 저장', exact: true }).focus();
  await page.keyboard.press('Enter');
  expect((await download).suggestedFilename()).toBe('molliplog-sessions.csv');
  await options.focus(); await page.keyboard.press('Enter');
  const explanation = page.locator('.log-help summary');
  await explanation.focus(); await page.keyboard.press('Enter');
  await expect(page.locator('.log-help p').first()).toContainText('행과 묶음 합계는 선택 기간 내 시간');
  await expect(page.getByRole('button', { name: '통계', exact: true })).toHaveCount(0);
  await options.focus(); await page.keyboard.press('Enter');
  const summary = page.waitForEvent('download');
  await page.getByRole('button', { name: '집계 CSV', exact: true }).focus(); await page.keyboard.press('Enter');
  expect((await summary).suggestedFilename()).toBe('molliplog-summary.csv');
});

test('folding mobile CSV options keeps progress, cancellation and errors accessible', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.addInitScript((value) => localStorage.setItem('molliplog:data:v1', JSON.stringify(value)), denseRecords());
  await page.goto('/#log');
  await expect(page.locator('.log-row')).toHaveCount(50);
  await page.evaluate(() => {
    const original = Worker.prototype.postMessage as (this: Worker, job: unknown, options?: StructuredSerializeOptions | Transferable[]) => void;
    Worker.prototype.postMessage = function (job, options?: StructuredSerializeOptions | Transferable[]) {
      if (job.kind === 'csv') {
        Object.assign(window, { failCsv: () => this.dispatchEvent(new MessageEvent('message', { data: { ok: false, error: 'CSV 실패 재시도 점검' } })) });
        return;
      }
      return original.call(this, job, options);
    };
  });
  const options = page.getByRole('button', { name: 'CSV 형식 더 보기', exact: true });
  await options.click();
  await page.getByRole('button', { name: '기록 CSV 저장', exact: true }).click();
  await options.click();
  await expect(page.getByRole('status').filter({ hasText: 'CSV를 만들고 있어요' })).toBeVisible();
  const cancel = page.getByRole('button', { name: '내보내기 취소', exact: true });
  await cancel.focus(); await page.keyboard.press('Enter');
  await expect(cancel).toHaveCount(0);
  await options.click();
  await page.getByRole('button', { name: '기록 CSV 저장', exact: true }).click();
  await options.click();
  await page.evaluate(() => (window as unknown as { failCsv: () => void }).failCsv());
  await expect(page.getByRole('alert')).toHaveText('CSV 실패 재시도 점검');
  await expect(options).toHaveAttribute('aria-expanded', 'false');
});

test('mobile filters keep results and active conditions visible, and their popup stays clickable inside the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  const data = initialData();
  data.projects = [...data.projects, ...Array.from({ length: 60 }, (_, index) => ({ id: `p-${index}`, name: `프로젝트 ${index} 긴 이름의 공동 작업 계획`, color: '#123456' }))];
  const start = Date.parse('2026-10-30T10:00:00+09:00');
  data.sessions = [0, 59].map((index) => ({ id: `s-${index}`, name: `결과 ${index}`, projectId: `p-${index}`, kind: 'manual', start, end: start + 60_000, duration: 60_000 }));
  await page.addInitScript((value) => localStorage.setItem('molliplog:data:v1', JSON.stringify(value)), data);
  await page.goto('/#log');
  await expect(page.locator('.log-row')).toHaveCount(2);
  const advanced = page.getByRole('button', { name: /^기록 찾기/ });
  await expect(advanced).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByLabel('조회 시작일', { exact: true })).toHaveCount(0);
  await advanced.click();
  const project = page.locator('.filter-picker summary').filter({ hasText: /^프로젝트/ });
  await project.click();
  const popup = page.getByRole('dialog', { name: '프로젝트 필터', exact: true });
  await popup.getByRole('searchbox', { name: '프로젝트 목록 검색' }).fill('프로젝트 59 ');
  const option = popup.getByRole('checkbox');
  await expect(option).toHaveCount(1);
  await expect.poll(() => popup.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return box.left >= 7 && box.right <= innerWidth - 7 && box.top >= 7 && box.bottom <= innerHeight - 7;
  })).toBe(true);
  expect(await option.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === element;
  })).toBe(true);
  await option.check();
  await page.keyboard.press('Escape');
  await expect(project).toBeFocused();
  await expect(page.locator('.log-row')).toHaveCount(1);
  await advanced.click();
  await expect(advanced).toHaveAttribute('aria-expanded', 'false');
  await expect(advanced).toContainText('· 1');
  await expect(page.locator('.query-active')).toHaveText('적용 중: 프로젝트 1개');
  await page.reload();
  await expect(advanced).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.query-active')).toContainText('프로젝트 1개');
  await expect(page.locator('.log-row')).toHaveCount(1);
  await page.getByRole('button', { name: '검색 초기화', exact: true }).click();
  await expect(page.locator('.log-row')).toHaveCount(2);
  await expect(page.locator('.query-active')).toHaveCount(0);
  await advanced.click();
  await expect(advanced).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByLabel('조회 시작일', { exact: true })).toBeVisible();
});

test('white accent keeps a visible input focus and forced colors retain checkbox and switch states', async ({ page }) => {
  const data = initialData();
  data.settings.accent = '#FFFFFF';
  data.settings.theme = 'light';
  await page.addInitScript((value) => localStorage.setItem('molliplog:data:v1', JSON.stringify(value)), data);
  await page.goto('/#log');
  await page.getByRole('button', { name: /^기록 찾기/ }).click();
  const search = page.getByRole('searchbox', { name: '작업 이름·메모·태그 검색' });
  await search.focus();
  const focus = await search.evaluate((element) => {
    const style = getComputedStyle(element);
    return { width: parseFloat(style.outlineWidth), color: style.outlineColor, background: style.backgroundColor };
  });
  expect(focus.width).toBeGreaterThanOrEqual(2);
  expect(focus.color).not.toBe(focus.background);
  await page.emulateMedia({ forcedColors: 'active' });
  await page.locator('.filter-picker summary').filter({ hasText: '프로젝트 전체' }).click();
  const popup = page.getByRole('dialog', { name: '프로젝트 필터' });
  const checkbox = popup.getByRole('checkbox').first();
  await checkbox.check();
  await expect(checkbox).toBeChecked();
  expect(await checkbox.evaluate((element) => getComputedStyle(element).appearance)).toBe('auto');
  expect(await checkbox.evaluate((element) => getComputedStyle(element, '::after').display)).toBe('none');
  await page.keyboard.press('Escape');
  await page.locator('.rail').getByRole('button', { name: '설정', exact: true }).click();
  const sound = page.getByRole('switch', { name: '끝날 때 소리', exact: true });
  await sound.scrollIntoViewIfNeeded();
  const readSwitch = () => sound.evaluate((element) => {
    const track = getComputedStyle(element), thumbElement = element.querySelector('span')!;
    const thumb = getComputedStyle(thumbElement);
    const trackRect = element.getBoundingClientRect(), thumbRect = thumbElement.getBoundingClientRect();
    return {
      supportsAdjustment: CSS.supports('forced-color-adjust', 'none'), adjustment: track.getPropertyValue('forced-color-adjust'),
      trackColor: track.backgroundColor, thumbColor: thumb.backgroundColor,
      trackWidth: trackRect.width, trackHeight: trackRect.height,
      thumbWidth: thumbRect.width, thumbHeight: thumbRect.height,
      thumbX: thumbRect.left - trackRect.left, thumbY: thumbRect.top - trackRect.top,
      leftInset: parseFloat(track.paddingLeft) + parseFloat(track.borderLeftWidth),
      rightInset: parseFloat(track.paddingRight) + parseFloat(track.borderRightWidth),
    };
  });
  const states: Awaited<ReturnType<typeof readSwitch>>[] = [];
  for (const checked of [false, true]) {
    if ((await sound.getAttribute('aria-checked')) !== String(checked)) await sound.click();
    await expect(sound).toHaveAttribute('aria-checked', String(checked));
    // WebKit can render the system colors while not implementing this property.
    // The visible state, contrast and geometry are mandatory on every engine.
    await expect.poll(async () => {
      const state = await readSwitch();
      return contrastRatio(state.thumbColor, state.trackColor);
    }).toBeGreaterThanOrEqual(3);
    const state = await readSwitch();
    if (state.supportsAdjustment) expect(state.adjustment).toBe('none');
    expect(state.thumbColor).not.toBe(state.trackColor);
    expect(state.thumbWidth).toBeGreaterThanOrEqual(22);
    expect(state.thumbHeight).toBeGreaterThanOrEqual(22);
    expect(state.thumbX).toBeGreaterThanOrEqual(0);
    expect(state.thumbY).toBeGreaterThanOrEqual(0);
    expect(state.thumbX + state.thumbWidth).toBeLessThanOrEqual(state.trackWidth);
    expect(state.thumbY + state.thumbHeight).toBeLessThanOrEqual(state.trackHeight);
    expect(state.thumbX).toBeCloseTo(checked ? state.trackWidth - state.thumbWidth - state.rightInset : state.leftInset, 1);
    states.push(state);
  }
  expect(states[1].trackWidth).toBe(states[0].trackWidth);
  expect(states[1].thumbWidth).toBe(states[0].thumbWidth);
  expect(states[1].thumbX).toBeGreaterThan(states[0].thumbX);
  expect(states[1].trackWidth - states[1].thumbWidth - states[1].thumbX).toBeCloseTo(states[0].thumbX, 1);
  await sound.focus();
  // Enter keyboard modality and return through real sequential navigation.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(sound).toBeFocused();
  const keyboardFocus = await sound.evaluate((element) => {
    const style = getComputedStyle(element);
    let parent = element.parentElement;
    while (parent) {
      const background = getComputedStyle(parent).backgroundColor;
      const channels = background.match(/[\d.]+/g)?.map(Number);
      if (channels && (channels.length === 3 || channels[3] === 1)) {
        return { visible: element.matches(':focus-visible'), style: style.outlineStyle,
          width: parseFloat(style.outlineWidth), color: style.outlineColor, background };
      }
      parent = parent.parentElement;
    }
    throw new Error('Could not determine the background adjacent to the focused switch');
  });
  expect(keyboardFocus.visible).toBe(true);
  expect(keyboardFocus.style).toBe('solid');
  expect(keyboardFocus.width).toBeGreaterThanOrEqual(3);
  expect(contrastRatio(keyboardFocus.color, keyboardFocus.background)).toBeGreaterThanOrEqual(3);
});

test('desktop coarse pointers receive touch targets while web selection, context menus and spellcheck remain available', async ({ page }) => {
  await page.addInitScript(() => {
    const match = window.matchMedia.bind(window);
    window.matchMedia = (query) => {
      const media = match(query);
      if (query === '(any-pointer: coarse)') Object.defineProperty(media, 'matches', { value: true });
      return media;
    };
  });
  await page.goto('/#log');
  await expect(page.locator('html')).toHaveClass(/touch/);
  await page.getByRole('button', { name: /^기록 찾기/ }).click();
  const search = page.getByRole('searchbox', { name: '작업 이름·메모·태그 검색' });
  expect((await search.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const empty = page.locator('.empty-state p');
  await expect(empty).toBeVisible();
  expect(await empty.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = getSelection()!;
    selection.removeAllRanges(); selection.addRange(range);
    return selection.toString() === element.textContent && getComputedStyle(element).userSelect !== 'none';
  })).toBe(true);
  expect(await empty.evaluate((element) => element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))).toBe(true);
  expect(await page.locator('body').getAttribute('spellcheck')).not.toBe('false');
});
