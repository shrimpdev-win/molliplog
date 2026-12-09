import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

const appVersion: string = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(appVersion) },
  // Large-history integrity cases should not compete with a fork per CPU.
  test: { include: ['tests/**/*.test.ts'], pool: 'forks', maxWorkers: 4 },
});
