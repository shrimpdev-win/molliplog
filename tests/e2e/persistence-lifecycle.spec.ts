import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { readStoredData } from './persistence-helpers';
import type { Action } from '../../src/state/reducer';

// This fixture uses the real persistence hook, strict repository and IndexedDB
// transaction. Only delivery of a completed write receipt is controlled.
type Lifecycle = {
  dispatch(action: Action): boolean;
  control: { hold: boolean; held: boolean; release(): void; fail: boolean; writes: number };
  theme(theme: 'light' | 'dark'): boolean;
  state(): { settings: { theme: string } };
  prepareClose(): Promise<boolean>;
  finishClose(): void;
  flush(): Promise<boolean>;
  stored(): Promise<{ data: { settings: { theme: string } } }>;
  snapshots(): Promise<unknown[]>;
};
declare global { interface Window { lifecycle: Lifecycle; closingResult?: boolean } }

test('foreground samples are deferred during close and can be replayed after hiding', async ({ page }) => {
  await page.goto('/tests/fixtures/persistence-lifecycle.html');
  await expect(page.locator('#status')).toHaveText('saved');
  await page.evaluate(() => {
    const lifecycle = window.lifecycle;
    const state = lifecycle.state() as unknown as { activeId: string; timers: { id: string; projectId: string }[] };
    const timer = state.timers.find(t => t.id === state.activeId)!;
    lifecycle.dispatch({ type: 'updateProject', id: timer.projectId, patch: { focusProgram: 'Code.exe' }, now: 1000 });
    lifecycle.dispatch({ type: 'start', id: timer.id, now: 1000 });
    lifecycle.control.hold = true;
    void lifecycle.prepareClose().then(saved => { window.closingResult = saved; });
  });
  await page.waitForFunction(() => window.lifecycle.control.held);
  const activity = { through: 2000, executable: 'Code.exe', segments: [{ start: 1000, end: 2000, executable: 'Code.exe' }] };
  expect(await page.evaluate(activity => window.lifecycle.dispatch({ type: 'programActivity', activity }), activity)).toBe(false);
  await page.evaluate(() => window.lifecycle.control.release());
  await expect.poll(() => page.evaluate(() => window.closingResult)).toBe(true);
  await page.evaluate(() => window.lifecycle.finishClose());
  expect(await page.evaluate(activity => window.lifecycle.dispatch({ type: 'programActivity', activity }), activity)).toBe(true);
  expect(await page.evaluate(() => (window.lifecycle.state() as unknown as { timers: { elapsed: number }[] }).timers[0].elapsed)).toBe(1000);
});

test('native close preparation drains edits arriving during its save and guards the final teardown interval', async ({ page }) => {
  await page.goto('/tests/fixtures/persistence-lifecycle.html');
  await expect(page.locator('#status')).toHaveText('saved');
  await expect.poll(() => page.evaluate(async () => (await window.lifecycle.snapshots()).length)).toBe(0);
  await page.evaluate(() => {
    window.lifecycle.control.hold = true;
    window.lifecycle.theme('dark');
    void window.lifecycle.prepareClose().then(saved => { window.closingResult = saved; });
  });
  await page.waitForFunction(() => window.lifecycle.control.held);
  await page.evaluate(() => {
    if (!window.lifecycle.theme('light')) throw new Error('Edit while close is saving was unexpectedly rejected');
    window.lifecycle.control.release();
  });
  await expect.poll(() => page.evaluate(() => window.closingResult)).toBe(true);
  expect(await page.evaluate(async () => (await window.lifecycle.stored()).data.settings.theme)).toBe('light');
  await expect(page.locator('#guard')).toHaveText('true');
  expect(await page.evaluate(() => window.lifecycle.theme('dark'))).toBe(false);
  await expect(page.locator('#theme')).toHaveText('light');
  await page.evaluate(() => window.lifecycle.finishClose());
  expect(await page.evaluate(() => window.lifecycle.theme('dark'))).toBe(true);
  await page.evaluate(() => window.lifecycle.flush());
  expect(await page.evaluate(async () => (await window.lifecycle.stored()).data.settings.theme)).toBe('dark');
});

test('close save failure remains editable and pagehide or dirty-beforeunload requests an immediate flush', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-31T12:00:00+09:00') });
  await page.clock.pauseAt(new Date('2026-10-31T12:00:01+09:00'));
  await page.goto('/tests/fixtures/persistence-lifecycle.html');
  await expect(page.locator('#status')).toHaveText('saved');
  await page.clock.runFor(500);
  await expect.poll(() => page.evaluate(async () => (await window.lifecycle.snapshots()).length)).toBe(0);
  expect(await page.evaluate(async () => {
    window.lifecycle.control.fail = true;
    window.lifecycle.theme('dark');
    return window.lifecycle.prepareClose();
  })).toBe(false);
  await expect(page.locator('#guard')).toHaveText('false');
  expect(await page.evaluate(() => window.lifecycle.theme('light'))).toBe(true);
  await page.evaluate(() => { window.lifecycle.control.fail = false; window.dispatchEvent(new Event('pagehide')); });
  await expect(page.locator('#status')).toHaveText('saved');
  expect(await page.evaluate(async () => (await window.lifecycle.stored()).data.settings.theme)).toBe('light');
  const prevented = await page.evaluate(() => {
    window.lifecycle.control.hold = true;
    window.lifecycle.theme('dark');
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(prevented).toBe(true);
  await page.waitForFunction(() => window.lifecycle.control.held);
  await page.evaluate(() => window.lifecycle.control.release());
  await expect(page.locator('#status')).toHaveText('saved');
  expect(await page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  })).toBe(false);
});

test('corruption found after startup can be manually exported before explicit recovery', async ({ page }) => {
  await page.goto('/#settings');
  await expect.poll(() => readStoredData(page)).not.toBeNull();
  await expect(page.locator('.save-status')).toContainText('기기에 저장됨');
  const damaged = 'runtime-damaged-original-보존';
  await page.evaluate(async value => {
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('molliplog-v2');
      open.onsuccess = () => {
        const db = open.result, transaction = db.transaction('state', 'readwrite');
        transaction.objectStore('state').put(value, 'current');
        transaction.oncomplete = () => { db.close(); resolve(); };
        transaction.onabort = () => { db.close(); reject(transaction.error); };
      };
      open.onerror = () => reject(open.error);
    });
    window.dispatchEvent(new Event('focus'));
  }, damaged);
  const exportButton = page.getByRole('button', { name: '손상 원본 내보내기', exact: true });
  await expect(exportButton).toBeVisible();
  const download = page.waitForEvent('download');
  await exportButton.click();
  expect(await readFile((await (await download).path())!, 'utf8')).toBe(damaged);
  await page.getByRole('button', { name: '현재 데이터로 저장 재개', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '저장 재개', exact: true }).click();
  await expect(page.locator('.save-status')).toContainText('기기에 저장됨');
  expect(await page.evaluate(() => new Promise<unknown[]>((resolve, reject) => {
    const open = indexedDB.open('molliplog-v2');
    open.onsuccess = () => {
      const db = open.result, request = db.transaction('state').objectStore('state').getAll();
      request.onsuccess = () => { db.close(); resolve(request.result.filter(row => row?.raw !== undefined).map(row => row.raw)); };
      request.onerror = () => { db.close(); reject(request.error); };
    };
    open.onerror = () => reject(open.error);
  }))).toEqual([]);
});
