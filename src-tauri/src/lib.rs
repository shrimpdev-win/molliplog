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
#[cfg(desktop)]
mod shortcuts;
mod sound_library;
mod storage;
mod time_proof;
mod update_open;
#[cfg(windows)]
mod windows_shell_icon;

#[derive(Default)]
struct NativeIntegrationState {
    startup_errors: Mutex<Vec<String>>,
    shortcut_lock: Mutex<()>,
    #[cfg(desktop)]
    active_shortcuts: Mutex<Vec<shortcuts::Binding>>,
    errors: Mutex<Vec<String>>,
}

impl NativeIntegrationState {
    fn apply_shortcuts(&self, configure: impl FnOnce() -> Vec<String>) -> Vec<String> {
        // Lock order: shortcut_lock, active_shortcuts, errors.
        let _guard = self.shortcut_lock.lock().unwrap_or_else(|e| e.into_inner());
        let problems = configure();
        *self.errors.lock().unwrap_or_else(|e| e.into_inner()) = problems.clone();
        problems
    }

    #[cfg(desktop)]
    fn shortcut_action(
        &self,
        shortcut: &tauri_plugin_global_shortcut::Shortcut,
    ) -> Option<&'static str> {
        self.active_shortcuts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|binding| &binding.shortcut == shortcut)
            .map(|binding| binding.action)
    }
}

#[tauri::command]
fn native_integration_status(app: tauri::AppHandle) -> Vec<String> {
    let state = app.state::<NativeIntegrationState>();
    let mut combined = state
        .startup_errors
        .lock()
        .map(|errors| errors.clone())
        .unwrap_or_default();
    let shortcut_errors = state.errors.lock().unwrap_or_else(|e| e.into_inner());
    combined.extend(shortcut_errors.iter().cloned());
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
fn configure_native_shortcuts(
    app: tauri::AppHandle,
    enabled: bool,
    toggle: Option<String>,
    mini: Option<String>,
) -> Vec<String> {
    let state = app.state::<NativeIntegrationState>();
    state.apply_shortcuts(|| {
        #[cfg(desktop)]
        {
            let mut active = state
                .active_shortcuts
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            shortcuts::configure_shortcuts(
                &mut shortcuts::TauriBackend(&app),
                &mut active,
                enabled,
                toggle.as_deref(),
                mini.as_deref(),
            )
        }
        #[cfg(mobile)]
        {
            let _ = (enabled, toggle, mini);
            Vec::new()
        }
    })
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
    use tauri_plugin_global_shortcut::ShortcutState;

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

    app.plugin(
        tauri_plugin_global_shortcut::Builder::new()
            .with_handler(move |app, shortcut, event| {
                if event.state() != ShortcutState::Pressed {
                    return;
                }
                if let Some(action) = app
                    .state::<NativeIntegrationState>()
                    .shortcut_action(shortcut)
                {
                    if action == "mini" {
                        show_main(app);
                    }
                    let _ = app.emit("native-action", action);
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
