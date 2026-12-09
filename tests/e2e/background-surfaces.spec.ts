import { test } from '@playwright/test';
import { verifyBackgroundSurfaces } from '../background-surfaces.mjs';

test('saved backgrounds are visible in working areas, every mini layout and the real settings previews', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1120, height: 760 });
  await page.goto('/');
  await verifyBackgroundSurfaces(page, 'output/background-fix-web');
});
