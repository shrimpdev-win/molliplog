import { tr } from '../i18n';
import type { Data } from '../state/types';
import { validateBackup } from './storage';
import { canonical } from './merge';

/** Shared strict decoder; a malformed archive is never normalized into an empty backup. */
export function decodeSyncBackup(text: string): Data {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error(tr("드라이브 백업 JSON을 읽지 못했어요. 기존 기록은 유지돼요.")); }
  if (value && typeof value === 'object' && 'format' in value && ['molliplog-sync-v2', 'molliplog-sync-v3'].includes(String(value.format)) && 'data' in value) return validateBackup(value.data);
  return validateBackup(value);
}

export function encodeSyncBackup(input: Data) {
  const data = validateBackup(input);
  const bytes = new TextEncoder().encode(JSON.stringify({ format: 'molliplog-sync-v3', updatedAt: new Date().toISOString(), data }));
  return { data, bytes };
}

export function verifySyncBackup(text: string, expected: Data): void {
  if (canonical(decodeSyncBackup(text)) !== canonical(expected)) throw new Error(tr("업로드한 백업의 내용이 일치하지 않아요. 성공으로 처리하지 않았어요. 기존 파일은 유지돼요."));
}
