import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { memo, useMemo, type CSSProperties } from 'react';
import { currentBucket, localHourBuckets } from '../lib/chart';
import { weekdayLabel, MIN, addDays, addMonths, dateLabel, durationKo, hm, sameDay, toDateInput } from '../lib/time';
import { goalAt, matchesQuery, type querySessions } from '../lib/query';
import { KIND_LABEL } from '../state/defaults';
import { bucketize, liveSessions, overlapMs, totalIn } from '../state/selectors';
import { useDataView as useStore } from '../state/store';
import type { Session, SessionKind } from '../state/types';
import { InsightsPanel } from './InsightsPanel';
import { PanelOptions, usePanels } from './PanelOptions';

const WEEK_LABELS = [1, 2, 3, 4, 5, 6, 0];
const KIND_ORDER: SessionKind[] = ['pomodoro', 'stopwatch', 'countdown', 'manual'];

function chartEdges(from: number, to: number): number[] {
  if (to <= from) return [from, from];
  const days = (to - from) / 86400000;
  const edges = [from];
  if (days <= 62) {
    while (edges.at(-1)! < to) edges.push(Math.min(to, addDays(edges.at(-1)!, 1)));
  } else {
    const months = Math.max(1, Math.ceil(days / 30 / 60));
    while (edges.at(-1)! < to && edges.length < 64) edges.push(Math.min(to, addMonths(edges.at(-1)!, months)));
    if (edges.at(-1)! < to) edges.push(to);
  }
  return edges;
}

function RecordAnalysisContent({ result, now: nowProp, onOpenRecords }: { result: ReturnType<typeof querySessions>; now?: number; onOpenRecords: () => void }) {
  useLocale();
  const { state, query, setQuery, setView, minuteNow } = useStore();
  const [panels] = usePanels();
  const latestSessionEnd = useMemo(() => {
    const wallNow = Date.now();
    let latest = 0;
    for (const s of state.sessions) {
      const capped = Math.min(s.end, wallNow);
      if (capped > latest) latest = capped;
    }
    return latest;
  }, [state.sessions, minuteNow]);
  const now = nowProp ?? Math.max(minuteNow, latestSessionEnd);
  const { from, to, total, scoped: inRange, metrics } = result;
  const streakSessions = useMemo(() => {
    const all = query.includeLive ? [...state.sessions, ...liveSessions(state, now)] : state.sessions;
    return all.filter((session) => matchesQuery(session, query));
  }, [state.sessions, state.timers, state.settings, state.projects, query, now]);
  const edges = useMemo(() => chartEdges(from, to), [from, to]);
  const values = useMemo(() => bucketize(inRange, edges), [inRange, edges]);
  const openRecords = (start = from, end = to, project?: string) => {
    setQuery({ range: 'custom', from: toDateInput(start), to: toDateInput(addDays(end, -1)), ...(project ? { projects: [project] } : {}) });
    setView('log');
    onOpenRecords();
  };
  const kpis = [
    { label: tr("중복 제외"), value: result.union > 0 ? durationKo(result.union) : tr("0분"), note: result.union === total ? tr("동시에 측정한 시간이 겹치지 않아요") : tr("동시에 켠 타이머의 겹친 시간 제외") },
    { label: tr("완료 집중"), value: tr("{0}회", metrics.completed), note: metrics.partial ? tr("중간에 멈춘 부분 집중 {0}회", metrics.partial) : tr("목표 시간을 끝까지 채운 횟수") },
  ];
  return <div className="record-analysis stats-page">
    {panels.kpis && <div className="kpis">{kpis.map((k) => <div key={k.label} className="kpi"><span className="kpi-label">{k.label}</span><span className="kpi-value">{k.value}</span><span className="kpi-note">{k.note}</span></div>)}</div>}
    {result.estimated && <p className="muted">{tr("구간이 없는 과거 기록은 시간에 비례한 추정치예요. 과거 완료 표시가 없는 뽀모도로는 완료한 집중으로 분류해요.")}</p>}
    <div className="stats-grid">
      {panels.charts && <div className="panel"><h2>{query.range === 'day' ? tr("시간대별") : query.range === 'week' ? tr("요일별") : query.range === 'month' ? tr("날짜별") : tr("기간별")}</h2>
        {query.range === 'day' ? <HourChart sessions={inRange} from={from} now={now} />
          : query.range === 'month' ? <MonthCalendar from={from} perDay={values} goalForDay={(day) => goalAt(state, day) * MIN} now={now} onSelect={(day) => openRecords(day, addDays(day, 1))} />
          : <BarChart values={values} labels={edges.slice(0, -1).map((at) => bucketLabel(at, query.range === 'week'))} accessibleLabels={edges.slice(0, -1).map(dateLabel)}
            current={currentBucket(edges, now)} format={hm} gap={barGap(values.length)} onSelect={(index) => openRecords(edges[index], edges[index + 1])} />}
        <p className="muted">{query.range !== 'day' ? tr("막대나 날짜를 누르면 그날의 상세 기록으로 바로 이동해요.") : tr("오늘 시간대별로 얼마나 집중했는지 보여줘요.")}</p>
      </div>}
      {panels.breakdown && <div className="panel"><h2>{tr("프로젝트별")}</h2><ProjectBreakdown sessions={inRange} from={from} to={to} total={total} onOpenRecords={onOpenRecords} /><KindBreakdown sessions={inRange} from={from} to={to} total={total} /></div>}
    </div>
    {panels.insights && <InsightsPanel sessions={inRange} streakSessions={streakSessions} scope={{ from, to }} now={now} />}
    <div className="stats-footer">
      <PanelOptions keys={['kpis', 'charts', 'breakdown', 'insights']} />
    </div>
  </div>;
}

