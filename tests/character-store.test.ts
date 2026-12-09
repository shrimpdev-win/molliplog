import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_FIT, type CharacterLibrary } from '../src/state/character';
import { CharacterRepository } from '../src/lib/characterStore';

const native = vi.hoisted(() => ({ enabled: false, raw: '', files: new Map<string, number[]>(), failingImage: '', failSave: false, calls: [] as string[] }));
vi.mock('../src/lib/platform', () => ({ get isTauri() { return native.enabled; } }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async (command: string, payload: Record<string, unknown> | Uint8Array = {}, options?: { headers: Record<string, string> }) => {
  const args = payload as Record<string, unknown>;
  native.calls.push(command);
  if (command === 'character_list') return native.raw;
  if (command === 'character_read_image') {
    if (!native.files.has(String(args.id))) throw new Error('missing');
    const bytes = native.files.get(String(args.id))!;
    return args.binary ? new Uint8Array(bytes).buffer : bytes;
  }
  if (command === 'character_write_image') {
    const id = payload instanceof Uint8Array ? options!.headers['x-character-id'] : String(args.id);
    const bytes = payload instanceof Uint8Array ? Array.from(payload) : args.bytes as number[];
    if (id === native.failingImage) throw new Error('disk full');
    const previous = native.files.get(id);
    if (previous && (previous.length !== bytes.length || previous.some((v, i) => v !== bytes[i]))) throw new Error('기존 그림');
    native.files.set(id, bytes); return;
  }
  if (command === 'character_save_library') {
    if (native.failSave) throw new Error('rename failed');
    if (args.expected !== native.raw) throw new Error('conflict');
    for (const pack of (JSON.parse(String(args.json)) as CharacterLibrary).packs) for (const image of pack.images) {
      const bytes = native.files.get(image.id);
      if (!bytes || bytes.length !== image.bytes || bytes[0] !== 137) throw new Error('missing or corrupt image');
    }
    native.raw = String(args.json); return;
  }
  if (command === 'character_delete_image') {
    const library = native.raw ? JSON.parse(native.raw) as CharacterLibrary : null;
    if (library?.packs.some(pack => pack.images.some(image => image.id === args.id))) throw new Error('in use');
    native.files.delete(String(args.id)); return;
  }
  throw new Error(command);
}) }));

const repositories: CharacterRepository[] = [];
const png = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0])], { type: 'image/png' });
const library = (id = 'image-one'): CharacterLibrary => ({ version: 1, activeId: 'pack-one', packs: [{
  id: 'pack-one', name: '테스트', createdAt: 1, updatedAt: 1,
  images: [{ id, mime: 'image/png', width: 1, height: 1, bytes: png.size, grid: { columns: 1, rows: 1 }, cells: [0], sourceName: 'test.png' }],
  states: { idle: { imageId: id, frames: [0], fps: 0, loop: true } }, fit: { ...DEFAULT_FIT },
}] });
async function open(name = `characters-test-${crypto.randomUUID()}`) {
  const repository = await CharacterRepository.open(name); repositories.push(repository); await repository.load(); return repository;
}
async function rawPut(name: string, store: string, key: string, value: unknown) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open(name, 1); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  await new Promise<void>((resolve, reject) => { const transaction = db.transaction(store, 'readwrite'); transaction.objectStore(store).put(value, key); transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error); });
  db.close();
}
beforeEach(() => { native.enabled = false; native.raw = ''; native.files.clear(); native.calls = []; native.failingImage = ''; native.failSave = false; });
afterEach(() => { repositories.splice(0).forEach(repository => repository.close()); vi.restoreAllMocks(); });

it('persists character blobs separately and atomically deletes an unselected pack', async () => {
  const name = `characters-test-${crypto.randomUUID()}`;
  const first = await open(name);
  await first.commit(library(), new Map([['image-one', png]]));
  const reloaded = await open(name);
  expect(await reloaded.load()).toEqual(library());
  expect(await (await reloaded.readImage('image-one')).arrayBuffer()).toEqual(await png.arrayBuffer());
  await reloaded.commit({ version: 1, activeId: null, packs: [] }, new Map());
  await expect(reloaded.readImage('image-one')).rejects.toThrow();
  expect((await reloaded.load()).packs).toHaveLength(0);
});

