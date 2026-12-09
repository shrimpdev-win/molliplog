use tauri::{image::Image, Manager};

const SIZE: u32 = 64;

#[derive(Default)]
pub struct TaskbarIcon {
    handle: std::sync::Mutex<isize>,
    update_lock: std::sync::Mutex<()>,
    pub(crate) resource: std::sync::Mutex<Option<String>>,
}

#[cfg(windows)]
impl Drop for TaskbarIcon {
    fn drop(&mut self) {
        let handle = match self.handle.get_mut() {
            Ok(handle) => handle,
            Err(poisoned) => poisoned.into_inner(),
        };
        if *handle != 0 {
            // SAFETY: `*handle` is an `HICON` produced by `CopyIcon` and exclusively owned by `TaskbarIcon`.
            unsafe {
                windows_sys::Win32::UI::WindowsAndMessaging::DestroyIcon(*handle as _);
            }
            *handle = 0;
        }
    }
}

// Tauri changes ICON_SMALL only. Windows uses ICON_BIG for the taskbar and Alt+Tab.
#[cfg(windows)]
fn update_taskbar_icon(window: &tauri::WebviewWindow) -> Result<(), String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CopyIcon, DestroyIcon, SendMessageW, ICON_BIG, ICON_SMALL, WM_GETICON, WM_SETICON,
    };
    let hwnd = window.hwnd().map_err(|error| error.to_string())?.0 as isize;
    let app = window.app_handle().clone();
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    // Queued after set_icon, so ICON_SMALL already contains the new image.
    window
        .run_on_main_thread(move || {
            let result = (|| {
                let state = app.state::<TaskbarIcon>();
                let mut owned = state.handle.lock().map_err(|error| error.to_string())?;
                // SAFETY: Runs on the main UI thread with a valid `hwnd`; `copied` is checked for null
                // before `WM_SETICON`, and only previously owned `CopyIcon` handles are passed to `DestroyIcon`.
                unsafe {
                    let small = SendMessageW(hwnd as _, WM_GETICON, ICON_SMALL as _, 0);
                    let copied = CopyIcon(small as _);
                    if copied.is_null() {
                        return Err("작업표시줄 아이콘을 만들지 못했어요.".into());
                    }
                    SendMessageW(hwnd as _, WM_SETICON, ICON_BIG as _, copied as isize);
                    // Only free copies we own; the original bundled handle belongs to Tauri.
                    if *owned != 0 {
                        DestroyIcon(*owned as _);
                    }
                    *owned = copied as isize;
                }
                Ok(())
            })();
            let _ = sender.send(result);
        })
        .map_err(|error| error.to_string())?;
    receiver
        .recv_timeout(std::time::Duration::from_secs(5))
        .map_err(|error| error.to_string())?
}

fn custom_icon(rgba: Vec<u8>) -> Result<Image<'static>, String> {
    if rgba.len() != (SIZE * SIZE * 4) as usize {
        return Err("캐릭터 아이콘은 64×64 RGBA 그림이어야 해요.".into());
    }
    Ok(Image::new_owned(rgba, SIZE, SIZE))
}

/// Restore the bundled icon with None; both surfaces use the same selected pose.
#[tauri::command]
pub async fn update_character_icon(
    app: tauri::AppHandle,
    rgba: Option<Vec<u8>>,
) -> Result<(), String> {
    #[cfg(windows)]
    let custom = rgba.is_some();
    let icon = match rgba {
        Some(rgba) => custom_icon(rgba)?,
        None => {
            let default = app
                .default_window_icon()
                .ok_or("기본 아이콘을 찾지 못했어요.")?;
            Image::new_owned(default.rgba().to_vec(), default.width(), default.height())
        }
    };
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<TaskbarIcon>();
        let _update_guard = state
            .update_lock
            .lock()
            .map_err(|error| error.to_string())?;
        #[cfg(desktop)]
        {
            let window = app
                .get_webview_window("main")
                .ok_or("앱 창을 찾지 못했어요.")?;
            window
                .set_icon(icon.clone())
                .map_err(|error| error.to_string())?;
            #[cfg(windows)]
            update_taskbar_icon(&window)?;
            app.tray_by_id("main-tray")
                .ok_or("트레이 아이콘을 찾지 못했어요.")?
                .set_icon(Some(icon.clone()))
                .map_err(|error| error.to_string())?;
            #[cfg(windows)]
            crate::windows_shell_icon::update(
                &window,
                if custom { Some(icon.rgba()) } else { None },
            )?;
        }
        #[cfg(not(desktop))]
        let _ = icon;
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_fixed_size_rgba() {
        for length in [0, 64 * 64 * 3, 64 * 64 * 4 - 1, 64 * 64 * 4 + 1] {
            assert!(custom_icon(vec![255; length]).is_err());
        }
        let image = custom_icon(vec![255; 64 * 64 * 4]).unwrap();
        assert_eq!((image.width(), image.height()), (64, 64));
    }
}
