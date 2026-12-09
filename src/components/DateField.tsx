import { tr, getIntlLocale, getLocale } from '../i18n';
import { useLocale } from '../i18n/react';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { weekdayLabel, dateLabel, addDays, addMonths, pad, sameDay, startOfDay, startOfMonth, toDateInput } from '../lib/time';
import { Icon, type IconName } from './Icon';
import { Popover, isTouchUi, useToggleTrigger, type CloseReason } from './Popover';

const WEEK = [1, 2, 3, 4, 5, 6, 0];
const HOURS = Array.from({ length: 24 }, (_, i) => i);
const MINUTES = Array.from({ length: 60 }, (_, i) => i);

/** 'YYYY-MM-DD' → 그날 0시. 비었거나 이상하면 null */
function parseDay(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const time = new Date(`${value}T00:00:00`).getTime();
  return Number.isFinite(time) ? time : null;
}

/** 같은 날짜로 몇 달 옮긴다. 31일 → 다음 달 말일처럼 넘치지 않게 */
function shiftMonth(day: number, months: number): number {
  const d = new Date(day);
  const target = new Date(addMonths(day, months));
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(d.getDate(), last));
  return startOfDay(target.getTime());
}

/** '2026-10-27' → '10월 27일 (화)'. 올해가 아니면 연도도 붙인다 */
function dayText(value: string): string {
  const day = parseDay(value);
  if (day === null) return '';
  const d = new Date(day);
  if (getLocale() !== 'ko') return new Intl.DateTimeFormat(getIntlLocale(), {
    year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric', month: 'short', day: 'numeric', weekday: 'short',
  }).format(d);
  const year = d.getFullYear() === new Date().getFullYear() ? '' : tr("{0}년 ", d.getFullYear());
  return `${year}${d.getMonth() + 1}월 ${d.getDate()}일 (${weekdayLabel(d.getDay())})`;
}

/**
 * 날짜 · 시간 칸이 같이 쓰는 틀. 기본 입력 칸은 값 · 이름표 · 키보드 입력을 위해 남기고,
 * 평소에는 그 위에 읽기 좋은 글자(10월 27일 (화))를 보여 준다. 누르면 직접 그린 판을 연다.
 */
function PickerField({
  icon,
  className,
  text,
  placeholder,
  open,
  setOpen,
  children,
  popover,
}: {
  icon: IconName;
  className: string;
  /** 칸에 보여 줄 글자. 비었으면 placeholder */
  text: string;
  placeholder: string;
  open: boolean;
  setOpen: (update: (open: boolean) => boolean) => void;
  children: ReactNode;
  popover: (anchor: RefObject<HTMLSpanElement | null>) => ReactNode;
}) {
  useLocale();
  const wrapRef = useRef<HTMLSpanElement>(null);
  const trigger = useToggleTrigger(() => setOpen((o) => !o));
  return (
    <span
      ref={wrapRef}
      className={'picker-field ' + className + (text ? '' : ' empty')}
      data-open={open || undefined}
      {...trigger}
    >
      <Icon name={icon} size={16} strokeWidth={2.2} />
      <span className="field-box">
        {children}
        <span className="field-display" aria-hidden="true">
          {text || placeholder}
        </span>
      </span>
      {open && popover(wrapRef)}
    </span>
  );
}

const opensPicker = (e: KeyboardEvent) => e.key === 'F4' || e.key === ' ' || (e.altKey && e.key === 'ArrowDown');

/** 날짜 칸. 누르면 몰리 색 달력이 뜬다. 값은 <input type="date"> 와 같은 'YYYY-MM-DD' */
export function DateField({
  id,
  value,
  onChange,
  label,
  required,
  clearable = false,
  placeholder = tr("날짜 고르기"),
  className = '',
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  label?: string;
  required?: boolean;
  /** 비워 둘 수 있는 칸(검색 필터 등)이면 달력에 '지우기'를 둔다 */
  clearable?: boolean;
  placeholder?: string;
  className?: string;
}) {
  useLocale();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const close = (reason: CloseReason | 'pick') => {
    setOpen(false);
    if ((reason === 'escape' || reason === 'pick') && !isTouchUi()) inputRef.current?.focus({ preventScroll: true });
  };
  return (
    <PickerField
      icon="calendar"
      className={'date-field ' + className}
      text={dayText(value)}
      placeholder={placeholder}
      open={open}
      setOpen={setOpen}
      popover={(anchor) => (
        <Popover anchor={anchor} onClose={close} role="dialog" label={label ? tr("{0} 달력", label) : tr("달력")} className="cal-pop">
          <Calendar
            value={value}
            clearable={clearable && Boolean(value)}
            onPick={(next) => {
              close('pick');
              if (next !== value) onChange(next);
            }}
          />
        </Popover>
      )}
    >
      <input
        ref={inputRef}
        id={id}
        type="date"
        aria-label={label}
        aria-haspopup="dialog"
        value={value}
        required={required}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (!opensPicker(e)) return;
          e.preventDefault();
          setOpen(() => true);
        }}
      />
    </PickerField>
  );
}

