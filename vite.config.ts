import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const appVersion: string = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;

// Tauri 모바일 개발 때는 TAURI_DEV_HOST 로 기기에서 접속할 주소가 들어온다
const host = process.env.TAURI_DEV_HOST;

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(appVersion) },
  // E2E owns its server and dependency cache. A development HMR reload must
  // never replace an in-progress file chooser or recovery flow during checks.
  cacheDir: mode === 'e2e' ? `.design-review/vite-e2e-${process.env.MOLLIPLOG_E2E_PORT ?? 1422}` : undefined,
  clearScreen: false,
  build: {
    // 작은 글꼴 조각도 파일로 둔다. data: 로 넣으면 CSP(font-src 'self')가 막는다
    assetsInlineLimit: (file) => (file.endsWith('.woff2') ? false : undefined),
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: mode === 'e2e' ? false : host ? { protocol: 'ws', host, port: 1421 } : undefined,
    watch: { ignored: ['**/src-tauri/**', '**/.design-review/**', '**/test-results/**'] },
  },
}));