/** 주간은 요일, 그 밖에는 '11/2'처럼 짧게 적어 좁은 칸에서 '11-0'으로 잘리지 않게 한다. */
function bucketLabel(at: number, week: boolean): string {
  const date = new Date(at);
  return week ? weekdayLabel(date.getDay()) : `${date.getMonth() + 1}/${date.getDate()}`;
}

/** 막대가 많을수록 간격을 줄여 300px 창에서도 막대 폭이 0으로 무너지지 않게 한다. */
function barGap(count: number): number {
  return count > 31 ? 1 : count > 14 ? 2 : count > 7 ? 4 : 14;
}

function BarChart({
  values,
  labels,
  accessibleLabels = labels,
  current,
  goal,
  format,
  gap,
  onSelect,
}: {
  values: number[];
  labels: string[];
  accessibleLabels?: string[];
  current: number;
  goal?: number;
  format: (v: number) => string;
  gap: number;
  onSelect?: (index: number) => void;
}) {
  useLocale();
  const peak = Math.max(...values, goal ?? 0, 2 * MIN);
  const max = peak * 1.18;
  // 막대가 많으면 값 글자가 서로 겹치므로 가장 큰 막대와 현재 막대 값만 남긴다(좁은 칸에서는 CSS가 나머지를 숨긴다)
  const peakIndex = values.indexOf(Math.max(...values));
  const keyValue = (i: number) => i === current || i === peakIndex;
  const valueVisible = (i: number) => values.length <= 12 || keyValue(i);
  const empty = values.every((v) => v < MIN);
  // 세로축 숫자 폭을 가장 긴 눈금 글자에 맞춘다
  const axisText = [format(peak * 0.5), format(peak)].reduce((width, text) => Math.max(width, text.length), 1);
  const style = { '--gap': `${gap}px`, '--axis': `${Math.min(52, Math.max(28, axisText * 6.5 + 6))}px` } as CSSProperties;
  return (
    <div className="chart-wrap" style={style} data-density={values.length > 14 ? 'dense' : values.length > 7 ? 'many' : undefined}>
      <div className="chart" role={onSelect ? 'group' : 'img'} aria-label={accessibleLabels.map((l, i) => `${l} ${durationKo(values[i])}`).join(', ')}>
        {empty && <p className="chart-empty" aria-hidden="true">{tr("이 기간에는 기록이 없어요.")}</p>}
        {[0, 0.5, 1].map((t) => (
          <div key={t} className="grid-line" style={{ bottom: `${(t * peak * 100) / max}%` }}>
            <span>{t === 0 ? '0' : format(peak * t)}</span>
          </div>
        ))}
        {goal !== undefined && goal > 0 && (
          <div className="goal-line" style={{ bottom: `${(goal * 100) / max}%` }}>
            <span>{tr("목표")}</span>
          </div>
        )}
        <div className="bars">
          {values.map((v, i) => (
            <div key={i} className="bar-col" data-tip={`${accessibleLabels[i]} · ${durationKo(v)}`}>
              {onSelect && <button className="chart-records" aria-label={tr("{0} 원본 기록 보기", accessibleLabels[i])} onClick={() => onSelect(i)} />}
              {valueVisible(i) && v >= MIN && <span className={'bar-val' + (i === current ? ' cur' : '') + (keyValue(i) ? '' : ' minor')}>{format(v)}</span>}
              <span
                className={'bar-fill' + (i === current ? ' cur' : '') + (v < MIN ? ' empty' : '')}
                style={v >= MIN ? { height: `${(v * 100) / max}%` } : undefined}
              />
            </div>
          ))}
        </div>
      </div>
      <div className="x-labels">
        {labels.map((l, i) => (
          <span key={i} className={i === current ? 'cur' : ''}>
            {l}
          </span>
        ))}
      </div>
    </div>
  );
}

