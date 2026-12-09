use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::File,
    io::Read,
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PackKind {
    Character,
    Sound,
    Image,
    Audio,
    Background,
}
impl PackKind {
    fn limit(self) -> u64 {
        match self {
            Self::Character => 42 * 1024 * 1024,
            Self::Sound => 84 * 1024 * 1024,
            Self::Image => 9 * 1024 * 1024,
            Self::Audio => 10 * 1024 * 1024,
            Self::Background => 10 * 1024 * 1024,
        }
    }
    fn count(self) -> usize {
        match self {
            Self::Character => 64,
            Self::Sound => 1,
            Self::Image => 64,
            Self::Audio => 30,
            Self::Background => 12,
        }
    }
    fn multiple(self) -> bool {
        !matches!(self, Self::Sound)
    }
    fn too_large_error(self) -> String {
        crate::language::text(match self {
            Self::Audio => "소리 하나는 10MB 이하여야 해요.",
            Self::Background => "10MB 이하의 이미지를 골라 주세요.",
            Self::Character | Self::Sound | Self::Image => "선택한 팩 파일이 너무 커요.",
        })
    }
}

fn text_with(source: &str, value: impl std::fmt::Display) -> String {
    crate::language::text(source).replace("{0}", &value.to_string())
}

struct SelectedFile {
    file: File,
    kind: PackKind,
    limit: u64,
    window: String,
    created: Instant,
}
#[derive(Default)]
struct PickerState {
    choosing: AtomicBool,
    next_id: AtomicU64,
    files: Mutex<HashMap<String, SelectedFile>>,
}
#[derive(Default)]
pub struct PackPicker(Arc<PickerState>);
#[derive(Serialize)]
pub struct PickedFile {
    id: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

struct Choosing(Arc<PickerState>);
impl Drop for Choosing {
    fn drop(&mut self) {
        self.0.choosing.store(false, Ordering::Release);
    }
}

fn open_selected(path: &Path, kind: PackKind, window: &str) -> Result<SelectedFile, String> {
    let file = File::open(path).map_err(|e| text_with("선택한 파일을 읽지 못했어요: {0}", e))?;
    let metadata = file.metadata().map_err(|e| e.to_string())?;
    if !metadata.is_file() {
        return Err(crate::language::text("가져올 파일을 선택해 주세요."));
    }
    if metadata.len() > kind.limit() {
        return Err(kind.too_large_error());
    }
    Ok(SelectedFile {
        file,
        kind,
        limit: kind.limit(),
        window: window.into(),
        created: Instant::now(),
    })
}

fn read_selected(selected: SelectedFile) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    selected
        .file
        .take(selected.limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| text_with("선택한 파일을 읽지 못했어요: {0}", e))?;
    if bytes.len() as u64 > selected.limit {
        return Err(selected.kind.too_large_error());
    }
    Ok(bytes)
}

fn collect_picked_files(
    state: &PickerState,
    paths: Vec<std::path::PathBuf>,
    kind: PackKind,
    label: &str,
) -> Result<Vec<PickedFile>, String> {
    if paths.len() > kind.count() {
        return Err(text_with("한 번에 {0}개까지 선택해 주세요.", kind.count()));
    }
    // Only files explicitly selected in this owned native dialog can be read.
    // Keep open handles, not caller-supplied paths, until consumed or released.
    let mut entries = Vec::with_capacity(paths.len());
    let mut opened_count = 0usize;
    for path in paths {
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| path.to_string_lossy().into_owned());
        match open_selected(&path, kind, label) {
            Ok(selected) => {
                opened_count += 1;
                entries.push((name, Ok(selected)));
            }
            Err(err) => {
                entries.push((name, Err(err)));
            }
        }
    }
    let mut files = state.files.lock().map_err(|e| e.to_string())?;
    files.retain(|_, file| file.created.elapsed() < Duration::from_secs(600));
    if files.len() + opened_count > 128 {
        return Err(crate::language::text(
            "이전 파일 처리가 끝난 뒤 다시 선택해 주세요.",
        ));
    }
    Ok(entries
        .into_iter()
        .map(|(name, result)| match result {
            Ok(selected) => {
                let id = state.next_id.fetch_add(1, Ordering::Relaxed).to_string();
                files.insert(id.clone(), selected);
                PickedFile {
                    id,
                    name,
                    error: None,
                }
            }
            Err(err) => PickedFile {
                id: String::new(),
                error: Some(err),
                name,
            },
        })
        .collect())
}

