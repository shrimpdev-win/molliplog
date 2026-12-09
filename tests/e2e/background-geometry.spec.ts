import { expect, test, type Locator, type Page } from '@playwright/test';
import { initialData } from '../../src/state/defaults';
import { MIN } from '../../src/lib/time';

async function uploadBusyBackground(page: Page) {
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 1000;
    const ctx = canvas.getContext('2d')!;
    for (let row = 0; row < 10; row++) { ctx.fillStyle = row % 2 ? '#000000' : '#ffffff'; ctx.fillRect(0, row * 100, 400, 100); ctx.fillStyle = '#f05b48'; ctx.font = '40px sans-serif'; ctx.fillText('Screenshot 00:00', 10, row * 100 + 60); }
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.getByLabel('배경 이미지 파일').setInputFiles({ name: 'portrait-screenshot.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
}

/** Check both extremes of the image behind each actual rendered text surface. */
async function expectReadable(text: Locator, surface: string, pseudo?: string) {
  const ratios = await text.evaluate((node, { surface, pseudo }) => {
    const panel = node.closest(surface)!;
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d')!;
    const rgba = (color: string) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); return Array.from(ctx.getImageData(0, 0, 1, 1).data); };
    const ink = rgba(getComputedStyle(node).color);
    let bases = [rgba(getComputedStyle(panel, pseudo).backgroundColor)];
    if (bases[0][3] === 0) {
      const artwork = node.closest('[data-artwork="true"]')!;
      const gradient = getComputedStyle(artwork.querySelector(':scope > .workspace-background')!, '::after').backgroundImage;
      const stops = gradient.match(/color\(srgb[^)]+\)|rgba?\([^)]+\)/g);
      if (!stops?.length) throw new Error('Text has neither a surface nor a background scrim.');
      bases = stops.map(rgba);
    }
    const luminance = (rgb: number[]) => rgb.slice(0, 3).reduce((sum, value, i) => {
      const n = value / 255; return sum + (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][i];
    }, 0);
    return bases.flatMap(base => [0, 255].map(image => {
      const backdrop = base.slice(0, 3).map(v => v * base[3] / 255 + image * (1 - base[3] / 255));
      const a = luminance(ink), b = luminance(backdrop);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    }));
  }, { surface, pseudo });
  for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(4.5);
}

test('uploaded screenshots share rounded clipping and image treatment across themes and mini layouts', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1120, height: 760 });
  await page.goto('/#settings');
  const panel = page.getByRole('region', { name: '배경 꾸미기' });
  await uploadBusyBackground(page);
  await expect(panel.getByRole('slider', { name: '이미지 선명도', exact: true })).toHaveValue('35');
  await panel.getByRole('button', { name: '이미지 전체 보기' }).click();
  await panel.getByRole('slider', { name: '이미지 선명도', exact: true }).fill('45');
  await expect.poll(() => page.locator('.app > .workspace-background').evaluate(el => getComputedStyle(el, '::before').opacity)).toBe('0.45');
  await expect.poll(() => page.evaluate(() => new Promise<number | undefined>((resolve, reject) => {
    const open = indexedDB.open('molliplog-background');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const read = db.transaction('appearance').objectStore('appearance').get('prefs');
      read.onsuccess = () => { db.close(); resolve(read.result?.imageStrength); };
      read.onerror = () => { db.close(); reject(read.error); };
    };
  }))).toBe(45);
  await page.reload();
  await expect(panel.getByRole('button', { name: '이미지 전체 보기' })).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByRole('slider', { name: '이미지 선명도', exact: true })).toHaveValue('45');
  for (const theme of ['라이트', '다크']) {
    await page.getByRole('button', { name: theme, exact: true }).click();
    await page.locator('.rail').getByRole('button', { name: '타이머', exact: true }).click();
    await page.getByLabel('프로젝트', { exact: true }).selectOption('p-dev');
    await expectReadable(page.locator('.sw-clock'), '.sw-summary');
    await expect(page.locator('.app')).toHaveCSS('border-top-left-radius', '26px');
    await expect(page.locator('.app')).toHaveCSS('overflow', 'hidden');
    await page.locator('.rail').getByRole('button', { name: '설정', exact: true }).click();
    for (const name of ['슬림 바', '가로 카드', '캐릭터 카드']) {
      await page.getByRole('group', { name: '미니 모드 디자인', exact: true }).getByRole('button', { name: new RegExp(name) }).click();
      await page.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
      const mini = page.locator('.mini:not(.mini-embedded)');
      const shape = await mini.evaluate(el => {
        const style = getComputedStyle(el), background = getComputedStyle(el.querySelector('.workspace-background')!), image = getComputedStyle(el.querySelector('.workspace-background')!, '::before');
        return { radius: style.borderTopLeftRadius, clip: style.overflow, backgroundRadius: background.borderTopLeftRadius, opacity: image.opacity, fit: image.backgroundSize };
      });
      expect(parseFloat(shape.radius)).toBeGreaterThan(0);
      expect(shape.backgroundRadius).toBe(shape.radius);
      expect(shape).toMatchObject({ clip: 'hidden', opacity: '0.45', fit: 'contain' });
      for (const node of await mini.locator('.mini-main, .mini-text, .mini-clock').all()) {
        await expect(node).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        await expect(node).toHaveCSS('box-shadow', 'none');
      }
      await mini.getByRole('button', { name: '큰 창으로' }).click();
    }
  }
});

