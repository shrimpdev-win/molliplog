import 'fake-indexeddb/auto';
import { expect, test } from 'vitest';
import { IndexedBackend, Repository, StorageConflict } from '../src/lib/repository';
import { initialData } from '../src/state/defaults';
import { parseBackup } from '../src/lib/storage';

test('version 1 migration preserves every legacy timer and session', () => {
  const current = initialData();
  const { tasks: _tasks, routines: _routines, ...legacy } = current;
  const migrated = parseBackup(JSON.stringify({ ...legacy, version: 1 }));
  expect(migrated).toEqual({ ...current, version: 2, tasks: [], routines: [] });
});

test('async transaction persists large records and rejects stale concurrent writes', async () => {
  const name = `test-${crypto.randomUUID()}`;
  const first = new Repository(await IndexedBackend.open(name));
  const second = new Repository(await IndexedBackend.open(name));
  const data = initialData();
  data.sessions = Array.from({ length: 4000 }, (_, i) => ({ id: String(i), name: '작업'.repeat(20), projectId: data.projects[0].id,
    start: i * 60000, end: (i + 1) * 60000, duration: 60000, kind: 'manual' as const }));
  const saved = await first.save(data, 0);
  const rival = { ...data, sessions: [] };
  await expect(second.save(rival, 0)).rejects.toBeInstanceOf(StorageConflict);
  expect((await second.backend.read())?.data.sessions).toHaveLength(4000);
  expect((await second.save(rival, saved.revision)).revision).toBe(2);
  first.close(); second.close();
});

test('daily snapshots retain 7 distinct dates and never overwrite the same day', async () => {
  const backend = await IndexedBackend.open(`snapshots-${crypto.randomUUID()}`);
  const data = initialData();
  for (let day = 1; day <= 16; day++) await backend.snapshot(data, new Date(2026, 9, day, 12).getTime());
  const changed = { ...data, activeId: data.timers[1].id };
  await backend.snapshot(changed, new Date(2026, 9, 16, 13).getTime());
  const snapshots = await backend.listSnapshots();
  expect(snapshots).toHaveLength(7);
  expect(snapshots[0].day).toBe('2026-10-16');
  expect(snapshots.at(-1)?.day).toBe('2026-10-10');
  expect(snapshots[0].data.activeId).toBe(data.activeId);
  await backend.snapshot(data, new Date(2026, 10, 5, 12).getTime());
  expect((await backend.listSnapshots()).map((snapshot) => snapshot.day)).toEqual(['2026-11-05']);
  backend.close();
});

test('public save detaches history before yielding and reads remain isolated', async () => {
  const repository = new Repository(await IndexedBackend.open(`detached-${crypto.randomUUID()}`));
  try {
    const data = initialData();
    const after = { note: 'original', captured: new Date(1000), details: new Map([['nested', { value: 7 }]]) };
    data.history = [{ id: 'change', at: 1000, action: 'settings', changes: [{ collection: 'settings', key: 'settings', after }] }];
    data.versions = { 'settings:settings': { id: 'v1', at: 1000, parents: [], deleted: false } };
    const pending = repository.save(data, 0);
    after.note = 'changed after call';
    after.details.get('nested')!.value = 99;
    data.versions['settings:settings'].id = 'changed';
    const saved = await pending;
    const expected = { note: 'original', captured: new Date(1000), details: new Map([['nested', { value: 7 }]]) };
    expect(saved.data.history![0].changes[0].after).toEqual(expected);
    expect(saved.data.versions!['settings:settings'].id).toBe('v1');
    const first = (await repository.backend.read())!;
    expect(first.data.history![0].changes[0].after).toEqual(expected);
    (first.data.history![0].changes[0].after as { note: string }).note = 'mutated read';
    expect((await repository.backend.read())!.data.history![0].changes[0].after).toEqual(expected);
  } finally { repository.close(); }
});
