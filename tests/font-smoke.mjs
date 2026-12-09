import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1120, height: 760 } });
  await page.goto(process.env.MOLLIPLOG_FONT_TEST_URL ?? 'http://localhost:1420');
  await page.waitForSelector('.app');
  await page.evaluate(() => document.fonts.ready);
  const fonts = await page.evaluate(() => performance.getEntriesByType('resource')
    .filter(entry => entry.name.includes('.woff2'))
    .map(entry => ({ url: entry.name, bytes: entry.encodedBodySize })));
  const lazyFonts = await page.evaluate(async () => {
    const before = performance.getEntriesByType('resource').map(entry => entry.name);
    // An uncommon Hangul syllable and a Vietnamese vowel stay available on demand.
    await document.fonts.load('16px "Gowun Dodum"', String.fromCharCode(0xac02));
    await document.fonts.load('16px "Gowun Dodum"', String.fromCharCode(0x1eaf));
    return performance.getEntriesByType('resource')
      .filter(entry => entry.name.includes('.woff2') && !before.includes(entry.name))
      .map(entry => ({ url: entry.name, bytes: entry.encodedBodySize }));
  });
  const assets = fs.readdirSync('dist/assets').filter(name => name.endsWith('.woff2'));
  const report = {
    requested: fonts.length,
    initialFontBytes: fonts.reduce((sum, entry) => sum + entry.bytes, 0),
    bundleFiles: assets.length,
    bundleBytes: assets.reduce((sum, name) => sum + fs.statSync(path.join('dist/assets', name)).size, 0),
    fonts, lazyFonts,
  };
  fs.mkdirSync('.design-review', { recursive: true });
  fs.writeFileSync('.design-review/fonts-after.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (fonts.length !== 2 || !lazyFonts.some(font => font.url.includes('remaining-korean')) || !lazyFonts.some(font => font.url.includes('vietnamese'))) {
    throw new Error('Font preload or complete character fallback regressed');
  }
} finally { await browser.close(); }