test('busy images keep titles, timers, settings and all mini layouts readable in either theme', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto('/#settings');
  await uploadBusyBackground(page);
  await page.getByLabel('이미지 선명도', { exact: true }).fill('100');
  await expect(page.getByLabel('배경 음영', { exact: true })).toHaveValue('60');
  for (const theme of ['라이트', '다크']) {
    await page.getByRole('button', { name: theme, exact: true }).click();
    await page.locator('.page').evaluate(el => { el.scrollTop = 0; });
    await expectReadable(page.locator('.page-head h1'), '.page');
    await page.screenshot({ path: testInfo.outputPath(`settings-${theme}.png`) });
    await page.locator('.tabbar').getByRole('button', { name: '타이머', exact: true }).click();
    for (const size of [{ width: 360, height: 760 }, { width: 300, height: 520 }]) {
      await page.setViewportSize(size);
      await page.evaluate(() => { document.querySelector('.titlebar')!.classList.add('native-titlebar'); document.documentElement.classList.add('touch'); });
      await expectReadable(page.locator('.tb-name'), '.titlebar');
      for (const project of ['p-plan', 'p-dev', 'p-etc']) {
        await page.getByLabel('프로젝트', { exact: true }).selectOption(project);
        await expectReadable(page.locator('.project-control .select-native'), '.tv-head');
        for (const panel of await page.locator('.ring, .sw-summary, .tv-head, .tv-foot, .dots').all()) await expect(panel).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        for (const text of await page.locator('.ring-clock, .ring-sub, .sw-clock, .sw-sub, .dots > span:first-child').all()) await expectReadable(text, '.ring, .sw-summary, .dots');
        expect(await page.locator('.tv-body').evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
        await expect(page.locator('.primary-btn')).toBeInViewport({ ratio: 1 });
        await page.screenshot({ path: testInfo.outputPath(`${theme}-${project}-${size.width}.png`) });
      }
    }
    await page.setViewportSize({ width: 360, height: 760 });
    await page.locator('.tabbar').getByRole('button', { name: '설정', exact: true }).click();
    for (const [name, size] of [['슬림 바', { width: 380, height: 72 }], ['가로 카드', { width: 420, height: 112 }], ['캐릭터 카드', { width: 320, height: 176 }]] as const) {
      await page.getByRole('group', { name: '미니 모드 디자인', exact: true }).getByRole('button', { name: new RegExp(name) }).click();
      await page.keyboard.press('m');
      const mini = page.locator('.mini:not(.mini-embedded)');
      await mini.evaluate(el => el.classList.remove('preview'));
      await page.setViewportSize(size);
      await expectReadable(mini.locator('.mini-clock'), '.mini-main, .mini-text', '::before');
      await expect(mini.getByRole('button', { name: '시작', exact: true })).toBeInViewport({ ratio: 1 });
      expect(await mini.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await page.screenshot({ path: testInfo.outputPath(`mini-${theme}-${name}.png`) });
      await mini.getByRole('button', { name: '큰 창으로' }).click();
      await page.setViewportSize({ width: 360, height: 760 });
    }
  }
});

test('records and settings keep the same wallpaper and text palette through navigation and reset', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const now = new Date('2026-11-06T12:00:00+09:00').getTime();
  await page.clock.setFixedTime(now);
  const data = initialData();
  data.sessions = [{ id: 'wallpaper-record', name: '배경 적용 확인', kind: 'manual', projectId: 'p-dev', start: now - 20 * MIN, end: now, duration: 20 * MIN }];
  await page.addInitScript(value => localStorage.setItem('molliplog:data:v1', JSON.stringify(value)), data);
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto('/#settings');
  await uploadBusyBackground(page);
  await page.getByLabel('이미지 선명도', { exact: true }).fill('100');
  const nav = page.locator('.tabbar');
  for (const size of [{ width: 360, height: 760 }, { width: 300, height: 520 }]) {
    await page.setViewportSize(size);
    await nav.getByRole('button', { name: '타이머', exact: true }).click();
    const ink = await page.locator('.ring-clock').evaluate(el => getComputedStyle(el).color);
    const background = await page.locator('.app > .workspace-background').evaluate(el => getComputedStyle(el, '::before').backgroundImage);
    for (const name of ['기록', '설정']) {
      await nav.getByRole('button', { name, exact: true }).click();
      const sheet = page.locator('.page:not(.settings-placeholder)');
      await expect(sheet).toBeVisible();
      await expect(sheet).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(sheet).toHaveCSS('box-shadow', 'none');
      await expect(sheet).toHaveCSS('border-top-width', '0px');
      await expect(sheet.locator('.page-head h1')).toHaveCSS('color', ink);
      await expectReadable(sheet.locator('.page-head h1'), '.page');
      expect(await page.locator('.app > .workspace-background').evaluate(el => getComputedStyle(el, '::before').backgroundImage)).toBe(background);
      expect(await sheet.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      if (name === '기록') {
        await expect(page.locator('.record-total')).toHaveText('20분');
        await expect(page.locator('.record-total')).toHaveCSS('color', ink);
        await page.locator('.record-analysis-toggle > summary').click();
        await expect(page.locator('.record-analysis')).toBeVisible();
      } else {
        await expect(page.getByRole('group', { name: '전체 글자색', exact: true })).toBeVisible();
      }
      await sheet.evaluate(el => { el.scrollTop = 0; });
      await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`${name}-${size.width}.png`) });
    }
  }
  await page.getByRole('region', { name: '배경 꾸미기' }).getByRole('button', { name: '기본 배경으로', exact: true }).click();
  await expect(page.locator('.app')).not.toHaveAttribute('data-artwork', 'true');
  for (const name of ['기록', '설정']) {
    await nav.getByRole('button', { name, exact: true }).click();
    await expect(page.locator('.page:not(.settings-placeholder)')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  }
});
