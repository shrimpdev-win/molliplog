import { test, expect } from '@playwright/test';
import { writeFile, mkdir } from 'node:fs/promises';
import { readStoredData } from './persistence-helpers';
import { E2E_EVIDENCE_DIR } from './environment';

test('50,000 records remain complete with bounded list rendering and exact CSV totals', async ({ page, browserName }) => {
  test.setTimeout(120_000);
  await page.goto('/#log');
  await expect.poll(() => readStoredData(page)).not.toBeNull();
  const result = await page.evaluate(async () => {
    // Exercise the real browser IndexedDB adapter in this isolated test context.
    const module = (path: string) => import(/* @vite-ignore */ path);
    const { Repository } = await module('/src/lib/repository.ts');
    const { initialData } = await module('/src/state/defaults.ts');
    const { EMPTY_QUERY, querySessions } = await module('/src/lib/query.ts');
    const { sessionsCsv, aggregateCsv } = await module('/src/lib/csv.ts');
    const { reducer, toData } = await module('/src/state/reducer.ts');
    const data = initialData();
    const base = new Date(2026, 0, 1).getTime();
    data.sessions = Array.from({ length: 50_000 }, (_, index) => {
      const start = base + index * 60_000;
      return { id: `large-${index}`, name: `작업 ${index}`, projectId: index % 2 ? 'p-dev' : 'p-plan', kind: 'manual', start, end: start + 29_000, duration: 29_000, segments: [{ start, end: start + 29_000 }], tags: [index % 2 ? '개발' : '디자인'] };
    });
    const repository = await Repository.open();
    const revision = (await repository.backend.read()).revision;
    let started = performance.now();
    const saved = await repository.save(data, revision);
    const saveMs = performance.now() - started;
    started = performance.now();
    const loaded = await repository.backend.read();
    const readMs = performance.now() - started;
    started = performance.now();
    const report = querySessions({ ...loaded.data, events: [] }, { ...EMPTY_QUERY, projects: ['p-dev'] }, Date.now());
    const queryMs = performance.now() - started;
    started = performance.now();
    const csv = sessionsCsv(report.sessions, loaded.data.projects, report);
    const summary = aggregateCsv(report.sessions, loaded.data.projects, report.from, report.to);
    const csvMs = performance.now() - started;
    const changed = reducer({ ...loaded.data, events: [] }, { type: 'updateSession', id: 'large-49999', patch: { note: '마지막 기록도 보존' } });
    started = performance.now();
    await repository.save(toData(changed), saved.revision);
    const editSaveMs = performance.now() - started;
    repository.close();
    return { count: loaded.data.sessions.length, filtered: report.sessions.length, totalMs: report.total, saveMs, readMs, queryMs, csvMs, editSaveMs,
      csvBytes: new Blob([csv]).size, csvRows: csv.split('\r\n').length - 1, summary, jsonBytes: new Blob([JSON.stringify(data)]).size };
  });
  expect(result.count).toBe(50_000);
  expect(result.filtered).toBe(25_000);
  expect(result.totalMs).toBe(25_000 * 29_000);
  expect(result.csvRows).toBe(25_000);
  expect(result.summary).toContain('"725000000"');
  await expect(page.locator('.log-row')).toHaveCount(50);
  await expect(page.locator('.result-pagination')).toContainText('1 / 1000');
  await page.getByRole('button', { name: '다음 기록' }).click();
  await expect(page.locator('.result-pagination')).toContainText('2 / 1000');
  await page.reload();
  await expect(page.locator('.log-row')).toHaveCount(50);
  const restored = (await readStoredData(page))!;
  expect(restored.sessions).toHaveLength(50_000);
  expect(restored.sessions.at(-1)?.note).toBe('마지막 기록도 보존');
  await mkdir(E2E_EVIDENCE_DIR, { recursive: true });
  await writeFile(`${E2E_EVIDENCE_DIR}/large-data-result.json`, JSON.stringify({ ...result, checkedAt: new Date().toISOString(), browser: browserName, rowsRendered: 50, restartCount: restored.sessions.length }, null, 2));
});
