import { expect, test } from 'vitest';
import { initialData } from '../src/state/defaults';
import { parseBackup, validateBackup } from '../src/lib/storage';

test('accepted historical text is preserved exactly through import and save', () => {
  const data = initialData();
  data.projects[0].name = '이전 버전의 프로젝트 '.repeat(10);
  data.timers[0].name = '이전 버전의 타이머 '.repeat(10);
  data.sessions = [{ id: 'history', name: '이전 버전의 작업 '.repeat(10), projectId: data.projects[0].id,
    kind: 'manual', start: 1000, end: 61000, duration: 60000,
    note: '긴 메모의 원문 '.repeat(600), tags: Array.from({ length: 25 }, (_, i) => `${i}:` + '긴 태그 '.repeat(20)) }];
  const imported = parseBackup(JSON.stringify(data));
  expect(imported).toEqual(data);
  expect(validateBackup(imported)).toEqual(data);
});
