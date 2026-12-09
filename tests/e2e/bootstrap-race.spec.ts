import { expect, test, type Page } from '@playwright/test';
import { initialData } from '../../src/state/defaults';
import type { Data } from '../../src/state/types';
import { readStoredData } from './persistence-helpers';

function legacyData(): Data {
  const data = initialData();
  data.sessions = Array.from({ length: 2000 }, (_, i) => ({ id: `legacy-${i}`, name: `legacy ${i}`, projectId: data.projects[0].id,
    kind: 'manual', start: i * 1000, end: i * 1000 + 1000, duration: 1000 }));
  return data;
}

async function holdInitialCommit(page: Page, data: Data, suppressUpdates = false) {
  await page.addInitScript(({ data, suppressUpdates }) => {
    localStorage.setItem('molliplog:data:v1', JSON.stringify(data));
    const post = Worker.prototype.postMessage as (this: Worker, message: unknown, options?: StructuredSerializeOptions | Transferable[]) => void;
    const held: (() => void)[] = [];
    let settled = 0;
    let released = false;
    Worker.prototype.postMessage = function (job, ...args) {
      if (!released && job?.kind === 'persist-indexed' && job.database === 'molliplog-v2' && job.expectedRevision === 0) {
        this.addEventListener('message', () => { settled++; }, { once: true });
        held.push(() => post.call(this, job, ...args));
        return;
      }
      return post.call(this, job, ...args);
    };
    Object.assign(window, { initialCommitCount: () => held.length, settledInitialCommits: () => settled, releaseInitialCommits: () => {
      released = true;
      for (const release of held.splice(0)) release();
    } });
    if (suppressUpdates) {
      const add = BroadcastChannel.prototype.addEventListener;
      BroadcastChannel.prototype.addEventListener = function (type: string, callback: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) {
        if (type !== 'message') add.call(this, type, callback, options);
      };
      window.addEventListener('focus', event => event.stopImmediatePropagation(), true);
    }
  }, { data, suppressUpdates });
  await page.goto('/#log');
  await expect.poll(() => page.evaluate(() => (window as unknown as { initialCommitCount: () => number }).initialCommitCount())).toBe(1);
}

async function releaseInitialCommit(page: Page) {
  await page.evaluate(() => (window as unknown as { releaseInitialCommits: () => void }).releaseInitialCommits());
}

async function waitInitialCommit(page: Page) {
  await expect.poll(() => page.evaluate(() => (window as unknown as { settledInitialCommits: () => number }).settledInitialCommits())).toBe(1);
}

test('simultaneous untouched migrations adopt the winner even when a stale initial commit finishes later', async ({ page, context }) => {
  const data = legacyData();
  await holdInitialCommit(page, data);
  const follower = await context.newPage();
  await holdInitialCommit(follower, data);
  await releaseInitialCommit(page);
  await expect.poll(() => readStoredData(page)).not.toBeNull();
  await expect(follower.locator('.save-status')).toContainText('기기에 저장됨');
  await releaseInitialCommit(follower);
  await waitInitialCommit(follower);
  await expect(follower.locator('.storage-notice')).toHaveCount(0);
  await expect(follower.locator('.save-status')).toContainText('기기에 저장됨');
  expect((await readStoredData(follower))?.sessions).toHaveLength(2000);
});

test('an untouched initial-write conflict reloads the winner without an external notification', async ({ page, context }) => {
  const data = legacyData();
  await holdInitialCommit(page, data);
  const follower = await context.newPage();
  await holdInitialCommit(follower, data, true);
  await releaseInitialCommit(page);
  await expect.poll(() => readStoredData(page)).not.toBeNull();
  await releaseInitialCommit(follower);
  await waitInitialCommit(follower);
  await expect(follower.locator('.save-status')).toContainText('기기에 저장됨');
  await expect(follower.locator('.storage-notice')).toHaveCount(0);
  expect((await readStoredData(follower))?.sessions).toHaveLength(2000);
});

test('a user edit made before the losing initial commit remains protected as a conflict', async ({ page, context }) => {
  const data = legacyData();
  await holdInitialCommit(page, data);
  const follower = await context.newPage();
  await holdInitialCommit(follower, data, true);
  await releaseInitialCommit(page);
  await expect.poll(() => readStoredData(page)).not.toBeNull();
  await follower.getByRole('button', { name: '기록 추가', exact: true }).click();
  await follower.getByRole('dialog').getByLabel('한 일', { exact: true }).fill('보존할 초기 편집');
  await follower.getByRole('dialog').getByRole('button', { name: '추가', exact: true }).click();
  await releaseInitialCommit(follower);
  await waitInitialCommit(follower);
  await expect(follower.locator('.storage-notice')).toContainText('다른 창에서 데이터가 변경');
  await expect(follower.locator('.log-row').filter({ hasText: '보존할 초기 편집' })).toHaveCount(1);
  const stored = await readStoredData(page);
  expect(stored?.sessions).toHaveLength(2000);
  expect(stored?.sessions.some(session => session.name === '보존할 초기 편집')).toBe(false);
});
