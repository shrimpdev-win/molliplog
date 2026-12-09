import { tr } from '../i18n';
import type { InvokeArgs } from '@tauri-apps/api/core';
import { invoke } from './native';
import type { Data } from '../state/types';
import { isTauri } from './platform';
import { assertBackup, loadData, validateBackup, validateOwnedBackup } from './storage';
import { toDateInput } from './time';
import { uid } from './util';
import backupPolicy from '../config/backup-policy.json';
import { freezeBackup } from './backup';
import { estimateStoredBytes, planBackupRetention } from './backupRetention';
import { runDataJob } from './dataJobs';
import { buildNativeStatePatch, isNativeDataNormalized } from './nativeDelta';
import { summarizeSnapshot, validateSnapshot, type Snapshot, type SnapshotSummary } from './snapshots';
export type { Snapshot, SnapshotSummary } from './snapshots';

export const DATABASE_NAME = 'molliplog-v2';
export interface StoredData { revision: number; writer: string; savedAt: number; data: Data }
export type WriteReceipt = Omit<StoredData, 'data'>;
type NativeWriteReceipt = WriteReceipt & { readToken?: string };
export interface RepositoryLoad { data: Data; revision: number; dirty: boolean; error: string | null; raw: string | null; savedAt?: number }

export class StorageConflict extends Error {
  constructor() { super(tr("다른 창에서 데이터가 변경됐어요. 현재 작업을 백업한 뒤 사용할 데이터를 선택해 주세요.")); }
}

function validReceipt(input: unknown): WriteReceipt {
  const value = input as WriteReceipt | null;
  if (!value || !Number.isSafeInteger(value.revision) || value.revision < 1 || typeof value.writer !== 'string' || !Number.isFinite(value.savedAt)) {
    throw new Error(tr("저장된 데이터의 저장 정보를 읽지 못했어요."));
  }
  return { revision: value.revision, writer: value.writer, savedAt: value.savedAt };
}

const largeData = (input: Data) => Array.isArray(input?.sessions)
  && (input.sessions.length >= 2000 || (input.history?.length ?? 0) >= 2000);
const windowWorker = () => typeof window !== 'undefined' && typeof Worker !== 'undefined';

async function validRecord(input: unknown): Promise<StoredData | null> {
  if (input === undefined || input === null) return null;
  // IDB already deserializes a private graph; native reads own their JSON.parse
  // result. Preserve that detached history instead of copying it through a worker.
  return { ...validReceipt(input), data: validateOwnedBackup((input as StoredData).data) };
}

export interface Backend {
  readRaw(): Promise<unknown>;
  /** Native implementations return original bytes, including valid but damaged envelopes. */
  readRecoveryRaw?(): Promise<string | null>;
  read(): Promise<StoredData | null>;
  readIfChanged?(knownRevision?: number): Promise<StoredData | null>;
  write(data: Data, writer: string, expectedRevision?: number): Promise<StoredData>;
  listSnapshots(): Promise<Snapshot[]>;
  listSnapshotSummaries(): Promise<SnapshotSummary[]>;
  readSnapshot(key: string): Promise<Snapshot>;
  snapshot(data: Data, now: number): Promise<void>;
  checkpoint(data: Data, now: number, reason: 'checkpoint' | 'before-restore'): Promise<void>;
  close(): void;
}

function oldestSnapshotDay(now: number): string {
  const day = new Date(now);
  day.setDate(day.getDate() - (backupPolicy.dailyDays - 1));
  return toDateInput(day.getTime());
}

/** Read/check/write lives in one transaction, so two tabs cannot both win the same revision. */
export class IndexedBackend implements Backend {
  private constructor(private db: IDBDatabase) {}
  get databaseName() { return this.db.name; }

