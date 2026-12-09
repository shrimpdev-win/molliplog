import { expect, test, type Page } from '@playwright/test';
import pkg from '../../package.json' with { type: 'json' };
import { RELEASE_API_URL, UPDATE_PREFS_KEY } from '../../src/lib/updateCheck';

const CURRENT_APP_VERSION = pkg.version;
const NEXT_VERSION = '9.9.9';

const MOCK_NOTES: Record<string, string[]> = {
  ko: [
    '제목 표시줄에서 새 버전을 조용히 알려 주고 바로 개발새우로 이동해요.',
    '나중에·이번 버전 건너뛰기·자동 확인 끄기를 모두 지원해요.',
  ],
  en: [
    'Quiet title bar update alerts that open ShrimpDev directly.',
    'Supports Later, Skip this version, and Turn off auto-check.',
  ],
  ja: [
    'タイトルバーで静かに新バージョンをお知らせし、ShrimpDev を直接開きます。',
    'あとで・このバージョンをスキップ・自動確認オフに対応しました。',
  ],
  zh: [
    '在标题栏轻柔提示新版本，并可直接前往 ShrimpDev 获取。',
    '支持稍后再说、跳过此版本和关闭自动检查。',
  ],
};

async function enableE2eUpdateCheck(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('molliplog:e2e-update', '1');
    const opened: string[] = [];
    (window as unknown as { __openedUrls: string[] }).__openedUrls = opened;
    window.open = ((url?: string | URL) => {
      if (url) opened.push(String(url));
      return null;
    }) as typeof window.open;
    const ensureNativeTitlebar = () => {
      document.documentElement.classList.add('desktop-window');
      document.querySelector('.titlebar')?.classList.add('native-titlebar');
    };
    const observer = new MutationObserver(ensureNativeTitlebar);
    window.addEventListener('DOMContentLoaded', () => {
      ensureNativeTitlebar();
      observer.observe(document.body, { childList: true, subtree: true });
    });
  });
}

/** Browser builds hide `.titlebar:not(.native-titlebar)` at narrow widths; expose the native desktop titlebar in E2E. */
async function showNativeTitlebar(page: Page) {
  await page.evaluate(() => {
    document.documentElement.classList.add('desktop-window');
    document.querySelector('.titlebar')?.classList.add('native-titlebar');
  });
}

async function mockVersionApi(page: Page, options: {
  version?: string;
  status?: number;
  onHit?: (url: string) => void;
} = {}) {
  const { version = NEXT_VERSION, status = 200, onHit } = options;
  await page.route(`${RELEASE_API_URL}*`, async (route) => {
    const reqUrl = route.request().url();
    onHit?.(reqUrl);
    if (status !== 200) {
      await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ error: 'failed' }) });
      return;
    }
    const lang = new URL(reqUrl).searchParams.get('lang') ?? 'ko';
    const safeLang = ['ko', 'en', 'ja', 'zh'].includes(lang) ? lang : 'ko';
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        slug: 'molliplog',
        name: 'Molliplog',
        nameKo: '몰입로그',
        version,
        date: '2026-12-05',
        notes: MOCK_NOTES[safeLang],
        pageUrl: `https://shrimpdev.win/${safeLang}/programs/molliplog/`,
        lang: safeLang,
      }),
    });
  });
}

