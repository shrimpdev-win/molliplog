import { tr } from '../i18n';
import { HOUR, addDays, pad, startOfDay } from './time';

/** Advance by elapsed hours and stop at the next local midnight, including DST days. */
export function localHourBuckets(day: number): { edges: number[]; labels: string[]; hours: number[] } {
  const from = startOfDay(day);
  const to = addDays(from, 1);
  const edges = [from];
  while (edges[edges.length - 1] < to) edges.push(Math.min(to, edges[edges.length - 1] + HOUR));
  const dates = edges.slice(0, -1).map((timestamp) => new Date(timestamp));
  const clockLabels = dates.map((date) => date.getMinutes() === 0
    ? tr("{0}시", date.getHours()) : `${date.getHours()}:${pad(date.getMinutes())}`);
  const labels = clockLabels.map((label, index) => {
    if (clockLabels.indexOf(label) === clockLabels.lastIndexOf(label)) return label;
    const offset = -dates[index].getTimezoneOffset();
    const sign = offset < 0 ? '-' : '+';
    const absolute = Math.abs(offset);
    return `${label} (UTC${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)})`;
  });
  return { edges, labels, hours: dates.map((date) => date.getHours()) };
}

export function currentBucket(edges: number[], now: number): number {
  return edges.findIndex((edge, index) => index < edges.length - 1 && now >= edge && now < edges[index + 1]);
}