  static open(name = DATABASE_NAME): Promise<IndexedBackend> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 2);
      let blocked = false;
      request.onupgradeneeded = (event) => {
        const db = request.result;
        if (event.oldVersion < 1) {
          db.createObjectStore('state');
          db.createObjectStore('snapshots', { keyPath: 'day' });
        }
        const index = db.createObjectStore('backupIndex', { keyPath: 'key' });
        // Migrate one copy at a time, atomically with the schema upgrade. Keep
        // damaged copies in place and expose their error alongside healthy ones.
        for (const name of ['state', 'snapshots']) {
          const cursor = request.transaction!.objectStore(name).openCursor();
          cursor.onsuccess = () => {
            const row = cursor.result;
            if (!row) return;
            if (name === 'snapshots' || String(row.key).startsWith('backup:')) {
              const key = name === 'snapshots' ? `daily:${row.key}` : String(row.key);
              index.put(summarizeSnapshot(row.value, key));
            }
            row.continue();
          };
        }
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => { blocked = true; reject(new Error(tr("다른 창이 저장소 업데이트를 막고 있어요. 다른 창을 닫고 다시 시도해 주세요."))); };
      request.onsuccess = () => {
        if (blocked) { request.result.close(); return; }
        request.result.onversionchange = () => request.result.close();
        resolve(new IndexedBackend(request.result));
      };
    });
  }

  readRaw(): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      const request = this.db.transaction('state').objectStore('state').get('current');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  async read(): Promise<StoredData | null> { return validRecord(await this.readRaw()); }

  async readIfChanged(knownRevision?: number): Promise<StoredData | null> {
    if (windowWorker()) {
      // The worker still reads and strictly validates the entire current record.
      // An unchanged revision only avoids cloning its body back into the window.
      return runDataJob({ kind: 'read-indexed-if-changed', database: this.databaseName, revision: knownRevision });
    }
    const stored = await this.read();
    return stored?.revision === knownRevision ? null : stored;
  }

  write(data: Data, writer: string, expectedRevision?: number): Promise<StoredData> {
    return new Promise((resolve, reject) => {
      const transaction = this.db.transaction('state', 'readwrite');
      const store = transaction.objectStore('state');
      const read = store.get('current');
      let result: StoredData;
      let failure: unknown;
      read.onsuccess = () => {
        try {
          // Explicit recovery may replace a corrupt envelope; regular autosaves may not.
          const current = read.result as StoredData | undefined;
          if (expectedRevision !== undefined && current != null) {
            // Existing contents must still pass the entire strict boundary, but
            // rebuilding/cloning their discarded normalized copy is unnecessary.
            validReceipt(current);
            assertBackup(current.data);
          }
          const revision = Number.isSafeInteger(current?.revision) && current!.revision >= 0 ? current!.revision : 0;
          if (expectedRevision !== undefined && revision !== expectedRevision) throw new StorageConflict();
          result = { revision: revision + 1, writer, savedAt: Date.now(), data };
          store.put(result, 'current');
        } catch (error) { failure = error; transaction.abort(); }
      };
      transaction.oncomplete = () => resolve(result!);
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error(tr("저장을 완료하지 못했어요.")));
      transaction.onerror = () => { failure ??= transaction.error; };
    });
  }

  async listSnapshots(): Promise<Snapshot[]> {
    const rows: Snapshot[] = [];
    for (const row of await this.listSnapshotSummaries()) {
      if (!row.error) { try { rows.push(await this.readSnapshot(row.key)); } catch { /* Other recovery copies remain usable. */ } }
    }
    return rows;
  }

  listSnapshotSummaries(): Promise<SnapshotSummary[]> {
    return new Promise((resolve, reject) => {
      const request = this.db.transaction('backupIndex').objectStore('backupIndex').getAll();
      request.onsuccess = () => resolve((request.result as SnapshotSummary[]).sort((a, b) => b.createdAt - a.createdAt));
      request.onerror = () => reject(request.error);
    });
  }

  readSnapshot(key: string): Promise<Snapshot> {
    return new Promise((resolve, reject) => {
      const daily = key.startsWith('daily:');
      const request = this.db.transaction(daily ? 'snapshots' : 'state').objectStore(daily ? 'snapshots' : 'state').get(daily ? key.slice(6) : key);
      request.onsuccess = () => { try { resolve(validateSnapshot(request.result)); } catch (error) { reject(error); } };
      request.onerror = () => reject(request.error);
    });
  }

  checkpoint(data: Data, now: number, reason: 'checkpoint' | 'before-restore'): Promise<void> {
    if (windowWorker() && largeData(data)) {
      return runDataJob({ kind: 'backup-indexed', database: this.databaseName, data, at: now, operation: 'checkpoint', reason });
    }
    return this.capture(data, now, reason);
  }

  async snapshot(data: Data, now: number): Promise<void> {
    if (windowWorker()) {
      // A same-day capture must not serialize a large graph just to discover
      // that it already exists. Missing days are rechecked by the writer.
      if (await this.writeDaily(null, now)) return;
      if (largeData(data)) {
        await runDataJob({ kind: 'backup-indexed', database: this.databaseName, data, at: now, operation: 'daily' });
        return;
      }
    }
    await this.capture(data, now);
  }

  private writeDaily(_data: null, now: number): Promise<boolean> {
    // The duplicate-day probe never reads a full body or prunes older copies.
    return new Promise((resolve, reject) => {
      const request = this.db.transaction('snapshots').objectStore('snapshots').getKey(toDateInput(now));
      request.onsuccess = () => resolve(request.result !== undefined);
      request.onerror = () => reject(request.error);
    });
  }

  private async capture(data: Data, now: number, reason?: 'checkpoint' | 'before-restore'): Promise<void> {
    const day = toDateInput(now), id = reason ? `${reason}-${now}-${uid()}` : undefined;
    const key = id ? `backup:${id}` : `daily:${day}`;
    let prepared: { row: Snapshot; summary: SnapshotSummary } | undefined;
    const attempt = (budget = backupPolicy.browserBackupBudgetBytes) => new Promise<void>((resolve, reject) => {
      const transaction = this.db.transaction(['state', 'snapshots', 'backupIndex'], 'readwrite');
      const state = transaction.objectStore('state'), daily = transaction.objectStore('snapshots');
      const index = transaction.objectStore('backupIndex');
      let failure: unknown;
      const request = index.getAll();
      request.onsuccess = () => {
        const write = () => {
          try {
            if (!prepared) {
              const row: Snapshot = { day, createdAt: now, ...(id ? { id, reason } : {}), data: freezeBackup(data, now) };
              const summary = summarizeSnapshot(row, key);
              if (summary.error) throw new Error(summary.error);
              summary.estimatedBytes = estimateStoredBytes(row);
              prepared = { row, summary };
            }
            const rows = [...request.result as SnapshotSummary[], prepared.summary];
            // Remove eligible old copies before allocating the new body, but
            // within this same transaction: any failure restores every removal.
            for (const remove of planBackupRetention(rows, now, budget, key)) {
              if (remove.startsWith('daily:')) daily.delete(remove.slice(6));
              else state.delete(remove);
              index.delete(remove);
            }
            if (id) state.put(prepared.row, key); else daily.put(prepared.row);
            index.put(prepared.summary);
          } catch (error) { failure = error; transaction.abort(); }
        };
        if (id) write();
        else {
          const exists = daily.getKey(day);
          exists.onsuccess = () => { if (exists.result === undefined) write(); };
        }
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => { failure ??= transaction.error; };
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error(tr("자동 백업을 만들지 못했어요.")));
    });
    try { await attempt(); }
    catch (error) {
      if (!(error instanceof Error) || error.name !== 'QuotaExceededError') throw error;
      // A smaller quota can need more pruning than the configured estimate.
      // Still preserve each kind's newest healthy recovery copy. Never free
      // space in a separate transaction or discard the last copy on failure.
      await attempt(0);
    }
  }
  close() { this.db.close(); }
}

