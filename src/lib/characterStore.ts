import { tr } from '../i18n';
import { invoke } from './native';
import { CHARACTER_ID, CHARACTER_LIMITS, EMPTY_LIBRARY, validateCharacterLibrary, type CharacterImage, type CharacterLibrary } from '../state/character';
import { isTauri } from './platform';

export const CHARACTER_DATABASE = 'molliplog-characters';
export const CHARACTER_METADATA_BYTES = 1024 * 1024;
const CONFLICT = '다른 창에서 캐릭터가 바뀌었어요. 목록을 다시 불러온 뒤 저장해 주세요.';
const missing = () => new Error(tr("캐릭터 그림을 읽지 못했어요. 그림을 다시 가져와 주세요."));
const validId = (id: string) => { if (!CHARACTER_ID.test(id)) throw new Error(tr("그림 ID가 올바르지 않아요.")); };
const imagesOf = (library: CharacterLibrary) => library.packs.flatMap(pack => pack.images);

function imageMime(bytes: Uint8Array): CharacterImage['mime'] | null {
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) return 'image/png';
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

async function checkedBlob(blob: Blob, metadata?: CharacterImage, full = true): Promise<Uint8Array<ArrayBuffer>> {
  if (!(blob instanceof Blob) || blob.size < 1 || blob.size > CHARACTER_LIMITS.maxTotalBytes) throw new Error(tr("그림 저장 크기는 30MB 이하여야 해요."));
  const bytes = new Uint8Array(await (full ? blob : blob.slice(0, 12)).arrayBuffer());
  const mime = imageMime(bytes);
  if (!mime || (metadata && (metadata.bytes !== blob.size || metadata.mime !== mime))) throw new Error(tr("그림 파일과 캐릭터 정보가 맞지 않아요."));
  return bytes;
}

interface StoredImage { version: 1; bytes: Uint8Array<ArrayBuffer>; mime: CharacterImage['mime'] }
function storedImage(value: unknown): Blob | StoredImage {
  // Keep existing Blob records intact. Typed byte records also work on WebKit
  // ports whose IndexedDB implementation cannot prepare Blob/File data.
  if (value instanceof Blob) return value;
  const record = value as Partial<StoredImage> | null | undefined;
  if (!record || record.version !== 1 || !(record.bytes instanceof Uint8Array)
    || !(record.bytes.buffer instanceof ArrayBuffer) || record.bytes.length < 1
    || record.bytes.length > CHARACTER_LIMITS.maxTotalBytes || (record.mime !== 'image/png' && record.mime !== 'image/webp')
    || imageMime(record.bytes) !== record.mime) throw missing();
  return record as StoredImage;
}

async function checkedStoredImage(value: Blob | StoredImage, metadata?: CharacterImage, full = true): Promise<Uint8Array<ArrayBuffer>> {
  if (value instanceof Blob) return checkedBlob(value, metadata, full);
  if (metadata && (metadata.bytes !== value.bytes.length || metadata.mime !== value.mime)) throw new Error(tr("그림 파일과 캐릭터 정보가 맞지 않아요."));
  // Selection changes validate the detached byte record without allocating a
  // second full image Blob. Blob creation is only needed by display readers.
  return full ? value.bytes : value.bytes.subarray(0, 12);
}

interface Entry { token: string; library: CharacterLibrary }
function entryOf(value: unknown): Entry {
  if (value === undefined) return { token: '', library: validateCharacterLibrary(EMPTY_LIBRARY) };
  const entry = value as Partial<Entry> | null;
  if (!entry || typeof entry.token !== 'string' || !entry.token) throw new Error(tr("캐릭터 저장 목록을 읽지 못했어요."));
  return { token: entry.token, library: validateCharacterLibrary(entry.library) };
}

/** Character data lives entirely outside the timer repository and its backups. */
export class CharacterRepository {
  private static nativeQueue: Promise<unknown> = Promise.resolve();
  private queue: Promise<unknown> = Promise.resolve();
  private token = '';
  private loaded = false;
  private library = validateCharacterLibrary(EMPTY_LIBRARY);
  private constructor(private db: IDBDatabase | null) {}

