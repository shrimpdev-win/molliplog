use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::OnceLock;

static LANGUAGE: AtomicU8 = AtomicU8::new(0);
static MESSAGES: OnceLock<serde_json::Value> = OnceLock::new();

pub fn current_locale() -> &'static str {
    match LANGUAGE.load(Ordering::Relaxed) {
        1 => "en",
        2 => "ja",
        3 => "zh",
        _ => "ko",
    }
}

pub fn text(source: &str) -> String {
    text_in(current_locale(), source)
}

pub fn text_in(locale: &str, source: &str) -> String {
    if locale == "ko" {
        return source.into();
    }
    let messages = MESSAGES.get_or_init(|| {
        serde_json::from_str(include_str!("../../src/i18n/messages.json"))
            .expect("valid translation catalog")
    });
    messages
        .get(source)
        .and_then(|entry| entry.get(locale))
        .and_then(|value| value.as_str())
        .unwrap_or(source)
        .into()
}

#[tauri::command]
pub fn system_locale() -> Option<String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Globalization::{
            GetUserDefaultUILanguage, LCIDToLocaleName, LOCALE_ALLOW_NEUTRAL_NAMES,
        };
        let mut name = [0u16; 85];
        // Windows UI language, independent of the region used to format dates.
        // SAFETY: `name` is an 85-element (`LOCALE_NAME_MAX_LENGTH`) writable UTF-16 buffer matching `name.len()`.
        let len = unsafe {
            LCIDToLocaleName(
                GetUserDefaultUILanguage() as u32,
                name.as_mut_ptr(),
                name.len() as i32,
                LOCALE_ALLOW_NEUTRAL_NAMES,
            )
        };
        if len > 1 {
            return Some(String::from_utf16_lossy(&name[..len as usize - 1]));
        }
    }
    None
}

#[cfg(desktop)]
pub fn tray_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem};
    let show = MenuItem::with_id(app, "show", text("몰입로그 열기"), true, None::<&str>)?;
    let toggle = MenuItem::with_id(
        app,
        "toggle",
        text("타이머 시작 / 일시정지"),
        true,
        None::<&str>,
    )?;
    let mini = MenuItem::with_id(app, "mini", text("미니 모드 전환"), true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", text("종료"), true, None::<&str>)?;
    Menu::with_items(app, &[&show, &toggle, &mini, &quit])
}

#[tauri::command]
pub fn update_native_language(app: tauri::AppHandle, locale: String) -> Result<(), String> {
    let code = match locale.as_str() {
        "ko" => 0,
        "en" => 1,
        "ja" => 2,
        "zh" => 3,
        _ => return Err("Unsupported language".into()),
    };
    LANGUAGE.store(code, Ordering::Relaxed);
    #[cfg(desktop)]
    if let Some(tray) = app.tray_by_id("main-tray") {
        tray.set_menu(Some(tray_menu(&app).map_err(|error| error.to_string())?))
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}
