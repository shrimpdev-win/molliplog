import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { focusDialogOpener } from '../lib/dialogFocus';
import { localHourBuckets } from '../lib/chart';
import { timelineSegments } from '../lib/log';
import { MIN, addDays, durationKo, startOfDay, timeOfDay } from '../lib/time';
import { rgba } from '../lib/util';
import type { Project, Session } from '../state/types';
import { isTouchUi } from './Popover';

/** 한 시간 칸 높이(px). E2E 지오메트리가 이 값과 58px 왼쪽 여백을 기준으로 한다. */
const HOUR_HEIGHT = 44;
/** 이보다 낮은 기록 블록은 이름 한 줄만 작게 보여 글자가 반쯤 잘리지 않게 한다. */
const SHORT_BLOCK = 24;

export function Timeline({ sessions, projects, day, onAdd, onEdit }: {
  sessions: Session[]; projects: Project[]; day: number;
  onAdd: (start: number, duration: number) => void; onEdit: (session: Session) => void;
}) {
  useLocale();
  const from = startOfDay(day);
  const to = addDays(from, 1);
  const { edges, labels } = localHourBuckets(from);
  const { segments, lanes } = useMemo(() => timelineSegments(sessions, from, to), [sessions, from, to]);
  const colors = useMemo(() => new Map(projects.map((project) => [project.id, project.color])), [projects]);
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(segments.length / 100));
  const current = Math.min(page, pages - 1);
  const [message, setMessage] = useState('');
  const touch = isTouchUi();
  const startRef = useRef<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const position = (timestamp: number) => (timestamp - from) / (to - from) * 100;
  // 하루 24시간 중 0시부터 보이면 기록이 화면 밖에 숨는다. 첫 기록(없으면 오늘은 지금, 다른 날은 오전 8시) 한 시간 전으로 맞춘다
  const firstStart = segments.length ? segments.reduce((min, segment) => Math.min(min, segment.start), Infinity) : null;
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const now = Date.now();
    const focus = firstStart ?? (now >= from && now < to ? now : from + 8 * 60 * MIN);
    const ratio = Math.max(0, (focus - 60 * MIN - from) / (to - from));
    element.scrollTop = ratio * element.scrollHeight;
  }, [from, to, firstStart]);
  const point = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    return Math.min(to, from + Math.round(ratio * (to - from) / (5 * MIN)) * 5 * MIN);
  };
  const create = (start: number, end: number) => {
    const lower = Math.max(from, Math.min(start, end));
    const upper = Math.min(to, Math.max(start, end, lower + 5 * MIN));
    if (upper <= lower || segments.some((segment) => segment.start < upper && segment.end > lower)) {
      setMessage(tr("기록이 없는 빈 시간대를 골라 주세요."));
      return;
    }
    setMessage('');
    onAdd(lower, upper - lower);
  };
  return <section className="timeline-section" aria-label={tr("하루 작업 타임라인")}>
    {/* 터치에서는 드래그로 추가하지 않으므로 눈금 버튼 안내만 보여 준다 */}
    <p className="muted">{touch ? tr("시간 눈금 버튼을 눌러 15분 기록을 추가해요. 기록 블록을 누르면 고칠 수 있어요.") : tr("빈 공간을 드래그하면 기록을 추가해요. 시간 눈금 버튼을 누르면 15분 기록을 추가할 수 있어요.")}</p>
    {pages > 1 && <div className="result-pagination"><button className="btn small" disabled={!current} onClick={() => setPage(current - 1)}>{tr("이전 구간")}</button><span>{tr("구간 {0} / {1} · 한 번에 100개", current + 1, pages)}</span><button className="btn small" disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}>{tr("다음 구간")}</button></div>}
    <p className="sr-only" role="status">{message}</p>
    {message && <p className="muted">{message}</p>}
    <div className="timeline-scroll" ref={scroller}>
    <div className="timeline" tabIndex={-1} style={{ height: `${(edges.length - 1) * HOUR_HEIGHT}px` }}
      onPointerDown={(event) => {
        if (event.button !== 0 || event.pointerType === 'touch' || (event.target as Element).closest('button')) return;
        event.preventDefault();
        const start = point(event);
        startRef.current = start;
        setSelection({ start, end: start });
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (startRef.current !== null) setSelection({ start: startRef.current, end: point(event) });
      }}
      onPointerUp={(event) => {
        if (startRef.current === null) return;
        const start = startRef.current;
        startRef.current = null;
        setSelection(null);
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        focusDialogOpener(event);
        create(start, point(event));
      }}
      onPointerCancel={() => { startRef.current = null; setSelection(null); }}
      onLostPointerCapture={() => { startRef.current = null; setSelection(null); }}>
      {edges.slice(0, -1).map((timestamp, index) => <div key={timestamp} className="timeline-hour" style={{ top: `${position(timestamp)}%` }}>
        <button type="button" aria-label={tr("{0}에 15분 기록 추가", labels[index])} onClickCapture={focusDialogOpener} onClick={() => create(timestamp, timestamp + 15 * MIN)}>{labels[index]}</button>
      </div>)}
      {segments.slice(current * 100, (current + 1) * 100).map((segment, index) => <button key={`${segment.session.id}-${index}`} type="button"
        disabled={segment.session.id.startsWith('live-')}
        className={'timeline-session' + (segment.estimated ? ' estimated' : '') + ((segment.end - segment.start) / (to - from) * (edges.length - 1) * HOUR_HEIGHT < SHORT_BLOCK ? ' short' : '')}
        aria-label={tr("{0} {1}부터 {2}까지{3}", segment.session.name, timeOfDay(segment.start), timeOfDay(segment.end), segment.estimated ? tr(" · 일시정지 위치 미상") : '')}
        data-tip={`${segment.session.name} · ${timeOfDay(segment.start)}–${timeOfDay(segment.end)} · ${durationKo(segment.end - segment.start)}${segment.estimated ? tr(" (과거 기록, 일시정지 위치 미상)") : ''}`}
        style={{ top: `${position(segment.start)}%`, height: `${Math.max(0.4, position(segment.end) - position(segment.start))}%`,
          left: `calc(58px + (100% - 62px) * ${segment.lane / lanes})`, width: `calc((100% - 62px) / ${lanes} - 3px)`,
          borderColor: colors.get(segment.session.projectId), background: rgba(colors.get(segment.session.projectId) ?? '#71717A', 0.18) }}
        onClickCapture={focusDialogOpener} onClick={() => onEdit(segment.session)}>
        {segment.session.name}<span>{timeOfDay(segment.start)}–{timeOfDay(segment.end)}</span>
      </button>)}
      {selection && <span className="timeline-selection" style={{ top: `${position(Math.min(selection.start, selection.end))}%`,
        height: `${Math.max(0.4, Math.abs(position(selection.end) - position(selection.start)))}%` }} />}
    </div>
    </div>
  </section>;
}
