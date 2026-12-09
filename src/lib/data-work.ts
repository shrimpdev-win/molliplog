import { aggregateCsv, segmentsCsv, sessionsCsv } from './csv';
import { mergeMany, syncDigest, type BackupSource, type MergeChoices } from './merge';
import type { Data, Project, Session } from '../state/types';
import { assertBackup, parseBackup, validateBackup, validateOwnedBackup } from './storage';
import { freezeBackup } from './backup';
import { calculateInsights } from '../state/insights';
import { goalAt } from './query';
import { tr } from '../i18n';

export type DigestInput = Pick<Data, 'sessions' | 'projects' | 'tasks' | 'routines' | 'versions'>;
export interface CsvJob {
  kind: 'csv'; format: 'sessions' | 'segments' | 'summary';
  sessions: Session[]; projects: Project[]; from: number; to: number;
}
export type DataJob = CsvJob | { kind: 'digest'; data: DigestInput }
  | { kind: 'validate'; data: Data }
  | { kind: 'export-json'; data: Data; capturedAt: number }
  | { kind: 'import-json'; file: Blob }
  | { kind: 'measure-json'; data: Data }
  | { kind: 'persist-indexed'; database: string; data: Data; writer: string; expectedRevision?: number }
  | { kind: 'encode-save'; data: Data; writer: string; expectedRevision?: number }
  | { kind: 'backup-indexed'; database: string; data: Data; at: number; operation: 'daily' | 'checkpoint'; reason?: 'checkpoint' | 'before-restore' }
  | { kind: 'read-indexed-if-changed'; database: string; revision?: number }
  | { kind: 'encode-backup'; data: Data; day: string; createdAt: number; oldest?: string; reason?: 'checkpoint' | 'before-restore' }
  | { kind: 'insights'; sessions: Session[]; settings: Data['settings']; history: Data['history']; now: number }
  | { kind: 'merge'; local: Data; remote: BackupSource[]; choices: MergeChoices | 'local' | 'remote' };

const MAX_IMPORT_JSON_BYTES = 64 * 1024 * 1024;

export async function executeDataJob(job: DataJob) {
  if (job.kind === 'validate') return validateBackup(job.data);
  if (job.kind === 'export-json') return new Blob([JSON.stringify(freezeBackup(job.data, job.capturedAt), null, 2)], { type: 'application/json' });
  if (job.kind === 'import-json') {
    if (job.file.size > MAX_IMPORT_JSON_BYTES) throw new Error(tr("백업의 읽기 용량 한도를 넘었어요"));
    const buffer = await job.file.arrayBuffer();
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
    catch { throw new Error(tr("JSON 백업 파일을 읽지 못했어요. 기존 데이터는 유지돼요.")); }
    return parseBackup(text);
  }
  if (job.kind === 'measure-json') return new Blob([JSON.stringify(job.data)]).size;
  if (job.kind === 'encode-save') {
    const data = validateOwnedBackup(job.data);
    return new TextEncoder().encode(JSON.stringify({ data, writer: job.writer, expectedRevision: job.expectedRevision ?? null }));
  }
  if (job.kind === 'encode-backup') {
    assertBackup(job.data);
    const data = freezeBackup(job.data, job.createdAt);
    return new TextEncoder().encode(JSON.stringify({ data, day: job.day, createdAt: job.createdAt,
      ...(job.oldest === undefined ? {} : { oldest: job.oldest }), ...(job.reason === undefined ? {} : { reason: job.reason }) }));
  }
  if (job.kind === 'backup-indexed' || job.kind === 'read-indexed-if-changed') {
    if (job.kind === 'backup-indexed') assertBackup(job.data);
    const { IndexedBackend } = await import('./repository');
    const backend = await IndexedBackend.open(job.database);
    try {
      if (job.kind === 'read-indexed-if-changed') {
        const stored = await backend.read();
        return stored?.revision === job.revision ? null : stored;
      }
      // These methods share the normal atomic transactions; worker execution
      // bypasses window delegation and retains the supplied capture timestamp.
      if (job.operation === 'daily') await backend.snapshot(job.data, job.at);
      else await backend.checkpoint(job.data, job.at, job.reason ?? 'checkpoint');
      return;
    } finally { backend.close(); }
  }
  if (job.kind === 'persist-indexed') {
    const data = validateOwnedBackup(job.data);
    const { IndexedBackend, StorageConflict } = await import('./repository');
    const backend = await IndexedBackend.open(job.database);
    try {
      const { revision, writer, savedAt } = await backend.write(data, job.writer, job.expectedRevision);
      return { revision, writer, savedAt };
    } catch (error) {
      if (error instanceof StorageConflict) throw new Error('STORAGE_CONFLICT');
      throw error;
    } finally { backend.close(); }
  }
  if (job.kind === 'insights') return calculateInsights(job.sessions, job.settings.dailyGoalMin, job.now, day => goalAt(job, day));
  if (job.kind === 'digest') return syncDigest(job.data);
  if (job.kind === 'merge') return mergeMany(job.local, job.remote, job.choices);
  const text = job.format === 'sessions' ? sessionsCsv(job.sessions, job.projects, job)
    : job.format === 'segments' ? segmentsCsv(job.sessions, job.from, job.to)
      : aggregateCsv(job.sessions, job.projects, job.from, job.to);
  return new Blob([text], { type: 'text/csv' });
}
