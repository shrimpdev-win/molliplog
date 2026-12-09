# Installer presentation

`template.nsi` is based on [Tauri CLI 2.12.4's NSIS template](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.12.4/crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi), under the included MIT license. Changes are limited to upgrade-page text, layout, colors and show callbacks. Version comparison, registry identity, install/uninstall actions, shortcuts and data handling remain upstream behavior.

`branding.nsh` provides localized copy and shared colors. It is explicitly included as UTF-8 and uses the Windows font family `Malgun Gothic` at 11 pt for legible Korean dialog text. The installer uses system DPI awareness: native MUI and nsDialogs retain consistent fonts when moving between monitors. PerMonitorV2 caused the welcome/finish controls to fall back to a smaller font after a monitor transition.

Welcome and finish art is 656 × 1256 pixels; header art is 600 × 228 pixels. Artwork text is at least 11 logical pixels, and the header contains only the mascot and product name. The generator retains its 4× rasterization. Both bitmap controls use `FitControl` to keep their bounds fixed; `AspectFitHeight` expanded the sidebar over the first characters of Korean text. Show callbacks load the original artwork and use GDI HALFTONE resampling to fit it inside the control, preserving its aspect ratio and filling unused space with the page background. Replaced bitmaps, source bitmaps, brushes and drawing contexts are released; failed resampling retains the initial MUI bitmap.

Regenerate committed BMP assets with `node scripts/build-installer-art.mjs`. The source illustration is `app-icon.svg`; do not replace it with a screenshot. Verify welcome, upgrade, directory and finish pages on 100% and 200% displays, including a monitor transition and installation over the prior release. Check the first character of every welcome/finish line and the space above the finish checkboxes. When capturing with PrintWindow, use the installer's system-DPI coordinate space to avoid cropping the capture on a monitor with a different scale.

When updating Tauri, compare this template against the matching upstream version before rebuilding the installer.
