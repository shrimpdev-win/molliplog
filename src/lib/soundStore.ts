import { tr } from '../i18n';
import { invoke } from './native';
import { isTauri } from './platform';
import { emptySoundLibrary, validateSoundLibrary, type SoundLibrary } from '../state/sound-pack';

export const SOUND_DATABASE = 'molliplog-sounds';
const conflict = () => new Error(tr("다른 창에서 사운드가 바뀌었어요. 다시 불러온 뒤 저장해 주세요."));

interface NativeReadIfChanged {
  token: string;
  raw: string | null;
}

function isMissingCommandError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /command .* not found|unknown command/i.test(message);
}

/** A failed read never becomes an empty writable library. Each save checks its revision. */
export class SoundRepository {
  private loaded = false;
  private revision = 0;
  private closed = false;
  private readToken: string | null = null;
  private readIfChangedSupported = true;

  private constructor(private db: IDBDatabase | null) {}

  get isClosed(): boolean {
    return this.closed;
  }

  static async open(database = SOUND_DATABASE): Promise<SoundRepository> {
    if (isTauri) return new SoundRepository(null);
    let repo: SoundRepository | null = null;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      let blocked = false;
      const request = indexedDB.open(database, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('library');
      request.onerror = () => reject(request.error);
      request.onblocked = () => {
        blocked = true;
        reject(new Error(tr("사운드 저장소를 여는 중이에요. 다른 창을 닫고 다시 시도해 주세요.")));
      };
      request.onsuccess = () => {
        if (blocked) { request.result.close(); return; }
        const instance = request.result;
        instance.onversionchange = () => {
          if (repo) repo.closed = true;
          instance.close();
        };
        instance.onclose = () => {
          if (repo) repo.closed = true;
        };
        resolve(instance);
      };
    });
    repo = new SoundRepository(db);
    return repo;
  }

  private async readFromIndexedDb(): Promise<unknown> {
    if (!this.db || this.closed) throw new Error(tr("사운드 목록을 다시 불러온 뒤 저장해 주세요."));
    return new Promise<unknown>((resolve, reject) => {
      const tx = this.db!.transaction('library', 'readonly');
      const req = tx.objectStore('library').get('current');
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
    });
  }

  private async readFromNative(): Promise<unknown> {
    if (this.readIfChangedSupported) {
      try {
        const result = await invoke<NativeReadIfChanged>('sound_library_read_if_changed', { token: null });
        this.readToken = result.token;
        return result.raw === null ? undefined : JSON.parse(result.raw);
      } catch (error) {
        if (!isMissingCommandError(error)) throw error;
        this.readIfChangedSupported = false;
      }
    }
    const raw = await invoke<string | null>('sound_library_read');
    return raw === null ? undefined : JSON.parse(raw);
  }

  async load(): Promise<SoundLibrary> {
    this.loaded = false;
    const raw = this.db ? await this.readFromIndexedDb() : await this.readFromNative();
    const library = validateSoundLibrary(raw === undefined ? emptySoundLibrary() : raw);
    this.loaded = true;
    this.revision = library.revision;
    return library;
  }

  /** On Tauri, skips reading multi-megabyte sounds.json on focus when file metadata is unchanged. */
  async loadIfChanged(): Promise<SoundLibrary | null> {
    if (this.db) return this.load();
    if (!this.loaded || !this.readIfChangedSupported) return this.load();
    const requestedToken = this.readToken;
    try {
      const result = await invoke<NativeReadIfChanged>('sound_library_read_if_changed', { token: requestedToken });
      if (result.raw === null) {
        if (result.token === 'missing') {
          if (requestedToken === 'missing') return null;
          const empty = validateSoundLibrary(emptySoundLibrary());
          this.loaded = true;
          this.revision = empty.revision;
          this.readToken = 'missing';
          return empty;
        }
        if (requestedToken === result.token) return null;
        this.readToken = result.token;
        return null;
      }
      const library = validateSoundLibrary(JSON.parse(result.raw));
      this.loaded = true;
      this.revision = library.revision;
      this.readToken = result.token;
      return library;
    } catch (error) {
      if (isMissingCommandError(error)) {
        this.readIfChangedSupported = false;
        return this.load();
      }
      this.loaded = false;
      throw error;
    }
  }

  async save(value: SoundLibrary): Promise<SoundLibrary> {
    if (!this.loaded || this.closed) throw new Error(tr("사운드 목록을 먼저 불러와 주세요."));
    if (value.revision !== this.revision) throw conflict();
    const next = validateSoundLibrary({ ...value, revision: this.revision + 1 });
    if (this.db) {
      await new Promise<void>((resolve, reject) => {
        const tx = this.db!.transaction('library', 'readwrite');
        const store = tx.objectStore('library');
        const request = store.get('current');
        let error: unknown;
        request.onsuccess = () => {
          try {
            const current = validateSoundLibrary(request.result === undefined ? emptySoundLibrary() : request.result);
            if (current.revision !== this.revision) throw conflict();
            store.put(next, 'current');
          } catch (e) { error = e; tx.abort(); }
        };
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(error ?? tx.error);
        tx.onerror = () => reject(error ?? tx.error);
      });
    } else {
      await invoke('sound_library_write', { json: JSON.stringify(next), expectedRevision: this.revision });
      this.readToken = null;
    }
    this.revision = next.revision;
    return next;
  }

  close() {
    this.closed = true;
    this.db?.close();
  }
}
