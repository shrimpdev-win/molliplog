import { describe, expect, it, vi } from 'vitest';
import { initialData } from '../src/state/defaults';
import { executeDataJob } from '../src/lib/data-work';
import { runDataJob } from '../src/lib/dataJobs';
import { parseBackup } from '../src/lib/storage';

describe('background JSON operations', () => {
  it('freezes running work at capture time without changing the live state and keeps records/history', async () => {
    const data = initialData();
    const at = Date.parse('2026-10-31T12:00:00+09:00');
    data.timers[1] = { ...data.timers[1], running: true, startedAt: at - 12_345, sessionStart: at - 12_345, segments: [] };
    data.sessions = [{ id: 'record', name: '한글 🌱 원문', projectId: 'p-dev', kind: 'manual', start: at - 60_000, end: at, duration: 60_000 }];
    data.history = [{ id: 'history', at, action: 'settings', changes: [{ collection: 'settings', key: 'settings', before: { theme: 'system' }, after: { theme: 'dark' } }] }];
    const original = structuredClone(data);
    const exported = await runDataJob({ kind: 'export-json', data, capturedAt: at });
    const parsed = parseBackup(await exported.text());
    expect(exported.type).toBe('application/json');
    expect(parsed.timers[1]).toMatchObject({ running: false, elapsed: 12_345, startedAt: null });
    expect(parsed.sessions).toEqual(data.sessions);
    expect(parsed.history).toEqual(data.history);
    expect(data).toEqual(original);
    expect(await runDataJob({ kind: 'import-json', file: exported })).toEqual(parsed);
  });

  it('measures UTF-8 bytes and refuses malformed or invalid imported data', async () => {
    const data = initialData();
    data.projects[0].name = '한글 🌱';
    expect(await runDataJob({ kind: 'measure-json', data })).toBe(Buffer.byteLength(JSON.stringify(data), 'utf8'));
    const [prefix, suffix] = JSON.stringify(data).split('한글 🌱');
    const corruptName = new Blob([prefix, Uint8Array.of(0xff), suffix]);
    await expect(executeDataJob({ kind: 'import-json', file: corruptName })).rejects.toThrow('JSON');
    await expect(executeDataJob({ kind: 'import-json', file: new Blob(['{broken']) })).rejects.toThrow();
    await expect(executeDataJob({ kind: 'import-json', file: new Blob([JSON.stringify({ ...data, sessions: ['invalid'] })]) })).rejects.toThrow();
    const arrayBuffer = vi.fn();
    const oversized = { size: 64 * 1024 * 1024 + 1, arrayBuffer } as unknown as Blob;
    await expect(executeDataJob({ kind: 'import-json', file: oversized })).rejects.toThrow('읽기 용량 한도');
    expect(arrayBuffer).not.toHaveBeenCalled();
  });

  it('honors cancellation before and after scheduling a compatibility job', async () => {
    const first = new AbortController(); first.abort();
    await expect(runDataJob({ kind: 'export-json', data: initialData(), capturedAt: 1000 }, first.signal)).rejects.toMatchObject({ name: 'AbortError' });
    const second = new AbortController();
    const pending = runDataJob({ kind: 'import-json', file: new Blob([JSON.stringify(initialData())]) }, second.signal);
    second.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});
