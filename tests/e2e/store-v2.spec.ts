import { expect, test } from '@playwright/test';
import { initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';
import { HOUR, MIN } from '../../src/lib/time';

test('eight fast-clock ticks do not rerender a StoreContext-only consumer', async ({ page }) => {
  const now = Date.parse('2026-10-27T10:00:10+09:00');
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 1000);
  const data = initialData();
  Object.assign(data.timers[1], { running: true, startedAt: now, sessionStart: now });
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
  await page.goto('/tests/fixtures/store-clock.html');
  await expect(page.locator('#fast')).toBeVisible();
  await page.clock.runFor(500);
  // Measure after the initial primary save. No backup writes are scheduled.
  await expect(page.locator('#slow')).toHaveAttribute('data-save-status', 'saved');
  await expect(page.locator('.snapshot-row')).toHaveCount(0);
  await expect(page.locator('#fast')).toHaveText(String(now + 1500));
  const before = await page.evaluate(() => ({ ...(window as unknown as { clockRenderCounts: { store: number; clock: number } }).clockRenderCounts }));
  for (let index = 0; index < 8; index++) {
    await page.clock.runFor(250);
    // React commits through the real event loop. Wait for each visible tick so
    // rapid fake-time advances do not coalesce otherwise-correct clock renders.
    await expect(page.locator('#fast')).toHaveText(String(now + 1500 + (index + 1) * 250));
  }
  const after = await page.evaluate(() => ({ ...(window as unknown as { clockRenderCounts: { store: number; clock: number } }).clockRenderCounts }));
  expect(after.clock - before.clock).toBeGreaterThanOrEqual(8);
  expect(after.store).toBe(before.store);
});

for (const view of ['log', 'timer']) {
  test(`idle ${view} date labels update at midnight`, async ({ page }) => {
    const now = Date.parse('2026-10-27T23:59:50+09:00');
    await page.clock.install({ time: now });
    const data = initialData();
    const start = Date.parse('2026-10-27T10:00:00+09:00');
    data.sessions = [{ id: 'today', name: '날짜 경계 작업', projectId: 'p-dev', kind: 'manual', start, end: start + HOUR, duration: HOUR }];
    await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
    await page.goto(`/#${view}`);
    if (view === 'log') await expect(page.locator('.day-group h2')).toContainText('오늘');
    else await expect(page.locator('.timer-card')).toBeVisible();
    await page.clock.fastForward(20_000);
    if (view === 'log') await expect(page.locator('.day-group h2')).toContainText('어제');
    else {
      await page.locator('.rail').getByRole('button', { name: '기록', exact: true }).click();
      await expect(page.locator('.day-group h2')).toContainText('어제');
    }
  });
}

test('a second tab adopts another tab record and stale visibility cannot overwrite the saved record', async ({ page, context }) => {
  await page.goto('/#log');
  const follower = await context.newPage();
  await follower.goto('/#log');
  const stale = await context.newPage();
  await stale.addInitScript(() => {
    // Model a tab that has not received the queued external storage notification yet.
    window.addEventListener('storage', (event) => event.stopImmediatePropagation(), true);
    const add = BroadcastChannel.prototype.addEventListener;
    BroadcastChannel.prototype.addEventListener = function (type: string, callback: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) {
      if (type !== 'message' && callback) add.call(this, type, callback, options);
    };
  });
  await stale.goto('/#log');
  await page.clock.setFixedTime(new Date('2026-10-30T11:22:33+09:00'));
  await page.getByRole('button', { name: '기록 추가', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('한 일', { exact: true }).fill('다른 탭에서 저장한 기록');
  await dialog.getByLabel('길이(분)', { exact: true }).fill(String(5 * MIN / MIN));
  await dialog.getByRole('button', { name: '추가', exact: true }).click();
  await expect(follower.locator('.log-row')).toContainText('다른 탭에서 저장한 기록');
  await expect(follower.locator('.save-status')).toContainText('오전 11:22:33');
  await expect(stale.locator('.log-row')).toHaveCount(0);
  await stale.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const verifier = await context.newPage();
  await verifier.goto('/#log');
  await expect(verifier.locator('.log-row')).toContainText('다른 탭에서 저장한 기록');
});

test('two timers completing in one tick play one three-note chime', async ({ page }) => {
  const now = Date.parse('2026-10-27T10:00:00+09:00');
  await page.clock.install({ time: now });
  const data = initialData();
  data.settings.sound = true;
  data.settings.focusSound = 'off';
  const timer = { ...data.timers[2], track: true, running: true, startedAt: now, sessionStart: now, duration: MIN, segments: [] };
  data.timers = [{ ...timer, id: 'one', name: '첫 타이머' }, { ...timer, id: 'two', name: '둘째 타이머' }];
  data.activeId = 'one';
  await page.addInitScript(({ key, value }) => {
    localStorage.setItem(key, value);
    const counts = { oscillators: 0 };
    Object.assign(window, { chimeCounts: counts });
    class MockAudioContext {
      state = 'running'; currentTime = 0; destination = {};
      async resume() { this.state = 'running'; }
      createOscillator() {
        counts.oscillators += 1;
        return { type: '', frequency: { value: 0 }, connect: (node: unknown) => node, start() {}, stop() {}, disconnect() {} };
      }
      createGain() {
        return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (node: unknown) => node, disconnect() {} };
      }
    }
    Object.assign(window, { AudioContext: MockAudioContext });
  }, { key: STORAGE_KEY, value: JSON.stringify(data) });
  await page.goto('/#log');
  await expect(page.locator('.log-row')).toHaveCount(0);
  await page.clock.fastForward(61_000);
  await expect(page.locator('.log-row')).toHaveCount(2);
  await expect.poll(() => page.evaluate(() => (window as unknown as { chimeCounts: { oscillators: number } }).chimeCounts.oscillators)).toBe(3);
  await page.clock.fastForward(2000);
  expect(await page.evaluate(() => (window as unknown as { chimeCounts: { oscillators: number } }).chimeCounts.oscillators)).toBe(3);
});
