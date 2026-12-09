import { expect, test } from '@playwright/test';

test('worker commits snapshot input, preserve structured history and enforce revision/corruption checks', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const module = (path: string) => import(/* @vite-ignore */ path);
    const { IndexedBackend, Repository, StorageConflict } = await module('/src/lib/repository.ts');
    const { initialData } = await module('/src/state/defaults.ts');
    const { runDataJob } = await module('/src/lib/dataJobs.ts');
    const database = `worker-commit-${crypto.randomUUID()}`;
    const repository = new Repository(await IndexedBackend.open(database), database);
    const rival = new Repository(await IndexedBackend.open(database), database);
    try {
      const data = initialData();
      data.sessions = Array.from({ length: 2000 }, (_, i) => ({ id: `s${i}`, name: 'original', projectId: data.projects[0].id, kind: 'manual', start: i * 1000, end: i * 1000 + 1000, duration: 1000 }));
      const after = { note: 'original', captured: new Date(1000), details: new Map([['value', 7]]) };
      data.history = [{ id: 'history', at: 1000, action: 'settings', changes: [{ collection: 'settings', key: 'settings', after }] }];
      const pending = repository.commit(data, 0);
      data.sessions[0].name = 'changed after call';
      after.note = 'changed after call';
      after.details.set('value', 99);
      const receipt = await pending;
      const stored = await repository.backend.read();
      const unchanged = await repository.backend.readIfChanged(1);
      const history = stored.data.history[0].changes[0].after;
      const results = await Promise.allSettled([repository.commit(stored.data, 1), rival.commit(stored.data, 1)]);
      const conflict = results.find(row => row.status === 'rejected');
      const changed = await repository.backend.readIfChanged(1);
      const encoded = await runDataJob({ kind: 'encode-save', data: stored.data, writer: 'encoded', expectedRevision: 2 });
      const decoded = JSON.parse(new TextDecoder().decode(encoded));
      const malformed = { revision: 2, writer: 'broken', savedAt: 1000, data: { ...stored.data, sessions: ['preserve damaged original'] } };
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open(database);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('state', 'readwrite');
          tx.objectStore('state').put(malformed, 'current');
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onabort = () => { db.close(); reject(tx.error); };
        };
      });
      const rejectedCorrupt = await repository.commit(stored.data, 2).then(() => false, () => true);
      const rejectedCorruptRead = await repository.backend.readIfChanged(2).then(() => false, () => true);
      const intact = await repository.backend.readRaw();
      return { receiptHasData: 'data' in receipt, revision: receipt.revision, sessions: stored.data.sessions.length,
        snapshotName: stored.data.sessions[0].name, historyNote: history.note, historyDate: history.captured.getTime(), historyMap: history.details.get('value'),
        winners: results.filter(row => row.status === 'fulfilled').length, conflictTyped: conflict?.status === 'rejected' && conflict.reason instanceof StorageConflict,
        encodedBytes: encoded instanceof Uint8Array, encodedSessions: decoded.data.sessions.length, encodedRevision: decoded.expectedRevision,
        unchanged, changedRevision: changed.revision, changedSessions: changed.data.sessions.length,
        rejectedCorrupt, rejectedCorruptRead, preservedCorrupt: intact.data.sessions[0] };
    } finally {
      repository.close(); rival.close();
      await new Promise<void>((resolve, reject) => { const request = indexedDB.deleteDatabase(database); request.onsuccess = () => resolve(); request.onerror = () => reject(request.error); });
    }
  });
  expect(result).toEqual({ receiptHasData: false, revision: 1, sessions: 2000, snapshotName: 'original', historyNote: 'original', historyDate: 1000, historyMap: 7,
    winners: 1, conflictTyped: true, encodedBytes: true, encodedSessions: 2000, encodedRevision: 2, unchanged: null, changedRevision: 2, changedSessions: 2000,
    rejectedCorrupt: true, rejectedCorruptRead: true, preservedCorrupt: 'preserve damaged original' });
});

