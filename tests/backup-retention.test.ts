import 'fake-indexeddb/auto';
import { expect, test } from 'vitest';
import { estimateStoredBytes, planBackupRetention } from '../src/lib/backupRetention';
import { IndexedBackend, Repository } from '../src/lib/repository';
import type { SnapshotSummary } from '../src/lib/snapshots';
import policy from '../src/config/backup-policy.json';
import { initialData } from '../src/state/defaults';

const at = new Date(2026, 9, 31, 12).getTime();
const row = (key: string, createdAt: number, reason?: SnapshotSummary['reason']): SnapshotSummary =>
  ({ key, day: '2026-10-31', createdAt, sessions: 1, estimatedBytes: 50, ...(reason ? { reason } : {}) });

test('checkpoint and pre-restore retention independently keep the newest 24 and 3 copies', async () => {
  const backend = await IndexedBackend.open(`reduced-retention-${crypto.randomUUID()}`);
  try {
    const data = initialData();
    await backend.snapshot(data, at);
    for (let i = 1; i <= 30; i++) await backend.checkpoint(data, at + i, 'checkpoint');
    for (let i = 1; i <= 6; i++) await backend.checkpoint(data, at + 100 + i, 'before-restore');
    const copies = await backend.listSnapshotSummaries();
    expect(copies.filter(copy => copy.reason === 'checkpoint').map(copy => copy.createdAt).sort((a, b) => a - b))
      .toEqual(Array.from({ length: 24 }, (_, i) => at + 7 + i));
    expect(copies.filter(copy => copy.reason === 'before-restore').map(copy => copy.createdAt).sort((a, b) => a - b))
      .toEqual([at + 104, at + 105, at + 106]);
    expect(copies.filter(copy => copy.key.startsWith('daily:'))).toHaveLength(1);
  } finally { backend.close(); }
});

test('byte retention keeps latest of each recovery kind, incoming captures and damaged originals', () => {
  const rows = [row('daily:2026-10-30', at - 100), row('daily:2026-10-31', at),
    row('backup:checkpoint-old', at - 50, 'checkpoint'), row('backup:checkpoint-new', at + 10, 'checkpoint'),
    row('backup:before-restore-only', at, 'before-restore'),
    { ...row('backup:damaged', 0, 'checkpoint'), error: 'damaged' },
    row('current', 0, 'checkpoint'), row('recovery:original', 0, 'checkpoint')];
  expect(new Set(planBackupRetention(rows, at, 0))).toEqual(new Set(['daily:2026-10-30', 'backup:checkpoint-old']));
  // Moving the system clock backwards cannot delete the capture being written.
  expect(planBackupRetention(rows, at, 0, 'backup:checkpoint-old')).not.toContain('backup:checkpoint-old');
});

test('structured-byte estimation includes binary and non-JSON history without recursing through cycles', () => {
  const value: Record<string, unknown> = { text: '가나다', blob: new Blob([new Uint8Array(1024)]),
    map: new Map([['key', new Uint8Array(2048)]]), when: new Date(0) };
  value.self = value;
  expect(estimateStoredBytes(value)).toBeGreaterThan(3072);
  expect(estimateStoredBytes(value)).toBeLessThan(4096);
});

test('browser capacity pruning is atomic and failed replacement leaves the last recovery copies intact', async () => {
  const name = `budget-${crypto.randomUUID()}`;
  const backend = await IndexedBackend.open(name);
  const oldBudget = policy.browserBackupBudgetBytes;
  const put = IDBObjectStore.prototype.put;
  try {
    policy.browserBackupBudgetBytes = 1;
    const data = initialData();
    await backend.snapshot(data, at);
    await backend.checkpoint(data, at + 1000, 'checkpoint');
    await backend.checkpoint({ ...data, activeId: data.timers[1].id }, at + 2000, 'checkpoint');
    const before = await backend.listSnapshotSummaries();
    expect(before).toHaveLength(2);
    expect(before.every(item => item.estimatedBytes! > 0)).toBe(true);
    let failures = 0;
    IDBObjectStore.prototype.put = function (value, ...args) {
      if (this.transaction.db.name === name && this.name === 'backupIndex') {
        failures++; throw new DOMException('Quota', 'QuotaExceededError');
      }
      return put.call(this, value, ...args);
    };
    await expect(backend.checkpoint(data, at + 3000, 'checkpoint')).rejects.toMatchObject({ name: 'QuotaExceededError' });
    expect(failures).toBe(2);
    expect(await backend.listSnapshotSummaries()).toEqual(before);
    const checkpoint = before.find(item => item.reason === 'checkpoint')!;
    expect((await backend.readSnapshot(checkpoint.key)).data.activeId).toBe(data.timers[1].id);
  } finally { IDBObjectStore.prototype.put = put; policy.browserBackupBudgetBytes = oldBudget; backend.close(); }
});

