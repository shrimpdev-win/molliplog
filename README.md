<p align="center"><img src="app-icon.svg" width="88" alt="Molliplog"></p>
<h1 align="center">Molliplog</h1>
<p align="center">A local-first Windows desktop focus timer and work log with per-project timers, automatic program tracking, customizable mini modes, and your own companion character.</p>

<p align="center">
  <a href="https://shrimpdev.win/en/programs/molliplog/"><img alt="Download on shrimpdev.win" src="https://img.shields.io/badge/Download-shrimpdev.win-0f6cbd"></a>
  <a href="https://github.com/shrimpdev-win/molliplog/actions/workflows/check.yml"><img alt="Checks" src="https://github.com/shrimpdev-win/molliplog/actions/workflows/check.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="GPL-3.0-only" src="https://img.shields.io/badge/License-GPL--3.0-blue"></a>
  <a href="https://shrimpdev.win/en/programs/molliplog/"><img alt="Version v0.2.50" src="https://img.shields.io/badge/Version-v0.2.50-326d54"></a>
  <img alt="Tauri 2 · Rust · React 19" src="https://img.shields.io/badge/Stack-Tauri%202%20%C2%B7%20Rust%20%C2%B7%20React%2019-43556c">
  <img alt="Windows x64" src="https://img.shields.io/badge/Platform-Windows%20x64-0078d4">
  <img alt="EN · KO · JA · ZH" src="https://img.shields.io/badge/Languages-EN%20%C2%B7%20KO%20%C2%B7%20JA%20%C2%B7%20ZH-654e88">
</p>

<p align="center">
  <strong><a href="https://shrimpdev.win/en/programs/molliplog/">Official Website &amp; Windows Download (shrimpdev.win)</a></strong> · <a href="https://shrimpdev.win/ko/programs/molliplog/">한국어 다운로드 페이지</a>
</p>