#[tauri::command]
pub async fn choose_pack_files(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, PackPicker>,
    kind: PackKind,
) -> Result<Vec<PickedFile>, String> {
    #[cfg(windows)]
    {
        let owner = window.hwnd().map_err(|e| e.to_string())?.0 as usize;
        let label = window.label().to_owned();
        let state = state.0.clone();
        if state.choosing.swap(true, Ordering::AcqRel) {
            return Err(crate::language::text("이미 파일 선택 창이 열려 있어요."));
        }
        let guard = Choosing(state.clone());
        tauri::async_runtime::spawn_blocking(move || {
            let _guard = guard;
            // 풀에서 재사용되는 스레드는 다른 COM 모드로 이미 초기화돼 있을 수 있어
            // (RPC_E_CHANGED_MODE) 파일 선택 창이 열리지 않는다. 새 스레드에서 연다.
            let paths = std::thread::Builder::new()
                .name("pack-picker".into())
                .spawn(move || windows_picker::choose(owner, kind))
                .map_err(|e| text_with("파일 선택 창을 열지 못했어요: {0}", e))?
                .join()
                .map_err(|_| crate::language::text("파일 선택 창을 열지 못했어요: 내부 오류"))?
                .map_err(|e| text_with("파일 선택 창을 열지 못했어요: {0}", e))?;
            collect_picked_files(&state, paths, kind, &label)
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (window, state, kind);
        Err(crate::language::text("Windows 앱에서 사용할 수 있어요."))
    }
}

#[tauri::command]
pub async fn read_pack_file(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, PackPicker>,
    id: String,
) -> Result<tauri::ipc::Response, String> {
    let selected = {
        let mut files = state.0.files.lock().map_err(|e| e.to_string())?;
        if !files
            .get(&id)
            .is_some_and(|file| file.window == window.label())
        {
            return Err(crate::language::text("파일을 다시 선택해 주세요."));
        }
        let Some(selected) = files.remove(&id) else {
            return Err(crate::language::text("파일을 다시 선택해 주세요."));
        };
        selected
    };
    tauri::async_runtime::spawn_blocking(move || {
        read_selected(selected).map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn release_pack_files(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, PackPicker>,
    ids: Vec<String>,
) -> Result<(), String> {
    let mut files = state.0.files.lock().map_err(|e| e.to_string())?;
    for id in ids {
        if files
            .get(&id)
            .is_some_and(|file| file.window == window.label())
        {
            files.remove(&id);
        }
    }
    Ok(())
}

#[cfg(windows)]
mod windows_picker {
    use super::*;
    use std::path::PathBuf;
    use windows::{
        core::{w, HRESULT},
        Win32::{
            Foundation::{ERROR_CANCELLED, HWND},
            System::Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize,
                CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
            },
            UI::Shell::{
                Common::COMDLG_FILTERSPEC, FileOpenDialog, IFileOpenDialog, FOS_ALLOWMULTISELECT,
                FOS_FILEMUSTEXIST, FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR, FOS_PATHMUSTEXIST,
                SIGDN_FILESYSPATH,
            },
        },
    };
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            // SAFETY: `Apartment` is only constructed immediately after `CoInitializeEx` succeeded on this thread.
            unsafe {
                CoUninitialize();
            }
        }
    }

    pub fn choose(owner: usize, kind: PackKind) -> windows::core::Result<Vec<PathBuf>> {
        // SAFETY: Executed on a dedicated COM STA thread (`Apartment` uninitializes on drop); filter `HSTRING`s
        // outlive `SetFileTypes`, and each COM-allocated `GetDisplayName` buffer is freed with `CoTaskMemFree`.
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
            let _apartment = Apartment;
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
            let mut options = dialog.GetOptions()?
                | FOS_FORCEFILESYSTEM
                | FOS_FILEMUSTEXIST
                | FOS_PATHMUSTEXIST
                | FOS_NOCHANGEDIR;
            if kind.multiple() {
                options |= FOS_ALLOWMULTISELECT;
            }
            dialog.SetOptions(options)?;
            dialog.SetTitle(&windows::core::HSTRING::from(crate::language::text(
                match kind {
                    PackKind::Character => "캐릭터 팩 가져오기",
                    PackKind::Sound => "사운드팩 가져오기",
                    PackKind::Image => "캐릭터 그림 고르기",
                    PackKind::Audio => "소리 파일 고르기",
                    PackKind::Background => "배경 이미지 고르기",
                },
            )))?;
            let (name, spec) = match kind {
                PackKind::Character | PackKind::Sound => ("몰입로그 팩 (*.json)", w!("*.json")),
                PackKind::Image => (
                    "그림 · 아틀라스 (*.png;*.webp;*.gif;*.json)",
                    w!("*.png;*.webp;*.gif;*.json"),
                ),
                PackKind::Audio => (
                    "소리 (*.mp3;*.wav;*.ogg;*.m4a;*.flac;*.webm)",
                    w!("*.mp3;*.wav;*.ogg;*.m4a;*.flac;*.webm"),
                ),
                PackKind::Background => (
                    "이미지 (*.png;*.jpg;*.jpeg;*.webp)",
                    w!("*.png;*.jpg;*.jpeg;*.webp"),
                ),
            };
            let name = windows::core::HSTRING::from(crate::language::text(name));
            let all = windows::core::HSTRING::from(crate::language::text("모든 파일 (*.*)"));
            dialog.SetFileTypes(&[
                COMDLG_FILTERSPEC {
                    pszName: windows::core::PCWSTR(name.as_ptr()),
                    pszSpec: spec,
                },
                COMDLG_FILTERSPEC {
                    pszName: windows::core::PCWSTR(all.as_ptr()),
                    pszSpec: w!("*.*"),
                },
            ])?;
            // Explicit ownership keeps the dialog above pinned app windows and modal to this window.
            if let Err(error) = dialog.Show(Some(HWND(owner as *mut _))) {
                if error.code() == HRESULT::from_win32(ERROR_CANCELLED.0) {
                    return Ok(Vec::new());
                }
                return Err(error);
            }
            let results = dialog.GetResults()?;
            let mut paths = Vec::new();
            for index in 0..results.GetCount()? {
                let name = results
                    .GetItemAt(index)?
                    .GetDisplayName(SIGDN_FILESYSPATH)?;
                let path = name.to_string();
                CoTaskMemFree(Some(name.0.cast()));
                paths.push(PathBuf::from(path?));
            }
            Ok(paths)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(tag: &str, bytes: &[u8]) -> std::path::PathBuf {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "molliplog-picker-{tag}-{}-{nonce}.bin",
            std::process::id()
        ));
        std::fs::write(&path, bytes).unwrap();
        path
    }

    #[test]
    fn selected_files_are_bounded_even_if_the_file_grows_after_selection() {
        let path = temp_file("bounded", b"{\"test\":true}");
        let selected = open_selected(&path, PackKind::Character, "main").unwrap();
        assert_eq!(read_selected(selected).unwrap(), b"{\"test\":true}");
        let mut selected = open_selected(&path, PackKind::Character, "main").unwrap();
        selected.limit = 3;
        assert!(read_selected(selected).is_err());
        assert!(open_selected(&std::env::temp_dir(), PackKind::Character, "main").is_err());
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn audio_and_background_limits_and_multi_select_match_contract() {
        assert_eq!(PackKind::Audio.limit(), 10 * 1024 * 1024);
        assert_eq!(PackKind::Audio.count(), 30);
        assert!(PackKind::Audio.multiple());

        assert_eq!(PackKind::Background.limit(), 10 * 1024 * 1024);
        assert_eq!(PackKind::Background.count(), 12);
        assert!(PackKind::Background.multiple());
        assert!(!PackKind::Sound.multiple());

        let path = temp_file("oversize", b"123456");
        let mut audio = open_selected(&path, PackKind::Audio, "main").unwrap();
        audio.limit = 3;
        assert_eq!(
            read_selected(audio).unwrap_err(),
            "소리 하나는 10MB 이하여야 해요."
        );

        let mut bg = open_selected(&path, PackKind::Background, "main").unwrap();
        bg.limit = 3;
        assert_eq!(
            read_selected(bg).unwrap_err(),
            "10MB 이하의 이미지를 골라 주세요."
        );
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn batch_selection_returns_per_file_errors_without_aborting_valid_files() {
        let valid = temp_file("batch-ok", b"hello");
        let missing = std::env::temp_dir().join(format!(
            "molliplog-picker-missing-{}.bin",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&missing);
        let state = PickerState::default();
        let picked = collect_picked_files(
            &state,
            vec![valid.clone(), missing.clone()],
            PackKind::Background,
            "main",
        )
        .unwrap();
        assert_eq!(picked.len(), 2);
        assert!(!picked[0].id.is_empty());
        assert!(picked[0].error.is_none());
        assert!(picked[1].id.is_empty());
        let err = picked[1].error.as_deref().unwrap();
        assert!(!err.is_empty());
        assert!(!err.starts_with(&format!("{}: ", picked[1].name)));
        // Serialized JSON omits `error` on valid files and includes it on failed files.
        let json = serde_json::to_value(&picked).unwrap();
        assert!(json[0].get("error").is_none());
        assert!(json[1].get("error").is_some());
        std::fs::remove_file(valid).unwrap();
    }
}
