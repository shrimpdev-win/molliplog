import { expect, test } from 'vitest';
import { encodeNativeStatePatch, isNativeDataNormalized, type NativePatch } from '../src/lib/nativeDelta';
import { initialData } from '../src/state/defaults';
import { reducer, toData } from '../src/state/reducer';
import { validateBackup } from '../src/lib/storage';
import type { Data, State } from '../src/state/types';

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));
function apply(data: Data, bytes: Uint8Array): Data {
  const result = json(data) as unknown as Record<string, unknown>;
  const patch = JSON.parse(new TextDecoder().decode(bytes)) as NativePatch;
  Object.assign(result, patch.replace);
  for (const [key, edits] of Object.entries(patch.arrays)) {
    for (const edit of edits!) (result[key] as unknown[]).splice(edit.index, edit.deleteCount, ...edit.items);
  }
  if (patch.maps.versions) {
    const versions = result.versions as Record<string, unknown>;
    Object.assign(versions, patch.maps.versions.set);
    for (const key of patch.maps.versions.remove) delete versions[key];
  }
  return result as unknown as Data;
}
function fixture(): State {
  const state: State = { ...initialData(), events: [] };
  state.sessions = Array.from({ length: 10000 }, (_, i) => ({ id: `s${i}`, name: `record ${i}`, projectId: state.projects[0].id,
    kind: 'manual', start: i * 1000, end: i * 1000 + 1000, duration: 1000, note: 'preserved text', tags: ['kept'] }));
  state.history = [{ id: 'initial', at: 1, action: 'import', changes: [] }];
  state.versions = {};
  return state;
}

test('native deltas reconstruct full normalized state for edits, appends and deletes while keeping the payload small', () => {
  let before = fixture();
  const actions = [
    { type: 'settings', patch: { theme: 'dark' } },
    { type: 'updateSession', id: 's5234', patch: { note: 'changed "text"\nwith newline' } },
    { type: 'removeSession', id: 's10' },
    { type: 'addSession', session: { ...before.sessions[0], id: 'new', name: 'new record' } },
  ] as const;
  for (const action of actions) {
    const after = reducer(before, action);
    const bytes = encodeNativeStatePatch(toData(before), toData(after), 'test', 7)!;
    expect(bytes).not.toBeNull();
    expect(bytes.byteLength).toBeLessThan(12000);
    expect(apply(json(validateBackup(before)), bytes)).toEqual(json(validateBackup(after)));
    expect(before.sessions[0].note).toBe('preserved text');
    before = after;
  }
});

test('native delta boundaries reject invalid data and fall back for dependencies, optional deletion and oversized edits', () => {
  const before = fixture();
  expect(encodeNativeStatePatch(before, { ...before, projects: before.projects.slice(1) }, 'test', 1)).toBeNull();
  expect(encodeNativeStatePatch({ ...before, syncState: { at: 1, digest: 'old' } }, before, 'test', 1)).toBeNull();
  expect(() => encodeNativeStatePatch(before, { ...before, settings: { ...before.settings, dailyGoalMin: NaN } }, 'test', 1)).toThrow();
  const oversized = { ...before, sessions: before.sessions.map(row => ({ ...row, note: 'x'.repeat(150) })) };
  expect(encodeNativeStatePatch(before, oversized, 'test', 1)).toBeNull();
  expect(encodeNativeStatePatch(before, before, 'test', 0)).toBeNull();
});

test('encoded native patch owns its bytes before a later state edit and handles version removal', () => {
  const before = fixture();
  before.versions = { 'sessions:removed': { id: 'old', at: 1, parents: [], deleted: true } };
  const after = reducer(before, { type: 'settings', patch: { theme: 'dark' } });
  delete after.versions!['sessions:removed'];
  const expected = json(validateBackup(after));
  const bytes = encodeNativeStatePatch(before, after, 'test', 1)!;
  after.settings.theme = 'light';
  expect(apply(json(validateBackup(before)), bytes)).toEqual(expected);
});

test('native normalization comparison accepts reordered top-level keys and detects fields needing repair', () => {
  const normalized = validateBackup(fixture());
  const reordered = Object.fromEntries(Object.entries(json(normalized)).reverse()) as unknown as Data;
  expect(isNativeDataNormalized(reordered, normalized)).toBe(true);
  expect(isNativeDataNormalized({ ...reordered, activeId: 'missing-timer' }, normalized)).toBe(false);
});
