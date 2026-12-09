import { expect, test } from '@playwright/test';
import { initialData } from '../../src/state/defaults';
import { MIN } from '../../src/lib/time';

test('compact settings navigation remains reachable at the bottom and places headings below it', async ({ page }) => {
  await page.setViewportSize({ width: 300, height: 520 });
  await page.goto('/#settings');
  const navigation = page.getByRole('navigation', { name: '설정 바로가기', exact: true });
  const trigger = navigation.getByRole('button', { name: '설정 항목 이동', exact: true });
  await expect(trigger).toBeEnabled();
  expect((await navigation.boundingBox())!.height).toBeLessThan(60);
  await expect(page.getByRole('group', { name: '밝기', exact: true })).toBeInViewport();
  await page.locator('.settings-page').evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(trigger).toBeInViewport({ ratio: 1 });
  await trigger.focus(); await trigger.press('Enter');
  const chooser = page.getByRole('dialog', { name: '설정 항목', exact: true });
  await expect(chooser.getByRole('button', { name: '언어', exact: true })).toBeFocused();
  await page.keyboard.press('Escape'); await expect(trigger).toBeFocused();
  for (const [label, id] of [
    ['언어', 'language-settings'],
    ['프로젝트', 'project-settings'], ['모양', 'appearance-settings'], ['실행', 'startup-settings'], ['배경', 'background-settings'],
    ['캐릭터', 'character-settings-title'], ['사운드', 'sound-settings-title'], ['미니 모드', 'mini-layout-settings'],
    ['사진 저장', 'capture-settings'], ['목표 · 알림', 'notification-settings'], ['화면 표시', 'display-settings'],
    ['백업 · 초기화', 'backup-transfer'], ['동기화', 'drive-sync'],
  ]) {
    await trigger.click();
    await chooser.getByRole('button', { name: label, exact: true }).click();
    const target = page.locator(`#${id}`);
    const heading = await target.locator('h2').count() ? target.locator('h2').first() : target;
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport({ ratio: 1 });
    expect((await heading.boundingBox())!.y).toBeGreaterThanOrEqual((await navigation.boundingBox())!.y + (await navigation.boundingBox())!.height);
  }
  expect(await page.locator('.settings-page').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test('record pagination brings the first row into view and allows a direct page jump', async ({ page }) => {
  await page.setViewportSize({ width: 300, height: 520 });
  const data = initialData(), now = Date.now();
  data.sessions = Array.from({ length: 301 }, (_, index) => ({ id: `record-${index}`, name: `기록 ${index + 1}`, projectId: 'p-dev', kind: 'manual',
    start: now - (index + 1) * MIN, end: now - index * MIN, duration: MIN }));
  await page.addInitScript(data => localStorage.setItem('molliplog:data:v1', JSON.stringify(data)), data);
  await page.goto('/#log');
  await page.getByRole('button', { name: '다음 기록', exact: true }).click();
  await expect(page.locator('.record-entry').first()).toContainText('기록 51');
  await expect(page.locator('.record-entry').first()).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.day-group h2').first()).toBeFocused();
  const input = page.getByRole('textbox', { name: '이동할 기록 페이지', exact: true });
  await input.fill('99'); await input.press('Enter');
  await expect(page.locator('.record-page-jump [role=alert]')).toContainText('1부터 7');
  await expect(page.locator('.result-pagination')).toContainText('2 / 7');
  await input.fill('7'); await input.press('Enter');
  await expect(page.locator('.record-entry')).toHaveCount(1);
  await expect(page.locator('.record-entry')).toContainText('기록 301');
  await expect(page.locator('.record-entry')).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: '다음 기록', exact: true })).toBeDisabled();
  await expect(page.locator('.record-total')).toHaveText('5시간 1분');
  await input.fill('1'); await input.press('Enter');
  await expect(page.locator('.record-entry')).toHaveCount(50);
  await expect(page.locator('.record-entry').first()).toContainText('기록 1');
  await expect(page.locator('.record-entry').first()).toBeInViewport({ ratio: 1 });
});
