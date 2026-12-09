import { expect, test } from '@playwright/test';

test('project menu has no check mark, deletes with the trash icon and creates a project at the bottom', async ({ page }) => {
  await page.goto('/');
  const trigger = page.locator('.project-control .select');
  await trigger.click();
  const list = page.getByRole('listbox', { name: '프로젝트' });
  await expect(list.getByRole('option')).not.toHaveCount(0);
  await expect(list.locator('.option-check')).toHaveCount(0);
  await expect(list.locator('.option-remove').first()).toBeVisible();

  // 맨 아래 새 프로젝트: 만들면 바로 그 프로젝트가 선택되고 설정 창이 열린다.
  const before = await list.getByRole('option').count();
  await page.getByRole('button', { name: '새 프로젝트', exact: true }).click();
  await expect(page.getByRole('dialog', { name: /프로젝트 설정/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await trigger.click();
  await expect(list.getByRole('option')).toHaveCount(before + 1);
  await expect(list.getByRole('option', { name: '새 프로젝트', selected: true })).toHaveCount(1);

  // 휴지통: 지우기 창이 뜨고, 확인하면 목록에서 사라진다.
  await list.getByRole('option', { name: '새 프로젝트' }).locator('.option-remove').click();
  const dialog = page.getByRole('dialog', { name: "'새 프로젝트' 프로젝트 지우기" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '지우기', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await trigger.click();
  await expect(list.getByRole('option')).toHaveCount(before);
});

test('project actions are reachable by keyboard and return focus to the project selector', async ({ page }) => {
  await page.goto('/');
  const select = page.getByRole('combobox', { name: '프로젝트', exact: true });
  const list = page.getByRole('listbox', { name: '프로젝트' });
  const create = page.getByRole('button', { name: '새 프로젝트', exact: true });
  await select.press('ArrowDown');
  await list.press('Tab');
  await expect(create).toBeFocused();
  await create.press('Shift+Tab');
  await expect(list).toBeFocused();
  await list.press('Tab');
  await create.press('Tab');
  await expect(page.locator('.project-control > .icon-btn')).toBeFocused();
  await select.press('ArrowDown');
  await list.press('Tab');
  await create.press('Enter');
  await expect(page.getByRole('dialog', { name: /프로젝트 설정/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(select).toBeFocused();
  await select.press('ArrowDown');
  await list.press('Delete');
  await expect(page.getByRole('dialog', { name: /프로젝트 지우기/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(select).toBeFocused();
});
