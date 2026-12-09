use serde::{de::IgnoredAny, Deserialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::Read,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};
use tauri::Manager;

#[derive(Default)]
pub struct SoundStorage {
    lock: Mutex<()>,
    cleaned_orphans: AtomicBool,
}

const MAX_BYTES: u64 = 85 * 1024 * 1024;

fn invalid() -> String {
    crate::language::text("사운드 저장 파일을 읽지 못했어요. 원본 파일은 그대로 보관하고 있어요.")
}
fn conflict() -> String {
    crate::language::text("다른 창에서 사운드가 바뀌었어요. 다시 불러온 뒤 저장해 주세요.")
}
fn io_error(error: std::io::Error) -> String {
    crate::language::text("사운드 파일을 처리하지 못했어요: {0}").replace("{0}", &error.to_string())
}
fn invalid_path() -> String {
    crate::language::text("사운드 파일 경로가 올바르지 않아요.")
}
fn unsafe_dir() -> String {
    crate::language::text("사운드 저장 경로가 폴더가 아니거나 외부 링크예요.")
}

fn map_write_error(error: crate::storage::AtomicWriteError) -> String {
    match error {
        crate::storage::AtomicWriteError::InvalidParent => invalid(),
        crate::storage::AtomicWriteError::UnsafeDirectory => unsafe_dir(),
        crate::storage::AtomicWriteError::InvalidTarget => invalid_path(),
        crate::storage::AtomicWriteError::Io(e) => io_error(e),
    }
}

#[derive(Deserialize)]
struct LibraryHeader {
    version: u64,
    revision: u64,
    #[serde(rename = "enabled")]
    _enabled: bool,
    volume: f64,
    packs: Vec<IgnoredAny>,
}

fn revision(raw: &str) -> Result<u64, String> {
    if raw.len() as u64 > MAX_BYTES {
        return Err(invalid());
    }
    let library: LibraryHeader = serde_json::from_str(raw).map_err(|_| invalid())?;
    if library.version != 1
        || !(0.0..=1.0).contains(&library.volume)
        || library.packs.len() > 20
        || library.revision > 9_007_199_254_740_991
    {
        return Err(invalid());
    }
    Ok(library.revision)
}

fn read(path: &Path) -> Result<Option<(String, u64)>, String> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Ok(meta) if meta.is_file() && !meta.file_type().is_symlink() && meta.len() <= MAX_BYTES => {
        }
        _ => return Err(invalid()),
    }
    let mut raw = String::new();
    fs::File::open(path)
        .map_err(|_| invalid())?
        .take(MAX_BYTES + 1)
        .read_to_string(&mut raw)
        .map_err(|_| invalid())?;
    let revision = revision(&raw)?;
    Ok(Some((raw, revision)))
}

fn read_if_changed(path: &Path, token: Option<&str>) -> Result<Value, String> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(json!({ "token": "missing", "raw": null }));
        }
        Ok(meta) if meta.is_file() && !meta.file_type().is_symlink() && meta.len() <= MAX_BYTES => {
        }
        _ => return Err(invalid()),
    }
    let next = crate::storage::file_stamp_token(path).map_err(|_| invalid())?;
    if token == Some(next.as_str()) {
        return Ok(json!({ "token": next, "raw": null }));
    }
    let raw = read(path)?.map(|(body, _)| body);
    Ok(json!({ "token": next, "raw": raw }))
}

fn write(path: &Path, raw: &str, expected_revision: u64) -> Result<(), String> {
    let next = revision(raw)?;
    let previous = read(path)?.map_or(0, |(_, revision)| revision);
    if previous != expected_revision
        || next != expected_revision.checked_add(1).ok_or_else(invalid)?
    {
        return Err(conflict());
    }
    crate::storage::atomic_write_checked(path, raw.as_bytes()).map_err(map_write_error)
}

