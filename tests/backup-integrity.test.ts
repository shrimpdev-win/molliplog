import 'fake-indexeddb/auto';
import { expect, test } from 'vitest';
import { freezeBackup } from '../src/lib/backup';
import { IndexedBackend } from '../src/lib/repository';
import { initialData } from '../src/state/defaults';
import { workElapsed } from '../src/state/selectors';
import { validateBackup } from '../src/lib/storage';

test('a two-day-old running stopwatch restores only through snapshot time', () => {
  const data = initialData();
  const timer = data.timers.find((t) => t.kind === 'stopwatch')!;
  Object.assign(timer, { running: true, startedAt: 1_000, sessionStart: 1_000 });
  const frozen = validateBackup(freezeBackup(data, 601_000));
  expect(workElapsed(frozen.timers.find((t) => t.id === timer.id)!, 172_801_000)).toBe(600_000);
  expect(frozen.timers.find((t) => t.id === timer.id)?.running).toBe(false);
  // Legacy exports have no capture timestamp: do not invent the unknown open interval.
  expect(freezeBackup(data).timers.find((t) => t.id === timer.id)?.elapsed).toBe(0);
});

test('daily, checkpoint and pre-restore snapshots coexist independently', async () => {
  const backend = await IndexedBackend.open(`checkpoint-${crypto.randomUUID()}`);
  const data = initialData();
  await backend.snapshot(data, 1000);
  const changed = { ...data, sessions: [{ id: 'saved', name: '보존', projectId: data.projects[0].id, kind: 'manual' as const, start: 1000, end: 2000, duration: 1000 }] };
  await backend.checkpoint(changed, 2000, 'checkpoint');
  await backend.checkpoint(changed, 3000, 'before-restore');
  await backend.write(data, 'test', 0);
  const rows = await backend.listSnapshots();
  expect(rows).toHaveLength(3);
  expect(rows[0]).toMatchObject({ reason: 'before-restore', data: { sessions: changed.sessions } });
  expect((await backend.read())?.data.sessions).toEqual([]);
  backend.close();
});
