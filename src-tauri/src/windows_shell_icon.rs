use std::{
    cmp::Reverse,
    fs::OpenOptions,
    io::Write,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::UNIX_EPOCH,
};
use tauri::Manager;
use windows::{
    core::{Interface, BSTR, GUID, PCWSTR, PWSTR},
    Win32::{
        Foundation::{HWND, PROPERTYKEY},
        System::{
            Com::{
                CoCreateInstance, IPersistFile, StructuredStorage::PROPVARIANT,
                CLSCTX_INPROC_SERVER, STGM_READ, STGM_READWRITE,
            },
            Variant::VT_LPWSTR,
        },
        UI::Shell::{
            IShellLinkW, ITaskbarList,
            PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow},
            SHChangeNotify, ShellLink, TaskbarList, SHCNE_ASSOCCHANGED, SHCNE_UPDATEITEM,
            SHCNF_IDLIST, SHCNF_PATHW, SLGP_RAWPATH,
        },
    },
};

const MAX_CACHED_ICONS: usize = 16;
static TEMP_ICON_ID: AtomicU64 = AtomicU64::new(0);

fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &byte in bytes {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(Some(0)).collect()
}

fn set_string(store: &IPropertyStore, id: u32, value: &str) -> windows::core::Result<()> {
    let key = PROPERTYKEY {
        fmtid: GUID::from_u128(0x9f4c2855_9f79_4b39_a8d0_e1d42de1d5f3),
        pid: id,
    };
    let mut text = wide(value);
    // This temporary borrows Vec storage. Suppress PROPVARIANT's automatic
    // PropVariantClear; the Vec owns and frees the UTF-16 buffer after SetValue.
    let mut variant = std::mem::ManuallyDrop::new(PROPVARIANT::default());
    // SAFETY: `variant` is wrapped in `ManuallyDrop` so `PropVariantClear` will not free `text`'s Vec buffer;
    // `text` is NUL-terminated UTF-16 and stays alive for the synchronous `IPropertyStore::SetValue` call.
    unsafe {
        let inner = &mut *variant.Anonymous.Anonymous;
        inner.vt = VT_LPWSTR;
        inner.Anonymous.pwszVal = PWSTR(text.as_mut_ptr());
        // SetValue copies the borrowed UTF-16 string. Do not PropVariantClear a Vec pointer.
        store.SetValue(&key, &*variant)
    }
}

fn main_thread<T: Send + 'static>(
    window: &tauri::WebviewWindow,
    operation: impl FnOnce() -> windows::core::Result<T> + Send + 'static,
) -> Result<T, String> {
    let (send, receive) = std::sync::mpsc::sync_channel(1);
    window
        .run_on_main_thread(move || {
            let _ = send.send(operation().map_err(|error| error.to_string()));
        })
        .map_err(|error| error.to_string())?;
    receive
        .recv_timeout(std::time::Duration::from_secs(5))
        .map_err(|error| error.to_string())?
}

fn shortcut_directories(app: &tauri::AppHandle) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Ok(desktop) = app.path().desktop_dir() {
        paths.push(desktop);
    }
    if let Some(roaming) = std::env::var_os("APPDATA") {
        let roaming = PathBuf::from(roaming);
        paths.push(roaming.join("Microsoft/Windows/Start Menu/Programs"));
        paths.push(roaming.join("Microsoft/Internet Explorer/Quick Launch/User Pinned/TaskBar"));
    }
    paths
}

fn from_wide(value: &[u16]) -> String {
    String::from_utf16_lossy(
        &value[..value
            .iter()
            .position(|unit| *unit == 0)
            .unwrap_or(value.len())],
    )
}