function Calendar({ value, clearable, onPick }: { value: string; clearable: boolean; onPick: (value: string) => void }) {
  useLocale();
  const today = startOfDay(Date.now());
  const selected = parseDay(value);
  const [cursor, setCursor] = useState(() => selected ?? today);
  const [month, setMonth] = useState(() => startOfMonth(selected ?? today));
  const gridRef = useRef<HTMLDivElement>(null);
  const focusCursor = useRef(true);

  useEffect(() => {
    if (!focusCursor.current) return;
    focusCursor.current = false;
    gridRef.current?.querySelector<HTMLButtonElement>(`[data-day="${toDateInput(cursor)}"]`)?.focus({ preventScroll: true });
  }, [cursor, month]);

  const go = (day: number) => {
    focusCursor.current = true;
    setCursor(day);
    if (startOfMonth(day) !== month) setMonth(startOfMonth(day));
  };
  const flip = (months: number) => {
    setMonth(addMonths(month, months));
    setCursor(shiftMonth(cursor, months));
  };

  const first = new Date(month);
  const offset = (first.getDay() + 6) % 7;
  const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const cells = Array.from({ length: Math.ceil((offset + days) / 7) * 7 }, (_, i) => startOfDay(addDays(month, i - offset)));
  const title = new Intl.DateTimeFormat(getIntlLocale(), { year: 'numeric', month: 'long' }).format(first);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const weekday = (new Date(cursor).getDay() + 6) % 7;
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    let next: number | null = null;
    if (e.key in step) next = addDays(cursor, step[e.key]);
    else if (e.key === 'Home') next = addDays(cursor, -weekday);
    else if (e.key === 'End') next = addDays(cursor, 6 - weekday);
    else if (e.key === 'PageUp' || e.key === 'PageDown') next = shiftMonth(cursor, (e.key === 'PageUp' ? -1 : 1) * (e.shiftKey ? 12 : 1));
    if (next === null) return;
    e.preventDefault();
    go(startOfDay(next));
  };

  return (
    <div className="cal-panel">
      <div className="cal-head">
        <button type="button" className="icon-btn" aria-label={tr("이전 달")} onClick={() => flip(-1)}>
          <Icon name="chevronLeft" size={15} strokeWidth={2.6} />
        </button>
        <strong className="cal-title" aria-live="polite">
          {title}
        </strong>
        <button type="button" className="icon-btn" aria-label={tr("다음 달")} onClick={() => flip(1)}>
          <Icon name="chevronRight" size={15} strokeWidth={2.6} />
        </button>
      </div>
      <div className="cal-week" aria-hidden="true">
        {WEEK.map((day, i) => (
          <span key={day} className={i === 5 ? 'sat' : i === 6 ? 'sun' : undefined}>
            {weekdayLabel(day)}
          </span>
        ))}
      </div>
      <div className="cal-grid" ref={gridRef} role="group" aria-label={title} onKeyDown={onKeyDown}>
        {cells.map((day) => {
          const d = new Date(day);
          const weekday = (d.getDay() + 6) % 7;
          const isSelected = selected !== null && sameDay(day, selected);
          const isToday = sameDay(day, today);
          return (
            <button
              key={day}
              type="button"
              data-day={toDateInput(day)}
              tabIndex={sameDay(day, cursor) ? 0 : -1}
              className={
                'cal-day' +
                (startOfMonth(day) !== month ? ' outside' : '') +
                (isToday ? ' today' : '') +
                (isSelected ? ' selected' : '') +
                (weekday === 5 ? ' sat' : weekday === 6 ? ' sun' : '')
              }
              aria-label={dateLabel(d.getTime()) + (isToday ? tr(" (오늘)") : '')}
              aria-pressed={isSelected}
              onClick={() => onPick(toDateInput(day))}
            >
              {d.getDate()}
            </button>
          );
        })}
      </div>
      <div className="cal-foot">
        <button type="button" className="link-btn" onClick={() => onPick(toDateInput(today))}>
          {tr("오늘")}</button>
        {clearable && (
          <button type="button" className="link-btn" onClick={() => onPick('')}>
            {tr("지우기")}</button>
        )}
      </div>
    </div>
  );
}

