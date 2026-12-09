import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { chromium } from '@playwright/test';

async function resolveAxeSource() {
  if (process.env.AXE_SOURCE) {
    const explicit = path.resolve(process.env.AXE_SOURCE);
    try {
      await fs.access(explicit);
      return explicit;
    } catch {
      throw new Error(
        `AXE_SOURCE points to a missing file: ${explicit}. Set AXE_SOURCE to a valid axe.min.js path or install axe-core.`
      );
    }
  }
  const candidates = [];
  const require = createRequire(import.meta.url);
  try {
    candidates.push(require.resolve('axe-core/axe.min.js'));
  } catch {
    // axe-core is optional; fall back to local review bundle.
  }
  candidates.push(path.resolve('.design-review/package/axe.min.js'));
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Try next fallback location.
    }
  }
  throw new Error(
    'Could not find axe.min.js. Set AXE_SOURCE=/path/to/axe.min.js, install axe-core (npm install --no-save axe-core), or place axe.min.js at .design-review/package/axe.min.js.'
  );
}

const axeSource = await resolveAxeSource();
const output = process.env.AUDIT_OUTPUT ?? '.design-review/quality';
const appUrl = process.env.AUDIT_URL ?? 'http://localhost:1420';
await fs.mkdir(output, { recursive: true });
const browser = await chromium.launch();
const report = { at: new Date().toISOString(), screens: [] };
try {
  for (const theme of ['light', 'dark']) {
    for (const width of [1280, 640, 360, 300]) {
      // 640 CSS px at DPR 2 models the reflow and pixel density of a 1280px
      // desktop viewport at 200% zoom; it is not a real browser zoom shortcut.
      const deviceScaleFactor = width === 640 ? 2 : 1;
      const height = width === 300 ? 520 : width === 360 ? 760 : 900;
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor, colorScheme: theme, timezoneId: 'Asia/Seoul', locale: 'ko-KR' });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(appUrl);
      await page.locator('.app').waitFor();
      await page.evaluate(async () => {
        const { Repository } = await import('/src/lib/repository.ts');
        const { initialData } = await import('/src/state/defaults.ts');
        const repository = await Repository.open();
        const current = await repository.backend.read();
        const data = initialData();
        data.settings.theme = 'system';
        const today = new Date().setHours(0, 0, 0, 0);
        data.sessions = Array.from({ length: 12 }, (_, i) => {
          const start = today - Math.floor(i / 3) * 86400000 + (8 + i % 3) * 3600000;
          return { id: `review-${i}`, name: `검토한 작업 ${i + 1}`, projectId: i % 2 ? 'p-dev' : 'p-plan', kind: i % 2 ? 'pomodoro' : 'manual',
            start, end: start + 1500000, duration: 1500000, segments: [{ start, end: start + 1500000 }],
            note: '작업 메모와 정확한 시간', tags: ['검토', '집중'], ...(i % 2 ? { pomodoroCompleted: true } : {}) };
        });
        await repository.save(data, current?.revision ?? 0);
        repository.close();
        localStorage.setItem('molliplog:report-query:v1', JSON.stringify({ range: 'month' }));
      });
      for (const view of ['timer', 'log', 'settings']) {
        await page.goto(`${appUrl}/#${view}`);
        await page.locator('.app').waitFor();
        await page.locator(view === 'timer' ? '.timer-card' : '.page h1').waitFor();
        if (view === 'settings') await page.locator('.settings-page:not(.settings-placeholder)').waitFor();
        await page.evaluate(() => document.fonts.ready);
        await page.addScriptTag({ path: axeSource });
        const result = await page.evaluate(async () => {
          const result = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'] } });
          return { violations: result.violations.map(rule => ({ id: rule.id, impact: rule.impact, description: rule.description,
            nodes: rule.nodes.map(node => ({ target: node.target, summary: node.failureSummary })) })),
            incomplete: result.incomplete.map(rule => ({ id: rule.id, nodes: rule.nodes.length })),
            overflow: document.documentElement.scrollWidth > innerWidth,
            buttonsWithoutNames: [...document.querySelectorAll('button')].filter(button => button.getBoundingClientRect().width && !button.textContent?.trim() && !button.getAttribute('aria-label') && !button.getAttribute('aria-labelledby')).length };
        });
        report.screens.push({ theme, width, deviceScaleFactor, view, ...result, errors: [...errors] });
        await page.screenshot({ path: `${output}/${theme}-${width}-${view}.png`, fullPage: true });
        const scroll = page.locator('.page').first();
        if (await scroll.count()) {
          await scroll.evaluate(element => { element.scrollTop = element.scrollHeight; });
          const lower = await page.evaluate(async () => {
            const result = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'] } });
            return result.violations.map(rule => ({ id: rule.id, impact: rule.impact, nodes: rule.nodes.map(node => ({ target: node.target, summary: node.failureSummary })) }));
          });
          report.screens.push({ theme, width, deviceScaleFactor, view, position: 'bottom', violations: lower });
          await page.screenshot({ path: `${output}/${theme}-${width}-${view}-bottom.png`, fullPage: true });
        }
        if (view === 'settings') {
          await page.getByRole('button', { name: '설정 항목 이동', exact: true }).click();
          const menu = await page.evaluate(async () => {
            const result = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'] } });
            return result.violations.map(rule => ({ id: rule.id, impact: rule.impact, nodes: rule.nodes.map(node => ({ target: node.target, summary: node.failureSummary })) }));
          });
          report.screens.push({ theme, width, deviceScaleFactor, view, position: 'navigation', violations: menu });
          await page.screenshot({ path: `${output}/${theme}-${width}-settings-navigation.png`, fullPage: true });
          await page.keyboard.press('Escape');
        }
        console.log(JSON.stringify({ theme, width, view, violations: result.violations.map(rule => ({ id: rule.id, nodes: rule.nodes.length })), overflow: result.overflow, errors }));
      }
      await context.close();
    }
  }
} finally {
  await fs.writeFile(`${output}/ui-audit.json`, JSON.stringify(report, null, 2));
  await browser.close();
}