test('large backup workers retain first daily state and freeze timers at the requested capture time', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const module = (path: string) => import(/* @vite-ignore */ path);
    const { IndexedBackend } = await module('/src/lib/repository.ts');
    const { initialData } = await module('/src/state/defaults.ts');
    const { runDataJob } = await module('/src/lib/dataJobs.ts');
    const database = `worker-backups-${crypto.randomUUID()}`;
    const backend = await IndexedBackend.open(database);
    const put = IDBObjectStore.prototype.put;
    let mainBodyWrites = 0;
    IDBObjectStore.prototype.put = function (value, ...args) {
      if (this.transaction.db.name === database && (this.name === 'snapshots' || (this.name === 'state' && String(args[0]).startsWith('backup:')))) mainBodyWrites++;
      return put.call(this, value, ...args);
    };
    const post = Worker.prototype.postMessage as (this: Worker, message: unknown, options?: StructuredSerializeOptions | Transferable[]) => void;
    const backupReplies: unknown[] = [];
    Worker.prototype.postMessage = function (job, ...args) {
      if (job?.kind === 'backup-indexed' && job.database === database) {
        this.addEventListener('message', event => backupReplies.push(event.data.value), { once: true });
      }
      return post.call(this, job, ...args);
    };
    try {
      const at = Date.parse('2026-10-31T12:00:00+09:00');
      const data = initialData();
      data.sessions = Array.from({ length: 2000 }, (_, i) => ({ id: `s${i}`, name: 'first daily state', projectId: data.projects[0].id, kind: 'manual', start: i * 1000, end: i * 1000 + 1000, duration: 1000 }));
      Object.assign(data.timers[0], { running: true, startedAt: at - 60000, sessionStart: at - 60000, elapsed: 0, segments: [] });
      await backend.snapshot(data, at);
      // Existing daily copies must not even inspect the large body again.
      const unreadable = Object.defineProperty({}, 'sessions', { get: () => { throw new Error('duplicate body traversed'); } });
      await backend.snapshot(unreadable, at + 3600000);
      const daily = await backend.readSnapshot('daily:2026-10-31');
      data.sessions[0].name = 'later checkpoint state';
      await backend.checkpoint(data, at + 10000, 'checkpoint');
      const rows = await backend.listSnapshotSummaries();
      const checkpoint = await backend.readSnapshot(rows.find((row: { reason?: string }) => row.reason === 'checkpoint').key);
      const encoded = await runDataJob({ kind: 'encode-backup', data, day: '2026-10-31', createdAt: at + 15000, reason: 'before-restore' });
      const native = JSON.parse(new TextDecoder().decode(encoded));
      return { mainBodyWrites, jobs: backupReplies.length, payloadFreeReplies: backupReplies.every(value => value === undefined), summaries: rows.length,
        dailyName: daily.data.sessions[0].name, dailyAt: daily.createdAt, dailyElapsed: daily.data.timers[0].elapsed, dailyRunning: daily.data.timers[0].running,
        checkpointName: checkpoint.data.sessions[0].name, checkpointElapsed: checkpoint.data.timers[0].elapsed,
        nativeElapsed: native.data.timers[0].elapsed, nativeRunning: native.data.timers[0].running, nativeAt: native.createdAt, nativeReason: native.reason };
    } finally {
      IDBObjectStore.prototype.put = put;
      Worker.prototype.postMessage = post;
      backend.close();
      await new Promise<void>((resolve, reject) => { const request = indexedDB.deleteDatabase(database); request.onsuccess = () => resolve(); request.onerror = () => reject(request.error); });
    }
  });
  const at = Date.parse('2026-10-31T12:00:00+09:00');
  expect(result).toEqual({ mainBodyWrites: 0, jobs: 2, payloadFreeReplies: true, summaries: 2,
    dailyName: 'first daily state', dailyAt: at, dailyElapsed: 60000, dailyRunning: false,
    checkpointName: 'later checkpoint state', checkpointElapsed: 70000,
    nativeElapsed: 75000, nativeRunning: false, nativeAt: at + 15000, nativeReason: 'before-restore' });
});

