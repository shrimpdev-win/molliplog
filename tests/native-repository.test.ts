import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { initialData } from '../src/state/defaults';
import { validateBackup } from '../src/lib/storage';
import { freezeBackup } from '../src/lib/backup';
import { executeDataJob } from '../src/lib/data-work';
import { Repository } from '../src/lib/repository';
import type { DataJob } from '../src/lib/data-work';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), job: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('../src/lib/platform', () => ({ isTauri: true }));
vi.mock('../src/lib/dataJobs', () => ({ runDataJob: mocks.job }));

let repository: Repository;
const decode = (body: Uint8Array) => JSON.parse(new TextDecoder().decode(body));
beforeEach(async () => {
  vi.stubGlobal('window', {});
  vi.stubGlobal('Worker', class {});
  vi.stubGlobal('BroadcastChannel', undefined);
  mocks.invoke.mockReset();
  mocks.job.mockReset().mockImplementation((job: DataJob) => executeDataJob(structuredClone(job)));
  const data = initialData();
  data.sessions = Array.from({ length: 2000 }, (_, i) => ({ id: `s${i}`, name: 'record', projectId: data.projects[0].id,
    kind: 'manual', start: i * 1000, end: i * 1000 + 1000, duration: 1000 }));
  data.timers[1] = { ...data.timers[1], running: true, startedAt: 1000, sessionStart: 1000 };
  const current = { data: validateBackup(data), revision: 7, writer: 'original', savedAt: 1000 };
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === 'records_read_if_changed') return { token: 'base-token', raw: JSON.stringify({ current }) };
    if (command === 'records_write' || command === 'records_write_patch') return { revision: 8, writer: 'edited', savedAt: 2000, readToken: 'committed-token' };
    if (command === 'records_snapshot') return false;
    if (command === 'records_capture_current' || command === 'records_checkpoint') return;
    throw new Error(`Unexpected command ${command}`);
  });
  repository = await Repository.open();
});
afterEach(() => { repository.close(); vi.unstubAllGlobals(); });

test('immutable native edit sends the validated change with its exact base token', async () => {
  const { data } = await repository.load();
  await repository.commitImmutable({ ...data, settings: { ...data.settings, theme: 'dark' } }, 7);
  const calls = mocks.invoke.mock.calls.filter(([command]) => command === 'records_write_patch');
  expect(calls).toHaveLength(1);
  expect(calls[0][1].byteLength).toBeLessThan(2000);
  expect(decode(calls[0][1])).toMatchObject({ expectedRevision: 7, expectedToken: 'base-token', replace: { settings: { theme: 'dark' } } });
  expect(mocks.job).not.toHaveBeenCalled();
});

test('current capture sends only frozen timers and the guarded base at the requested instant', async () => {
  const { data } = await repository.load();
  const at = 6000;
  await repository.backend.checkpoint(data, at, 'checkpoint');
  const calls = mocks.invoke.mock.calls.filter(([command]) => command === 'records_capture_current');
  expect(calls).toHaveLength(1);
  expect(calls[0][1]).toMatchObject({ expectedRevision: 7, expectedToken: 'base-token', createdAt: at, reason: 'checkpoint', timers: freezeBackup(data, at).timers });
  expect(calls[0][1]).not.toHaveProperty('data');
  expect(calls[0][1].timers[1]).toMatchObject({ running: false, startedAt: null, elapsed: 5000 });
  expect(data.timers[1].running).toBe(true);
  expect(mocks.job).not.toHaveBeenCalled();
});