function HourChart({ sessions, from, now }: { sessions: Session[]; from: number; now: number }) {
  useLocale();
  const { edges, labels, hours: localHours } = localHourBuckets(from);
  const perHour = bucketize(sessions, edges);
  const active = perHour.map((v, h) => (v > 0 ? h : -1)).filter((h) => h >= 0);
  const currentIndex = currentBucket(edges, now);
  if (currentIndex >= 0) active.push(currentIndex);
  active.sort((a, b) => a - b);
  const morning = Math.max(0, localHours.indexOf(8));
  const evening = Math.max(morning, localHours.lastIndexOf(19));
  const first = Math.min(morning, active.length ? active[0] : morning);
  const last = Math.max(evening, active.length ? active[active.length - 1] : evening);
  const hours = perHour.slice(first, last + 1);
  const current = currentIndex - first;
  return (
    <BarChart
      values={hours}
      labels={labels.slice(first, last + 1).map((label, i) => localHours[first + i] % 3 === 0 ? label : '')}
      accessibleLabels={labels.slice(first, last + 1)}
      current={current}
      format={(v) => tr("{0}분", Math.round(v / MIN))}
      gap={4}
    />
  );
}

function heatLevel(v: number, goal: number): number {
  if (v < MIN) return 0;
  const r = goal > 0 ? v / goal : 1;
  return r < 0.25 ? 1 : r < 0.5 ? 2 : r < 1 ? 3 : 4;
}

