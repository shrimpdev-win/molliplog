import { expect, test } from '@playwright/test';
import { initialData } from '../../src/state/defaults';
import { STORAGE_KEY } from '../../src/lib/storage';

test('settings remember all three mini designs and the details picker changes layout immediately', async ({ page }) => {
  await page.goto('/#settings');
  const choices = page.getByRole('group', { name: '미니 모드 디자인', exact: true });
  await expect(choices.getByRole('button', { name: /캐릭터 카드/ })).toHaveAttribute('aria-pressed', 'true');
  for (const [name, selector, width, height] of [
    ['슬림 바', '.classic-mini', 280, 72], ['가로 카드', '.balanced-mini', 348, 112], ['캐릭터 카드', '.companion-mini', 320, 176],
  ] as const) {
    await choices.getByRole('button', { name: new RegExp(name) }).click();
    await expect(choices.getByRole('button', { name: new RegExp(name) })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.save-status')).toContainText('기기에 저장됨');
    await page.reload();
    await expect(choices.getByRole('button', { name: new RegExp(name) })).toHaveAttribute('aria-pressed', 'true');
    await page.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
    const mini = page.locator(selector);
    await expect(mini).toBeVisible();
    const box = (await mini.boundingBox())!;
    expect(box.width).toBe(width); expect(box.height).toBe(height);
    await page.getByRole('button', { name: '큰 창으로' }).click();
  }
  await page.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
  await page.getByRole('button', { name: '미니 모드 설정', exact: true }).click();
  await page.getByRole('group', { name: '미니 모드 디자인', exact: true }).getByRole('button', { name: '가로 카드', exact: true }).click();
  await expect(page.locator('.balanced-mini')).toBeVisible();
  await page.getByRole('button', { name: '미니 모드 설정', exact: true }).click();
  await page.getByRole('group', { name: '미니 모드 디자인', exact: true }).getByRole('button', { name: '슬림 바', exact: true }).click();
  await expect(page.locator('.classic-mini')).toBeVisible();
  await page.getByRole('button', { name: '큰 창으로' }).click();
  await expect(choices.getByRole('button', { name: /슬림 바/ })).toHaveAttribute('aria-pressed', 'true');
});

test('companion mini keeps controls equal and usable at native size, with keyboard details and timer switching', async ({ page }) => {
  await page.goto('/');
  await page.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
  await expect(page.locator('.mini')).toBeVisible();
  await page.setViewportSize({ width: 320, height: 176 });
  await page.locator('.mini').evaluate(el => el.classList.remove('preview'));
  const buttons = page.locator('.mini-actions button');
  await expect(buttons).toHaveCount(3);
  for (const button of await buttons.all()) {
    const box = (await button.boundingBox())!;
    expect(box.width).toBe(40);
    expect(box.height).toBe(40);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    expect(box.y + box.height).toBeLessThanOrEqual(176);
  }
  expect((await page.locator('.mini-molly').boundingBox())!.width).toBe(128);
  await expect(page.locator('.mini')).not.toContainText('미확정');
  await page.getByRole('button', { name: '시작', exact: true }).click();
  await expect(page.getByRole('button', { name: '일시정지', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '일시정지', exact: true }).click();
  await page.getByRole('button', { name: '미니 모드 설정', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: '미니 모드 설정' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: '설정 닫기' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: '미니 모드 설정', exact: true })).toBeFocused();
  await page.getByRole('button', { name: '미니 모드 설정', exact: true }).click();
  await page.getByRole('button', { name: '다음 타이머', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '미니 모드 설정' })).toBeVisible();
  await expect(page.getByRole('button', { name: '정지하고 기록에 저장' })).toBeDisabled();
  await page.getByRole('button', { name: '설정 닫기', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '미니 모드 설정' })).toHaveCount(0);
  await page.getByRole('button', { name: '큰 창으로' }).click();
  await expect(page.locator('.mini')).toHaveCount(0);
});

test('long stopwatch time fits and saving directly records elapsed work', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-02T10:00:00+09:00') });
  const data = initialData();
  const timer = data.timers[1];
  data.activeId = timer.id;
  timer.elapsed = 12 * 3600_000;
  timer.sessionStart = Date.parse('2026-11-01T22:00:00+09:00');
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
  await page.goto('/');
  await page.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
  await page.setViewportSize({ width: 320, height: 176 });
  await page.locator('.mini').evaluate(el => el.classList.remove('preview'));
  const fits = await page.locator('.mini-clock').evaluate(el => el.scrollWidth <= el.clientWidth);
  expect(fits).toBe(true);
  await page.getByRole('button', { name: '시작', exact: true }).click();
  await page.clock.fastForward(65_000);
  await page.getByRole('button', { name: '정지하고 기록에 저장' }).click();
  await expect(page.locator('.mini-clock-digits')).toHaveText('00:00');
  await expect(page.locator('.mini-clock-tag')).toHaveText('누적');
  await expect(page.locator('.mini-toasts')).toContainText('작업 시간을 저장했어요');
  await expect(page.getByRole('button', { name: '시작', exact: true })).toBeVisible();
});

test('recording off stays visible and skipping focus still asks before discarding', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-02T10:00:00+09:00') });
  const data = initialData();
  data.timers[0].track = false;
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(data) });
  await page.goto('/');
  await page.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
  await expect(page.locator('.mini-untracked')).toHaveText('기록 꺼짐');
  await page.getByRole('button', { name: '시작', exact: true }).click();
  await page.clock.fastForward(65_000);
  await page.getByRole('button', { name: '미니 모드 설정', exact: true }).click();
  await page.getByRole('button', { name: '현재 단계 건너뛰기' }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await page.getByRole('button', { name: '취소', exact: true }).click();
  await expect(page.getByRole('button', { name: '미니 모드 설정', exact: true })).toBeFocused();
  await expect(page.locator('.mini-status')).toHaveText('집중');
});