test('a raced current capture falls back to the originally captured graph and time', async () => {
  const { data } = await repository.load();
  const previous = mocks.invoke.getMockImplementation()!;
  mocks.invoke.mockImplementation(async (...args) => {
    if (args[0] === 'records_capture_current') throw new Error('STORAGE_CONFLICT');
    return previous(...args);
  });
  await repository.backend.snapshot(data, 7000);
  const writes = mocks.invoke.mock.calls.filter(([command, body]) => command === 'records_snapshot' && body instanceof Uint8Array);
  expect(writes).toHaveLength(1);
  const snapshot = decode(writes[0][1]);
  expect(snapshot.createdAt).toBe(7000);
  expect(snapshot.data).toEqual(JSON.parse(JSON.stringify(freezeBackup(data, 7000))));
  expect(mocks.job.mock.calls[0][0].kind).toBe('encode-backup');
});

test('uncommitted edits and a public mutable save cannot borrow the previous current record', async () => {
  const { data } = await repository.load();
  const edited = { ...data, sessions: data.sessions.map((row, i) => i ? row : { ...row, note: 'unsaved edit' }) };
  await repository.backend.checkpoint(edited, 8000, 'before-restore');
  expect(mocks.invoke.mock.calls.some(([command]) => command === 'records_capture_current')).toBe(false);
  const write = mocks.invoke.mock.calls.find(([command]) => command === 'records_checkpoint')!;
  expect(decode(write[1]).data.sessions[0].note).toBe('unsaved edit');
  await repository.save(data, 7);
  await repository.backend.checkpoint(data, 9000, 'checkpoint');
  expect(mocks.invoke.mock.calls.some(([command]) => command === 'records_capture_current')).toBe(false);
});

test('native capture I/O errors remain visible instead of retrying a different write', async () => {
  const { data } = await repository.load();
  mocks.invoke.mockRejectedValue(new Error('disk full'));
  await expect(repository.backend.checkpoint(data, 9000, 'checkpoint')).rejects.toThrow('disk full');
  expect(mocks.job).not.toHaveBeenCalled();
});

test('normalization-changing edits retain the original backup values instead of borrowing normalized disk data', async () => {
  const { data } = await repository.load();
  const first = { ...data.sessions[0], duration: 999.5, segments: [{ start: 0, end: 1000 }] };
  const edited = { ...data, sessions: [first, ...data.sessions.slice(1)] };
  await repository.commitImmutable(edited, 7);
  const patch = mocks.invoke.mock.calls.find(([command]) => command === 'records_write_patch')!;
  expect(decode(patch[1]).arrays.sessions[0].items[0].duration).toBe(1000);
  await repository.backend.checkpoint(edited, 9000, 'checkpoint');
  expect(mocks.invoke.mock.calls.some(([command]) => command === 'records_capture_current')).toBe(false);
  const backup = mocks.invoke.mock.calls.find(([command]) => command === 'records_checkpoint')!;
  expect(decode(backup[1]).data.sessions[0].duration).toBe(999.5);
});

test('a late older write receipt cannot replace the token of a newer validated read', async () => {
  const { data } = await repository.load();
  let finishWrite!: (value: unknown) => void;
  const original = mocks.invoke.getMockImplementation()!;
  mocks.invoke.mockImplementation((command, ...args) => command === 'records_write_patch'
    ? new Promise(resolve => { finishWrite = resolve; }) : original(command, ...args));
  const pending = repository.commitImmutable({ ...data, settings: { ...data.settings, theme: 'dark' } }, 7);
  const newest = { data: { ...data, settings: { ...data.settings, theme: 'light' } }, revision: 9, writer: 'newer', savedAt: 3000 };
  mocks.invoke.mockImplementation(async (command, ...args) => command === 'records_read_if_changed'
    ? { token: 'newer-token', raw: JSON.stringify({ current: newest }) } : original(command, ...args));
  const read = await repository.backend.read();
  finishWrite({ revision: 8, writer: 'older', savedAt: 2000, readToken: 'older-token' });
  await pending;
  await repository.backend.checkpoint(read!.data, 9000, 'checkpoint');
  const capture = mocks.invoke.mock.calls.find(([command]) => command === 'records_capture_current')!;
  expect(capture[1]).toMatchObject({ expectedRevision: 9, expectedToken: 'newer-token' });
});
