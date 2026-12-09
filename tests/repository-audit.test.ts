import { beforeEach, expect, test, vi } from 'vitest';
import { initialData } from '../src/state/defaults';
import { reducer, toData } from '../src/state/reducer';
import { Repository, StorageConflict } from '../src/lib/repository';
import { validateBackup } from '../src/lib/storage';
import type { State } from '../src/state/types';

const native = vi.hoisted(() => ({ values: new Map<string, unknown>(), saves: [] as unknown[], failSave: false, raw: null as string | null }));
vi.mock('../src/lib/platform', () => ({ isTauri: true }));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (command: string, supplied: Record<string, unknown> | Uint8Array = {}) => {
    const args: Record<string, unknown> = supplied instanceof Uint8Array ? JSON.parse(new TextDecoder().decode(supplied)) : supplied;
    if (command === 'records_read_raw') return native.raw ?? (native.values.has('current') ? JSON.stringify({ current: native.values.get('current') }) : null);
    if (command === 'records_read_if_changed') {
      const raw = native.raw ?? (native.values.has('current') ? JSON.stringify({ current: native.values.get('current') }) : null);
      const token = `${native.saves.length}:${raw?.length ?? 0}`;
      return { token, raw: args.token === token ? null : raw };
    }
    if (command === 'records_list_snapshots') return structuredClone(native.values.get('snapshots') ?? []);
    if (native.failSave) throw 'disk full';
    if (command === 'records_write') {
      const previous = native.values.get('current') as { revision: number } | undefined;
      if (args.expectedRevision !== null && (previous?.revision ?? 0) !== args.expectedRevision) throw 'STORAGE_CONFLICT';
      const saved = { data: typeof args.data === 'string' ? JSON.parse(args.data) : args.data, writer: args.writer, savedAt: Date.now(), revision: (previous?.revision ?? 0) + 1 };
      native.values.set('current', saved); native.saves.push(saved);
      return { revision: saved.revision, writer: saved.writer, savedAt: saved.savedAt };
    }
    if (command === 'records_snapshot') {
      const rows = native.values.get('snapshots') as { day: string }[] | undefined;
      if (rows?.some(row => row.day === args.day)) return true;
      if (args.data === null) return false;
      native.values.set('snapshots', [{ day: args.day, createdAt: args.createdAt, data: typeof args.data === 'string' ? JSON.parse(args.data) : args.data }]);
      return true;
    }
    return undefined;
  },
}));

beforeEach(() => { native.values.clear(); native.saves.length = 0; native.failSave = false; native.raw = null; });

test('native metadata receipt returns the committed data without a second data transfer', async () => {
  const repository = await Repository.open();
  const data = initialData();
  const saved = await repository.save(data, 0);
  expect(saved).toMatchObject({ revision: 1, data });
  expect(await repository.backend.read()).toEqual(saved);
  repository.close();
});

test('native conflict response is translated to StorageConflict without replacing UI data', async () => {
  const first = await Repository.open();
  const second = await Repository.open();
  const initial = initialData();
  await first.save(initial, 0);
  const firstEdit = { ...initial, settings: { ...initial.settings, dailyGoalMin: 60 } };
  const secondEdit = { ...initial, settings: { ...initial.settings, dailyGoalMin: 120 } };
  const results = await Promise.allSettled([first.save(firstEdit, 1), second.save(secondEdit, 1)]);
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  const conflict = results.find((result) => result.status === 'rejected');
  expect(conflict?.status === 'rejected' && conflict.reason).toBeInstanceOf(StorageConflict);
  first.close(); second.close();
});

test.each(['{"current":', '{}', 'null', ''])('malformed or missing native current record preserves raw bytes: %s', async (raw) => {
  native.raw = raw;
  const repository = await Repository.open();
  await expect(repository.load()).rejects.toThrow('저장 파일을 읽지 못했어요');
  expect(await repository.backend.readRaw()).toBe(raw);
  expect(native.saves).toHaveLength(0);
  repository.close();
});

