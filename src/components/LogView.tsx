import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { focusDialogOpener } from '../lib/dialogFocus';
import { addDays, dateLabel, durationKo, startOfDay, timeOfDay, toDateInput } from '../lib/time';
import { EMPTY_QUERY, previousBounds, querySessions } from '../lib/query';
import { overlapMs } from '../state/selectors';
import { useDataView as useStore } from '../state/store';
import type { Session } from '../state/types';
import { DateField } from './DateField';
import { SessionDialog } from './Dialog';
import { Icon } from './Icon';
import { Character } from './Character';
import { Timeline } from './Timeline';
import { QueryFilters, ReportPeriod } from './QueryFilters';
import { ReportExports } from './ReportExports';
import { RecordSummary } from './RecordSummary';
import { RecordPagination } from './RecordPagination';
import { RecordAnalysis } from './StatsView';
import './RecordsView.css';

function LogViewContent() {
  useLocale();
  const { state, query, setQuery, dispatch, savedToast, todayStart: today, minuteNow } = useStore();
  const [liveNow, setLiveNow] = useState(() => Date.now());
  useEffect(() => {
    if (!query.includeLive) return;
    setLiveNow(Date.now());
    const timer = window.setInterval(() => setLiveNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [query.includeLive, state.timers]);
  const latestSessionEnd = useMemo(() => {
    const wallNow = Date.now();
    let latest = 0;
    for (const s of state.sessions) {
      const capped = Math.min(s.end, wallNow);
      if (capped > latest) latest = capped;
    }
    return latest;
  }, [state.sessions, minuteNow]);
  const now = Math.max(minuteNow, latestSessionEnd, query.includeLive ? liveNow : 0);
  const [adding, setAdding] = useState<{ start?: number; duration?: number } | null>(null);
  const [editing, setEditing] = useState<Session | null>(null);
  const [mode, setMode] = useState<'list' | 'timeline'>('list');
  const [timelineDate, setTimelineDate] = useState(() => toDateInput(today));
  const [page, setPage] = useState(0);
  const [analysisOpen, setAnalysisOpen] = useState(false);
  const recordHeading = useRef<HTMLHeadingElement>(null);
  const firstGroup = useRef<HTMLHeadingElement>(null);
  const result = useMemo(() => querySessions(state, query, now), [state.sessions, state.timers, state.settings, state.projects, query, now]);
  const previous = useMemo(() => query.compare ? querySessions(state, query, now, previousBounds(query, result.from, result.to)) : null, [state.sessions, state.timers, state.settings, state.projects, query, now, result.from, result.to]);
  const { sessions: filtered, from, to, total } = result;
  useEffect(() => setPage(0), [query]);
  useEffect(() => {
    const target = today >= from && today < to ? today : from;
    setTimelineDate(toDateInput(target));
  }, [from, to, today]);
  const timelineDay = useMemo(() => timelineDate ? new Date(`${timelineDate}T00:00`).getTime() : today, [timelineDate, today]);
  const timelineSessions = useMemo(() => mode === 'timeline' ? querySessions(state, query, now, { from: timelineDay, to: addDays(timelineDay, 1) }).scoped : [], [mode, state.sessions, state.timers, state.settings, state.projects, query, now, timelineDay]);
  const sorted = useMemo(() => [...filtered].sort((a, b) => b.end - a.end), [filtered]);
  const pages = Math.max(1, Math.ceil(sorted.length / 50));
  const current = Math.min(page, pages - 1);
  const dayTotals = useMemo(() => {
    const totals = new Map<number, number>();
    for (const session of sorted) {
      const day = startOfDay(session.end);
      totals.set(day, (totals.get(day) ?? 0) + overlapMs(session, from, to));
    }
    return totals;
  }, [sorted, from, to]);
  const groups = useMemo(() => {
    const out: { day: number; items: Session[]; total: number }[] = [];
    for (const s of sorted.slice(current * 50, (current + 1) * 50)) {
      const day = startOfDay(s.end);
      let group = out[out.length - 1];
      if (!group || group.day !== day) { group = { day, items: [], total: dayTotals.get(day) ?? 0 }; out.push(group); }
      group.items.push(s);
    }
    return out;
  }, [sorted, current, dayTotals]);
  const projects = useMemo(() => new Map(state.projects.map((p) => [p.id, p])), [state.projects]);
  const changePage = (next: number) => {
    setPage(next);
    requestAnimationFrame(() => {
      firstGroup.current?.focus({ preventScroll: true });
      firstGroup.current?.scrollIntoView({ block: 'start' });
    });
  };
  const remove = (session: Session) => {
    if (!dispatch({ type: 'removeSession', id: session.id })) return;
    void savedToast(tr("기록을 지웠어요"), { label: tr("되돌리기"), run: () => dispatch({ type: 'addSession', session }) });
  };
  return <section className="card page log-page records-page" aria-labelledby="log-h">
    <div className="page-head"><div><h1 id="log-h">{tr("기록")}</h1><p className="muted">{tr("쌓인 시간과 한 일을 한눈에")}</p></div><button className="btn" onClickCapture={focusDialogOpener} onClick={() => setAdding({})}><Icon name="plus" size={13} /> {tr(" 기록 추가")}</button></div>
    <ReportPeriod />
    <RecordSummary result={result} />
    {previous && <p className="report-compare">{tr("이전 기간 {0} · 차이 {1}{2}", durationKo(previous.total), total >= previous.total ? '+' : '−', durationKo(Math.abs(total - previous.total)))}</p>}
    <details className="record-analysis-toggle" open={analysisOpen} onToggle={event => setAnalysisOpen(event.currentTarget.open)}>
      <summary>{tr("자세한 분석")}<span>{tr("날짜별 · 프로젝트별")}</span></summary>
      {analysisOpen && <RecordAnalysis result={result} now={now} onOpenRecords={() => {
        setAnalysisOpen(false); setMode('list');
        requestAnimationFrame(() => { recordHeading.current?.focus({ preventScroll: true }); recordHeading.current?.scrollIntoView({ block: 'start' }); });
      }} />}
    </details>
    <div className="record-list-head"><h2 ref={recordHeading} tabIndex={-1}>{tr("활동 내역")}</h2><details className="record-tools">
      <summary>{tr("보기 방식")}</summary>
      <div className="record-tools-panel">
        <div className="seg" role="group" aria-label={tr("기록 보기 방식")}><button className="seg-btn" aria-pressed={mode === 'list'} onClick={() => setMode('list')}>{tr("목록")}</button><button className="seg-btn" aria-pressed={mode === 'timeline'} onClick={() => setMode('timeline')}>{tr("하루 타임라인")}</button></div>
      </div>
    </details></div>
    <QueryFilters />
    {mode === 'timeline' ? <>
      <label className="field timeline-date">{tr("타임라인 날짜")}<DateField label={tr("타임라인 날짜")} value={timelineDate} onChange={setTimelineDate} /></label>
      {timelineDate ? (
        <Timeline sessions={timelineSessions} projects={state.projects} day={timelineDay} onAdd={(start, duration) => setAdding({ start, duration })} onEdit={(s) => setEditing(state.sessions.find((item) => item.id === s.id) ?? filtered.find((item) => item.id === s.id) ?? null)} />
      ) : (
        <div className="empty-state">
          <Character mood="idle" size={72} />
          <p>{tr("날짜를 고르면 하루 타임라인을 볼 수 있어요.")}</p>
          <button type="button" className="btn" onClick={() => setTimelineDate(toDateInput(today))}>{tr("오늘 보기")}</button>
        </div>
      )}
    </> : <>
      {!groups.length ? <div className="empty-state"><Character mood="sleepy" size={72} /><p>{state.sessions.length ? tr("이 기간에는 조건에 맞는 기록이 없어요.") : tr("아직 기록이 없어요. 타이머로 첫 작업을 남겨 보세요.")}</p>
        {state.sessions.length > 0 && <button className="btn" onClick={() => setQuery(EMPTY_QUERY)}>{tr("전체 기록 보기")}</button>}
      </div> : groups.map((g, index) => <div className="day-group" key={g.day}>
        <h2 ref={index === 0 ? firstGroup : undefined} tabIndex={-1}><span>{g.day === today ? tr("오늘 · ") : g.day === addDays(today, -1) ? tr("어제 · ") : ''}{dateLabel(g.day)}</span><span className="num">{durationKo(g.total)}</span></h2>
        <ul className="log-list">{g.items.map((s) => {
          const project = projects.get(s.projectId), provisional = s.id.startsWith('live-');
          return <li key={s.id} className="log-row">
            <button className="record-entry" disabled={provisional} aria-label={tr("{0} 기록 편집", s.name)} onClickCapture={focusDialogOpener} onClick={() => setEditing(s)}>
            <span className="log-name"><span className="dot" style={{ background: project?.color }} /><span className="txt">{s.name}{provisional ? tr(" · 미확정") : ''}</span></span>
            <span className="log-meta">{project?.name} · <span className="num">{timeOfDay(s.start)}–{timeOfDay(s.end)}</span></span>
            {s.note && <span className="log-note" title={s.note}>{s.note}</span>}
            <span className="log-dur">{durationKo(overlapMs(s, from, to))}{overlapMs(s, from, to) !== s.duration && <small>{tr("전체 {0}", durationKo(s.duration))}</small>}</span>
            </button>
            <button className="icon-btn record-delete" disabled={provisional} aria-label={tr("{0} 기록 지우기", s.name)} onClick={() => remove(s)}><Icon name="trash" size={14} /></button>
          </li>;
        })}</ul>
      </div>)}
      {pages > 1 && <RecordPagination current={current} pages={pages} onChange={changePage} />}
      <details className="log-help"><summary>{tr("시간은 어떻게 계산하나요?")}</summary><p>{tr("기록을 누르면 내용을 수정할 수 있어요. 종료 날짜로 묶으며 행과 묶음 합계는 선택 기간 내 시간이에요. 한 번에 50개씩 보여줘요. 미확정 작업은 타이머에서 수정할 수 있어요.")}</p>{result.estimated && <p>{tr("실제 구간이 없는 과거 기록은 기간에 비례해 시간을 계산해요.")}</p>}</details>
    </>}
    <ReportExports sessions={filtered} from={from} to={to} />
    {adding && <SessionDialog initialStart={adding.start} initialDuration={adding.duration} onClose={() => setAdding(null)} />}
    {editing && <SessionDialog session={editing} onClose={() => setEditing(null)} />}
  </section>;
}

export const LogView = memo(LogViewContent);
