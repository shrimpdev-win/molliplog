# Changelog

All notable changes to **Molliplog** are documented in this file.

## 0.2.50 - 2026-12-22

Fixed Windows global shortcut registration conflicts and duplicate error notices, and added customizable global shortcuts in Settings.

### Global Shortcuts

- Serialize global shortcut updates across both the frontend IPC queue and Rust (`shortcut_lock`), replace `unregister_all()` with independent per-key registration/unregistration, skip already-registered shortcuts idempotently, and recover stale own-window registrations with a single retry.
- Replace duplicated error prefixes and raw Rust `HotKey { ... }` debug output with concise, localized four-language notices distinguishing external app conflicts from registration/removal failures.
- Allow customizing the Windows global **Start/Pause** (`Ctrl+Alt+Space` default) and **Mini mode** (`Ctrl+Alt+M` default) shortcuts directly in **Settings → Goal · Notifications**, with key-capture pause/resume, duplicate/reserved-key validation, one-click reset to defaults, and backward-compatible backup/sync support.

## 0.2.49 - 2026-12-16

Introduced a redesigned standalone Windows custom installer (**Molly Pocket Card**) with live mascot feedback, four-language setup UI, system light/dark theme sync, and mixed-DPI window calibration.

### Windows Installer

- Replace the default legacy setup wizard UI with the **Molly Pocket Card** custom WebView2 installer (`installer/`), featuring live Cream Cat Molly moods (`idle`, `focus`, `cheer`, `paused`), automatic fresh/upgrade/reinstall detection, and existing autostart/desktop-shortcut state preservation.
- Add instant four-language switching (**Korean**, **English**, **Japanese**, **Simplified Chinese**) following system locale by default, automatic Windows light/dark theme sync, and an inline `GPL-3.0-only` license viewer inside the installer.
- Verify the embedded NSIS payload via SHA-256 inside an exclusively locked, symlink-safe temporary directory before executing silent in-place installation while keeping `%APPDATA%\com.molliplog.app` records and settings intact; automatically fall back to the verified interactive NSIS wizard if WebView2 Runtime is unavailable, and support headless `/S` silent passthrough.
- Add closed-loop mixed-DPI / multi-monitor `fitSize` window calibration so the setup window opens at its exact intended compact size (`376×452` logical px) across high-DPI and mixed-DPI Windows displays.
- Add `scripts/build-windows-installer.ps1` and extend `scripts/check-windows-release.ps1` to verify `installer/Cargo.toml` version alignment.

## 0.2.48 - 2026-12-10

Complete mascot redesign introducing three built-in Molly styles, refreshed app icon and installer artwork, and prop-focused theme color harmony.

### Characters & Branding

- Redesign the default mascot **Molly** into a hand-drawn ink-line cream cat (`#3D2A26` cocoa outline) whose scarf and props follow the active theme accent while keeping natural contrast in both light and dark themes.
- Add two additional built-in Molly options directly in **Settings → Character** without importing external files: **Ink-Line Molly** (hand-drawn tomato redesign) and **Pixel Molly** (handcrafted 24×24 pixel art with 4-frame animations across all 6 timer states driven by `characterClock`).
- Synchronize built-in character selection across main and mini windows and update the Windows taskbar/tray icon automatically when switching between built-in variants.
- Regenerate `app-icon.svg`, Windows/macOS/mobile icon sets, `public/favicon.png`, and NSIS installer artwork (`sidebar.bmp`, `header.bmp`) with the new default Molly artwork.
- Add four-language translations (**Korean**, **English**, **Japanese**, **Simplified Chinese**) and unit/E2E coverage for the new built-in character system.

## 0.2.47 - 2026-12-09

First public open-source release under `GPL-3.0-only`, paired with a comprehensive security, reliability, and UX hardening pass.

### Security & Native Reliability

- Encrypt Google Drive OAuth refresh tokens on Windows using **DPAPI** (`CryptProtectData` / `CryptUnprotectData`), automatically migrating existing local entries and zeroing sensitive buffers after use.
- Harden the local OAuth redirect listener with strict `state` matching, single `Host` header validation, concurrent connection caps, non-blocking preconnect tolerance, and explicit URL/port checks.
- Replace shell-based startup registration with direct Win32 Registry API (`RegOpenKeyExW` / `RegSetValueExW` / `RegDeleteValueW`) verification and user-friendly localized error reporting.
- Restrict frontend capabilities by removing unused direct `store:default` IPC permissions while keeping Rust-side storage strictly bounded and symlink-safe.
- Improve Windows program tracking for UWP (`ApplicationFrameHost.exe`) child apps and guard timer elapsed calculations against backwards system-clock jumps.
- Stream native pack/image file picks with size limits and consistent error deduplication.

### UX, Sync & Internationalization

- Add manual cleanup of older Google Drive sync snapshots when remote backups exceed storage budgets (`128 MB` guidance).
- Require explicit confirmation (`alertdialog`) before deleting custom background images and surface invalid JSON backup errors persistently inline inside the backup panel.
- Enforce `1–1440` minute validation in countdown project settings, keep 4-button dialog footers wrapping cleanly at `300 px`, and refine scaled mini-mode hit areas and compact confirmation layout.
- Allow restoring the main window by double-clicking empty space in mini mode.
- Expand and align **English**, **Korean**, **Japanese**, and **Simplified Chinese** translations across UI controls, sync conflict prompts, and native Rust error messages.

## 0.2.46 - 2026-12-05

- Refined the header and mini-mode update notification button size and softer green styling.
- Simplified the update dialog and settings update card to focus on version info and the download action.

## 0.2.45 - 2026-12-05

- Added unobtrusive update notifications linked to the official `shrimpdev.win` release page, with options to dismiss, skip a version, disable automatic checks, or check manually in Settings.

## 0.2.44 - 2026-12-04

- Added a custom background gallery supporting up to 12 stored images (`40 MB` total) and 6 built-in light/dark-aware presets.
- Improved contrast across dark/pastel background combinations, sound-pack multi-file import, and 4-language UI polish.

## 0.2.43 - 2026-12-02

- Improved multi-monitor window recovery, keyboard accessibility across mini confirmation dialogs, idle-time calculation accuracy, and animated image error handling.

## 0.2.42 - 2026-11-27

- Added optional per-project automatic timer start when a watched Windows program launches.

## 0.2.41 - 2026-11-27

- Added stopwatch lap recording controls across all three mini modes (Character Card, Horizontal Card, and Slim Bar).

## 0.2.40 - 2026-11-21

- Added customizable capture save folder selection in Settings and per-project option to include stopwatch laps in Time Proof PNGs.

## 0.2.38 - 2026-11-17

- Added offline four-language localization (**Korean**, **English**, **Japanese**, **Simplified Chinese**) following system locale by default.

## 0.2.36 - 2026-11-14

- Added multi-program tracking per project and second-granularity idle auto-pause settings.