test('quota retry deletes eligible old copies before writing but retains latest daily and new checkpoint', async () => {
  const name = `quota-retry-${crypto.randomUUID()}`, backend = await IndexedBackend.open(name);
  const put = IDBObjectStore.prototype.put, remove = IDBObjectStore.prototype.delete;
  try {
    const data = initialData();
    await backend.snapshot(data, at);
    await backend.checkpoint(data, at + 1000, 'checkpoint');
    await backend.checkpoint(data, at + 2000, 'checkpoint');
    let attempts = 0;
    const deletes = new WeakMap<IDBTransaction, number>();
    IDBObjectStore.prototype.delete = function (key) {
      if (this.transaction.db.name === name && this.name === 'state') deletes.set(this.transaction, (deletes.get(this.transaction) ?? 0) + 1);
      return remove.call(this, key);
    };
    IDBObjectStore.prototype.put = function (value, ...args) {
      if (this.transaction.db.name === name && this.name === 'state' && String(args[0]).startsWith('backup:')) {
        attempts++;
        if (!deletes.get(this.transaction)) throw new DOMException('Need space', 'QuotaExceededError');
      }
      return put.call(this, value, ...args);
    };
    await backend.checkpoint(data, at + 3000, 'checkpoint');
    expect(attempts).toBe(2);
    const rows = await backend.listSnapshotSummaries();
    expect(rows).toHaveLength(2);
    expect(rows.some(item => item.key.startsWith('daily:'))).toBe(true);
    expect(rows.find(item => item.reason === 'checkpoint')?.createdAt).toBe(at + 3000);
  } finally { IDBObjectStore.prototype.put = put; IDBObjectStore.prototype.delete = remove; backend.close(); }
});

test('explicit browser recovery atomically replaces the primary without an automatic archive', async () => {
  const name = `recovery-${crypto.randomUUID()}`, backend = await IndexedBackend.open(name);
  const repository = new Repository(backend), put = IDBObjectStore.prototype.put;
  const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open(name); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  const damaged = { revision: -1, data: { sessions: 'original damaged content' }, unknown: new Map([['retained', 42]]) };
  const current = () => new Promise<unknown>((resolve, reject) => { const request = db.transaction('state').objectStore('state').get('current'); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  try {
    await new Promise<void>((resolve, reject) => { const tx = db.transaction('state', 'readwrite'); tx.objectStore('state').put(damaged, 'current'); tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); });
    IDBObjectStore.prototype.put = function (value, ...args) {
      if (this.transaction.db.name === name && args[0] === 'current') throw new DOMException('Full primary', 'QuotaExceededError');
      return put.call(this, value, ...args);
    };
    await expect(repository.save(initialData())).rejects.toMatchObject({ name: 'QuotaExceededError' });
    expect(await current()).toEqual(damaged);
    IDBObjectStore.prototype.put = put;
    expect((await repository.save(initialData())).revision).toBe(1);
    const copies = await new Promise<unknown[]>((resolve, reject) => { const request = db.transaction('state').objectStore('state').getAll(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    expect(copies).toHaveLength(1);
    expect(copies).not.toContainEqual(expect.objectContaining({ raw: damaged }));
  } finally { IDBObjectStore.prototype.put = put; db.close(); repository.close(); }
});