test('shows green titlebar update icon, pauses pulse while running, opens popover, and navigates to ShrimpDev', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await enableE2eUpdateCheck(page);
  await mockVersionApi(page);
  await page.goto('/');
  await showNativeTitlebar(page);

  const updBtn = page.getByRole('button', { name: `새 버전 v${NEXT_VERSION} 안내`, exact: true });
  await expect(updBtn).toBeVisible();
  await expect(updBtn).not.toHaveAttribute('data-running', 'true');

  // Starting the timer marks the button as running so the pulse stops.
  await page.getByRole('button', { name: '시작', exact: true }).click();
  await expect(updBtn).toHaveAttribute('data-running', 'true');
  await page.getByRole('button', { name: '일시정지', exact: true }).click();

  await updBtn.click();
  const dialog = page.getByRole('dialog', { name: '새 버전 안내', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(`v${CURRENT_APP_VERSION}`);
  await expect(dialog).toContainText(`v${NEXT_VERSION}`);
  await expect(dialog).toContainText('2026-12-05');
  await expect(dialog.locator('.upd-notes')).toHaveCount(0);

  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(4);
  expect(box!.x + box!.width).toBeLessThanOrEqual(356);

  await dialog.getByRole('button', { name: /개발새우에서 받기/ }).click();
  await expect(dialog).toHaveCount(0);
  const opened = await page.evaluate(() => (window as unknown as { __openedUrls: string[] }).__openedUrls);
  expect(opened).toEqual(['https://shrimpdev.win/ko/programs/molliplog/']);
});

test('supports all 3 opt-out actions: Later (session hide), Skip this version (persistent), and Turn off auto-check', async ({ page }) => {
  await page.setViewportSize({ width: 300, height: 520 });
  await enableE2eUpdateCheck(page);
  let hits = 0;
  await mockVersionApi(page, { onHit: () => { hits += 1; } });
  await page.goto('/');
  await showNativeTitlebar(page);

  const updBtn = page.getByRole('button', { name: `새 버전 v${NEXT_VERSION} 안내`, exact: true });
  await expect(updBtn).toBeVisible();

  // 1. "나중에" hides the icon for this session, and it reappears on next launch.
  await updBtn.click();
  const dialog = page.getByRole('dialog', { name: '새 버전 안내', exact: true });
  await expect(dialog).toBeVisible();
  const box300 = await dialog.boundingBox();
  expect(box300!.x).toBeGreaterThanOrEqual(4);
  expect(box300!.x + box300!.width).toBeLessThanOrEqual(296);
  await dialog.getByRole('button', { name: '나중에', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(updBtn).toHaveCount(0);

  await page.reload();
  await showNativeTitlebar(page);
  await expect(updBtn).toBeVisible();

  // 2. "이번 버전 건너뛰기" persists across reloads and can be restored in Settings.
  await updBtn.click();
  await page.getByRole('button', { name: '이번 버전 건너뛰기', exact: true }).click();
  await expect(updBtn).toHaveCount(0);
  await page.reload();
  await showNativeTitlebar(page);
  await page.waitForTimeout(300);
  await expect(updBtn).toHaveCount(0);

  await page.goto('/#settings');
  await showNativeTitlebar(page);
  const updatePanel = page.locator('#update-settings');
  await expect(updatePanel).toContainText(`v${NEXT_VERSION} 건너뜀`);
  await updatePanel.getByRole('button', { name: '알림 다시 켜기', exact: true }).click();
  await expect(updBtn).toBeVisible();

  // 3. "자동 확인 끄기" hides the icon immediately and makes 0 auto requests on reload.
  await updBtn.click();
  await page.getByRole('button', { name: '자동 확인 끄기', exact: true }).click();
  await expect(updBtn).toHaveCount(0);
  const stored = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) || '{}'), UPDATE_PREFS_KEY);
  expect(stored.autoCheck).toBe(false);

  // Clear lastCheckedAt to prove auto-check is genuinely skipped by autoCheck=false, not TTL cache.
  await page.evaluate((k) => {
    const cur = JSON.parse(localStorage.getItem(k) || '{}');
    cur.lastCheckedAt = null;
    localStorage.setItem(k, JSON.stringify(cur));
  }, UPDATE_PREFS_KEY);
  const hitsBeforeReload = hits;
  await page.reload();
  await showNativeTitlebar(page);
  await page.waitForTimeout(350);
  expect(hits).toBe(hitsBeforeReload);
  await expect(updBtn).toHaveCount(0);
});

test('supports manual Settings check, recoverable network error, and up-to-date status', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await page.addInitScript((k) => {
    localStorage.setItem(k, JSON.stringify({ autoCheck: false, skippedVersion: null, lastCheckedAt: null, cachedRelease: null }));
  }, UPDATE_PREFS_KEY);

  let fail = true;
  await page.route(`${RELEASE_API_URL}*`, async (route) => {
    if (fail) {
      await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"down"}' });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        slug: 'molliplog',
        name: 'Molliplog',
        nameKo: '몰입로그',
        version: CURRENT_APP_VERSION,
        date: '2026-12-04',
        notes: [],
        pageUrl: 'https://shrimpdev.win/ko/programs/molliplog/',
        lang: 'ko',
      }),
    });
  });

  await page.goto('/#settings');
  const panel = page.locator('#update-settings');
  await expect(panel).toContainText(`v${CURRENT_APP_VERSION}`);

  await panel.getByRole('button', { name: '지금 확인', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('업데이트를 확인하지 못했어요');

  fail = false;
  await panel.getByRole('button', { name: '지금 확인', exact: true }).click();
  await expect(panel.getByRole('alert')).toHaveCount(0);
  await expect(panel).toContainText('최신 버전');
});

