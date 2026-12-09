import { expect, test } from 'vitest';
import { unionDuration } from '../src/lib/query';
import type { Session } from '../src/state/types';

test('overlapping historical densities remain exact at large scale', () => {
  const rows: Session[] = Array.from({ length: 20_000 }, (_, i) => ({ id: String(i), name: '과거 기록', projectId: 'p-dev',
    kind: 'manual', start: 0, end: 60_000, duration: i + 1 }));
  const at = performance.now();
  expect(unionDuration(rows)).toBe(20_000);
  console.log(`20,000 overlapping legacy records: ${(performance.now() - at).toFixed(1)}ms`);
});

test('weighted interval union agrees with an independent boundary integration', () => {
  const rows: Session[] = Array.from({ length: 150 }, (_, i) => {
    const start = i * 137 % 1000, end = start + 1 + i * 83 % 500;
    return { id: String(i), name: '작업', projectId: 'p-dev', kind: 'manual', start, end, duration: (end - start) * ((i % 19 + 1) / 20) };
  });
  const boundaries = [...new Set(rows.flatMap(row => [row.start, row.end]))].sort((a, b) => a - b);
  const expected = boundaries.slice(1).reduce((sum, end, i) => {
    const start = boundaries[i];
    const highest = Math.max(0, ...rows.filter(row => row.start <= start && row.end >= end).map(row => row.duration / (row.end - row.start)));
    return sum + (end - start) * highest;
  }, 0);
  expect(unionDuration(rows)).toBeCloseTo(expected, 8);
  expect(unionDuration([...rows].reverse())).toBeCloseTo(expected, 8);
});
