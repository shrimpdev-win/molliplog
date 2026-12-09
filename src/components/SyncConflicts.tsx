import { getIntlLocale, tr, localized } from '../i18n';
import { useLocale } from '../i18n/react';
import { useMemo, useState } from 'react';
import type { Data } from '../state/types';
import type { BackupSource, MergeChoices, MergeConflict } from '../lib/merge';
import { conflictNames, conflictRows } from '../lib/conflictPresentation';
import { Select } from './Select';
import './HistoryPanel.css';
import './SyncConflicts.css';

const names: Record<string, string> = localized({ projects: '프로젝트', sessions: '작업 기록', tasks: '할 일', routines: '루틴' });

export function SyncConflicts({ conflicts, choices, onChange, local, sources }: {
  conflicts: MergeConflict[]; choices: MergeChoices; onChange: (key: string, value: string) => void; local: Data; sources: BackupSource[];
}) {
  useLocale();
  const lookup = useMemo(() => conflictNames(local, sources), [local, sources]);
  const [onlyChanges, setOnlyChanges] = useState(true), [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(conflicts.length / 10)), current = Math.min(page, pages - 1);
  if (!conflicts.length) return null;
  return <div className="sync-conflicts"><h3>{tr("항목별 충돌 확인 · {0}개", conflicts.length)}</h3>
    <p>{tr("서로 다른 값에 ‘다름’을 표시합니다. 프로젝트 이름은 각 백업의 연결을 기준으로 표시합니다.")}</p>
    <label className="sync-diff-toggle"><input type="checkbox" checked={onlyChanges} onChange={event => setOnlyChanges(event.target.checked)} />{tr("차이가 있는 항목만 보기")}</label>
    {pages > 1 && <div className="btn-row"><button className="btn small" disabled={!current} onClick={() => setPage(current - 1)}>{tr("이전 충돌")}</button><span>{tr("{0} / {1}쪽 · 한 번에 10개", current + 1, pages)}</span><button className="btn small" disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}>{tr("다음 충돌")}</button></div>}
    {conflicts.slice(current * 10, (current + 1) * 10).map(conflict => {
      const first = conflict.variants.find(variant => variant.value)?.value as Record<string, unknown> | undefined;
      const title = `${names[conflict.collection]} · ${first?.name ?? conflict.id}`;
      const rows = conflictRows(conflict, lookup).filter(row => !onlyChanges || row.changed);
      return <details key={conflict.key} className="history-panel" open>
        <summary>{title}{choices[conflict.key] ? tr(" · 선택됨") : tr(" · 선택 필요")}</summary>
        <Select label={tr("{0} 사용할 내용", title)} value={choices[conflict.key] ?? ''} onChange={value => onChange(conflict.key, value)} options={[
          { value: '', label: tr("내용을 비교하고 선택해 주세요") },
          ...conflict.variants.map((variant, i) => ({ value: variant.token, label: `${variant.source === 'local' ? tr("이 기기") : tr("드라이브 버전 {0}", i + 1)} · ${variant.deleted ? tr("삭제") : tr("유지")}` })),
        ]} />
        <div className="sync-variants">{conflict.variants.map((variant, i) => <section key={variant.token} className="sync-variant">
          <h4>{variant.source === 'local' ? tr("이 기기") : tr("드라이브 버전 {0}", i + 1)}</h4>
          <p className="muted">{variant.at === null ? tr("수정 시각이 없는 과거 백업") : new Date(variant.at).toLocaleString(getIntlLocale())}</p>
          {variant.deleted ? <strong>{tr("삭제된 항목")}</strong> : <dl className="sync-diff">{rows.map(row => <div key={row.key} className={row.changed ? 'sync-field-changed' : undefined}>
            <dt>{row.label}{row.changed && <span className="sync-difference">{tr("다름")}</span>}</dt><dd>{row.texts[i]}</dd>
          </div>)}</dl>}
        </section>)}</div>
      </details>;
    })}
  </div>;
}
