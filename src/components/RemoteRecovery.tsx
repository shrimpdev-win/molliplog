import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useMemo, useState } from 'react';
import type { RemoteBackup } from '../lib/sync';

/** Failed originals remain visible; selection starts empty and is never inferred from validity. */
export function RemoteRecovery({ report, selected, busy, onSelect }: {
  report: RemoteBackup; selected: string[]; busy: boolean; onSelect: (ids: string[]) => void;
}) {
  useLocale();
  const [sourcePage, setSourcePage] = useState(0), [issuePage, setIssuePage] = useState(0);
  const files = useMemo(() => new Map(report.files?.map(file => [file.id, file.name ?? file.id])), [report.files]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const sources = report.sources ?? [], issues = report.issues ?? [];
  const sourcePages = Math.max(1, Math.ceil(sources.length / 50)), issuePages = Math.max(1, Math.ceil(issues.length / 50));
  const currentSource = Math.min(sourcePage, sourcePages - 1), currentIssue = Math.min(issuePage, issuePages - 1);
  return <div className="sync-recovery" role="region" aria-label={tr("읽지 못한 드라이브 백업 검토")}>
    <h3>{tr("일부 백업을 읽지 못했어요")}</h3>
    <p>{tr("이 원본에는 다른 백업에 없는 수정·삭제가 있을 수 있어요. 자동으로 제외해 합치지 않아요. 아래에서 검사를 통과한 백업을 직접 선택하면 선택한 자료만 합쳐요. 자동 백업은 만들지 않으니 반영 전에 필요하면 백업 내보내기로 현재 자료를 미리 저장해 두세요.")}</p>
    <ul>{issues.slice(currentIssue * 50, (currentIssue + 1) * 50).map(issue => <li key={issue.id}><strong>{issue.name}</strong> {tr(" · 파일 ")}{issue.id} {tr(" · 버전 ")}{issue.version}<p>{issue.error}</p></li>)}</ul>
    {issuePages > 1 && <div className="btn-row"><button className="btn small" disabled={!currentIssue} onClick={() => setIssuePage(currentIssue - 1)}>{tr("이전 오류 원본")}</button><span>{tr("{0} / {1}쪽", currentIssue + 1, issuePages)}</span><button className="btn small" disabled={currentIssue + 1 >= issuePages} onClick={() => setIssuePage(currentIssue + 1)}>{tr("다음 오류 원본")}</button></div>}
    <p>{tr("읽지 못한 파일과 선택하지 않은 정상 파일은 드라이브에 그대로 남아요. 복구 후에도 다음 확인에서 다시 안내해요.")}</p>
    {!!sources.length && <>
      <button className="btn small" disabled={busy} onClick={() => onSelect(sources.map(source => source.id))}>{tr("정상 백업 {0}개 모두 선택", sources.length)}</button>
      <div className="sync-archive-list">{sources.slice(currentSource * 50, (currentSource + 1) * 50).map(source => <label key={source.id}><input type="checkbox" disabled={busy} checked={selectedSet.has(source.id)} onChange={event => onSelect(event.target.checked ? [...selected, source.id] : selected.filter(id => id !== source.id))} />
        <span>{tr("{0} · 기록 {1}개 · 파일 {2}", files.get(source.id) ?? source.id, source.data.sessions.length, source.id)}</span>
      </label>)}</div>
      {sourcePages > 1 && <div className="btn-row"><button className="btn small" disabled={!currentSource} onClick={() => setSourcePage(currentSource - 1)}>{tr("이전 정상 백업")}</button><span>{tr("{0} / {1}쪽 · 한 번에 50개", currentSource + 1, sourcePages)}</span><button className="btn small" disabled={currentSource + 1 >= sourcePages} onClick={() => setSourcePage(currentSource + 1)}>{tr("다음 정상 백업")}</button></div>}
      <p role="status">{tr("정상 백업 {0}개 중 {1}개 선택", sources.length, selected.length)}</p>
    </>}
    {!sources.length && <p>{tr("검사를 통과한 원격 백업이 없어요. 직접 저장해 둔 백업 파일을 불러와 주세요.")}</p>}
  </div>;
}
