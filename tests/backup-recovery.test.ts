import 'fake-indexeddb/auto';
import { expect, test, vi } from 'vitest';
import { IndexedBackend, Repository } from '../src/lib/repository';
import { initialData } from '../src/state/defaults';

async function legacyDatabase(name: string) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('state');
      request.result.createObjectStore('snapshots', { keyPath: 'day' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

test('one damaged legacy backup cannot hide the other recovery copies', async () => {
  const name = `damaged-backup-${crypto.randomUUID()}`;
  const db = await legacyDatabase(name);
  const data = initialData();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('snapshots', 'readwrite');
    tx.objectStore('snapshots').put({ day: '2026-10-29', createdAt: 1000, data });
    tx.objectStore('snapshots').put({ day: '2026-10-30', createdAt: 2000, data: { version: 99 } });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
  const backend = await IndexedBackend.open(name);
  try {
    const rows = await backend.listSnapshots();
    expect(rows).toHaveLength(1);
    expect(rows[0].data).toEqual(data);
    const summaries = await backend.listSnapshotSummaries();
    expect(summaries).toHaveLength(2);
    expect(summaries[0]).toMatchObject({ key: 'daily:2026-10-30', sessions: null, error: expect.any(String) });
    expect(summaries[1]).not.toHaveProperty('data');
    await expect(backend.readSnapshot(summaries[0].key)).rejects.toThrow();
  } finally { backend.close(); }
});

test('loading and saving the primary never invoke automatic backups', async () => {
  const backend = await IndexedBackend.open(`backup-full-${crypto.randomUUID()}`);
  const repository = new Repository(backend);
  const data = initialData();
  await repository.save(data, 0);
  const capture = vi.spyOn(backend, 'snapshot').mockRejectedValue(new DOMException('Full', 'QuotaExceededError'));
  try {
    const loaded = await repository.load();
    expect(loaded.error).toBeNull();
    expect(capture).not.toHaveBeenCalled();
    expect(loaded.data).toEqual(data);
    expect(await repository.save({ ...data, settings: { ...data.settings, dailyGoalMin: 90 } }, loaded.revision)).toMatchObject({ revision: 2 });
  } finally { repository.close(); }
});
