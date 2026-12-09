import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { canonical, valueFingerprint } from '../src/lib/valueFingerprint';
import { initialData } from '../src/state/defaults';
import { reducer, toData } from '../src/state/reducer';
import { mergeMany } from '../src/lib/merge';
import type { State } from '../src/state/types';

test('sync value identities match SHA-256 across padding boundaries and Unicode data', () => {
  for (const value of [undefined, null, '', '자료 🚀', { b: 2, a: 1 }, ...Array.from({ length: 140 }, (_, i) => 'x'.repeat(i)), '자료'.repeat(5000)]) {
    expect(valueFingerprint(value)).toBe(`value:${createHash('sha256').update(canonical(value)).digest('hex')}`);
  }
  expect(valueFingerprint({ a: 1, b: 2 })).toBe(valueFingerprint({ b: 2, a: 1 }));
});

test('repeated edits and sync keep legacy history unchanged without copying previous record contents', () => {
  let state: State = { ...initialData(), events: [] };
  state.history = [{ id: 'legacy', at: 1, action: 'settings', changes: [] }];
  state.sessions = [{ id: 's', name: 'original private text', projectId: state.projects[0].id, kind: 'manual', start: 0, end: 60000, duration: 60000 }];
  const original = toData(state);
  for (let i = 0; i < 30; i++) state = reducer(state, { type: 'updateSession', id: 's', patch: { name: `edit ${i}` } });
  expect(state.history).toBe(original.history);
  expect(JSON.stringify(state.versions)).not.toContain('original private text');
  const updated = toData(state);
  const joined = mergeMany(original, [{ id: 'updated', data: updated }]);
  expect(joined.conflicts).toBe(0);
  expect(joined.data.sessions[0].name).toBe('edit 29');
  expect(joined.data.history).toEqual(original.history);
  const deleted = toData(reducer(state, { type: 'removeSession', id: 's' }));
  const final = mergeMany(deleted, [{ id: 'old', data: original }, { id: 'updated', data: updated }]);
  expect(final.unresolved).toBe(0);
  expect(final.data.sessions).toEqual([]);
  expect(final.data.history).toEqual(original.history);
});