it('stores new images when IndexedDB cannot store Blob values', async () => {
  const repository = await open();
  const original = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function(this: IDBObjectStore, ...args) {
    if (args[0] instanceof Blob) throw new DOMException('Error preparing Blob/File data to be stored in object store', 'UnknownError');
    return original.apply(this, args);
  });
  await repository.commit(library(), new Map([['image-one', png]]));
  const image = await repository.readImage('image-one');
  expect(image.type).toBe('image/png');
  expect(await image.arrayBuffer()).toEqual(await png.arrayBuffer());
});

it('reads legacy Blob images and preserves them during metadata-only commits', async () => {
  const name = `characters-test-${crypto.randomUUID()}`;
  const repository = await open(name);
  await repository.commit(library(), new Map([['image-one', png]]));
  await rawPut(name, 'images', 'image-one', png);
  const writes = vi.spyOn(IDBObjectStore.prototype, 'put');
  const reloaded = await open(name);
  expect(await (await reloaded.readImage('image-one')).arrayBuffer()).toEqual(await png.arrayBuffer());
  await reloaded.commit({ ...library(), activeId: null }, new Map());
  expect(writes.mock.contexts.every(store => (store as IDBObjectStore).name !== 'images')).toBe(true);
  expect((await reloaded.load()).activeId).toBeNull();
});

it('rejects externally corrupted byte records without replacing the saved metadata', async () => {
  const name = `characters-test-${crypto.randomUUID()}`;
  const repository = await open(name);
  await repository.commit(library(), new Map([['image-one', png]]));
  await rawPut(name, 'images', 'image-one', { version: 1, bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' });
  await expect(repository.readImage('image-one')).rejects.toThrow();
  await expect(repository.commit({ ...library(), activeId: null }, new Map())).rejects.toThrow();
  expect(await repository.load()).toEqual(library());
});

it('rejects invalid signatures, missing files, path traversal and immutable image replacement without changing the list', async () => {
  const repository = await open();
  await repository.commit(library(), new Map([['image-one', png]]));
  await expect(repository.commit(library('bad-image'), new Map([['bad-image', new Blob(['<svg/>'])]]))).rejects.toThrow();
  await expect(repository.commit(library('missing-image'), new Map())).rejects.toThrow();
  await expect(repository.readImage('../secret')).rejects.toThrow();
  const changed = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1])]);
  await expect(repository.commit(library(), new Map([['image-one', changed]]))).rejects.toThrow('기존 그림');
  expect(await repository.load()).toEqual(library());
  expect(await (await repository.readImage('image-one')).arrayBuffer()).toEqual(await png.arrayBuffer());
});

it('rolls back image writes when the IndexedDB metadata write fails', async () => {
  const repository = await open();
  await repository.commit(library(), new Map([['image-one', png]]));
  const original = IDBObjectStore.prototype.put;
  const failure = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function(this: IDBObjectStore, ...args) {
    if (this.name === 'library') throw new Error('disk full');
    return original.apply(this, args);
  });
  await expect(repository.commit(library('replacement'), new Map([['replacement', png]]))).rejects.toThrow('disk full');
  failure.mockRestore();
  expect(await repository.load()).toEqual(library());
  await expect(repository.readImage('replacement')).rejects.toThrow();
});

it('rejects a stale tab commit and permits it only after an explicit reload', async () => {
  const name = `characters-test-${crypto.randomUUID()}`;
  const first = await open(name); const second = await open(name);
  await first.commit(library(), new Map([['image-one', png]]));
  await expect(second.commit(library('rival'), new Map([['rival', png]]))).rejects.toThrow('다른 창');
  await expect(first.readImage('rival')).rejects.toThrow();
  const current = await second.load();
  await second.commit({ ...current, activeId: null }, new Map());
  expect((await first.load()).activeId).toBeNull();
});