/** 시간 칸. 누르면 시 · 분을 고르는 두 줄 판이 뜬다. 값은 'HH:MM' */
export function TimeField({
  id,
  value,
  onChange,
  label,
  required,
  className = '',
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  label?: string;
  required?: boolean;
  className?: string;
}) {
  useLocale();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const close = (reason: CloseReason | 'pick') => {
    setOpen(false);
    if ((reason === 'escape' || reason === 'pick') && !isTouchUi()) inputRef.current?.focus({ preventScroll: true });
  };
  return (
    <PickerField
      icon="clock"
      className={'time-field ' + className}
      text={/^\d{2}:\d{2}/.test(value) ? value.slice(0, 5) : ''}
      placeholder={tr("시간 고르기")}
      open={open}
      setOpen={setOpen}
      popover={(anchor) => (
        <Popover anchor={anchor} onClose={close} role="dialog" label={label ? tr("{0} 시간 고르기", label) : tr("시간 고르기")} className="time-pop">
          <TimePicker value={value} onChange={onChange} onDone={() => close('pick')} />
        </Popover>
      )}
    >
      <input
        ref={inputRef}
        id={id}
        type="time"
        aria-label={label}
        aria-haspopup="dialog"
        value={value}
        required={required}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (!opensPicker(e)) return;
          e.preventDefault();
          setOpen(() => true);
        }}
      />
    </PickerField>
  );
}

function TimePicker({ value, onChange, onDone }: { value: string; onChange: (value: string) => void; onDone: () => void }) {
  useLocale();
  const match = /^(\d{2}):(\d{2})/.exec(value);
  const hour = match ? Number(match[1]) : 9;
  const minute = match ? Number(match[2]) : 0;
  const minutesRef = useRef<HTMLDivElement>(null);
  return (
    <div className="time-panel">
      <div className="time-columns">
        <TimeColumn
          label={tr("시")}
          items={HOURS}
          value={hour}
          autoFocus
          onPick={(h) => {
            onChange(`${pad(h)}:${pad(minute)}`);
            minutesRef.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true });
          }}
        />
        <TimeColumn
          ref={minutesRef}
          label={tr("분")}
          items={MINUTES}
          value={minute}
          onPick={(m) => {
            onChange(`${pad(hour)}:${pad(m)}`);
            onDone();
          }}
        />
      </div>
      <div className="time-foot">
        <button type="button" className="btn small accent" onClick={onDone}>
          {tr("확인")}
        </button>
      </div>
    </div>
  );
}

function TimeColumn({
  label,
  items,
  value,
  onPick,
  autoFocus = false,
  ref,
}: {
  label: string;
  items: number[];
  value: number;
  onPick: (value: number) => void;
  autoFocus?: boolean;
  ref?: RefObject<HTMLDivElement | null>;
}) {
  useLocale();
  const ownRef = useRef<HTMLDivElement>(null);
  const listRef = ref ?? ownRef;
  const [cursor, setCursor] = useState(value);

  // 열 때 한 번: 고른 값이 가운데 오게 스크롤한다
  useEffect(() => {
    const list = listRef.current;
    const item = list?.querySelector<HTMLElement>(`[data-value="${value}"]`);
    if (!list || !item) return;
    list.scrollTop = item.offsetTop - list.clientHeight / 2 + item.offsetHeight / 2;
    if (autoFocus) item.focus({ preventScroll: true });
  }, []);

  const focusItem = (next: number) => {
    const clamped = Math.max(items[0], Math.min(items[items.length - 1], next));
    setCursor(clamped);
    const item = listRef.current?.querySelector<HTMLElement>(`[data-value="${clamped}"]`);
    item?.focus({ preventScroll: true });
    item?.scrollIntoView({ block: 'nearest' });
  };

  return (
    <div className="time-col">
      <span className="time-col-label" aria-hidden="true">
        {label}
      </span>
      <div
        ref={listRef}
        className="time-list"
        role="listbox"
        aria-label={label}
        onKeyDown={(e) => {
          const step: Record<string, number> = { ArrowUp: -1, ArrowDown: 1, PageUp: -6, PageDown: 6 };
          if (e.key in step) {
            e.preventDefault();
            focusItem(cursor + step[e.key]);
          } else if (e.key === 'Home' || e.key === 'End') {
            e.preventDefault();
            focusItem(e.key === 'Home' ? items[0] : items[items.length - 1]);
          }
        }}
      >
        {items.map((item) => (
          <button
            key={item}
            type="button"
            role="option"
            data-value={item}
            aria-selected={item === value}
            tabIndex={item === cursor ? 0 : -1}
            className={'time-item' + (item === value ? ' selected' : '')}
            onFocus={() => setCursor(item)}
            onClick={() => onPick(item)}
          >
            {pad(item)}
          </button>
        ))}
      </div>
    </div>
  );
}