/// Installed taskbar groups prefer the registered shortcut's icon to the window resource.
/// Edit only icons on links to this executable, preserving arguments and AppUserModelID.
fn update_shortcuts(directories: &[PathBuf], executable: &Path, icon: &Path, identifier: &str) {
    let mut target = vec![0u16; 32_768];
    let mut previous = vec![0u16; 32_768];
    let exe_str = executable.to_string_lossy();
    let icon_str = icon.to_string_lossy();
    let icon_path = wide(&icon_str);
    let id_key = PROPERTYKEY {
        fmtid: GUID::from_u128(0x9f4c2855_9f79_4b39_a8d0_e1d42de1d5f3),
        pid: 5,
    };
    for folder in directories {
        let Ok(entries) = std::fs::read_dir(folder) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("lnk"))
            {
                continue;
            }
            let file = wide(&path.to_string_lossy());
            // SAFETY: Called on the COM-initialized main thread; `file` and `icon_path` are NUL-terminated
            // UTF-16 slices that remain live across all `IShellLinkW`, `IPersistFile`, and `SHChangeNotify` calls.
            unsafe {
                let Ok(link) =
                    CoCreateInstance::<_, IShellLinkW>(&ShellLink, None, CLSCTX_INPROC_SERVER)
                else {
                    continue;
                };
                let Ok(persist) = link.cast::<IPersistFile>() else {
                    continue;
                };
                if persist.Load(PCWSTR(file.as_ptr()), STGM_READ).is_err() {
                    continue;
                }
                target[0] = 0;
                if link
                    .GetPath(&mut target, std::ptr::null_mut(), SLGP_RAWPATH.0 as u32)
                    .is_err()
                    || !from_wide(&target).eq_ignore_ascii_case(&exe_str)
                {
                    continue;
                }
                let Ok(properties) = link.cast::<IPropertyStore>() else {
                    continue;
                };
                let saved_id = properties
                    .GetValue(&id_key)
                    .ok()
                    .and_then(|value| BSTR::try_from(&value).ok())
                    .map(|value| value.to_string())
                    .unwrap_or_default();
                // Review processes may only touch a fixture explicitly tagged with their isolated ID.
                if (!saved_id.is_empty() && saved_id != identifier)
                    || (identifier.starts_with("com.molliplog.smoke.") && saved_id != identifier)
                {
                    continue;
                }
                previous[0] = 0;
                let mut index = 0;
                if link.GetIconLocation(&mut previous, &mut index).is_err() {
                    continue;
                }
                if from_wide(&previous).eq_ignore_ascii_case(&icon_str) && index == 0 {
                    continue;
                }
                if persist.Load(PCWSTR(file.as_ptr()), STGM_READWRITE).is_err() {
                    continue;
                }
                if link.SetIconLocation(PCWSTR(icon_path.as_ptr()), 0).is_err() {
                    continue;
                }
                if persist.Save(PCWSTR(file.as_ptr()), true).is_err() {
                    continue;
                }
                SHChangeNotify(
                    SHCNE_UPDATEITEM,
                    SHCNF_PATHW,
                    Some(file.as_ptr().cast()),
                    None,
                );
            }
        }
    }
}

