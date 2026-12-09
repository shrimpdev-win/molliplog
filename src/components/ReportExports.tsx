import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useId, useState } from 'react';
import { useCsvExport } from './useCsvExport';
import { useStore } from '../state/store';
import type { Session } from '../state/types';

export function ReportExports({ sessions, from, to }: { sessions: Session[]; from: number; to: number }) {
  useLocale();
  const { state } = useStore();
  const csv = useCsvExport();
  const [expanded, setExpanded] = useState(false);
  const optionsId = useId();
  const send = (format: 'sessions' | 'segments' | 'summary') => void csv.send(`molliplog-${format}.csv`, { format, sessions, projects: state.projects, from, to });
  return <div className="report-exports">
    <button className="btn small" disabled={!sessions.length || csv.busy} onClick={() => send('sessions')}>{tr("기록 CSV 저장")}</button>
    <button className="text-btn" aria-expanded={expanded} aria-controls={optionsId} onClick={() => setExpanded((value) => !value)}>{tr("CSV 형식 더 보기")}</button>
    {expanded && <div className="btn-row" id={optionsId}>
    <p className="muted">{tr("엑셀에서 열 수 있는 CSV 파일로 저장해요.")}</p>
    <button className="btn small" disabled={!sessions.length || csv.busy} onClick={() => send('segments')}>{tr("작업 구간 CSV")}</button>
    <button className="btn small" disabled={!sessions.length || csv.busy} onClick={() => send('summary')}>{tr("집계 CSV")}</button>
    </div>}
    {csv.busy && <><span role="status">{tr("CSV를 만들고 있어요…")}</span><button className="btn small" onClick={csv.cancel}>{tr("내보내기 취소")}</button></>}
    {csv.error && <p role="alert">{csv.error}</p>}
  </div>;
}