test('a permitted sixty-character project name survives timer creation and a v2 save', () => {
  const name = '작'.repeat(60);
  let state: State = { ...initialData(), events: [] };
  state = reducer(state, { type: 'addProject', project: { id: 'project', name, color: '#abcdef' } });
  const saved = validateBackup(toData(state));
  expect(saved.timers.find((timer) => timer.id === saved.activeId)?.name).toBe(name);
});

test('all optional v2 fields that fit UI limits survive strict validation without alteration', () => {
  const data = initialData();
  data.routines = [{ id: 'routine', name: '루틴', projectId: data.projects[0].id, targetMin: 25, targetPomodoros: 0, cadence: 'weekly', weekdays: [1, 3], enabled: true }];
  data.tasks = [{ id: 'task', name: '작업', projectId: data.projects[0].id, day: '2026-10-27', targetMin: 0, targetPomodoros: 2, done: true, routineId: 'routine' }];
  Object.assign(data.timers[0], { taskId: 'task', pomodoro: { focusMin: 50, shortMin: 10, longMin: 20, longEvery: 3 }, flow: true, overtimeNotified: true });
  data.sessions = [{ id: 's', name: '완료', projectId: data.projects[0].id, kind: 'pomodoro', start: 0, end: 60_000, duration: 60_000, segments: [{ start: 0, end: 60_000 }], taskId: 'task', note: '메모', tags: ['집중'], laps: [30_000], pomodoroCompleted: true }];
  Object.assign(data.settings, { closeToTray: true, notifications: false, globalShortcuts: true, focusSound: 'pink', focusVolume: 0.35 });
  expect(validateBackup(data)).toEqual(data);
});

test('native primary loading does not need permission or space for automatic backups', async () => {
  const repository = await Repository.open();
  const initial = initialData();
  initial.sessions = [{ id: 'important', name: '보존할 기록', projectId: initial.projects[0].id, kind: 'manual', start: 0, end: 60_000, duration: 60_000 }];
  await repository.save(initial, 0);
  native.failSave = true;
  const loaded = await repository.load();
  expect(loaded).toMatchObject({ data: initial, revision: 1, dirty: false });
  expect(loaded.error).toBeNull();
  expect((await repository.backend.read())?.data).toEqual(initial);
  expect(await repository.backend.listSnapshots()).toEqual([]);
  repository.close();
});

test('boot reads healthy primary without running legacy snapshot operations', async () => {
  const repository = await Repository.open();
  await repository.save(initialData(), 0);
  native.failSave = true;
  const loaded = await repository.load();
  expect(loaded).toMatchObject({ revision: 1, error: null });
  await expect(repository.backend.snapshot(loaded.data, Date.now())).rejects.toThrow('disk full');
  repository.close();
});

test('native daily probe skips serializing another full body for an existing day', async () => {
  const repository = await Repository.open();
  const data = initialData(), at = new Date(2026, 9, 30, 12).getTime();
  await repository.backend.snapshot(data, at);
  const original = (await repository.backend.listSnapshots())[0];
  // A body getter that cannot be serialized is never touched by an existing-day probe.
  const changed = { ...data, get sessions(): typeof data.sessions { throw new Error('unnecessary body traversal'); } };
  await expect(repository.backend.snapshot(changed, at + 1000)).resolves.toBeUndefined();
  expect((await repository.backend.listSnapshots())[0]).toEqual(original);
  repository.close();
});

test('native save failure rolls back its in-memory revision so a retry can still use the expected revision', async () => {
  const repository = await Repository.open();
  const initial = initialData();
  await repository.save(initial, 0);
  const changed = { ...initial, settings: { ...initial.settings, dailyGoalMin: 60 } };
  native.failSave = true;
  await expect(repository.save(changed, 1)).rejects.toThrow('disk full');
  expect(await repository.backend.read()).toMatchObject({ revision: 1, data: initial });
  native.failSave = false;
  await expect(repository.save(changed, 1)).resolves.toMatchObject({ revision: 2, data: changed });
  repository.close();
});