class NativeBackend implements Backend {
  private readToken: string | null = null;
  private readRevision = 0;
  private immutableBase: { data: Data; revision: number; captureSafe: boolean } | null = null;
  static async open() { return new NativeBackend(); }
  readRecoveryRaw() { return this.call<string | null>('records_read_raw'); }
  private async call<T>(command: string, args?: InvokeArgs): Promise<T> {
    try { return await invoke<T>(command, args); }
    catch (error) {
      if (String(error).includes('STORAGE_CONFLICT')) throw new StorageConflict();
      throw error instanceof Error ? error : new Error(String(error));
    }
  }
  private decodeRaw(raw: string | null): unknown {
    if (raw === null) return null;
    // Keep malformed bytes available for recovery export. An existing file
    // without a valid current record is never interpreted as a new database.
    try {
      const envelope: unknown = JSON.parse(raw);
      if (envelope && typeof envelope === 'object' && 'current' in envelope && envelope.current) return envelope.current;
    } catch { /* read() rejects this string; the recovery UI can export it. */ }
    return raw;
  }
  async readRaw(): Promise<unknown> {
    return this.decodeRaw(await this.call<string | null>('records_read_raw'));
  }
  async read() {
    const result = await this.call<{ token: string; raw: string | null }>('records_read_if_changed', { token: null });
    const raw = this.decodeRaw(result.raw);
    if (typeof raw === 'string') throw new Error(tr("저장 파일을 읽지 못했어요. 손상 원본을 내보내거나 별도 백업에서 복원해 주세요."));
    const record = await validRecord(raw);
    this.rememberRead(raw, record, result.token);
    return record;
  }
  private rememberRead(raw: unknown, record: StoredData | null, token: string) {
    if ((record?.revision ?? 0) < this.readRevision) return;
    // A legacy/noncanonical file must receive a full normalized save first.
    // Comparing once on load also avoids assuming raw JSON was already normalized.
    this.immutableBase = record && isNativeDataNormalized((raw as StoredData).data, record.data)
      ? { data: record.data, revision: record.revision, captureSafe: true } : null;
    this.readRevision = record?.revision ?? 0;
    this.readToken = token;
  }
  async readIfChanged() {
    const requestedToken = this.readToken;
    const result = await this.call<{ token: string; raw: string | null }>('records_read_if_changed', { token: requestedToken });
    if (result.raw === null) {
      if (this.readToken === requestedToken) this.readToken = result.token;
      return null;
    }
    const envelope: unknown = JSON.parse(result.raw);
    if (!envelope || typeof envelope !== 'object' || !('current' in envelope) || !envelope.current) throw new Error(tr("저장 파일을 읽지 못했어요."));
    const record = await validRecord(envelope.current);
    this.rememberRead(envelope.current, record, result.token);
    return record;
  }
  async write(data: Data, writer: string, expectedRevision?: number) {
    const payload = new TextEncoder().encode(JSON.stringify({ data, writer, expectedRevision: expectedRevision ?? null }));
    const value = await this.writeEncoded(payload);
    // The native writer commits this exact validated input. Returning 50,000
    // records through IPC again wastes copies and blocks the window callback.
    return { ...validReceipt(value), data };
  }
  async writeEncoded(payload: Uint8Array): Promise<WriteReceipt> {
    this.immutableBase = null;
    return this.acceptWrite(await this.call<NativeWriteReceipt>('records_write', payload));
  }
  private acceptWrite(value: NativeWriteReceipt): WriteReceipt {
    const receipt = validReceipt(value);
    if (receipt.revision >= this.readRevision) {
      this.readRevision = receipt.revision;
      this.readToken = typeof value.readToken === 'string' ? value.readToken : null;
    }
    return receipt;
  }
  async writeImmutable(input: Data, writer: string, expectedRevision: number): Promise<WriteReceipt> {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new StorageConflict();
    const base = this.immutableBase;
    const patch = base?.revision === expectedRevision && this.readRevision === expectedRevision && this.readToken
      ? buildNativeStatePatch(base.data, input, writer, expectedRevision, this.readToken) : null;
    const saved = patch
      ? this.acceptWrite(await this.call<NativeWriteReceipt>('records_write_patch', patch.bytes))
      : await this.writeEncoded(await runDataJob({ kind: 'encode-save', data: input, writer, expectedRevision }));
    // Only reducer-owned immutable graphs are retained. Public commit/save never
    // enter here; their callers may mutate the submitted objects after the call.
    if (!this.immutableBase || this.immutableBase.revision <= saved.revision) {
      // A normalized commit can differ from immutable UI input (for example a
      // rounded segment duration). Such input can still produce patches, but
      // its backups must keep the full original capture until a canonical read.
      this.immutableBase = { data: input, revision: saved.revision, captureSafe: Boolean(base?.captureSafe && patch?.canonical) };
    }
    return saved;
  }
  async listSnapshots() {
    const rows = await this.call<Snapshot[]>('records_list_snapshots');
    return rows.flatMap(row => { try { return [validateSnapshot(row)]; } catch { return []; } }).sort((a, b) => b.createdAt - a.createdAt);
  }
  async listSnapshotSummaries() {
    return (await this.call<SnapshotSummary[]>('records_list_snapshot_summaries')).sort((a, b) => b.createdAt - a.createdAt);
  }
  async readSnapshot(key: string) { return validateSnapshot(await this.call<Snapshot>('records_read_snapshot', { key })); }
  private async captureCurrent(data: Data, capture: { day: string; createdAt: number; oldest?: string; reason?: 'checkpoint' | 'before-restore' }): Promise<boolean> {
    const base = this.immutableBase, token = this.readToken;
    if (!base?.captureSafe || base.revision !== this.readRevision || !token || !largeData(data)) return false;
    // Large collections must be the same immutable graph. Small UI defaults may
    // have been copied on load, so compare their values without serializing the
    // entire history. Any uncommitted edit keeps the full captured-data path.
    const largeFields = ['sessions', 'tasks', 'routines', 'history', 'versions'] as const;
    if (largeFields.some(field => base.data[field] !== data[field])) return false;
    const before = base.data as unknown as Record<string, unknown>, after = data as unknown as Record<string, unknown>;
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of keys) {
      if (before[key] === after[key]) continue;
      if (!['version', 'activeId', 'settings', 'syncState', 'projects', 'timers'].includes(key)
        || JSON.stringify(before[key]) !== JSON.stringify(after[key])) return false;
    }
    // JS owns timer arithmetic and the original capture instant. Rust borrows
    // the other fields only after checking both revision and file stamp.
    const timers = freezeBackup(data, capture.createdAt).timers;
    try {
      await this.call<void>('records_capture_current', { ...capture, timers, expectedRevision: base.revision, expectedToken: token });
      return true;
    } catch (error) {
      if (error instanceof StorageConflict) return false;
      throw error;
    }
  }
  async snapshot(data: Data, now: number) {
    const capture = { day: toDateInput(now), createdAt: now, oldest: oldestSnapshotDay(now) };
    // The native lock checks the day before the expensive JSON/IPC copy. A race
    // between the probe and write is harmless: the first daily capture wins.
    if (await this.call<boolean>('records_snapshot', { ...capture, data: null })) return;
    if (await this.captureCurrent(data, capture)) return;
    const payload = windowWorker() && largeData(data)
      ? await runDataJob({ kind: 'encode-backup', ...capture, data })
      : new TextEncoder().encode(JSON.stringify({ ...capture, data: freezeBackup(data, now) }));
    await this.call<boolean>('records_snapshot', payload);
  }
  async checkpoint(data: Data, now: number, reason: 'checkpoint' | 'before-restore') {
    const capture = { day: toDateInput(now), createdAt: now, reason };
    if (await this.captureCurrent(data, capture)) return;
    const payload = windowWorker() && largeData(data)
      ? await runDataJob({ kind: 'encode-backup', ...capture, data })
      : new TextEncoder().encode(JSON.stringify({ ...capture, data: freezeBackup(data, now) }));
    await this.call<void>('records_checkpoint', payload);
  }
  close() { /* Native commands own their file handles and serialize in Rust. */ }
}

