import type { Data } from '../state/types';
import { validateOwnedBackup } from './storage';

const ARRAY_FIELDS = ['timers', 'sessions', 'projects', 'tasks', 'routines', 'history'] as const;
type ArrayField = typeof ARRAY_FIELDS[number];
interface Splice { index: number; deleteCount: number; items: unknown[] }
export interface NativePatch {
  writer: string;
  expectedRevision: number;
  expectedToken?: string;
  replace: Record<string, unknown>;
  arrays: Partial<Record<ArrayField, Splice[]>>;
  maps: { versions?: { set: Record<string, unknown>; remove: string[] } };
}

const sameIds = (a: { id: string }[] | undefined, b: { id: string }[] | undefined) =>
  a === b || (a?.length ?? 0) === (b?.length ?? 0) && (a ?? []).every((item, i) => item.id === b![i].id);

/** Top-level order can change during a raw native patch; shared history needs no serialization. */
export function isNativeDataNormalized(raw: Data, normalized: Data): boolean {
  const source = raw as unknown as Record<string, unknown>, target = normalized as unknown as Record<string, unknown>;
  const keys = Object.keys(source).filter(key => source[key] !== undefined);
  return keys.length === Object.keys(target).filter(key => target[key] !== undefined).length
    && keys.every(key => Object.hasOwn(target, key)
      && (source[key] === target[key] || JSON.stringify(source[key]) === JSON.stringify(target[key])));
}

/**
 * Only the reducer's immutable state may use reference diffs. Public save/commit
 * callers retain their detached full-snapshot contract. Encode synchronously so
 * a later state transition cannot change this request while IPC is pending.
 */
export function buildNativeStatePatch(previous: Data, input: Data, writer: string, expectedRevision: number, expectedToken?: string): { bytes: Uint8Array; canonical: boolean } | null {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) return null;
  // Changing a referenced ID may normalize otherwise untouched dependants.
  // Keep that less common operation on the fully normalized snapshot path.
  if (!sameIds(previous.timers, input.timers) || !sameIds(previous.projects, input.projects) || !sameIds(previous.tasks, input.tasks)
    || !sameIds(previous.routines, input.routines)) return null;
  // This graph is immutable application state. Normalization may safely retain
  // its history references; it never mutates them and encoded bytes are private.
  const normalized = validateOwnedBackup(input);
  let canonical = true;
  const patch: NativePatch = { writer, expectedRevision, expectedToken, replace: {}, arrays: {}, maps: {} };
  for (const field of ['version', 'activeId', 'settings', 'syncState'] as const) {
    if (previous[field] === input[field]) continue;
    if (normalized[field] === undefined) return null; // Optional deletion needs a full replacement.
    canonical &&= JSON.stringify(input[field]) === JSON.stringify(normalized[field]);
    patch.replace[field] = normalized[field];
  }
  for (const field of ARRAY_FIELDS) {
    if (previous[field] === input[field]) continue;
    const before = previous[field], after = input[field], value = normalized[field];
    if (!after || !value || after.length !== value.length) return null;
    if (!before) {
      canonical &&= JSON.stringify(after) === JSON.stringify(value);
      patch.replace[field] = value; continue;
    }
    let first = 0, endBefore = before.length, endAfter = after.length;
    while (first < endBefore && first < endAfter && before[first] === after[first]) first++;
    while (endBefore > first && endAfter > first && before[endBefore - 1] === after[endAfter - 1]) { endBefore--; endAfter--; }
    if (first !== endBefore || first !== endAfter) {
      const items = value.slice(first, endAfter);
      canonical &&= JSON.stringify(after.slice(first, endAfter)) === JSON.stringify(items);
      patch.arrays[field] = [{ index: first, deleteCount: endBefore - first, items }];
    }
  }
  if (previous.versions !== input.versions) {
    if (!input.versions) return null;
    if (!previous.versions) patch.replace.versions = normalized.versions;
    else {
      const set: Record<string, unknown> = Object.create(null), remove: string[] = [];
      for (const [key, value] of Object.entries(input.versions)) if (previous.versions[key] !== value) set[key] = value;
      for (const key of Object.keys(previous.versions)) if (!Object.hasOwn(input.versions, key)) remove.push(key);
      if (Object.keys(set).length || remove.length) patch.maps.versions = { set, remove };
    }
  }
  const bytes = new TextEncoder().encode(JSON.stringify(patch));
  return bytes.byteLength <= 1024 * 1024 ? { bytes, canonical } : null;
}

export function encodeNativeStatePatch(previous: Data, input: Data, writer: string, expectedRevision: number, expectedToken?: string): Uint8Array | null {
  return buildNativeStatePatch(previous, input, writer, expectedRevision, expectedToken)?.bytes ?? null;
}
