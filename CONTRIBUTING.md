# Contributing to Molliplog

Thank you for your interest in contributing to Molliplog.

## Development environment

On Windows, install:

- **Node.js 24 LTS** and npm
- **Rust stable** (MSVC toolchain) with `rustfmt` and `clippy` components
- **Visual Studio Build Tools** with the **Desktop development with C++** workload
- **Microsoft Edge WebView2 Runtime**

Install dependencies from the repository root with `npm ci`.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Runs the Vite web UI at `http://localhost:1420` (browser IndexedDB backend). |
| `npm run tauri dev` | Launches the native Windows desktop app against the local Vite dev server. |

You do not need a `.env.local` file for normal development. Copy [`env.example`](env.example) to `.env.local` only when testing optional Google Drive sync with your own OAuth client.

## Verify your change

Run these checks from the repository root before opening a pull request:

```powershell
npm run check
npm test
npm run build
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path src-tauri/Cargo.toml
npx playwright install chromium
npm run test:e2e
```

UI changes should be checked at both `300×520` and `360×760` in light and dark themes, and translations should be kept aligned in `src/i18n/messages.json` without translating user-entered names or records.

## Pull requests

- Keep each pull request focused on a single change.
- Describe the problem, the before/after behavior, and the exact verification commands you ran.
- Include screenshots for visual changes and add regression tests for bug fixes where practical.
- Never commit secrets, personal records, `.env.local`, or installer binaries.
- Report security vulnerabilities privately via the [Security policy](SECURITY.md).

By submitting a contribution, you agree to license it under the GNU General Public License version 3 only (`GPL-3.0-only`). See [LICENSE](LICENSE).

## 한국어 요약

Windows에서 Node.js 24 LTS, Rust stable(`rustfmt`, `clippy`), Visual Studio C++ 빌드 도구, WebView2 런타임을 준비한 뒤 `npm ci`를 실행하세요. 웹 화면 개발은 `npm run dev`, 네이티브 기능 확인은 `npm run tauri dev`를 사용합니다. PR을 올리기 전 위 타입 체크·단위 테스트·프론트엔드 빌드·`cargo fmt`/`clippy`/`test`·Playwright E2E 검증 결과를 함께 적어 주세요. 모든 기여물은 프로젝트와 동일한 `GPL-3.0-only` 라이선스로 배포됩니다.