function MonthCalendar({ from, perDay, goalForDay, now, onSelect }: { from: number; perDay: number[]; goalForDay: (day: number) => number; now: number; onSelect: (day: number) => void }) {
  useLocale();
  const offset = (new Date(from).getDay() + 6) % 7;
  return (
    <div className="cal-wrap">
      <div className="cal">
        {WEEK_LABELS.map((day) => (
          <span key={`weekday-${day}`} className="cal-h">
            {weekdayLabel(day)}
          </span>
        ))}
        {Array.from({ length: offset }, (_, i) => (
          <span key={`e${i}`} className="cal-cell out" aria-hidden="true" />
        ))}
        {perDay.map((v, i) => {
          const ts = addDays(from, i);
          return (
            <button
              type="button"
              key={i}
              className={`cal-cell l${heatLevel(v, goalForDay(ts))}${sameDay(ts, now) ? ' today' : ''}`}
              data-tip={tr("{0}일 · {1}", i + 1, durationKo(v))}
              aria-label={tr("{0} · {1} · 원본 기록 보기", dateLabel(ts), durationKo(v))}
              onClick={() => onSelect(ts)}
            >
              <span className="cal-d">{i + 1}</span>
              <span className="cal-v">{v >= MIN ? hm(v) : ''}</span>
            </button>
          );
        })}
      </div>
      <div className="legend" aria-hidden="true">
        <span>{tr("적음")}</span>
        {[1, 2, 3, 4].map((l) => (
          <span key={l} className={`legend-swatch l${l}`} />
        ))}
        <span>{tr("목표 이상")}</span>
      </div>
    </div>
  );
}

function ProjectBreakdown({ sessions, from, to, total, onOpenRecords }: { sessions: Session[]; from: number; to: number; total: number; onOpenRecords: () => void }) {
  useLocale();
  const { state, setQuery, setView } = useStore();
  const totals = useMemo(() => {
    const result = new Map<string, number>();
    for (const session of sessions) result.set(session.projectId, (result.get(session.projectId) ?? 0) + overlapMs(session, from, to));
    return result;
  }, [sessions, from, to]);
  const rows = state.projects
    .map((p) => ({ p, v: totals.get(p.id) ?? 0 }))
    .filter((r) => r.v > 0)
    .sort((a, b) => b.v - a.v);
  if (rows.length === 0) return <p className="muted">{tr("이 기간에는 기록이 없어요.")}</p>;
  return (
    <ul className="breakdown">
      {rows.map(({ p, v }) => (
        <li key={p.id}>
          <span className="dot" style={{ background: p.color }} aria-hidden="true" />
          <button className="bd-name link-btn" onClick={() => { setQuery({ projects: [p.id] }); setView('log'); onOpenRecords(); }}>{p.name}</button>
          <span className="bd-val">{v < MIN ? durationKo(v) : hm(v)}</span>
          <span className="bd-pct">{total ? Math.round((v / total) * 100) : 0}%</span>
          <span className="bd-bar" aria-hidden="true">
            <span style={{ width: `${total ? (v / total) * 100 : 0}%`, background: p.color }} />
          </span>
        </li>
      ))}
    </ul>
  );
}

function KindBreakdown({ sessions, from, to, total }: { sessions: Session[]; from: number; to: number; total: number }) {
  useLocale();
  const rows = KIND_ORDER.map((k) => ({ k, v: totalIn(sessions.filter((s) => s.kind === k), from, to) })).filter((r) => r.v > 0);
  if (rows.length === 0) return null;
  // 다크 테마에서도 도구끼리 구분되도록 서로 다른 색 계열(강조·하늘·버터·연한 강조)을 쓴다
  const tones = ['var(--accent)', 'var(--sky-text)', 'var(--butter-text)', 'var(--heat2)'];
  return (
    <>
      <h2 className="sub-h">{tr("도구별")}</h2>
      <div className="split" role="img" aria-label={rows.map((r) => `${KIND_LABEL[r.k]} ${Math.round((r.v / total) * 100)}%`).join(', ')}>
        {rows.map((r) => (
          <span key={r.k} style={{ flexGrow: r.v, background: tones[KIND_ORDER.indexOf(r.k)] }} />
        ))}
      </div>
      <ul className="split-legend">
        {rows.map((r) => (
          <li key={r.k}>
            <span className="dot" style={{ background: tones[KIND_ORDER.indexOf(r.k)] }} aria-hidden="true" />
            {KIND_LABEL[r.k]} <b>{r.v < MIN ? durationKo(r.v) : hm(r.v)}</b>
          </li>
        ))}
      </ul>
    </>
  );
}

export const RecordAnalysis = memo(RecordAnalysisContent);
