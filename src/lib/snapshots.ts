import { tr } from '../i18n';
import type { Data } from '../state/types';
import { assertBackup, validateBackup } from './storage';

export interface Snapshot {
  day: string;
  createdAt: number;
  data: Data;
  id?: string;
  reason?: 'checkpoint' | 'before-restore';
}

/** A recovery list must not load every retained copy of the user's records. */
export interface SnapshotSummary extends Omit<Snapshot, 'data'> {
  key: string;
  sessions: number | null;
  /** Approximate structured storage size; it is not the browser's measured quota usage. */
  estimatedBytes?: number;
  error?: string;
}

export function validateSnapshot(input: unknown): Snapshot {
  const row = input as Snapshot | null;
  if (!row || typeof row.day !== 'string' || !row.day || !Number.isFinite(row.createdAt) || row.createdAt < 0) {
    throw new Error(tr("백업 시각을 읽지 못했어요. 이 백업은 복원할 수 없어요."));
  }
  return { ...row, data: validateBackup(row.data) };
}

export function summarizeSnapshot(input: unknown, key: string): SnapshotSummary {
  try {
    const snapshot = input as Snapshot | null;
    if (!snapshot || typeof snapshot.day !== 'string' || !snapshot.day || !Number.isFinite(snapshot.createdAt) || snapshot.createdAt < 0) {
      throw new Error(tr("백업 시각을 읽지 못했어요. 이 백업은 복원할 수 없어요."));
    }
    // A summary needs integrity and a count, never a second normalized copy.
    assertBackup(snapshot.data);
    const { data, ...row } = snapshot;
    return { ...row, key, sessions: data.sessions.length };
  } catch (error) {
    const row = input as Partial<Snapshot> | null;
    return { key, day: typeof row?.day === 'string' ? row.day : key,
      createdAt: Number.isFinite(row?.createdAt) ? row!.createdAt! : 0,
      sessions: null, error: error instanceof Error ? error.message : tr("백업을 읽지 못했어요.") };
  }
}
