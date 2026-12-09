use std::sync::Mutex;
use tauri::{Emitter, Manager};
mod autostart;
mod capture_location;
mod character;
mod character_icon;
mod language;
mod oauth;
mod pack_picker;
mod program_tracking;
mod record_archive;
mod record_format;
mod sound_library;
mod storage;
mod time_proof;
mod update_open;
#[cfg(windows)]
mod windows_shell_icon;

#[derive(Default)]
struct NativeIntegrationState {
    startup_errors: Mutex<Vec<String>>,
    errors: Mutex<Vec<String>>,
}

#[tauri::command]
fn native_integration_status(app: tauri::AppHandle) -> Vec<String> {
    let state = app.state::<NativeIntegrationState>();
    let mut combined = state
        .startup_errors
        .lock()
        .map(|errors| errors.clone())
        .unwrap_or_default();
    if let Ok(shortcut_errors) = state.errors.lock() {
        combined.extend(shortcut_errors.iter().cloned());
    }
    combined
}

#[tauri::command]
fn update_tray_tooltip(app: tauri::AppHandle, title: String) -> Result<(), String> {
    #[cfg(desktop)]
    if let Some(tray) = app.tray_by_id("main-tray") {
        // Windows tooltip length is limited; retain the leading clock and task.
        let text: String = title.chars().take(120).collect();
        tray.set_tooltip(Some(text))
            .map_err(|error| error.to_string())?;
    }
    #[cfg(mobile)]
    let _ = (app, title);
    Ok(())
}

#[tauri::command]
fn configure_native_shortcuts(app: tauri::AppHandle, enabled: bool) -> Vec<String> {
    let mut problems = Vec::new();
    #[cfg(desktop)]
    {
        use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};
        if let Err(error) = app.global_shortcut().unregister_all() {
            problems.push(format!("전역 단축키를 해제하지 못했어요: {error}"));
        }
        if enabled {
            for key in [Code::Space, Code::KeyM] {
                let shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), key);
                if let Err(error) = app.global_shortcut().register(shortcut) {
                    problems.push(format!("전역 단축키를 등록하지 못했어요: {error}"));
                }
            }
        }
    }
    #[cfg(mobile)]
    let _ = enabled;
    if let Ok(mut errors) = app.state::<NativeIntegrationState>().errors.lock() {
        *errors = problems.clone();
    }
    problems
}

#[cfg(desktop)]
fn show_main(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if window.is_minimized().unwrap_or(false) {
            let _ = window.unminimize();
        }
        let _ = window.show();
        let _ = window.set_focus();
        let _ = app.emit("character-visibility", true);
    }
}

#[cfg(desktop)]
fn setup_desktop(app: &tauri::AppHandle) -> tauri::Result<()> {
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut, ShortcutState};

    let menu = language::tray_menu(app)?;
    let mut tray = TrayIconBuilder::with_id("main-tray")
        .tooltip("몰입로그")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            let action = event.id.as_ref();
            match action {
                "show" => show_main(app),
                "toggle" | "mini" | "quit" => {
                    if action != "toggle" {
                        show_main(app);
                    }
                    let _ = app.emit("native-action", action);
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;

    let toggle_shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::Space);
    let mini_shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyM);
    app.plugin(
        tauri_plugin_global_shortcut::Builder::new()
            .with_handler(move |app, shortcut, event| {
                if event.state() != ShortcutState::Pressed {
                    return;
                }
                if shortcut == &toggle_shortcut {
                    let _ = app.emit("native-action", "toggle");
                } else if shortcut == &mini_shortcut {
                    show_main(app);
                    let _ = app.emit("native-action", "mini");
                }
            })
            .build(),
    )?;
    // The frontend applies the saved preference once storage hydration completes.
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[allow(unused_mut)]
    let mut context = tauri::generate_context!();
    // Test processes must isolate plugin-store files as well as WebView2 storage.
    #[cfg(any(debug_assertions, feature = "review-profile"))]
    if let Ok(directory) = std::env::var("MOLLIPLOG_TEST_DATA_DIR") {
        use std::hash::{Hash, Hasher};
        let mut hash = std::collections::hash_map::DefaultHasher::new();
        directory.hash(&mut hash);
        // Isolate the single-instance namespace from any real running app too.
        context.config_mut().identifier = format!("com.molliplog.smoke.{:x}", hash.finish());
        context.config_mut().app.app_directories_override = Some(
            tauri::utils::config::AppDirectoriesOverride::Root(directory.into()),
        );
    }
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
        show_main(app)
    }));
    builder
        .manage(NativeIntegrationState::default())
        .manage(program_tracking::ProgramTracking::default())
        .manage(pack_picker::PackPicker::default())
        .manage(character_icon::TaskbarIcon::default())
        .manage(character::CharacterState::default())
        .manage(oauth::OAuthState::default())
        .manage(storage::RecordStorage::default())
        .manage(sound_library::SoundStorage::default())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_http::init())
        .invoke_handler(tauri::generate_handler![
            language::system_locale,
            language::update_native_language,
            update_tray_tooltip,
            autostart::autostart_get,
            autostart::autostart_set,
            program_tracking::list_running_programs,
            program_tracking::find_watched_processes,
            program_tracking::configure_program_tracking,
            program_tracking::read_program_activity,
            pack_picker::choose_pack_files,
            pack_picker::read_pack_file,
            pack_picker::release_pack_files,
            time_proof::save_time_proof,
            capture_location::capture_save_location,
            capture_location::set_capture_directory,
            capture_location::choose_capture_directory,
            capture_location::open_capture_directory,
            character_icon::update_character_icon,
            native_integration_status,
            configure_native_shortcuts,
            storage::records_read_raw,
            sound_library::sound_library_read,
            sound_library::sound_library_read_if_changed,
            sound_library::sound_library_write,
            storage::records_read_if_changed,
            storage::records_write,
            storage::records_write_patch,
            storage::records_list_snapshots,
            storage::records_list_snapshot_summaries,
            storage::records_read_snapshot,
            storage::records_snapshot,
            storage::records_capture_current,
            storage::records_checkpoint,
            character::character_list,
            character::character_save_library,
            character::character_write_image,
            character::character_read_image,
            character::character_delete_image,
            oauth::google_oauth_listen,
            oauth::google_oauth_open,
            oauth::google_oauth_wait,
            oauth::google_oauth_cancel,
            oauth::google_account_load,
            oauth::google_account_save,
            oauth::google_account_clear,
            update_open::open_release_page
        ])
        .setup(|app| {
            #[cfg(any(debug_assertions, feature = "review-profile"))]
            app.add_capability(
                tauri::ipc::CapabilityBuilder::new("dev-loopback-http")
                    .window("main")
                    .permission_scoped(
                        "http:default",
                        vec![serde_json::json!({ "url": "http://127.0.0.1:*/*" })],
                        Vec::<serde_json::Value>::new(),
                    ),
            )?;
            program_tracking::initialize(app.handle());
            if let Err(error) = character::initialize(app.handle()) {
                let message = format!("캐릭터 저장소를 초기화하지 못했어요: {error}");
                if let Ok(mut errors) = app.state::<NativeIntegrationState>().startup_errors.lock()
                {
                    errors.push(message.clone());
                }
                #[cfg(debug_assertions)]
                eprintln!("[characters] {message}");
            }
            #[cfg(desktop)]
            setup_desktop(app.handle())?;
            Ok(())
        })
        .run(context)
        .expect("error while running tauri application");
}
