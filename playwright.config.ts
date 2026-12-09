import { defineConfig } from '@playwright/test';
import { E2E_BASE_URL, E2E_PORT } from './tests/e2e/environment';

const browserName = process.env.PLAYWRIGHT_BROWSER ?? 'chromium';
if (browserName !== 'chromium' && browserName !== 'firefox' && browserName !== 'webkit') {
  throw new Error('PLAYWRIGHT_BROWSER must be chromium, firefox or webkit');
}

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: E2E_BASE_URL,
    browserName,
    timezoneId: 'Asia/Seoul',
    locale: 'ko-KR',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `node node_modules/vite/bin/vite.js --host 127.0.0.1 --port ${E2E_PORT} --mode e2e`,
    url: E2E_BASE_URL,
    reuseExistingServer: false,
  },
});
