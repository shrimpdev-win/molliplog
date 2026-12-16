# Security Policy

## Reporting a vulnerability

Please report suspected security issues privately by emailing **shrimpdev001@gmail.com**.

Include:

- The Molliplog version and Windows version
- Affected feature or component
- Clear steps to reproduce using sample data
- Observed impact and any relevant error messages

Before sharing logs or screenshots, redact personal records, local file paths, tokens, and account details. Please coordinate public disclosure with the maintainer until a fix is available.

## Security model (v0.2.49)

- **Local-first storage & symlink protection.** Work records, custom characters, and sound packs are stored locally in the app data directory using atomic writes (`temp` + `sync_all` + rename). File readers and writers reject symlinks, enforce bounded sizes, validate file names and IDs against strict allowlists, and block gzip expansion bombs (`256 MB` hard cap). See [`src-tauri/src/storage.rs`](src-tauri/src/storage.rs), [`src-tauri/src/character.rs`](src-tauri/src/character.rs), and [`src-tauri/src/time_proof.rs`](src-tauri/src/time_proof.rs).
- **Windows DPAPI token encryption & OAuth hardening.** Google Drive sync is strictly opt-in and requests only the narrow `drive.appdata` scope. On Windows, saved refresh tokens are encrypted at rest with Windows DPAPI (`CryptProtectData` / `CryptUnprotectData`), and sensitive in-memory buffers are zeroed after use. The loopback OAuth listener enforces strict `state` matching, single `Host` header validation, active-port verification, and concurrent connection limits. See [`src-tauri/src/oauth.rs`](src-tauri/src/oauth.rs).
- **Least-privilege capabilities & production CSP.** Tauri capabilities limit network access to Google Drive/OAuth endpoints and the `shrimpdev.win` version check API, without exposing raw filesystem or direct `store:default` IPC to the WebView. The production Content Security Policy disables `unsafe-eval`, inline scripts, frames, forms, and objects. See [`src-tauri/capabilities/desktop.json`](src-tauri/capabilities/desktop.json) and [`src-tauri/tauri.conf.json`](src-tauri/tauri.conf.json).
- **Release page allowlist.** Opening an update page from the app validates the target URL against an exact 4-locale allowlist on `https://shrimpdev.win/` so the command cannot launch arbitrary URLs. See [`src-tauri/src/update_open.rs`](src-tauri/src/update_open.rs).
- **Verified Windows installer staging.** The Molly Pocket Card setup launcher verifies the embedded NSIS payload's SHA-256 digest in a locked staging file before launching it, clears inherited WebView2 debugger/profile environment overrides, and runs as `asInvoker` for per-user installation. See [`installer/src/payload.rs`](installer/src/payload.rs) and [`installer/src/main.rs`](installer/src/main.rs).
- **Isolated debug/test hooks.** Test profile overrides (`MOLLIPLOG_TEST_DATA_DIR`) and loopback HTTP test capabilities are compiled out of production release builds (`#[cfg(any(debug_assertions, feature = "review-profile"))]`). See [`src-tauri/src/lib.rs`](src-tauri/src/lib.rs).
- **Code signing & build provenance.** See [CODE_SIGNING.md](CODE_SIGNING.md) for the SignPath Foundation code signing policy, maintainer roles, and privacy disclosures.