it('cleans startup orphans while preserving every referenced image', async () => {
  const name = `characters-test-${crypto.randomUUID()}`;
  const repository = await open(name);
  await repository.commit(library(), new Map([['image-one', png]]));
  await rawPut(name, 'images', 'orphan', png);
  const reloaded = await open(name);
  expect((await reloaded.readImage('image-one')).size).toBe(png.size);
  await expect(reloaded.readImage('orphan')).rejects.toThrow();
});

it('never deletes images when the stored library is corrupt', async () => {
  const name = `characters-test-${crypto.randomUUID()}`;
  const repository = await open(name);
  await repository.commit(library(), new Map([['image-one', png]]));
  await rawPut(name, 'images', 'orphan', png);
  await rawPut(name, 'library', 'current', { token: 'broken', library: { version: 1, packs: 'bad', activeId: null } });
  await expect(repository.load()).rejects.toThrow();
  expect((await repository.readImage('image-one')).size).toBe(png.size);
  expect((await repository.readImage('orphan')).size).toBe(png.size);
});

it('enforces the metadata byte limit before writing images', async () => {
  const repository = await open();
  const input = library();
  input.packs = Array.from({ length: 12 }, (_, p) => ({ ...library().packs[0], id: `pack-${p}`,
    images: Array.from({ length: 300 }, (_, i) => ({ ...library().packs[0].images[0], id: `image-${p}-${i}`, sourceName: '가'.repeat(255) })),
    states: { idle: { imageId: `image-${p}-0`, frames: [0], fps: 0, loop: true } },
  }));
  input.activeId = 'pack-0';
  await expect(repository.commit(input, new Map())).rejects.toThrow('목록 정보');
  expect((await repository.load()).packs).toHaveLength(0);
});

it('writes native images before the library and preserves the old list on a partial image failure', async () => {
  native.enabled = true;
  const repository = await open();
  await repository.commit(library(), new Map([['image-one', png]]));
  expect(native.calls.indexOf('character_write_image')).toBeLessThan(native.calls.indexOf('character_save_library'));
  const old = native.raw;
  const next = library('new-one');
  next.packs[0].images.push({ ...next.packs[0].images[0], id: 'new-two' });
  native.failingImage = 'new-two';
  await expect(repository.commit(next, new Map([['new-one', png], ['new-two', png]]))).rejects.toThrow('disk full');
  expect(native.raw).toBe(old);
  expect([...native.files.keys()]).toEqual(['image-one']);
});

it('preserves native selected images if atomic list replacement fails', async () => {
  native.enabled = true;
  const repository = await open();
  await repository.commit(library(), new Map([['image-one', png]]));
  const old = native.raw;
  native.failSave = true;
  await expect(repository.commit(library('replacement'), new Map([['replacement', png]]))).rejects.toThrow('rename failed');
  expect(native.raw).toBe(old);
  expect([...native.files.keys()]).toEqual(['image-one']);
});

it('sends native image bytes without JSON arrays and keeps selection validation on the native side', async () => {
  native.enabled = true;
  const repository = await open();
  await repository.commit(library(), new Map([['image-one', png]]));
  const { invoke } = await import('@tauri-apps/api/core');
  expect(vi.mocked(invoke).mock.calls.find(call => call[0] === 'character_write_image')?.[1]).toBeInstanceOf(Uint8Array);
  native.calls = [];
  await repository.commit({ ...library(), activeId: null }, new Map());
  expect(native.calls).not.toContain('character_read_image');
  expect(native.calls).toContain('character_save_library');
  expect(await (await repository.readImage('image-one')).arrayBuffer()).toEqual(await png.arrayBuffer());
  const before = native.raw;
  native.files.delete('image-one');
  await expect(repository.commit(library(), new Map())).rejects.toThrow('missing');
  expect(native.raw).toBe(before);
});