async fn run_storage<T: Send + 'static>(
    app: tauri::AppHandle,
    action: impl FnOnce(&Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<SoundStorage>();
        let _guard = state.lock.lock().map_err(|_| invalid())?;
        let dir = app.path().app_data_dir().map_err(|_| invalid())?;
        if !state.cleaned_orphans.swap(true, Ordering::AcqRel) {
            crate::storage::cleanup_orphan_temps(&dir, "sounds");
        }
        action(&dir.join("sounds.json"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn sound_library_read(app: tauri::AppHandle) -> Result<Option<String>, String> {
    run_storage(app, |path| Ok(read(path)?.map(|(raw, _)| raw))).await
}

#[tauri::command]
pub async fn sound_library_read_if_changed(
    app: tauri::AppHandle,
    token: Option<String>,
) -> Result<Value, String> {
    run_storage(app, move |path| read_if_changed(path, token.as_deref())).await
}

#[tauri::command]
pub async fn sound_library_write(
    app: tauri::AppHandle,
    json: String,
    expected_revision: u64,
) -> Result<(), String> {
    run_storage(app, move |path| write(path, &json, expected_revision)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "molliplog-sounds-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn commits_atomically_and_preserves_conflicted_or_corrupt_data() {
        let dir = temp_dir("atomic");
        let path = dir.join("sounds.json");
        let first =
            r#"{"version":1,"revision":1,"enabled":true,"volume":0.7,"activeId":null,"packs":[]}"#;
        let second = first.replace("\"revision\":1", "\"revision\":2");
        assert_eq!(read(&path).unwrap(), None);
        write(&path, first, 0).unwrap();
        assert!(write(&path, &second, 0).is_err());
        assert_eq!(read(&path).unwrap().unwrap(), (first.into(), 1));
        write(&path, &second, 1).unwrap();
        assert_eq!(read(&path).unwrap().unwrap(), (second, 2));
        fs::write(&path, "{broken").unwrap();
        assert!(read(&path).is_err());
        assert!(write(&path, first, 0).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "{broken");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn read_if_changed_skips_unchanged_and_detects_updates_and_corruption() {
        let dir = temp_dir("if-changed");
        let path = dir.join("sounds.json");
        let missing = read_if_changed(&path, None).unwrap();
        assert_eq!(missing["token"], "missing");
        assert_eq!(missing["raw"], Value::Null);

        let first =
            r#"{"version":1,"revision":1,"enabled":true,"volume":0.7,"activeId":null,"packs":[]}"#;
        write(&path, first, 0).unwrap();
        let initial = read_if_changed(&path, None).unwrap();
        assert_eq!(initial["raw"], first);
        let token = initial["token"].as_str().unwrap().to_string();

        let unchanged = read_if_changed(&path, Some(&token)).unwrap();
        assert_eq!(unchanged["token"], token);
        assert_eq!(unchanged["raw"], Value::Null);

        let second =
            r#"{"version":1,"revision":2,"enabled":false,"volume":0.5,"activeId":null,"packs":[]}"#;
        write(&path, second, 1).unwrap();
        let updated = read_if_changed(&path, Some(&token)).unwrap();
        assert_ne!(updated["token"], token);
        assert_eq!(updated["raw"], second);

        fs::write(&path, "{broken").unwrap();
        assert!(read_if_changed(&path, Some(&token)).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn cleanup_removes_orphan_sound_temps_and_errors_use_sound_domain() {
        let dir = temp_dir("orphans");
        let orphan = dir.join("sounds.99999.0.tmp");
        let unrelated = dir.join("records.99999.0.tmp");
        let live = dir.join("sounds.json");
        fs::write(&orphan, b"partial").unwrap();
        fs::write(&unrelated, b"keep").unwrap();
        fs::write(
            &live,
            r#"{"version":1,"revision":1,"enabled":true,"volume":0.7,"activeId":null,"packs":[]}"#,
        )
        .unwrap();

        crate::storage::cleanup_orphan_temps(&dir, "sounds");
        assert!(!orphan.exists());
        assert!(unrelated.exists());
        assert!(live.exists());

        for err in [
            map_write_error(crate::storage::AtomicWriteError::InvalidTarget),
            map_write_error(crate::storage::AtomicWriteError::UnsafeDirectory),
            map_write_error(crate::storage::AtomicWriteError::Io(std::io::Error::other(
                "disk full",
            ))),
        ] {
            assert!(err.contains("사운드"));
            assert!(!err.contains("기록"));
        }
        fs::remove_dir_all(dir).unwrap();
    }
}