/// The shell group uses its own resource, independently of WM_SETICON.
pub fn update(window: &tauri::WebviewWindow, rgba: Option<&[u8]>) -> Result<(), String> {
    let app = window.app_handle();
    let state = app.state::<crate::character_icon::TaskbarIcon>();
    let executable = std::env::current_exe().map_err(|error| error.to_string())?;
    let resource_path = if let Some(rgba) = rgba {
        cache_icon(
            app.path()
                .app_cache_dir()
                .map_err(|error| error.to_string())?,
            rgba,
        )?
    } else {
        executable.clone()
    };
    let resource = format!("{},0", resource_path.display());
    if state
        .resource
        .lock()
        .map_err(|error| error.to_string())?
        .as_ref()
        == Some(&resource)
    {
        return Ok(());
    }
    let hwnd = window.hwnd().map_err(|error| error.to_string())?.0 as isize;
    let identifier = app.config().identifier.clone();
    let command = format!("\"{}\"", executable.display());
    let icon_resource = resource.clone();
    let directories = shortcut_directories(app);
    let deleted_tab = main_thread(window, move || {
        // SAFETY: Executed on the main UI thread with a live `hwnd` and initialized COM apartment;
        // `IPropertyStore` and `ITaskbarList` COM pointers are released via RAII on scope exit.
        unsafe {
            update_shortcuts(&directories, &executable, &resource_path, &identifier);
            let hwnd = HWND(hwnd as _);
            let properties: IPropertyStore = SHGetPropertyStoreForWindow(hwnd)?;
            set_string(&properties, 2, &command)?;
            set_string(&properties, 4, "몰입로그")?;
            set_string(&properties, 3, &icon_resource)?;
            set_string(&properties, 5, &identifier)?;
            // Explorer otherwise reuses the group's previous image even after AddTab.
            SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
            let is_visible =
                windows_sys::Win32::UI::WindowsAndMessaging::IsWindowVisible(hwnd.0 as _) != 0;
            if is_visible {
                let taskbar: ITaskbarList =
                    CoCreateInstance(&TaskbarList, None, CLSCTX_INPROC_SERVER)?;
                taskbar.HrInit()?;
                taskbar.DeleteTab(hwnd)?;
            }
            Ok(is_visible)
        }
    })?;
    if deleted_tab {
        // Explorer coalesces immediate DeleteTab/AddTab, retaining the old group icon.
        // Wait off the UI thread so timers and controls remain responsive.
        std::thread::sleep(std::time::Duration::from_millis(500));
        main_thread(window, move || {
            // SAFETY: Executed on the main UI thread with the window's `hwnd` checked via `IsWindowVisible`
            // before re-registering the taskbar tab through COM `ITaskbarList`.
            unsafe {
                if windows_sys::Win32::UI::WindowsAndMessaging::IsWindowVisible(hwnd as _) != 0 {
                    let taskbar: ITaskbarList =
                        CoCreateInstance(&TaskbarList, None, CLSCTX_INPROC_SERVER)?;
                    taskbar.HrInit()?;
                    taskbar.AddTab(HWND(hwnd as _))?;
                }
                Ok(())
            }
        })?;
    }
    *state.resource.lock().map_err(|error| error.to_string())? = Some(resource);
    Ok(())
}

fn cache_icon(directory: PathBuf, rgba: &[u8]) -> Result<PathBuf, String> {
    let encoded = encode_icon(rgba)?;
    let folder = directory.join("shell-icons");
    match std::fs::symlink_metadata(&folder) {
        Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {}
        Ok(_) => return Err("아이콘 캐시 경로가 올바르지 않아요.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
            let meta = std::fs::symlink_metadata(&folder).map_err(|e| e.to_string())?;
            if !meta.is_dir() || meta.file_type().is_symlink() {
                return Err("아이콘 캐시 경로가 올바르지 않아요.".into());
            }
        }
        Err(error) => return Err(error.to_string()),
    }
    // A new content path avoids Explorer reusing a cached image for a replaced file.
    let path = folder.join(format!("character-{:016x}.ico", fnv1a64(rgba)));
    let needs_write = match std::fs::symlink_metadata(&path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err("아이콘 파일 경로가 올바르지 않아요.".into());
            }
            meta.len() != encoded.len() as u64
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => true,
        Err(error) => return Err(error.to_string()),
    };
    if needs_write {
        let temp = folder.join(format!(
            "character-{}.{}.tmp",
            std::process::id(),
            TEMP_ICON_ID.fetch_add(1, Ordering::Relaxed)
        ));
        let write_result = (|| -> Result<(), String> {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temp)
                .map_err(|e| e.to_string())?;
            file.write_all(&encoded).map_err(|e| e.to_string())?;
            file.sync_all().map_err(|e| e.to_string())?;
            drop(file);
            crate::storage::rename_with_retry(&temp, &path).map_err(|e| e.to_string())
        })();
        if write_result.is_err() {
            let _ = std::fs::remove_file(&temp);
        }
        write_result?;
    }
    prune_cached_icons(&folder, &path);
    Ok(path)
}

fn prune_cached_icons(folder: &Path, keep: &Path) {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return;
    };
    let mut others = Vec::new();
    for entry in entries.flatten() {
        let entry_path = entry.path();
        if entry_path == keep {
            continue;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_file() || file_type.is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with("character-") || !name.ends_with(".ico") {
            continue;
        }
        let modified = entry
            .metadata()
            .ok()
            .and_then(|meta| meta.modified().ok())
            .unwrap_or(UNIX_EPOCH);
        others.push((modified, entry_path));
    }
    others.sort_by_key(|(modified, _)| Reverse(*modified));
    for (_, stale) in others.into_iter().skip(MAX_CACHED_ICONS.saturating_sub(1)) {
        let _ = std::fs::remove_file(stale);
    }
}

