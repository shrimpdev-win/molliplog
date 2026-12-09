use serde::Serialize;
use std::path::{Component, Path, PathBuf, Prefix};
use tauri::Manager;
use tauri_plugin_store::StoreExt;

const STORE: &str = "capture-settings.json";

#[cfg(windows)]
static CHOOSING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(windows)]
struct ChoosingGuard;
#[cfg(windows)]
impl Drop for ChoosingGuard {
    fn drop(&mut self) {
        CHOOSING.store(false, std::sync::atomic::Ordering::Release);
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureLocation {
    pub directory: String,
    default_directory: String,
    pub custom: bool,
}

pub(crate) fn has_disallowed_prefix(path: &Path) -> bool {
    path.components().any(|component| match component {
        Component::Prefix(prefix) => {
            !matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
        }
        _ => false,
    })
}

fn default_directory(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    #[cfg(any(debug_assertions, feature = "review-profile"))]
    if let Some(root) = std::env::var_os("MOLLIPLOG_TEST_DATA_DIR") {
        return Ok(PathBuf::from(root).join("Pictures").join("Screenshots"));
    }
    #[cfg(windows)]
    if let Ok(path) = windows_folder::screenshots() {
        return Ok(path);
    }
    app.path()
        .picture_dir()
        .map(|path| path.join("Screenshots"))
        .map_err(|e| format!("사진 폴더를 찾지 못했어요: {e}"))
}

fn settings(
    app: &tauri::AppHandle,
) -> Result<std::sync::Arc<tauri_plugin_store::Store<tauri::Wry>>, String> {
    app.store_builder(STORE)
        .disable_auto_save()
        .build()
        .map_err(|e| format!("사진 저장 설정을 읽지 못했어요: {e}"))
}

const INVALID_CAPTURE_DIR: &str =
    "저장 폴더에 접근할 수 없어요. 설정 → 사진 저장에서 폴더를 다시 선택해 주세요.";

pub(crate) fn validate_local_directory(directory: &Path) -> Result<(), String> {
    if !directory.is_absolute() || has_disallowed_prefix(directory) {
        return Err(INVALID_CAPTURE_DIR.into());
    }
    let canonical =
        std::fs::canonicalize(directory).map_err(|_| INVALID_CAPTURE_DIR.to_string())?;
    if has_disallowed_prefix(&canonical) || !canonical.is_dir() {
        return Err(INVALID_CAPTURE_DIR.into());
    }
    Ok(())
}

pub(crate) fn ensure_local_directory(directory: &Path) -> Result<(), String> {
    if !directory.is_absolute() || has_disallowed_prefix(directory) {
        return Err(INVALID_CAPTURE_DIR.into());
    }
    // Validate the nearest existing ancestor before `create_dir_all` so an ancestor
    // symlink/junction targeting a remote UNC share cannot trigger SMB before validation.
    let mut existing_ancestor = Some(directory);
    while let Some(path) = existing_ancestor {
        match std::fs::symlink_metadata(path) {
            Ok(_) => {
                validate_local_directory(path)?;
                break;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                existing_ancestor = path.parent();
            }
            Err(_) => return Err(INVALID_CAPTURE_DIR.into()),
        }
    }
    if existing_ancestor.is_none() {
        return Err(INVALID_CAPTURE_DIR.into());
    }
    std::fs::create_dir_all(directory)
        .map_err(|error| format!("사진 저장 폴더를 열지 못했어요: {error}"))?;
    validate_local_directory(directory)
}

fn existing_directory(directory: &Path) -> Result<(), String> {
    validate_local_directory(directory)
}

fn read_capture_save_location(app: &tauri::AppHandle) -> Result<CaptureLocation, String> {
    let default_path = default_directory(app)?;
    if has_disallowed_prefix(&default_path) {
        return Err(
            "사진 저장 폴더 설정이 올바르지 않아요. 기본 폴더로 되돌리거나 다시 선택해 주세요."
                .into(),
        );
    }
    let default = default_path.to_string_lossy().into_owned();
    let saved = settings(app)?.get("directory");
    let custom =
        match saved {
            None | Some(serde_json::Value::Null) => None,
            Some(serde_json::Value::String(path))
                if Path::new(&path).is_absolute() && !has_disallowed_prefix(Path::new(&path)) =>
            {
                Some(path)
            }
            _ => return Err(
                "사진 저장 폴더 설정이 올바르지 않아요. 기본 폴더로 되돌리거나 다시 선택해 주세요."
                    .into(),
            ),
        };
    Ok(CaptureLocation {
        directory: custom.clone().unwrap_or_else(|| default.clone()),
        default_directory: default,
        custom: custom.is_some(),
    })
}

#[tauri::command]
pub async fn capture_save_location(app: tauri::AppHandle) -> Result<CaptureLocation, String> {
    tauri::async_runtime::spawn_blocking(move || read_capture_save_location(&app))
        .await
        .map_err(|e| e.to_string())?
}

pub fn save_directory(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let location = read_capture_save_location(app)?;
    let directory = PathBuf::from(location.directory);
    if !directory.is_absolute() || has_disallowed_prefix(&directory) {
        return Err(
            "저장 폴더에 접근할 수 없어요. 설정 → 사진 저장에서 폴더를 다시 선택해 주세요.".into(),
        );
    }
    if location.custom {
        existing_directory(&directory)?;
    }
    Ok(directory)
}

fn persist_capture_directory(
    app: &tauri::AppHandle,
    directory: Option<String>,
) -> Result<CaptureLocation, String> {
    if let Some(ref path) = directory {
        existing_directory(Path::new(path))?;
    }
    let store = settings(app)?;
    let previous = store.get("directory");
    match directory {
        Some(path) => store.set("directory", serde_json::Value::String(path)),
        None => {
            store.delete("directory");
        }
    }
    if let Err(error) = store.save() {
        match previous {
            Some(value) => store.set("directory", value),
            None => {
                store.delete("directory");
            }
        }
        return Err(format!("사진 저장 폴더 설정을 저장하지 못했어요: {error}"));
    }
    read_capture_save_location(app)
}

#[tauri::command]
pub async fn set_capture_directory(
    app: tauri::AppHandle,
    directory: Option<String>,
) -> Result<CaptureLocation, String> {
    #[cfg(not(any(debug_assertions, feature = "review-profile")))]
    if directory.is_some() {
        return Err("저장 폴더 변경은 폴더 선택 창을 통해서만 할 수 있어요.".into());
    }
    tauri::async_runtime::spawn_blocking(move || persist_capture_directory(&app, directory))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn choose_capture_directory(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Option<CaptureLocation>, String> {
    #[cfg(windows)]
    {
        use std::sync::atomic::Ordering;
        if CHOOSING.swap(true, Ordering::AcqRel) {
            return Err("이미 폴더 선택 창이 열려 있어요.".into());
        }
        let guard = ChoosingGuard;
        let owner = window.hwnd().map_err(|e| e.to_string())?.0 as usize;
        tauri::async_runtime::spawn_blocking(move || {
            let _guard = guard;
            let current = read_capture_save_location(&app)
                .ok()
                .map(|v| PathBuf::from(v.directory));
            // 풀에서 재사용되는 스레드는 다른 COM 모드로 이미 초기화돼 있을 수 있어
            // (RPC_E_CHANGED_MODE) 폴더 선택 창이 열리지 않는다. 새 스레드에서 연다.
            let selected = std::thread::Builder::new()
                .name("capture-folder-picker".into())
                .spawn(move || windows_folder::choose(owner, current.as_deref()))
                .map_err(|e| format!("폴더 선택 창을 열지 못했어요: {e}"))?
                .join()
                .map_err(|_| "폴더 선택 창을 열지 못했어요: 내부 오류".to_string())?
                .map_err(|e| format!("폴더 선택 창을 열지 못했어요: {e}"))?;
            selected
                .map(|path| {
                    existing_directory(&path)?;
                    persist_capture_directory(&app, Some(path.to_string_lossy().into_owned()))
                })
                .transpose()
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (app, window);
        Err("폴더 선택은 Windows 앱에서 사용할 수 있어요.".into())
    }
}

#[tauri::command]
pub async fn open_capture_directory(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let directory = save_directory(&app)?;
        ensure_local_directory(&directory)?;
        #[cfg(windows)]
        let command = "explorer.exe";
        #[cfg(target_os = "macos")]
        let command = "open";
        #[cfg(not(any(windows, target_os = "macos")))]
        let command = "xdg-open";
        std::process::Command::new(command)
            .arg(directory)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("사진 저장 폴더를 열지 못했어요: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(windows)]
mod windows_folder {
    use super::*;
    use windows::{
        core::{HRESULT, PCWSTR, PWSTR},
        Win32::{
            Foundation::{ERROR_CANCELLED, HWND},
            System::Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize,
                CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
            },
            UI::Shell::{
                FOLDERID_Screenshots, FileOpenDialog, IFileOpenDialog, IShellItem,
                SHCreateItemFromParsingName, SHGetKnownFolderPath, FOS_FORCEFILESYSTEM,
                FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, KF_FLAG_DONT_VERIFY, SIGDN_FILESYSPATH,
            },
        },
    };

    // SAFETY: Caller passes a valid NUL-terminated UTF-16 `PWSTR` allocated by the COM task allocator;
    // this function converts it to a `PathBuf` and frees it exactly once with `CoTaskMemFree`.
    unsafe fn owned_path(value: PWSTR) -> windows::core::Result<PathBuf> {
        let text = value.to_string();
        CoTaskMemFree(Some(value.0.cast()));
        Ok(PathBuf::from(text?))
    }

    pub fn screenshots() -> windows::core::Result<PathBuf> {
        // SAFETY: `SHGetKnownFolderPath` allocates a COM task string on success, which `owned_path` frees.
        unsafe {
            owned_path(SHGetKnownFolderPath(
                &FOLDERID_Screenshots,
                KF_FLAG_DONT_VERIFY,
                None,
            )?)
        }
    }

    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            // SAFETY: `Apartment` is only constructed immediately after `CoInitializeEx` succeeded on this thread.
            unsafe {
                CoUninitialize();
            }
        }
    }

    pub fn choose(owner: usize, current: Option<&Path>) -> windows::core::Result<Option<PathBuf>> {
        // SAFETY: Executed on a dedicated thread initialized as a COM STA (`Apartment` uninitializes on drop);
        // `wide` stays alive across `SHCreateItemFromParsingName`, and the result `PWSTR` is freed by `owned_path`.
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
            let _apartment = Apartment;
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
            dialog.SetOptions(
                dialog.GetOptions()? | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST,
            )?;
            dialog.SetTitle(&windows::core::HSTRING::from(crate::language::text(
                "캡처 저장 폴더 선택",
            )))?;
            if let Some(path) = current.filter(|p| existing_directory(p).is_ok()) {
                let wide: Vec<u16> = path
                    .as_os_str()
                    .to_string_lossy()
                    .encode_utf16()
                    .chain(Some(0))
                    .collect();
                if let Ok(item) =
                    SHCreateItemFromParsingName::<_, _, IShellItem>(PCWSTR(wide.as_ptr()), None)
                {
                    let _ = dialog.SetFolder(&item);
                }
            }
            if let Err(error) = dialog.Show(Some(HWND(owner as *mut _))) {
                if error.code() == HRESULT::from_win32(ERROR_CANCELLED.0) {
                    return Ok(None);
                }
                return Err(error);
            }
            owned_path(dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?).map(Some)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn custom_directory_must_be_an_existing_absolute_folder() {
        assert!(existing_directory(Path::new("relative/path")).is_err());
        assert!(existing_directory(&std::env::temp_dir()).is_ok());
        assert!(existing_directory(&std::env::current_exe().unwrap()).is_err());
        assert!(existing_directory(
            &std::env::temp_dir().join("molliplog-nonexistent-capture-folder-test")
        )
        .is_err());
    }

    #[cfg(windows)]
    #[test]
    fn rejects_unc_verbatim_unc_and_device_namespace_paths() {
        for blocked in [
            r"\\server\share",
            r"\\server\share\sub",
            r"\\?\UNC\server\share",
            r"\\.\C:\tmp",
            r"\\.\pipe\molliplog",
            r"\\?\GLOBALROOT\Device\Mup\server\share",
            r"\\?\Volume{00000000-0000-0000-0000-000000000000}\",
        ] {
            let path = Path::new(blocked);
            assert!(
                has_disallowed_prefix(path),
                "expected prefix rejection for {blocked}"
            );
            assert!(
                existing_directory(path).is_err(),
                "expected existing_directory rejection for {blocked}"
            );
        }
        assert!(!has_disallowed_prefix(&std::env::temp_dir()));
        assert!(!has_disallowed_prefix(Path::new(r"\\?\C:\Windows")));
    }
}
