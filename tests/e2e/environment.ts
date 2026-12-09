export const E2E_PORT = Number(process.env.MOLLIPLOG_E2E_PORT ?? 1422);
if (!Number.isInteger(E2E_PORT) || E2E_PORT < 1024 || E2E_PORT > 65535) {
  throw new Error('MOLLIPLOG_E2E_PORT must be an integer between 1024 and 65535');
}
export const E2E_BASE_URL = `http://127.0.0.1:${E2E_PORT}`;
export const E2E_EVIDENCE_DIR = process.env.MOLLIPLOG_EVIDENCE_DIR ?? `.design-review/e2e-${process.env.PLAYWRIGHT_BROWSER ?? 'chromium'}-${E2E_PORT}`;
