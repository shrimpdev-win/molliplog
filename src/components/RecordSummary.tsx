import { getIntlLocale, tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useMemo, type CSSProperties } from 'react';
import { weekdayLabel, addDays, dateLabel, durationKo, MIN, toDateInput } from '../lib/time';
import type { querySessions } from '../lib/query';
import { bucketize } from '../state/selectors';
import { useDataView } from '../state/store';

export function RecordSummary({ result }: { result: ReturnType<typeof querySessions> }) {
  useLocale();
  const { state, query, setQuery, todayStart } = useDataView();
  const leading = useMemo(() => {
    const totals = new Map<string, number>();
    for (const session of result.scoped) totals.set(session.projectId, (totals.get(session.projectId) ?? 0) + session.duration);
    return state.projects.map(project => ({ ...project, total: totals.get(project.id) ?? 0 }))
      .filter(project => project.total > 0).sort((a, b) => b.total - a.total)[0];
  }, [result.scoped, state.projects]);
  const week = useMemo(() => {
    if (query.range !== 'week') return null;
    const edges = Array.from({ length: 8 }, (_, index) => addDays(result.from, index));
    return { edges, values: bucketize(result.scoped, edges) };
  }, [query.range, result.from, result.scoped]);
  return <section className="record-summary log-summary" aria-label={tr("기록 요약")}>
    <div className="record-summary-head"><span>{tr("기록한 시간")}</span><span>{tr("기록 {0}개", result.sessions.length.toLocaleString(getIntlLocale()))}</span></div>
    <strong className="record-total" role="status">{result.total > 0 ? durationKo(result.total) : tr("0분")}</strong>
    {leading && <p className="record-leading"><span className="dot" style={{ background: leading.color }} aria-hidden="true" />
      <span>{tr("가장 많이 한 프로젝트 ")}<b>{leading.name}</b></span></p>}
    {week && <div className="record-week" role="group" aria-label={tr("요일별 기록")}>
      {week.values.map((value, index) => <button key={week.edges[index]} className="record-week-day"
        data-today={week.edges[index] === todayStart || undefined}
        aria-label={tr("{0} · {1} · 기록 보기", dateLabel(week.edges[index]), value > 0 ? durationKo(value) : tr("0분"))}
        onClick={() => setQuery({ range: 'day', anchor: toDateInput(week.edges[index]) })}>
        <span className="record-week-track" aria-hidden="true"><span style={{ '--height': `${Math.max(3, value / Math.max(MIN, ...week.values) * 100)}%` } as CSSProperties} data-empty={value === 0 || undefined} /></span>
        <span>{weekdayLabel((index + 1) % 7)}</span>
      </button>)}
    </div>}
  </section>;
}