test('a worker backup index failure rolls back its body and retains earlier copies', async ({ page }) => {
  await page.route('**/src/lib/data-worker.ts*', async route => {
    const response = await route.fetch();
    const fault = `const originalPut = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function(value, ...args) { if (this.transaction.db.name.startsWith('worker-backup-failure-') && this.name === 'backupIndex' && value.reason === 'checkpoint') throw new DOMException('Full index', 'QuotaExceededError'); return originalPut.call(this, value, ...args); };\n`;
    await route.fulfill({ response, body: fault + await response.text() });
  });
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const module = (path: string) => import(/* @vite-ignore */ path);
    const { IndexedBackend } = await module('/src/lib/repository.ts');
    const { initialData } = await module('/src/state/defaults.ts');
    const database = `worker-backup-failure-${crypto.randomUUID()}`;
    const backend = await IndexedBackend.open(database);
    try {
      const data = initialData();
      data.sessions = Array.from({ length: 2000 }, (_, i) => ({ id: `s${i}`, name: 'retained', projectId: data.projects[0].id, kind: 'manual', start: i * 1000, end: i * 1000 + 1000, duration: 1000 }));
      const at = Date.parse('2026-10-31T12:00:00+09:00');
      await backend.snapshot(data, at);
      const failed = await backend.checkpoint(data, at + 1000, 'checkpoint').then(() => false, () => true);
      const invalid = { ...data, sessions: data.sessions.map((session: object, index: number) => index ? session : { ...session, duration: -1 }) };
      // A missing-day probe must not prune the older valid copy before the new
      // capture passes validation and commits its body/index together.
      const failedDaily = await backend.snapshot(invalid, at + 20 * 86400000).then(() => false, () => true);
      const rows = await backend.listSnapshotSummaries();
      const saved = await backend.readSnapshot('daily:2026-10-31');
      const bodyKeys = await new Promise<IDBValidKey[]>((resolve, reject) => {
        const open = indexedDB.open(database);
        open.onsuccess = () => {
          const db = open.result;
          const request = db.transaction('state').objectStore('state').getAllKeys();
          request.onsuccess = () => { db.close(); resolve(request.result); };
          request.onerror = () => { db.close(); reject(request.error); };
        };
      });
      return { failed, failedDaily, summaries: rows.length, records: saved.data.sessions.length, orphanBodies: bodyKeys.filter(key => String(key).startsWith('backup:')).length };
    } finally {
      backend.close();
      await new Promise<void>((resolve, reject) => { const request = indexedDB.deleteDatabase(database); request.onsuccess = () => resolve(); request.onerror = () => reject(request.error); });
    }
  });
  expect(result).toEqual({ failed: true, failedDaily: true, summaries: 1, records: 2000, orphanBodies: 0 });
});

test('CSV workers preserve names and rows, and a cancelled export rejects before download', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const module = (path: string) => import(/* @vite-ignore */ path);
    const { runDataJob } = await module('/src/lib/dataJobs.ts');
    const { initialData } = await module('/src/state/defaults.ts');
    const data = initialData(), now = Date.now();
    const tasks = [{ id: 'task', name: '연결된 할 일', projectId: data.projects[0].id, day: '2026-10-30', done: false, targetMin: 25, targetPomodoros: 0 }];
    const sessions = Array.from({ length: 5000 }, (_, i) => ({ id: `worker-${i}`, taskId: 'task', name: `작업 ${i}`, projectId: data.projects[0].id, kind: 'manual', start: now + i * 60000, end: now + i * 60000 + 1000, duration: 1000 }));
    const job = { kind: 'csv', format: 'sessions', sessions, projects: data.projects, tasks, from: -Infinity, to: Infinity };
    const controller = new AbortController();
    const cancelled = runDataJob(job, controller.signal).then(() => 'unexpected-success', (error: Error) => error.name);
    controller.abort();
    const blob = await runDataJob(job);
    const text = await blob.text();
    return { cancelled: await cancelled, rows: text.split('\r\n').length - 1, hasName: text.includes('"작업 4999"'), hasTask: text.includes('"task","연결된 할 일"'), mime: blob.type };
  });
  expect(result).toEqual({ cancelled: 'AbortError', rows: 5000, hasName: true, hasTask: false, mime: 'text/csv' });
});

