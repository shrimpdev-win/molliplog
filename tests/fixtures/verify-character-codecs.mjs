import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.goto(process.env.CHARACTER_TEST_URL ?? 'http://127.0.0.1:1421');
  const result = await page.evaluate(async () => {
    const model = await import('/src/state/character.ts');
    const importer = await import('/src/lib/characterImport.ts');
    const input = async (name) => new File([await (await fetch(`/tests/fixtures/${name}`)).blob()], name);
    const still = await importer.importCharacterImage(await input('character-still.png'));
    const grid = await importer.importCharacterImage(await input('character-grid.png'), { columns: 3, rows: 1 });
    const gif = await importer.importCharacterImage(await input('character-animated.gif'));
    const webpCanvas = document.createElement('canvas'); webpCanvas.width = 24; webpCanvas.height = 16;
    const webpContext = webpCanvas.getContext('2d'); webpContext.fillStyle = '#4499aa'; webpContext.fillRect(0, 0, 24, 16);
    const webpBlob = await new Promise((resolve) => webpCanvas.toBlob(resolve, 'image/webp'));
    const webp = await importer.importCharacterImage(new File([webpBlob], 'misleading.png', { type: 'image/png' }));
    const pack = { id: 'example', name: '테스트 친구', createdAt: 1, updatedAt: 1, images: [gif.image],
      states: { idle: { imageId: gif.image.id, frames: [...gif.image.cells], fps: 0, loop: true } }, fit: { ...model.DEFAULT_FIT } };
    const exported = await importer.exportCharacterPack(pack, async () => gif.blob);
    const imported = await importer.importCharacterPack(exported);
    const Decoder = globalThis.ImageDecoder;
    globalThis.ImageDecoder = undefined;
    let softwareGif, fallback;
    try {
      softwareGif = await importer.importCharacterImage(await input('character-animated.gif'));
      fallback = await importer.importCharacterImage(await input('character-animated.png'));
    }
    finally { globalThis.ImageDecoder = Decoder; }
    return { still: still.image, grid: grid.image, gif: gif.image, webp: webp.image, packed: imported.pack,
      softwareGif: { image: softwareGif.image, warnings: softwareGif.warnings },
      fallback: { image: fallback.image, warnings: fallback.warnings }, oldId: gif.image.id };
  });
  assert.equal(result.still.width, 16); assert.equal(result.still.height, 16);
  assert.deepEqual(result.grid.cells, [0, 2]);
  assert.deepEqual(result.gif.durations, [100, 200]);
  assert.equal(result.gif.cells.length, 2);
  assert.equal(result.webp.width, 24); assert.equal(result.webp.height, 16); assert.equal(result.webp.mime, 'image/png');
  assert.notEqual(result.packed.images[0].id, result.oldId);
  assert.deepEqual(result.packed.images[0].durations, [100, 200]);
  assert.equal(result.packed.states.idle.imageId, result.packed.images[0].id);
  assert.deepEqual(result.softwareGif.image.cells, [0, 1]);
  assert.deepEqual(result.softwareGif.image.durations, [100, 200]);
  assert.deepEqual(result.softwareGif.warnings, []);
  assert.equal(result.fallback.image.cells.length, 1);
  assert.equal(result.fallback.image.durations, undefined);
  assert.match(result.fallback.warnings[0], /첫 장/);
  console.log('PNG trim, WebP, blank grid, GIF timing, pack round-trip, software GIF, and animated PNG fallback passed in Chromium.');
} finally { await browser.close(); }