test('mini mode shows compact green update badge and opens popover on return', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await enableE2eUpdateCheck(page);
  await mockVersionApi(page);
  await page.goto('/');
  await showNativeTitlebar(page);

  const updBtn = page.getByRole('button', { name: `새 버전 v${NEXT_VERSION} 안내`, exact: true });
  await expect(updBtn).toBeVisible();

  await page.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
  const miniUpd = page.getByRole('button', { name: `새 버전 v${NEXT_VERSION} 보기`, exact: true });
  await expect(miniUpd).toBeVisible();
  await miniUpd.click();
  await showNativeTitlebar(page);

  const dialog = page.getByRole('dialog', { name: '새 버전 안내', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(`v${NEXT_VERSION}`);
});

test('renders cleanly across 300x520 and 360x760 in light and dark themes with full desktop titlebar buttons', async ({ page }, testInfo) => {
  await enableE2eUpdateCheck(page);
  await mockVersionApi(page);

  for (const [label, size, theme] of [
    ['300-light', { width: 300, height: 520 }, 'light'],
    ['300-dark', { width: 300, height: 520 }, 'dark'],
    ['360-light', { width: 360, height: 760 }, 'light'],
    ['360-dark', { width: 360, height: 760 }, 'dark'],
  ] as const) {
    await page.setViewportSize(size);
    await page.emulateMedia({ colorScheme: theme });
    await page.goto('/');
    await showNativeTitlebar(page);

    const updBtn = page.getByRole('button', { name: `새 버전 v${NEXT_VERSION} 안내`, exact: true });
    await expect(updBtn).toBeVisible();

    // Check titlebar geometry: no overflow, update button is never larger than sibling buttons, and has vertical breathing room.
    const tbMetrics = await page.evaluate(() => {
      const tb = document.querySelector('.titlebar') as HTMLElement;
      const upd = document.querySelector('.tb-btn.tb-upd') as HTMLElement;
      const sibling = document.querySelector('.tb-btn:not(.tb-upd)') as HTMLElement;
      const tbRect = tb.getBoundingClientRect();
      const updRect = upd.getBoundingClientRect();
      const sibRect = sibling.getBoundingClientRect();
      return {
        noOverflow: tb.scrollWidth <= tb.clientWidth + 1,
        updW: updRect.width,
        updH: updRect.height,
        sibW: sibRect.width,
        sibH: sibRect.height,
        topGap: updRect.top - tbRect.top,
        bottomGap: tbRect.bottom - updRect.bottom,
      };
    });
    expect(tbMetrics.noOverflow).toBe(true);
    expect(tbMetrics.updW).toBeLessThanOrEqual(tbMetrics.sibW);
    expect(tbMetrics.updH).toBeLessThanOrEqual(tbMetrics.sibH);
    expect(tbMetrics.topGap).toBeGreaterThanOrEqual(5);
    expect(tbMetrics.bottomGap).toBeGreaterThanOrEqual(5);

    await updBtn.click();
    const dialog = page.getByRole('dialog', { name: '새 버전 안내', exact: true });
    await expect(dialog).toBeVisible();
    const popBox = await dialog.boundingBox();
    expect(popBox).not.toBeNull();
    expect(popBox!.x).toBeGreaterThanOrEqual(4);
    expect(popBox!.x + popBox!.width).toBeLessThanOrEqual(size.width - 4);
    expect(popBox!.y + popBox!.height).toBeLessThanOrEqual(size.height - 4);
    const popNoOverflow = await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
    expect(popNoOverflow).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`update-popover-${label}.png`) });

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }

  // Also capture Settings update card and Mini mode badge at 360x760 light.
  await page.setViewportSize({ width: 360, height: 760 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/#settings');
  await showNativeTitlebar(page);
  const panel = page.locator('#update-settings');
  await panel.scrollIntoViewIfNeeded();
  await expect(panel).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('update-settings-360-light.png') });

  await page.goto('/');
  await showNativeTitlebar(page);
  await page.locator('.titlebar').getByRole('button', { name: '미니 모드', exact: true }).click();
  await expect(page.getByRole('button', { name: `새 버전 v${NEXT_VERSION} 보기`, exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('update-mini-companion-light.png') });
});

test('localizes update notice and release link when switching app language at 300x520', async ({ page }) => {
  await page.setViewportSize({ width: 300, height: 520 });
  await enableE2eUpdateCheck(page);
  await mockVersionApi(page);
  await page.goto('/#settings');
  await showNativeTitlebar(page);

  // Switch app language to English.
  await page.locator('.language-settings select').selectOption({ label: 'English' });

  const enBtn = page.getByRole('button', { name: `Update notice for v${NEXT_VERSION}`, exact: true });
  await expect(enBtn).toBeVisible();
  await enBtn.click();

  const enDialog = page.getByRole('dialog', { name: 'Update notice', exact: true });
  await expect(enDialog).toBeVisible();
  await expect(enDialog).toContainText(`v${NEXT_VERSION}`);
  await expect(enDialog.locator('.upd-notes')).toHaveCount(0);
  const noOverflow = await enDialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
  expect(noOverflow).toBe(true);

  await enDialog.getByRole('button', { name: /Get on ShrimpDev/ }).click();
  const opened = await page.evaluate(() => (window as unknown as { __openedUrls: string[] }).__openedUrls);
  expect(opened).toEqual(['https://shrimpdev.win/en/programs/molliplog/']);
});
