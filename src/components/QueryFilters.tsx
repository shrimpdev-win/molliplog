import { tr, localized } from '../i18n';
import { useLocale } from '../i18n/react';
import { memo, useMemo, useEffect, useId, useRef, useState } from 'react';
import { EMPTY_QUERY, queryBounds, queryCaption, type ReportRange } from '../lib/query';
import { addDays, addMonths, toDateInput } from '../lib/time';
import { KIND_LABEL } from '../state/defaults';
import { useDataView as useStore } from '../state/store';
import type { SessionKind } from '../state/types';
import { DateField } from './DateField';
import { Icon } from './Icon';
import { Select } from './Select';
import { Popover, type CloseReason } from './Popover';
import './QueryFilters.css';

const RANGES: { value: ReportRange; label: string }[] = localized([{ value: 'day', label: '오늘' }, { value: 'week', label: '이번 주' }, { value: 'month', label: '이번 달' }, { value: 'all', label: '전체' }]);

export function ReportPeriod() {
  useLocale();
  const { state, query, setQuery, minuteNow } = useStore();
  const { from, to } = queryBounds(query, state.sessions, minuteNow);
  const shift = (direction: number) => {
    const anchor = query.anchor ? new Date(`${query.anchor}T12:00`).getTime() : minuteNow;
    setQuery({ anchor: toDateInput(query.range === 'month' ? addMonths(anchor, direction) : query.range === 'year' ? addMonths(anchor, 12 * direction) : addDays(anchor, (query.range === 'week' ? 7 : 1) * direction)) });
  };
  return <div className="report-period">
    <div className="seg" role="group" aria-label={tr("기간")}>{RANGES.map((range) => <button key={range.value} className="seg-btn"
      aria-pressed={query.range === range.value && !query.anchor} onClick={() => setQuery({ range: range.value, anchor: '' })}>{range.label}</button>)}</div>
    {!['all', 'custom'].includes(query.range) ? <div className="range-nav">
      <button className="icon-btn" aria-label={tr("이전 기간")} onClick={() => shift(-1)}><Icon name="chevronLeft" size={14} /></button>
      <button className="range-label link-btn" aria-label={tr("현재 기간으로 돌아가기")} onClick={() => setQuery({ anchor: '' })}>{queryCaption(from, to)}</button>
      <button className="icon-btn" aria-label={tr("다음 기간")} onClick={() => shift(1)}><Icon name="chevronRight" size={14} /></button>
    </div> : query.range === 'custom' && <p className="range-label">{queryCaption(from, to)}</p>}
  </div>;
}

function QueryFiltersContent() {
  useLocale();
  const { state, query, setQuery, minuteNow } = useStore();
  const advancedId = useId();
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const { from, to } = queryBounds(query, state.sessions, minuteNow);
  const tagOptions = useMemo(() => advancedOpen ? [...new Set(state.sessions.flatMap((s) => s.tags ?? []))].sort().map((tag) => ({ value: tag, label: `#${tag}` })) : [], [state.sessions, advancedOpen]);
  const toggle = (key: 'projects' | 'kinds' | 'tags', value: string, on: boolean) => setQuery({ [key]: on ? [...query[key], value] : query[key].filter((v) => v !== value) });
  const customRange = query.range === 'custom';
  const active = [
    ...(query.query.trim() ? [tr("검색: {0}", query.query.trim())] : []),
    ...([['projects', tr("프로젝트")], ['kinds', tr("도구")], ['tags', tr("태그")]] as const)
      .filter(([key]) => query[key].length).map(([key, label]) => tr("{0} {1}개", label, query[key].length)),
    ...(customRange ? [query.from || query.to ? queryCaption(from, to) : tr("직접 지정")] : []),
    ...(query.dateBasis === 'start' ? [tr("시작 날짜 기준")] : []),
    ...(query.includeLive ? [tr("미확정 작업 포함")] : []),
    ...(query.compare ? [tr("이전 기간 비교")] : []),
  ];
  const activeCount = Number(Boolean(query.query.trim())) + query.projects.length + query.kinds.length + query.tags.length
    + Number(customRange)
    + Number(query.dateBasis === 'start') + Number(query.includeLive) + Number(query.compare);
  return <div className="report-filters">
    <div className="query-filter-actions">
      <button className="btn small query-advanced-toggle" aria-expanded={advancedOpen} aria-controls={advancedId} onClick={() => setAdvancedOpen((open) => !open)}>{tr("기록 찾기")}{activeCount ? ` · ${activeCount}` : ''}<Icon name="chevronDown" size={14} /></button>
      {!!activeCount && <button className="text-btn" onClick={() => setQuery(customRange ? EMPTY_QUERY : { ...EMPTY_QUERY, range: query.range, anchor: query.anchor })}>{tr("검색 초기화")}</button>}
    </div>
    {!!active.length && <p className="query-active" role="status">{tr("적용 중: {0}", active.join(' · '))}</p>}
    {advancedOpen && <div id={advancedId} className="query-advanced">
    <label className="field log-search">{tr("검색")}<input className="text-input" type="search" aria-label={tr("작업 이름·메모·태그 검색")} placeholder={tr("작업 이름이나 메모로 찾기")} value={query.query} onChange={(e) => setQuery({ query: e.target.value })} /></label>
    <div className="log-filters">
      <FilterPicker label={tr("프로젝트")} selected={query.projects} options={state.projects.map((p) => ({ value: p.id, label: p.name, color: p.color }))} onToggle={(id, on) => toggle('projects', id, on)} />
      <label className="field">{tr("조회 시작일")}<DateField label={tr("조회 시작일")} clearable value={query.range === 'custom' ? query.from : ''} onChange={(value) => setQuery({ range: 'custom', from: value })} /></label>
      <label className="field">{tr("조회 종료일")}<DateField label={tr("조회 종료일")} clearable value={query.range === 'custom' ? query.to : ''} onChange={(value) => setQuery({ range: 'custom', to: value })} /></label>
    </div>
    <details className="query-extra"><summary>{tr("세부 조건")}</summary>
    <div className="log-filters">
      <Select label={tr("기간 더 선택")} value={query.range} onChange={(value) => setQuery({ range: value as ReportRange, anchor: '' })}
        options={[...RANGES, { value: 'year', label: tr("올해") }, { value: 'custom', label: tr("직접 지정") }]} />
      <FilterPicker label={tr("도구")} selected={query.kinds} options={(['pomodoro', 'stopwatch', 'countdown', 'manual'] as SessionKind[]).map((kind) => ({ value: kind, label: KIND_LABEL[kind] }))} onToggle={(id, on) => toggle('kinds', id, on)} />
      <FilterPicker label={tr("태그")} selected={query.tags} options={tagOptions} onToggle={(id, on) => toggle('tags', id, on)} />
    </div>
    <div className="report-options">
      <Select label={tr("날짜 기준")} value={query.dateBasis} onChange={(v) => setQuery({ dateBasis: v as 'overlap' | 'start' })} options={[{ value: 'overlap', label: tr("실제 작업 구간 기준") }, { value: 'start', label: tr("시작 날짜 기준") }]} />
      <label><input type="checkbox" checked={query.includeLive} onChange={(e) => setQuery({ includeLive: e.target.checked })} /> {tr(" 미확정 작업 포함")}</label>
      <label><input type="checkbox" checked={query.compare} onChange={(e) => setQuery({ compare: e.target.checked })} /> {tr(" 이전 기간 비교")}</label>
    </div>
    <p className="muted query-scope">{tr("요약·목록·내보내기에 같은 조건을 적용해요. 동시에 측정한 기록은 각각 합산해요. 날짜는 현재 기기 시간대({0}) 기준이에요.", Intl.DateTimeFormat().resolvedOptions().timeZone)}</p>
    </details>
    </div>}
    {to <= from && <p role="alert">{tr("종료일은 시작일 이후로 골라 주세요.")}</p>}
  </div>;
}

