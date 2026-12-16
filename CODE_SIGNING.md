# Code Signing Policy

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

## Scope of Signed Binaries

- Only official Windows release binaries of **Molliplog** built directly from this public repository (`shrimpdev-win/molliplog`) on GitHub-hosted Windows runners (`windows-latest`) via GitHub Actions (`.github/workflows/sign-release.yml`) are submitted for signing:
  - `molliplog.exe` — main Tauri 2 desktop application executable
  - `Molliplog_<version>_x64-nsis-payload.exe` and its generated `uninstall.exe` — Windows NSIS installer/uninstaller payload
  - `Molliplog_<version>_x64-setup.exe` — Molly Pocket Card Windows setup launcher
- All signed binaries are verified to carry consistent Windows PE version metadata (`ProductName = Molliplog`, matching `ProductVersion` / `FileVersion`).
- Locally built binaries, unverified pull-request or development builds, and third-party upstream binaries not built from this repository are never submitted for signing.
- Signed official Windows installers are distributed exclusively through the official website at [https://shrimpdev.win/en/programs/molliplog/](https://shrimpdev.win/en/programs/molliplog/) (and localized `/ko/`, `/ja/`, `/zh/` pages on `shrimpdev.win`), accompanied by SHA-256 verification hashes. Windows UAC and file properties display **SignPath Foundation** as the verified publisher.

## Key Management

- Private code-signing keys are generated, stored, and used exclusively inside SignPath's Hardware Security Modules (HSM).
- Project maintainers never have access to the raw private key.

## Team Roles and Approval Process

| Role | Member(s) | Responsibility |
| --- | --- | --- |
| **Authors / Committers** | [`@shrimpdev-win`](https://github.com/shrimpdev-win) | Authoring code changes, maintaining build/workflow scripts, verifying CI checks, and tagging official releases. |
| **Reviewers** | [`@shrimpdev-win`](https://github.com/shrimpdev-win) | Reviewing external pull requests, dependency updates, and CI/build pipeline modifications before merging. |
| **Approvers** | [`@shrimpdev-win`](https://github.com/shrimpdev-win) | Manually inspecting each GitHub Actions release build, verifying source provenance and SHA-256 digests, and explicitly approving each production signing request in SignPath. |

- All accounts with repository write access or SignPath signing approval privileges are protected by Multi-Factor Authentication (MFA/2FA) on both GitHub and SignPath.

## Privacy Policy

Molliplog is a local-first Windows desktop application. It does not collect telemetry, analytics, advertisements, device identifiers, or automated crash reports. Work records, timer preferences, custom characters, backgrounds, and sound packs are stored locally on the user's PC.

Molliplog enforces a strict network allowlist ([`src-tauri/capabilities/desktop.json`](src-tauri/capabilities/desktop.json)) and makes only two tightly scoped network connections:

1. **Optional version check (`GET https://shrimpdev.win/api/version/molliplog?lang=<locale>`)**: Fetches a read-only JSON payload containing the latest version number and release notes using only the selected UI language code (`ko`, `en`, `ja`, or `zh`). No user records, account data, or personal identifiers are sent. Automatic version checks can be turned off at any time in **Settings → Update** or from the update notice popover.
2. **Opt-in Google Drive backup (`drive.appdata` scope)**: Disabled by default and never contacted unless the user explicitly signs in with a Google account in **Settings**. When enabled by the user, project and session backups are synced solely to the user's hidden Google Drive `appDataFolder`, and saved OAuth refresh tokens are encrypted at rest with Windows DPAPI. Use of optional Google Drive sync is subject to the [Google Privacy Policy](https://policies.google.com/privacy).

SignPath.io and SignPath Foundation process only build artifacts submitted by CI for code signing and never receive end-user data from Molliplog.

## Security, Compliance & Vulnerability Reporting

- To report a security vulnerability in Molliplog, see [SECURITY.md](SECURITY.md) or email **shrimpdev001@gmail.com**.
- To report suspected misuse of a SignPath Foundation certificate, contact **support@signpath.io** in accordance with the [SignPath Foundation Terms](https://signpath.org/terms). The project maintainer will assist promptly with verification and root-cause investigation.
