import { tr, getIntlLocale, getLocale } from '../i18n';
export const SEC = 1000;
export const MIN = 60 * SEC;
export const HOUR = 60 * MIN;

const weekdaysByLocale = new Map<string, string[]>();
export function weekdayLabel(day: number): string {
  const locale = getIntlLocale();
  let labels = weekdaysByLocale.get(locale);
  if (!labels) {
    const format = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
    labels = Array.from({ length: 7 }, (_, index) => format.format(Date.UTC(2024, 0, 7 + index)));
    weekdaysByLocale.set(locale, labels);
  }
  return labels[day];
}

export const pad = (n: number): string => String(n).padStart(2, '0');

function hms(totalSec: number): string {
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** 남은 시간: 1초라도 남으면 00:01 로 보이도록 올림 */
export function countdownClock(ms: number): string {
  return hms(Math.max(0, Math.ceil(ms / SEC)));
}

/** 흐른 시간: 내림 */
export function elapsedClock(ms: number): string {
  return hms(Math.max(0, Math.floor(ms / SEC)));
}

/** 5:58 처럼 시:분 */
export function hm(ms: number): string {
  const totalMin = Math.floor(Math.max(0, ms) / MIN);
  return `${Math.floor(totalMin / 60)}:${pad(totalMin % 60)}`;
}

/** 5시간 58분 · 45분 · 1분 미만 */
export function durationKo(ms: number): string {
  const totalMin = Math.floor(Math.max(0, ms) / MIN);
  if (totalMin < 1) return tr("1분 미만");
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return tr("{0}분", m);
  return m === 0 ? tr("{0}시간", h) : tr("{0}시간 {1}분", h, m);
}

export function timeOfDay(ts: number): string {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function startOfDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function addDays(ts: number, n: number): number {
  const d = new Date(ts);
  d.setDate(d.getDate() + n);
  if (n < 0 && d.getTime() >= ts) {
    // Moving back across a skipped civil date can normalize to the starting day.
    d.setDate(d.getDate() + n - 1);
  }
  // A day that started at 01:00 still ends at the next day's own midnight.
  if (ts === startOfDay(ts)) d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 그 주 월요일 0시 */
export function startOfWeek(ts: number): number {
  const d = new Date(startOfDay(ts));
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return startOfDay(d.getTime());
}

export function startOfMonth(ts: number): number {
  const d = new Date(startOfDay(ts));
  d.setDate(1);
  return startOfDay(d.getTime());
}

export function addMonths(ts: number, n: number): number {
  const d = new Date(startOfMonth(ts));
  d.setMonth(d.getMonth() + n);
  return startOfDay(d.getTime());
}

export function sameDay(a: number, b: number): boolean {
  return startOfDay(a) === startOfDay(b);
}

export function dateLabel(ts: number): string {
  const d = new Date(ts);
  if (getLocale() === 'ko') return `${d.getMonth() + 1}월 ${d.getDate()}일 ${weekdayLabel(d.getDay())}요일`;
  return new Intl.DateTimeFormat(getIntlLocale(), { month: 'short', day: 'numeric', weekday: 'long' }).format(d);
}

export function shortDate(ts: number): string {
  const d = new Date(ts);
  if (getLocale() === 'ko') return `${d.getMonth() + 1}월 ${d.getDate()}일`;
  return new Intl.DateTimeFormat(getIntlLocale(), { month: 'short', day: 'numeric' }).format(d);
}

/** <input type="date"> 값 */
export function toDateInput(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** <input type="time"> 값 */
export function toTimeInput(ts: number): string {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