**English** | [한국어](README.ko.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/hero-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/hero-light.png">
  <img src="docs/screenshots/hero-light.png" alt="Molliplog desktop focus timer showing a project timer, Molly companion, and focus session controls" width="100%">
</picture>

## Why Molliplog?

Molliplog keeps each study or work project on its own timer and records real focused intervals locally on your Windows PC — no account, subscription, or telemetry required. Watch specific apps to track only active work time, shrink the timer into a proportional mini window while you work, and personalize your workspace with custom characters, backgrounds, and sound packs.

| Mini mode (Character Card) | Work log & insights |
| :--- | :--- |
| <img src="docs/screenshots/mini-companion.png" width="320" alt="Molliplog Character Card mini mode floating over a workspace"> | <img src="docs/screenshots/records-light.png" width="360" alt="Molliplog records view showing daily totals, project breakdown, and session history"> |

## Key features

| Area | How it works |
| --- | --- |
| Per-project independent timers | Choose **Pomodoro** (with optional **Flow** overtime), **Stopwatch** (with laps), or **Countdown** (`1–1440` min) per project and run multiple timers independently. |
| Windows program tracking & idle pause | Attach multiple desktop executables or UWP apps to a project, optionally auto-start when a watched app launches, and pause automatically after `1–7200` seconds without keyboard/mouse input. |
| Three proportional mini modes | Switch between **Character Card**, **Horizontal Card**, and **Slim Bar**, resize proportionally from `50%` to `200%` (automatically capped to fit your screen), pin always-on-top, and double-click empty space to restore the full window. |
| Built-in & custom characters, backgrounds & sounds | Switch directly between three built-in Molly styles (**Default Molly**, **Ink-Line Molly**, **Pixel Molly**) or import still images, sprite sheets, GIF, APNG, animated WebP, or Aseprite/TexturePacker atlases mapped to six moods; store up to `12` custom backgrounds (`40 MB` total) alongside built-in presets; build custom sound packs (`20` packs / `60 MB`); export `1080×1080` **Time Proof** PNGs (with optional stopwatch laps). |
| Local-first storage & optional Drive sync | Atomic local file persistence, manual JSON backup/restore, three precision CSV exports, and optional **Google Drive** sync using `appDataFolder`, Windows **DPAPI** refresh-token encryption, and manual cleanup of old remote snapshots. |
| Four built-in languages | Offline UI translations in **English**, **Korean**, **Japanese**, and **Simplified Chinese** (`EN · KO · JA · ZH`). User-entered project names and records are never altered. |

### Keyboard shortcuts

| Shortcut | Scope | Action |
| --- | --- | --- |
| `Space` | In app | Start or pause the active timer |
| `L` | In app | Record a stopwatch lap |
| `M` | In app | Toggle mini mode |
| `Ctrl+Alt+Space` *(customizable)* | Global (optional, Windows) | Start or pause from any app |
| `Ctrl+Alt+M` *(customizable)* | Global (optional, Windows) | Toggle mini mode from any app |

## Download and install

Download the official Windows x64 installer from the Molliplog website:

- **English**: [**Download Molliplog on shrimpdev.win**](https://shrimpdev.win/en/programs/molliplog/)
- **한국어**: [**개발새우(shrimpdev.win)에서 내려받기**](https://shrimpdev.win/ko/programs/molliplog/)
- **日本語**: [shrimpdev.win でダウンロード](https://shrimpdev.win/ja/programs/molliplog/) · **简体中文**: [在 shrimpdev.win 下载](https://shrimpdev.win/zh/programs/molliplog/)

Run `Molliplog_0.2.50_x64-setup.exe` to install or upgrade in place with the four-language **Molly Pocket Card** installer while keeping your existing records, settings, and characters.

## Build from source

On Windows, install **Node.js 24 LTS**, the **Rust stable** MSVC toolchain, **Visual Studio Build Tools** (Desktop development with C++), and the **Microsoft Edge WebView2 Runtime**.

Molliplog runs completely locally without any `.env.local` file. If you want to test optional Google Drive sync with your own OAuth client, copy [`env.example`](env.example) to `.env.local` and fill in your client IDs.

```powershell
npm ci
npm run tauri dev  # starts the Vite dev server automatically for the desktop app
# npm run dev      # optional: run the web UI only at http://localhost:1420
```

Run type checking, unit tests, and Rust tests from the repository root:

```powershell
npm run check
npm test
cargo test --locked --manifest-path src-tauri/Cargo.toml
cargo test --locked --manifest-path installer/Cargo.toml
```

## Documentation

| For | Read |
| --- | --- |
| Release history | [Changelog](CHANGELOG.md) |
| Contributing guidelines | [Contributing](CONTRIBUTING.md) |
| Security model and vulnerability reporting | [Security policy](SECURITY.md) |
| Windows code signing policy & privacy | [Code signing policy](CODE_SIGNING.md) |

## Code signing policy

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

- **Committers, reviewers, and approvers**: [`@shrimpdev-win`](https://github.com/shrimpdev-win) (all repository and SignPath access protected by MFA).
- **Build & privacy policy**: Only official Windows release builds produced transparently on GitHub-hosted runners from this repository are submitted for signing. Molliplog collects no telemetry or analytics; see the full [Code signing policy](CODE_SIGNING.md) for scope, optional update checks, and opt-in Google Drive sync privacy details.

## License

Copyright © 2026 shrimpdev. Molliplog is distributed under the GNU General Public License v3.0 (`GPL-3.0-only`). See [LICENSE](LICENSE) for the full text.

- Bundled UI fonts (**Jua** and **Gowun Dodum**) are licensed under the SIL Open Font License 1.1 (`OFL-1.1`).
- The customized Windows NSIS template in `src-tauri/installer/` is derived from Tauri CLI under the MIT License ([`src-tauri/installer/TAURI-LICENSE-MIT`](src-tauri/installer/TAURI-LICENSE-MIT)).