fn encode_icon(rgba: &[u8]) -> Result<Vec<u8>, String> {
    const SIZE: usize = 64;
    if rgba.len() != SIZE * SIZE * 4 {
        return Err("아이콘 그림 크기가 올바르지 않아요.".into());
    }
    let mask_stride = SIZE.div_ceil(32) * 4;
    let bitmap_size = 40 + rgba.len() + mask_stride * SIZE;
    let mut bytes = Vec::with_capacity(22 + bitmap_size);
    for value in [0u16, 1, 1] {
        bytes.extend(value.to_le_bytes());
    }
    bytes.extend([64, 64, 0, 0]);
    bytes.extend(1u16.to_le_bytes());
    bytes.extend(32u16.to_le_bytes());
    bytes.extend((bitmap_size as u32).to_le_bytes());
    bytes.extend(22u32.to_le_bytes());
    bytes.extend(40u32.to_le_bytes());
    bytes.extend(64i32.to_le_bytes());
    bytes.extend(128i32.to_le_bytes());
    bytes.extend(1u16.to_le_bytes());
    bytes.extend(32u16.to_le_bytes());
    bytes.extend([0; 24]);
    for y in (0..SIZE).rev() {
        for x in 0..SIZE {
            let i = (y * SIZE + x) * 4;
            bytes.extend([rgba[i + 2], rgba[i + 1], rgba[i], rgba[i + 3]]);
        }
    }
    for y in (0..SIZE).rev() {
        let mut mask = vec![0u8; mask_stride];
        for x in 0..SIZE {
            if rgba[(y * SIZE + x) * 4 + 3] == 0 {
                mask[x / 8] |= 0x80 >> (x % 8);
            }
        }
        bytes.extend(mask);
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ico_preserves_bgra_and_transparency_mask() {
        let mut rgba = vec![0; 64 * 64 * 4];
        rgba[0..4].copy_from_slice(&[10, 20, 30, 255]);
        let encoded = encode_icon(&rgba).unwrap();
        assert_eq!(&encoded[0..6], &[0, 0, 1, 0, 1, 0]);
        assert_eq!(encoded.len(), 22 + 40 + 16384 + 512);
        assert_eq!(
            &encoded[62 + 63 * 256..62 + 63 * 256 + 4],
            &[30, 20, 10, 255]
        );
        assert_eq!(encoded[62 + 16384 + 63 * 8], 0x7f);
        assert!(encode_icon(&rgba[..100]).is_err());
    }

    #[test]
    fn cache_icon_overwrites_truncated_files_and_prunes_beyond_limit() {
        let dir = std::env::temp_dir().join(format!(
            "molliplog-shell-icons-{}-{}",
            std::process::id(),
            TEMP_ICON_ID.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let mut rgba = vec![0u8; 64 * 64 * 4];
        rgba[0] = 42;
        let first = cache_icon(dir.clone(), &rgba).unwrap();
        let expected_len = encode_icon(&rgba).unwrap().len() as u64;
        assert_eq!(std::fs::metadata(&first).unwrap().len(), expected_len);
        // Truncate existing icon and verify cache_icon atomically repairs it.
        std::fs::write(&first, b"corrupt").unwrap();
        assert_eq!(cache_icon(dir.clone(), &rgba).unwrap(), first);
        assert_eq!(std::fs::metadata(&first).unwrap().len(), expected_len);

        // Write 20 distinct icons and verify at most MAX_CACHED_ICONS remain and newest survives.
        let mut last = first;
        for index in 0..20u8 {
            rgba[0] = index;
            rgba[1] = index.wrapping_mul(7);
            last = cache_icon(dir.clone(), &rgba).unwrap();
        }
        assert!(last.exists());
        let ico_count = std::fs::read_dir(dir.join("shell-icons"))
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().ends_with(".ico"))
            .count();
        assert!(
            ico_count <= MAX_CACHED_ICONS,
            "expected <= {MAX_CACHED_ICONS}, got {ico_count}"
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
