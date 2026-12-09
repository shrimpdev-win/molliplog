import { describe, expect, it } from 'vitest';
import { aggregateCsv, sessionsCsv } from '../src/lib/csv';
import { MIN } from '../src/lib/time';
import type { Project, Session } from '../src/state/types';
import { executeDataJob } from '../src/lib/data-work';

const projects: Project[] = [{ id: 'p1', name: '프로젝트', color: '#123456' }];
const start = new Date(2026, 9, 26, 23, 30).getTime();
const session: Session = {
  id: 's1', name: '작업', kind: 'manual', projectId: 'p1',
  start, end: start + 60 * MIN, duration: 60 * MIN,
};

describe('CSV export', () => {
  it('worker CSV preserves quoted Unicode and unlimited scope without obsolete task columns', async () => {
    const blob = await executeDataJob({ kind: 'csv', format: 'sessions', sessions: [{ ...session, name: '설계, "검토"', taskId: 'legacy' }], projects, from: -Infinity, to: Infinity }) as Blob;
    const csv = await blob.text();
    expect(csv).toContain('"설계, ""검토"""');
    expect(csv).not.toContain('task_id');
    expect(csv).not.toContain('legacy');
    expect(csv).toContain('"3600000","3600000"');
    expect(csv.split('\r\n')).toHaveLength(2);
  });
  it('preserves stopwatch lap splits in milliseconds as decimal seconds', () => {
    expect(sessionsCsv([{ ...session, kind: 'stopwatch', laps: [12_345, 40_000] }], projects)).toContain('"1: 12.345s | 2: 27.655s"');
  });
  it('preserves both local dates for work crossing midnight and includes a UTF-8 BOM', () => {
    const csv = sessionsCsv([session], projects);
    expect(csv.startsWith('\uFEFF시작 날짜,시작,종료 날짜,끝')).toBe(true);
    expect(csv).toContain('"2026-10-26","23:30","2026-10-27","00:30","60"');
  });

  it.each(['=1+1', '+1+1', '-1+1', '@SUM(A1)', ' \t=1+1', '\ttext', '\rtext', '\ntext'])(
    'exports formula-like user text as text: %j', (name) => {
      const csv = sessionsCsv([{ ...session, name }], [{ ...projects[0], name }]);
      const escaped = name.replace(/"/g, '""');
      expect(csv).toContain(`"'${escaped}","'${escaped}"`);
    },
  );

  it('escapes comma, quote and newline without corrupting Korean text', () => {
    const csv = sessionsCsv([{ ...session, name: '설계, "검토"\n완료' }], projects);
    expect(csv).toContain('"설계, ""검토""\n완료"');
  });

  it('sorts output chronologically without changing the input', () => {
    const later = { ...session, id: 's2', name: '나중 작업', start: start + 120 * MIN, end: start + 180 * MIN };
    const sessions = [later, session];
    const csv = sessionsCsv(sessions, projects);
    expect(csv.indexOf('"작업"')).toBeLessThan(csv.indexOf('"나중 작업"'));
    expect(sessions[0]).toBe(later);
  });

  it('handles non-finite scope bounds in aggregateCsv without throwing', () => {
    const csv = aggregateCsv([session], projects, -Infinity, Infinity);
    expect(csv.split('\r\n')).toHaveLength(2);
    expect(csv).toContain('"3600000","1","0","0","",""');
  });

  it('appends human-readable scoped_duration_min and scoped_duration_hhmm columns to aggregateCsv', () => {
    const ninetyMin: Session = { ...session, duration: 90 * MIN, end: start + 90 * MIN };
    const csv = aggregateCsv([ninetyMin], projects, -Infinity, Infinity);
    const [header, row] = csv.split('\r\n');
    expect(header.endsWith(',scope_from_utc,scope_to_exclusive_utc,scoped_duration_min,scoped_duration_hhmm')).toBe(true);
    expect(row.endsWith(',"","","90","01:30"')).toBe(true);
  });
});