test('worker merge plan can resolve successive choices without losing either source', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const module = (path: string) => import(/* @vite-ignore */ path);
    const { createMergeProcessor } = await module('/src/lib/mergeProcessor.ts');
    const { initialData } = await module('/src/state/defaults.ts');
    const data = initialData();
    data.sessions = [{ id: 'record', name: '원본', projectId: data.projects[0].id, kind: 'manual', start: 1000, end: 61000, duration: 60000 }];
    const remote = structuredClone(data); remote.sessions[0].name = '원격';
    const processor = createMergeProcessor(data, [{ id: 'remote', data: remote }]);
    try {
      const first = await processor.calculate({});
      const remoteChoice = first.details[0].variants.find((variant: { source: string }) => variant.source === 'remote');
      const selected = await processor.calculate({ 'sessions:record': remoteChoice.token });
      const again = await processor.calculate({});
      return { conflicts: first.unresolved, selected: selected.data.sessions[0].name, unresolvedAgain: again.unresolved, original: data.sessions[0].name, remote: remote.sessions[0].name };
    } finally { processor.dispose(); }
  });
  expect(result).toEqual({ conflicts: 1, selected: '원격', unresolvedAgain: 1, original: '원본', remote: '원격' });
});

test('JSON workers round-trip records and freeze live timers without parsing on the page', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const module = (path: string) => import(/* @vite-ignore */ path);
    const { runDataJob } = await module('/src/lib/dataJobs.ts');
    const { initialData } = await module('/src/state/defaults.ts');
    const data = initialData(), at = Date.now();
    data.sessions = Array.from({ length: 5000 }, (_, i) => ({ id: `json-${i}`, name: `원문 🌱 ${i}`, projectId: 'p-dev', kind: 'manual', start: i * 1000, end: i * 1000 + 1000, duration: 1000 }));
    Object.assign(data.timers[1], { running: true, startedAt: at - 12345, sessionStart: at - 12345, elapsed: 0, segments: [] });
    const bytes = await runDataJob({ kind: 'measure-json', data });
    const blob = await runDataJob({ kind: 'export-json', data, capturedAt: at });
    const parse = JSON.parse;
    // A Blob is passed directly to the worker; the window never parses its text.
    JSON.parse = () => { throw new Error('main-thread JSON parsing'); };
    let imported;
    try { imported = await runDataJob({ kind: 'import-json', file: blob }); }
    finally { JSON.parse = parse; }
    const controller = new AbortController();
    const pending = runDataJob({ kind: 'import-json', file: blob }, controller.signal).then(() => 'unexpected', (error: Error) => error.name);
    controller.abort();
    return { bytes, expectedBytes: new Blob([JSON.stringify(data)]).size, records: imported.sessions.length,
      last: imported.sessions[4999].name, elapsed: imported.timers[1].elapsed, running: imported.timers[1].running,
      unchanged: data.timers[1].running, mime: blob.type, cancelled: await pending };
  });
  expect(result).toMatchObject({ records: 5000, last: '원문 🌱 4999', elapsed: 12345, running: false, unchanged: true, mime: 'application/json', cancelled: 'AbortError' });
  expect(result.bytes).toBe(result.expectedBytes);
});