  static async open(databaseName = CHARACTER_DATABASE): Promise<CharacterRepository> {
    if (isTauri) return new CharacterRepository(null);
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      let blocked = false;
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('library');
        request.result.createObjectStore('images');
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => { blocked = true; reject(new Error(tr("다른 창이 캐릭터 저장소를 사용 중이에요. 다른 창을 닫고 다시 시도해 주세요."))); };
      request.onsuccess = () => {
        if (blocked) { request.result.close(); return; }
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };
    });
    return new CharacterRepository(db);
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    if (!this.db) {
      const promise = CharacterRepository.nativeQueue.then(operation, operation);
      CharacterRepository.nativeQueue = promise.catch(() => {});
      return promise;
    }
    const promise = this.queue.then(operation, operation);
    this.queue = promise.catch(() => {});
    return promise;
  }

  load(): Promise<CharacterLibrary> {
    return this.enqueue(() => this.loadNow());
  }

  private async loadNow(): Promise<CharacterLibrary> {
    if (this.db) {
      const entry = await this.loadWeb();
      this.token = entry.token;
      this.library = entry.library;
    } else {
      const raw = await invoke<string>('character_list');
      this.library = raw ? validateCharacterLibrary(JSON.parse(raw)) : validateCharacterLibrary(EMPTY_LIBRARY);
      this.token = raw;
    }
    this.loaded = true;
    return validateCharacterLibrary(this.library);
  }

  async readImage(id: string): Promise<Blob> {
    validId(id);
    let blob: Blob;
    if (this.db) {
      const stored = storedImage(await this.readWeb<unknown>('images', id));
      blob = stored instanceof Blob ? stored : new Blob([stored.bytes], { type: stored.mime });
    } else {
      const bytes = new Uint8Array(await invoke<ArrayBuffer>('character_read_image', { id, binary: true }));
      const mime = imageMime(bytes);
      if (!mime) throw missing();
      blob = new Blob([bytes], { type: mime });
    }
    await checkedBlob(blob, undefined, false);
    return blob;
  }

  commit(input: CharacterLibrary, blobs: Map<string, Blob>): Promise<void> {
    // Clone immediately so edits made while a previous commit runs cannot alter it.
    let library: CharacterLibrary;
    try { library = validateCharacterLibrary(input); } catch (error) { return Promise.reject(error); }
    const supplied = new Map(blobs);
    return this.enqueue(() => this.commitNow(library, supplied));
  }

  private async commitNow(library: CharacterLibrary, supplied: Map<string, Blob>): Promise<void> {
    if (!this.loaded) await this.loadNow();
    const expected = this.token;
    const previousLibrary = this.library;
    const json = JSON.stringify(library);
    if (new TextEncoder().encode(json).length > CHARACTER_METADATA_BYTES) throw new Error(tr("캐릭터 목록 정보가 너무 커요. 프레임이나 캐릭터 수를 줄여 주세요."));
    const metadata = imagesOf(library);
    const ids = new Set(metadata.map(image => image.id));
    for (const id of supplied.keys()) { validId(id); if (!ids.has(id)) throw new Error(tr("목록에 없는 그림은 저장할 수 없어요.")); }
    const bytes = new Map<string, Uint8Array<ArrayBuffer>>();
    for (const image of metadata) {
      const added = supplied.get(image.id);
      // Native commit checks every referenced file while holding its storage lock.
      // Unchanged images need not cross IPC just to validate a selection change.
      if (!this.db) {
        if (added) bytes.set(image.id, await checkedBlob(added, image));
        continue;
      }
      const stored = await this.readWeb<unknown>('images', image.id);
      const existing = stored === undefined ? undefined : storedImage(stored);
      if (!added && !existing && this.db) throw missing();
      const blob = added ?? existing ?? await this.readImage(image.id);
      const content = await checkedStoredImage(blob, image, !!added);
      if (added && existing) {
        const previous = await checkedStoredImage(existing);
        if (previous.length !== content.length || previous.some((byte, index) => byte !== content[index])) throw new Error(tr("기존 그림은 바꿔 쓸 수 없어요. 새 그림으로 가져와 주세요."));
      }
      if (added) bytes.set(image.id, content);
    }
    if (this.db) await this.commitWeb(library, bytes, expected);
    else await this.commitNative(library, json, bytes, expected, previousLibrary);
    this.library = library;
  }

  private readWeb<T>(store: string, key: string): Promise<T> {
    return new Promise((resolve, reject) => {
      const request = this.db!.transaction(store).objectStore(store).get(key);
      request.onsuccess = () => resolve(request.result as T);
      request.onerror = () => reject(request.error);
    });
  }

  private loadWeb(): Promise<Entry> {
    return new Promise((resolve, reject) => {
      // Read the list and clean its orphans in the same transaction. A different
      // tab's commit cannot insert images between this read and these deletions.
      const transaction = this.db!.transaction(['library', 'images'], 'readwrite');
      const request = transaction.objectStore('library').get('current');
      let result: Entry;
      let failure: unknown;
      request.onsuccess = () => {
        try {
          result = entryOf(request.result);
          const retained = new Set(imagesOf(result.library).map(image => image.id));
          const images = transaction.objectStore('images');
          const keys = images.getAllKeys();
          keys.onsuccess = () => { for (const key of keys.result) if (!retained.has(String(key))) images.delete(key); };
        } catch (error) { failure = error; transaction.abort(); }
      };
      transaction.oncomplete = () => resolve(result!);
      transaction.onerror = () => { failure ??= transaction.error; };
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error(tr("캐릭터 목록을 읽지 못했어요.")));
    });
  }

  private commitWeb(library: CharacterLibrary, blobs: Map<string, Uint8Array<ArrayBuffer>>, expected: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const transaction = this.db!.transaction(['library', 'images'], 'readwrite');
      const lists = transaction.objectStore('library');
      const images = transaction.objectStore('images');
      const current = lists.get('current');
      const token = crypto.randomUUID();
      let failure: unknown;
      current.onsuccess = () => {
        try {
          if (entryOf(current.result).token !== expected) throw new Error(tr(CONFLICT));
          for (const [id, bytes] of blobs) images.put({ version: 1, bytes, mime: imageMime(bytes)! } satisfies StoredImage, id);
          const retained = new Set(imagesOf(library).map(image => image.id));
          const keys = images.getAllKeys();
          keys.onsuccess = () => { for (const key of keys.result) if (!retained.has(String(key))) images.delete(key); };
          lists.put({ token, library } satisfies Entry, 'current');
        } catch (error) { failure = error; transaction.abort(); }
      };
      transaction.oncomplete = () => { this.token = token; resolve(); };
      transaction.onerror = () => { failure ??= transaction.error; };
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error(tr("캐릭터를 저장하지 못했어요.")));
    });
  }

  private async commitNative(library: CharacterLibrary, json: string, blobs: Map<string, Uint8Array>, expected: string, previousLibrary: CharacterLibrary): Promise<void> {
    if (await invoke<string>('character_list') !== expected) throw new Error(tr(CONFLICT));
    try {
      for (const [id, bytes] of blobs) await invoke('character_write_image', bytes, { headers: { 'x-character-id': id } });
      await invoke('character_save_library', { json, expected });
    } catch (error) {
      // Rust refuses deletion of any image still referenced by the current list.
      for (const id of blobs.keys()) await invoke('character_delete_image', { id }).catch(() => {});
      throw error instanceof Error ? error : new Error(String(error));
    }
    this.token = json;
    const retained = new Set(imagesOf(library).map(image => image.id));
    for (const image of imagesOf(previousLibrary)) {
      if (!retained.has(image.id)) await invoke('character_delete_image', { id: image.id }).catch(() => {});
    }
  }

  close(): void { this.db?.close(); }
}
