import policy from '../config/backup-policy.json';
import { toDateInput } from './time';
import type { SnapshotSummary } from './snapshots';

/** Conservative graph estimate, including non-JSON history values retained by IDB. */
export function estimateStoredBytes(value: unknown): number {
  const seen = new WeakSet<object>();
  const measure = (item: unknown): number => {
    if (typeof item === 'string') return item.length * 2 + 16;
    if (typeof item === 'number' || typeof item === 'bigint') return 8;
    if (typeof item === 'boolean' || item == null) return 4;
    if (typeof item !== 'object' || seen.has(item)) return 0;
    seen.add(item);
    if (item instanceof Blob) return item.size + 64;
    if (item instanceof ArrayBuffer || ArrayBuffer.isView(item)) return item.byteLength + 32;
    if (item instanceof Date) return 16;
    if (item instanceof Map) return 32 + [...item].reduce((total, [key, entry]) => total + measure(key) + measure(entry), 0);
    if (item instanceof Set) return 32 + [...item].reduce((total, entry) => total + measure(entry), 0);
    return 32 + Object.entries(item).reduce((total, [key, entry]) => total + key.length * 2 + 16 + measure(entry), 0);
  };
  return Math.min(Number.MAX_SAFE_INTEGER, measure(value));
}

const kind = (row: SnapshotSummary) => row.reason ?? (row.key.startsWith('daily:') ? 'daily' : 'other');
const owned = (row: SnapshotSummary) => typeof row.key === 'string' && (row.key.startsWith('daily:') || row.key.startsWith('backup:'))
  && typeof row.day === 'string' && Number.isFinite(row.createdAt) && row.createdAt >= 0;
const knownSize = (row: SnapshotSummary) => Number.isFinite(row.estimatedBytes) && row.estimatedBytes! >= 0 ? row.estimatedBytes! : undefined;

/** Run only in the same atomic transaction that commits a validated new copy. */
export function planBackupRetention(rows: SnapshotSummary[], now: number, budget = policy.browserBackupBudgetBytes, incomingKey?: string): string[] {
  const oldest = new Date(now);
  oldest.setDate(oldest.getDate() - policy.dailyDays + 1);
  const cutoff = toDateInput(oldest.getTime());
  const newest = [...rows].filter(row => !row.error && owned(row)).sort((a, b) => b.createdAt - a.createdAt || b.key.localeCompare(a.key));
  const protectedKeys = new Set<string>(incomingKey ? [incomingKey] : []);
  const counts = new Map<string, number>();
  const removed = new Set<string>();
  for (const row of newest) {
    const group = kind(row);
    const count = (counts.get(group) ?? 0) + 1;
    counts.set(group, count);
    if (count === 1 || group === 'other' || row.key === incomingKey) { protectedKeys.add(row.key); continue; }
    if ((group === 'daily' && row.day < cutoff)
      || (group === 'checkpoint' && count > policy.checkpointCopies)
      || (group === 'before-restore' && count > policy.beforeRestoreCopies)) removed.add(row.key);
  }
  // Older installations have no size metadata. Estimate them from the largest
  // known copy until normal retention replaces them; never claim exact usage.
  const fallback = Math.max(4096, ...rows.map(row => knownSize(row) ?? 0));
  const size = (row: SnapshotSummary) => knownSize(row) ?? fallback;
  let total = rows.filter(row => !removed.has(row.key)).reduce((sum, row) => sum + size(row), 0);
  for (const row of [...newest].reverse()) {
    if (total <= budget) break;
    if (protectedKeys.has(row.key) || removed.has(row.key)) continue;
    removed.add(row.key); total -= size(row);
  }
  // Damaged copies are forensic sources, not candidates for automatic cleanup.
  return [...removed];
}
