import { expect, test } from 'vitest';
import { initialData } from '../src/state/defaults';
import { conflictNames, conflictRows } from '../src/lib/conflictPresentation';
import type { MergeConflict } from '../src/lib/merge';

test('every optional and future field is compared, with source-specific human names and exact time differences', () => {
  const local = initialData(), remote = initialData();
  local.tasks = [{ id: 'task', name: '로컬 할 일', projectId: 'p-dev', day: '2026-10-31', targetMin: 0, targetPomodoros: 0, done: false }];
  remote.tasks = [{ ...local.tasks[0], name: '원격 할 일' }];
  local.routines = [{ id: 'routine', name: '아침 루틴', projectId: 'p-dev', targetMin: 0, targetPomodoros: 0, cadence: 'daily', weekdays: [], enabled: true }];
  remote.routines = [{ ...local.routines[0], name: '저녁 루틴' }];
  remote.projects[0].name = '원격 프로젝트';
  const conflict: MergeConflict = { key: 'sessions:shared', collection: 'sessions', id: 'shared', variants: [
    { token: 'a', source: 'local', at: null, deleted: false, value: { id: 'shared', kind: 'manual', projectId: local.projects[0].id, taskId: 'task', routineId: 'routine', duration: 1000, start: 1000, laps: [1000], futureField: { nested: 'A' }, note: '' } },
    { token: 'b', source: 'remote', at: null, deleted: false, value: { id: 'shared', kind: 'stopwatch', projectId: remote.projects[0].id, taskId: 'task', routineId: 'routine', duration: 1001, start: 1001, laps: [1001], futureField: { nested: 'B' }, tags: [] } },
  ] };
  const rows = conflictRows(conflict, conflictNames(local, [{ id: 'remote', data: remote }]));
  const byKey = Object.fromEntries(rows.map(row => [row.key, row]));
  expect(byKey.id.changed).toBe(false);
  for (const key of ['kind', 'projectId', 'taskId', 'routineId', 'duration', 'start', 'laps', 'futureField', 'note', 'tags']) expect(byKey[key].changed, key).toBe(true);
  expect(byKey.kind.texts).toEqual(['직접 기록', '스톱워치']);
  expect(byKey.taskId.texts).toEqual(['로컬 할 일 · task', '원격 할 일 · task']);
  expect(byKey.routineId.texts).toEqual(['아침 루틴 · routine', '저녁 루틴 · routine']);
  expect(byKey.projectId.texts[1]).toContain('원격 프로젝트');
  expect(byKey.duration.texts[1]).toContain('1,001ms');
  expect(byKey.start.texts[1]).toContain('1970-01-01T00:00:01.001Z');
  expect(byKey.futureField.texts[1]).toContain('"B"');
  expect(byKey.note.texts).toEqual(['(빈 문자열)', '필드 없음']);
  expect(byKey.tags.texts).toEqual(['필드 없음', '빈 목록']);
});

test('edit/delete comparison exposes the complete kept item and missing references without inventing names', () => {
  const data = initialData();
  const conflict: MergeConflict = { key: 'tasks:x', collection: 'tasks', id: 'x', variants: [
    { token: 'a', source: 'local', at: null, deleted: true },
    { token: 'b', source: 'remote', at: null, deleted: false, value: { id: 'x', name: '작업', taskId: 'missing', weekdays: [0, 6], cadence: 'weekly' } },
  ] };
  const rows = conflictRows(conflict, conflictNames(data, [{ id: 'remote', data }]));
  expect(rows.every(row => row.changed)).toBe(true);
  expect(rows.find(row => row.key === 'taskId')?.texts[1]).toBe('연결 이름을 찾지 못함 · missing');
  expect(rows.find(row => row.key === 'weekdays')?.texts[1]).toBe('일, 토');
});

test('project and settings fields show human-readable Korean labels and values instead of raw property names', () => {
  const data = initialData();
  const conflict: MergeConflict = {
    key: 'projects:p-dev',
    collection: 'projects',
    id: 'p-dev',
    variants: [
      {
        token: 'a',
        source: 'local',
        at: null,
        deleted: false,
        value: {
          id: 'p-dev',
          name: '개발',
          timerKind: 'pomodoro',
          focusPrograms: ['Code.exe'],
          idlePause: true,
          idleTimeoutSec: 300,
          timerRules: { focusMin: 25, shortMin: 5, longMin: 15, longEvery: 4, autoStartBreak: true, autoStartFocus: false },
        },
      },
      {
        token: 'b',
        source: 'remote',
        at: null,
        deleted: false,
        value: {
          id: 'p-dev',
          name: '개발',
          timerKind: 'countdown',
          focusPrograms: ['Code.exe', 'idea64.exe'],
          idlePause: false,
          idleTimeoutSec: 600,
          timerRules: { focusMin: 50, shortMin: 10, longMin: 20, longEvery: 2, autoStartBreak: false, autoStartFocus: true },
        },
      },
    ],
  };
  const rows = conflictRows(conflict, conflictNames(data, [{ id: 'remote', data }]));
  const byKey = Object.fromEntries(rows.map(row => [row.key, row]));
  expect(byKey.timerKind.label).toBe('타이머 방식');
  expect(byKey.timerKind.texts).toEqual(['뽀모도로', '타이머']);
  expect(byKey.focusPrograms.label).toBe('감시 프로그램');
  expect(byKey.focusPrograms.texts).toEqual(['Code.exe', 'Code.exe, idea64.exe']);
  expect(byKey.idlePause.label).toBe('무입력 자동 정지');
  expect(byKey.idlePause.texts).toEqual(['예', '아니요']);
  expect(byKey.idleTimeoutSec.label).toBe('무입력 대기 시간(초)');
  expect(byKey.timerRules.label).toBe('뽀모도로 규칙');
  expect(byKey.timerRules.texts[0]).toContain('집중 시간: 25');
  expect(byKey.timerRules.texts[0]).toContain('휴식 자동 시작: 예');
});