export class Repository {
  private readonly writer = uid();
  private readonly channel: BroadcastChannel | null;
  constructor(readonly backend: Backend, channelName = DATABASE_NAME) {
    this.channel = typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(channelName) : null;
  }
  get writerId(): string { return this.writer; }
  static async open() { return new Repository(isTauri ? await NativeBackend.open() : await IndexedBackend.open()); }
  async load(): Promise<RepositoryLoad> {
    const record = await this.backend.read();
    if (record) {
      return { data: record.data, revision: record.revision, dirty: false, error: null, raw: null, savedAt: record.savedAt };
    }
    const legacy = loadData();
    return { data: legacy.data, revision: 0, dirty: !legacy.error, error: legacy.error, raw: legacy.raw };
  }
  async save(input: Data, expectedRevision?: number): Promise<StoredData> {
    // Capture a detached normalized snapshot before the first await. Public
    // callers may mutate their input after save() returns its promise.
    const data = validateBackup(input);
    const saved = await this.backend.write(data, this.writer, expectedRevision);
    this.channel?.postMessage({ writer: this.writer, revision: saved.revision });
    return saved;
  }
  /** Ordinary edits need only a commit receipt, not a second full data graph. */
  async commit(input: Data, expectedRevision?: number): Promise<WriteReceipt> {
    if (typeof Worker === 'undefined' || !largeData(input)
      || !(this.backend instanceof IndexedBackend || this.backend instanceof NativeBackend)) {
      const { revision, writer, savedAt } = await this.save(input, expectedRevision);
      return { revision, writer, savedAt };
    }
    let saved: WriteReceipt;
    if (this.backend instanceof IndexedBackend) {
      try {
        // postMessage snapshots the caller's graph synchronously. Validation,
        // current-record checking and the atomic IDB transaction stay together.
        saved = await runDataJob({ kind: 'persist-indexed', database: this.backend.databaseName,
          data: input, writer: this.writer, expectedRevision });
      } catch (error) {
        if (error instanceof Error && error.message === 'STORAGE_CONFLICT') throw new StorageConflict();
        throw error;
      }
    } else {
      const payload = await runDataJob({ kind: 'encode-save', data: input, writer: this.writer, expectedRevision });
      saved = await this.backend.writeEncoded(payload);
    }
    this.channel?.postMessage({ writer: this.writer, revision: saved.revision });
    return saved;
  }
  /** Reducer-only entry point: all retained records/history must stay immutable. */
  async commitImmutable(input: Data, expectedRevision?: number): Promise<WriteReceipt> {
    if (expectedRevision !== undefined && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) throw new StorageConflict();
    if (!(this.backend instanceof NativeBackend) || !windowWorker() || !largeData(input)
      || expectedRevision === undefined || expectedRevision < 1) return this.commit(input, expectedRevision);
    const saved = await this.backend.writeImmutable(input, this.writer, expectedRevision);
    this.channel?.postMessage({ writer: this.writer, revision: saved.revision });
    return saved;
  }
  subscribe(onChange: (revision?: number) => void): () => void {
    const receive = (event: MessageEvent<{ writer: string; revision?: number }>) => {
      if (event.data?.writer !== this.writer) onChange(event.data?.revision);
    };
    this.channel?.addEventListener('message', receive);
    return () => this.channel?.removeEventListener('message', receive);
  }
  close() { this.channel?.close(); this.backend.close(); }
}
