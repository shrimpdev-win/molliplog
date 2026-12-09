import { expect, test } from '@playwright/test';
import { MINI_LAYOUTS } from '../../src/lib/miniLayout';
import { STORAGE_KEY } from '../../src/lib/storage';
import { initialData } from '../../src/state/defaults';

for (const layout of ['classic', 'balanced'] as const) {
  for (const status of ['untracked', 'program', 'idle'] as const) {
    test(`${layout}: ${status} stays readable with long time at original and minimum size`, async ({ page }, testInfo) => {
      const data = initialData();
      const timer = data.timers.find(timer => timer.kind === 'stopwatch')!;
      const project = data.projects.find(project => project.id === timer.projectId)!;
      const now = Date.now();
      data.activeId = timer.id;
      Object.assign(data.settings, { startupMode: 'mini', miniLayout: layout });
      timer.track = false;
      timer.elapsed = (12 * 3600 + 34 * 60 + 56) * 1000;
      timer.sessionStart = now - timer.elapsed;
      timer.segments = [{ start: timer.sessionStart, end: now }];
      if (status !== 'untracked') {
        timer.running = true;
        timer.startedAt = null;
        timer.programGate = { since: now, active: false, ...(status === 'idle' ? { reason: 'idle' } : {}) };
        if (status === 'idle') Object.assign(project, { idlePause: true, idleTimeoutSec: 3 });
        else project.focusPrograms = ['notepad.exe'];
      }
      await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
      await page.goto('/');
      const mini = page.locator('.mini-proportional');
      await expect(mini).toBeVisible();
      await mini.evaluate(el => el.classList.remove('preview'));
      await page.evaluate(() => document.fonts.ready);
      const handle = page.getByRole('separator', { name: '미니 창 크기 조절' });
      for (const percent of [100, 70]) {
        await handle.focus(); await handle.press('Home');
        for (let step = 0; step < (percent - 50) / 5; step += 1) await handle.press('ArrowRight');
        await expect(handle).toHaveAttribute('aria-valuenow', String(percent));
        const ratio = percent / 100;
        await page.setViewportSize({ width: Math.ceil(MINI_LAYOUTS[layout].width * ratio), height: Math.ceil(MINI_LAYOUTS[layout].height * ratio) });
        await expect(mini.locator('.mini-clock')).toContainText('12:34:56');
        const label = status === 'untracked' ? '기록 꺼짐' : status === 'program' ? '프로그램 대기' : '입력 대기';
        await expect(mini.getByText(label, { exact: true })).toBeVisible();
        for (const text of await mini.locator('.mini-meta, .mini-status, .mini-untracked, .mini-clock').all()) {
          expect(await text.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
          await expect(text).toBeInViewport({ ratio: .9999 });
        }
        const clock = (await mini.locator('.mini-clock').boundingBox())!;
        const actions = (await mini.locator('.mini-actions').boundingBox())!;
        expect(clock.x + clock.width).toBeLessThanOrEqual(actions.x);
        if (layout === 'classic') {
          expect((await mini.locator('.mini-meta').boundingBox())!.y).toBeGreaterThanOrEqual(clock.y + clock.height);
        } else {
          expect(actions.x - clock.x - clock.width).toBeLessThanOrEqual(10 * ratio);
          expect((await mini.locator('.mini-molly').boundingBox())!.width).toBeCloseTo(80 * ratio, 2);
          // 스톱워치는 랩 버튼이 붙어 네 버튼이 원래 128px 칸을 나눠 쓴다
          expect((await mini.locator('.mini-btn.primary').boundingBox())!.width).toBeCloseTo(29 * ratio, 2);
          expect((await mini.locator('.mini-actions').boundingBox())!.width).toBeCloseTo(128 * ratio, 1);
        }
        for (const button of await mini.locator('button').all()) {
          await expect(button).toBeInViewport({ ratio: .9999 });
          expect(await button.evaluate(el => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })).toBe(true);
        }
        await page.screenshot({ path: testInfo.outputPath(`${layout}-${status}-${percent}.png`) });
      }
    });
  }
}