function FilterPicker({ label, options, selected, onToggle }: { label: string; options: { value: string; label: string; color?: string }[]; selected: string[]; onToggle: (value: string, on: boolean) => void }) {
  useLocale();
  const ref = useRef<HTMLDetailsElement>(null);
  const panel = useRef<HTMLFieldSetElement>(null);
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  useEffect(() => {
    if (!open) return;
    (panel.current?.querySelector<HTMLElement>('input, button') ?? panel.current)?.focus({ preventScroll: true });
  }, [open]);
  const close = (reason: CloseReason | 'button') => {
    setOpen(false);
    if (reason === 'escape' || reason === 'button') ref.current?.querySelector('summary')?.focus({ preventScroll: true });
  };
  const filtered = options.filter((o) => o.label.toLocaleLowerCase().includes(search.toLocaleLowerCase()));
  const currentPage = Math.min(page, Math.max(0, Math.ceil(filtered.length / 50) - 1));
  return <details ref={ref} className={'filter-picker' + (selected.length ? ' active' : '')} open={open}>
    <summary aria-controls={open ? panelId : undefined} onClick={(event) => { event.preventDefault(); setOpen((value) => !value); }}>{label}{selected.length ? tr(" {0}개", selected.length) : tr(" 전체")}<Icon name="chevronDown" size={14} /></summary>
    {open && <Popover anchor={ref} onClose={close} className="filter-pop" role="dialog" label={tr("{0} 필터", label)} consumeOutsideClick={false} matchWidth><fieldset ref={panel} id={panelId} className="filter-options" tabIndex={-1}><legend className="sr-only">{tr("{0} 필터", label)}</legend>
      {options.length > 20 && <input type="search" aria-label={tr("{0} 목록 검색", label)} value={search} onChange={(e) => { setSearch(e.target.value); setPage(0); }} />}
      {filtered.slice(currentPage * 50, (currentPage + 1) * 50).map((option) => <label key={option.value}><input type="checkbox" checked={selected.includes(option.value)} onChange={(e) => onToggle(option.value, e.target.checked)} />{option.color && <span className="dot" aria-hidden="true" style={{ background: option.color }} />}{option.label}</label>)}
      {!filtered.length && <p className="muted">{tr("선택할 항목이 없어요.")}</p>}
      {filtered.length > 50 && <div className="btn-row"><button className="btn small" disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>{tr("이전")}</button><button className="btn small" disabled={(currentPage + 1) * 50 >= filtered.length} onClick={() => setPage(currentPage + 1)}>{tr("다음")}</button></div>}
      <button className="btn small filter-close" onClick={() => close('button')}>{tr("닫기")}</button>
    </fieldset></Popover>}
  </details>;
}

export const QueryFilters = memo(QueryFiltersContent);
