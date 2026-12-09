import { afterEach, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mergeCharacterPacks } from '../scripts/merge-character-packs.mjs';
import { CHARACTER_LIMITS } from '../src/state/character';

const temporary: string[] = [];
afterEach(() => { for (const root of temporary.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
function fixture(count: number) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'molliplog-merge-')); temporary.push(root);
  const directory = path.join(root, 'characters'); fs.mkdirSync(directory);
  const png = fs.readFileSync('tests/fixtures/character-still.png');
  const makePack = (id: string) => ({ id, name: id, createdAt: 1, updatedAt: 1,
    images: [{ id: `image-${id}`, mime: 'image/png', width: png.readUInt32BE(16), height: png.readUInt32BE(20), bytes: png.length,
      grid: { columns: 1, rows: 1 }, cells: [0], sourceName: 'fixture.png' }],
    states: { idle: { imageId: `image-${id}`, frames: [0], fps: 8, loop: true } },
    fit: { scale: 1, offsetX: 0, offsetY: 0, shadow: false, bounce: false, pixelated: false } });
  const current = { version: 1, activeId: 'pet-0', packs: Array.from({ length: count }, (_, i) => makePack(`pet-${i}`)) };
  fs.writeFileSync(path.join(directory, 'library.json'), JSON.stringify(current));
  for (const pack of current.packs) fs.writeFileSync(path.join(directory, `${pack.images[0].id}.png`), png);
  const bundle = { format: 'molliplog-character-v1', pack: makePack('restored'), images: { 'image-restored': `data:image/png;base64,${png.toString('base64')}` } };
  const file = path.join(root, 'restored.json'); fs.writeFileSync(file, JSON.stringify(bundle));
  return { root, directory, current, file, bundle, backup: path.join(root, 'backup'), png };
}

test('restoring after twelve packs preserves every existing pack, image and selection', () => {
  const f = fixture(12);
  expect(mergeCharacterPacks(f.directory, [f.file], f.backup)).toMatchObject({ added: ['restored'], count: 13, activeId: 'pet-0' });
  const saved = JSON.parse(fs.readFileSync(path.join(f.directory, 'library.json'), 'utf8'));
  expect(saved.packs.slice(0, 12)).toEqual(f.current.packs);
  expect(JSON.parse(fs.readFileSync(path.join(f.backup, 'library.json'), 'utf8'))).toEqual(f.current);
  for (const pack of f.current.packs) expect(fs.readFileSync(path.join(f.directory, `${pack.images[0].id}.png`))).toEqual(f.png);
  expect(mergeCharacterPacks(f.directory, [f.file], f.backup)).toMatchObject({ added: [], count: 13 });
});

test.each(['full', 'invalid image'])('a %s library import changes no existing files', mode => {
  const f = fixture(mode === 'full' ? CHARACTER_LIMITS.maxPacks : 12);
  if (mode === 'invalid image') { f.bundle.pack.images[0].bytes++; fs.writeFileSync(f.file, JSON.stringify(f.bundle)); }
  expect(() => mergeCharacterPacks(f.directory, [f.file], f.backup)).toThrow();
  expect(JSON.parse(fs.readFileSync(path.join(f.directory, 'library.json'), 'utf8'))).toEqual(f.current);
  expect(fs.existsSync(path.join(f.directory, 'image-restored.png'))).toBe(false);
  expect(fs.existsSync(f.backup)).toBe(false);
});
