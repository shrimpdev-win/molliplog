use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
};
use tauri::Manager;

const MAX_IMAGE_BYTES: u64 = 30 * 1024 * 1024;
const MAX_TOTAL_BYTES: u64 = 128 * 1024 * 1024;
const MAX_METADATA_BYTES: u64 = 1024 * 1024;
const MAX_PACKS: usize = 64;
const MAX_IMAGES: usize = MAX_PACKS * 300;
static TEMP_ID: AtomicU64 = AtomicU64::new(0);

#[derive(Default)]
pub struct CharacterState {
    initialized: Mutex<bool>,
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Mime {
    Png,
    Webp,
}
struct ImageInfo {
    bytes: u64,
    mime: Mime,
}
struct LibraryInfo {
    images: BTreeMap<String, ImageInfo>,
}
fn invalid() -> String {
    "캐릭터 목록 형식이 올바르지 않아요.".into()
}
fn io_error(error: std::io::Error) -> String {
    format!("캐릭터 파일을 처리하지 못했어요: {error}")
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 40
        && id
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

fn parse_library(json: &str) -> Result<LibraryInfo, String> {
    if json.len() as u64 > MAX_METADATA_BYTES {
        return Err("캐릭터 목록 정보는 1MB 이하여야 해요.".into());
    }
    let value: serde_json::Value = serde_json::from_str(json).map_err(|_| invalid())?;
    macro_rules! check {
        ($condition:expr) => {
            if !$condition {
                return Err(invalid());
            }
        };
    }
    macro_rules! integer {
        ($value:expr, $min:expr, $max:expr) => {
            $value
                .and_then(|v| v.as_u64())
                .filter(|n| ($min..=$max).contains(n))
                .ok_or_else(invalid)?
        };
    }
    macro_rules! string {
        ($value:expr) => {
            $value.and_then(|v| v.as_str()).ok_or_else(invalid)?
        };
    }
    check!(value.get("version").and_then(|v| v.as_u64()) == Some(1));
    let packs = value
        .get("packs")
        .and_then(|v| v.as_array())
        .ok_or_else(invalid)?;
    check!(packs.len() <= MAX_PACKS);
    let mut pack_ids = HashSet::new();
    let mut all_images = BTreeMap::new();
    let mut total = 0;
    for pack in packs {
        let id = string!(pack.get("id"));
        check!(valid_id(id) && pack_ids.insert(id));
        let name = string!(pack.get("name"));
        check!(!name.trim().is_empty() && name.encode_utf16().count() <= 60);
        let created = integer!(pack.get("createdAt"), 0, 8_640_000_000_000_000);
        integer!(pack.get("updatedAt"), created, 8_640_000_000_000_000);
        let images = pack
            .get("images")
            .and_then(|v| v.as_array())
            .ok_or_else(invalid)?;
        check!(!images.is_empty() && images.len() <= 300);
        let mut pack_images = BTreeMap::new();
        let mut frame_count = 0;
        let mut pack_bytes = 0;
        for image in images {
            let id = string!(image.get("id"));
            check!(valid_id(id) && !all_images.contains_key(id));
            let mime = match string!(image.get("mime")) {
                "image/png" => Mime::Png,
                "image/webp" => Mime::Webp,
                _ => return Err(invalid()),
            };
            let bytes = integer!(image.get("bytes"), 1, MAX_IMAGE_BYTES);
            let width = integer!(image.get("width"), 1, 4096);
            let height = integer!(image.get("height"), 1, 4096);
            let grid = image.get("grid").ok_or_else(invalid)?;
            let columns = integer!(grid.get("columns"), 1, 120);
            let rows = integer!(grid.get("rows"), 1, 120);
            check!(
                columns * rows <= 120
                    && width % columns == 0
                    && height % rows == 0
                    && width / columns <= 256
                    && height / rows <= 256
            );
            let cells = image
                .get("cells")
                .and_then(|v| v.as_array())
                .ok_or_else(invalid)?;
            check!(!cells.is_empty() && cells.len() <= 120);
            let mut used = HashSet::new();
            for cell in cells {
                check!(used.insert(integer!(Some(cell), 0, columns * rows - 1)));
            }
            if let Some(durations) = image.get("durations") {
                let durations = durations.as_array().ok_or_else(invalid)?;
                check!(durations.len() == cells.len());
                for duration in durations {
                    integer!(Some(duration), 1, 3_600_000);
                }
            }
            check!(string!(image.get("sourceName")).encode_utf16().count() <= 255);
            frame_count += cells.len();
            total += bytes;
            pack_bytes += bytes;
            check!(frame_count <= 300 && pack_bytes <= MAX_IMAGE_BYTES && total <= MAX_TOTAL_BYTES);
            pack_images.insert(id, used);
            all_images.insert(id.to_owned(), ImageInfo { bytes, mime });
        }
        let states = pack
            .get("states")
            .and_then(|v| v.as_object())
            .ok_or_else(invalid)?;
        check!(states.contains_key("idle"));
        for (mood, clip) in states {
            check!(["idle", "focus", "rest", "paused", "cheer", "sleepy"].contains(&mood.as_str()));
            let cells = pack_images
                .get(string!(clip.get("imageId")))
                .ok_or_else(invalid)?;
            let frames = clip
                .get("frames")
                .and_then(|v| v.as_array())
                .ok_or_else(invalid)?;
            check!(!frames.is_empty() && frames.len() <= 120);
            for frame in frames {
                check!(cells.contains(&integer!(Some(frame), 0, 119)));
            }
            let fps = clip
                .get("fps")
                .and_then(|v| v.as_f64())
                .ok_or_else(invalid)?;
            check!(fps == 0.0 || (1.0..=30.0).contains(&fps));
            check!(clip.get("loop").and_then(|v| v.as_bool()).is_some());
        }
        let fit = pack.get("fit").ok_or_else(invalid)?;
        let scale = fit
            .get("scale")
            .and_then(|v| v.as_f64())
            .ok_or_else(invalid)?;
        check!((0.5..=1.5).contains(&scale));
        for key in ["offsetX", "offsetY"] {
            check!(fit
                .get(key)
                .and_then(|v| v.as_f64())
                .is_some_and(|n| n.abs() <= 60.0));
        }
        for key in ["shadow", "bounce", "pixelated"] {
            check!(fit.get(key).and_then(|v| v.as_bool()).is_some());
        }
    }
    let active = value.get("activeId").ok_or_else(invalid)?;
    check!(active.is_null() || active.as_str().is_some_and(|id| pack_ids.contains(id)));
    Ok(LibraryInfo { images: all_images })
}

fn image_mime(bytes: &[u8]) -> Option<Mime> {
    if bytes.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]) {
        Some(Mime::Png)
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some(Mime::Webp)
    } else {
        None
    }
}

fn root_directory(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&base).map_err(io_error)?;
    let base = base.canonicalize().map_err(io_error)?;
    let root = base.join("characters");
    match fs::symlink_metadata(&root) {
        Ok(meta) if meta.file_type().is_symlink() || !meta.is_dir() => {
            return Err("캐릭터 저장 폴더가 올바르지 않아요.".into())
        }
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir(&root).map_err(io_error)?
        }
        Err(error) => return Err(io_error(error)),
    }
    let root = root.canonicalize().map_err(io_error)?;
    if root.parent() != Some(base.as_path()) {
        return Err("캐릭터 저장 폴더 밖에는 접근할 수 없어요.".into());
    }
    Ok(root)
}

fn read_file(path: &Path, limit: u64) -> Result<Option<Vec<u8>>, String> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(io_error(error)),
    };
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > limit {
        return Err("캐릭터 파일 형식 또는 크기가 올바르지 않아요.".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(io_error)?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(io_error)?;
    if bytes.len() as u64 > limit {
        return Err("캐릭터 파일이 너무 커요.".into());
    }
    Ok(Some(bytes))
}

fn raw_library(root: &Path) -> Result<String, String> {
    match read_file(&root.join("library.json"), MAX_METADATA_BYTES)? {
        None => Ok(String::new()),
        Some(bytes) if bytes.is_empty() => Err(invalid()),
        Some(bytes) => String::from_utf8(bytes).map_err(|_| invalid()),
    }
}

fn image_path(root: &Path, id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) {
        return Err("그림 ID가 올바르지 않아요.".into());
    }
    Ok(root.join(format!("{id}.png")))
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Ok(metadata) = fs::symlink_metadata(path) {
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err("캐릭터 파일 경로가 올바르지 않아요.".into());
        }
    }
    let Some(name) = path.file_name().map(|n| n.to_string_lossy()) else {
        return Err("캐릭터 파일 경로가 올바르지 않아요.".into());
    };
    let temp = path.with_file_name(format!(
        "{name}.{}.{}.tmp",
        std::process::id(),
        TEMP_ID.fetch_add(1, Ordering::Relaxed)
    ));
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(io_error)?;
        file.write_all(bytes).map_err(io_error)?;
        file.sync_all().map_err(io_error)?;
        drop(file);
        crate::storage::rename_with_retry(&temp, path).map_err(io_error)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

fn cleanup_orphans(root: &Path) -> Result<(), String> {
    let raw = match raw_library(root) {
        Ok(raw) => raw,
        Err(_) => return Ok(()),
    };
    // A corrupt list may still reference real user images. Never guess and delete.
    let library = if raw.is_empty() {
        LibraryInfo {
            images: BTreeMap::new(),
        }
    } else {
        match parse_library(&raw) {
            Ok(info) => info,
            Err(_) => return Ok(()),
        }
    };
    for entry in fs::read_dir(root).map_err(io_error)? {
        let entry = entry.map_err(io_error)?;
        if !entry.file_type().map_err(io_error)?.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if let Some(id) = name.strip_suffix(".png") {
            if valid_id(id) && !library.images.contains_key(id) {
                fs::remove_file(entry.path()).map_err(io_error)?;
            }
        } else if let Some(prefix) = name.strip_suffix(".tmp") {
            let parts: Vec<_> = prefix.rsplitn(3, '.').collect();
            if parts.len() == 3
                && parts[0].parse::<u64>().is_ok()
                && parts[1].parse::<u32>().is_ok()
                && (parts[2] == "library.json"
                    || parts[2].strip_suffix(".png").is_some_and(valid_id))
            {
                fs::remove_file(entry.path()).map_err(io_error)?;
            }
        }
    }
    Ok(())
}

fn with_directory<T>(
    app: &tauri::AppHandle,
    operation: impl FnOnce(&Path) -> Result<T, String>,
) -> Result<T, String> {
    let state = app.state::<CharacterState>();
    let mut initialized = state
        .initialized
        .lock()
        .map_err(|_| "캐릭터 저장소를 열지 못했어요.".to_string())?;
    let root = root_directory(app)?;
    if !*initialized {
        cleanup_orphans(&root)?;
        *initialized = true;
    }
    operation(&root)
}

pub fn initialize(app: &tauri::AppHandle) -> Result<(), String> {
    with_directory(app, |_| Ok(()))
}

#[tauri::command]
pub async fn character_list(app: tauri::AppHandle) -> Result<String, String> {
    run_character(app, raw_library).await
}

async fn run_character<T: Send + 'static>(
    app: tauri::AppHandle,
    operation: impl FnOnce(&Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || with_directory(&app, operation))
        .await
        .map_err(|error| error.to_string())?
}

fn save_library(root: &Path, json: &str, expected: &str) -> Result<(), String> {
    let library = parse_library(json)?;
    if raw_library(root)? != expected {
        return Err("다른 창에서 캐릭터가 바뀌었어요. 목록을 다시 불러와 주세요.".into());
    }
    for (id, info) in library.images {
        let bytes = read_file(&image_path(root, &id)?, MAX_IMAGE_BYTES)?
            .ok_or_else(|| "캐릭터 그림 파일을 찾지 못했어요.".to_string())?;
        if bytes.len() as u64 != info.bytes || image_mime(&bytes) != Some(info.mime) {
            return Err("그림 파일과 캐릭터 정보가 맞지 않아요.".into());
        }
    }
    atomic_write(&root.join("library.json"), json.as_bytes())
}

#[tauri::command]
pub async fn character_save_library(
    app: tauri::AppHandle,
    json: String,
    expected: String,
) -> Result<(), String> {
    run_character(app, move |root| save_library(root, &json, &expected)).await
}

fn write_image(root: &Path, id: &str, bytes: &[u8]) -> Result<(), String> {
    let path = image_path(root, id)?;
    if bytes.len() as u64 > MAX_IMAGE_BYTES || image_mime(bytes).is_none() {
        return Err("30MB 이하 PNG 또는 WebP 그림만 저장할 수 있어요.".into());
    }
    if let Some(previous) = read_file(&path, MAX_IMAGE_BYTES)? {
        return if previous == bytes {
            Ok(())
        } else {
            Err("기존 그림은 덮어쓸 수 없어요. 새 그림 ID를 사용해 주세요.".into())
        };
    }
    let mut total = bytes.len() as u64;
    let mut count = 0;
    for entry in fs::read_dir(root).map_err(io_error)? {
        let entry = entry.map_err(io_error)?;
        if entry
            .file_name()
            .to_string_lossy()
            .strip_suffix(".png")
            .is_some_and(valid_id)
        {
            if !entry.file_type().map_err(io_error)?.is_file() {
                return Err("캐릭터 그림 경로가 올바르지 않아요.".into());
            }
            total += entry.metadata().map_err(io_error)?.len();
            count += 1;
        }
    }
    if total > MAX_TOTAL_BYTES || count >= MAX_IMAGES {
        return Err("캐릭터 보관함은 128MB까지 쓸 수 있어요.".into());
    }
    atomic_write(&path, bytes)
}

fn decode_json_bytes(value: &serde_json::Value) -> Result<Vec<u8>, String> {
    let items = value.as_array().ok_or_else(invalid)?;
    if items.len() as u64 > MAX_IMAGE_BYTES {
        return Err("30MB 이하 PNG 또는 WebP 그림만 저장할 수 있어요.".into());
    }
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let byte = item
            .as_u64()
            .and_then(|n| u8::try_from(n).ok())
            .ok_or_else(invalid)?;
        out.push(byte);
    }
    Ok(out)
}

#[tauri::command]
pub async fn character_write_image(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let header = request
        .headers()
        .get("x-character-id")
        .and_then(|value| value.to_str().ok());
    let (id, bytes) = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => {
            if bytes.len() as u64 > MAX_IMAGE_BYTES {
                return Err("30MB 이하 PNG 또는 WebP 그림만 저장할 수 있어요.".into());
            }
            (header.ok_or_else(invalid)?.to_string(), bytes.clone())
        }
        tauri::ipc::InvokeBody::Json(value) => {
            if let Some(id) = header {
                // Android's transport converts raw bytes to a JSON array.
                (id.to_string(), decode_json_bytes(value)?)
            } else {
                let object = value.as_object().ok_or_else(invalid)?;
                let id = object
                    .get("id")
                    .and_then(|v| v.as_str())
                    .ok_or_else(invalid)?
                    .to_string();
                let bytes = decode_json_bytes(object.get("bytes").ok_or_else(invalid)?)?;
                (id, bytes)
            }
        }
    };
    run_character(app, move |root| write_image(root, &id, &bytes)).await
}

#[tauri::command]
pub async fn character_read_image(
    app: tauri::AppHandle,
    id: String,
    binary: Option<bool>,
) -> Result<tauri::ipc::Response, String> {
    run_character(app, move |root| {
        let bytes = read_file(&image_path(root, &id)?, MAX_IMAGE_BYTES)?
            .ok_or_else(|| "캐릭터 그림 파일을 찾지 못했어요.".to_string())?;
        if image_mime(&bytes).is_none() {
            return Err("캐릭터 그림 형식이 올바르지 않아요.".into());
        }
        if binary == Some(true) {
            Ok(tauri::ipc::Response::new(bytes))
        } else {
            Ok(tauri::ipc::Response::new(
                serde_json::to_string(&bytes).map_err(|_| invalid())?,
            ))
        }
    })
    .await
}

fn delete_image(root: &Path, id: &str) -> Result<(), String> {
    let path = image_path(root, id)?;
    let raw = raw_library(root)?;
    if !raw.is_empty() && parse_library(&raw)?.images.contains_key(id) {
        return Err("사용 중인 캐릭터 그림은 지울 수 없어요.".into());
    }
    if read_file(&path, MAX_IMAGE_BYTES)?.is_some() {
        fs::remove_file(path).map_err(io_error)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn character_delete_image(app: tauri::AppHandle, id: String) -> Result<(), String> {
    run_character(app, move |root| delete_image(root, &id)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    const PNG: &[u8] = &[137, 80, 78, 71, 13, 10, 26, 10, 0];
    struct TestDirectory(PathBuf);
    impl TestDirectory {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "molliplog-character-tests-{}-{}",
                std::process::id(),
                TEMP_ID.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn library(id: &str, bytes: usize) -> String {
        format!(
            r#"{{"version":1,"activeId":"pack-one","packs":[{{"id":"pack-one","name":"Test","createdAt":1,"updatedAt":1,"images":[{{"id":"{id}","mime":"image/png","width":1,"height":1,"bytes":{bytes},"grid":{{"columns":1,"rows":1}},"cells":[0],"sourceName":"test.png"}}],"states":{{"idle":{{"imageId":"{id}","frames":[0],"fps":0,"loop":true}}}},"fit":{{"scale":1,"offsetX":0,"offsetY":0,"shadow":true,"bounce":true,"pixelated":false}}}}]}}"#
        )
    }

    #[test]
    fn accepts_named_motions_state_adjustments_and_repeated_frames() {
        // The web app adds optional `motions` and `adjust` fields and stores there-and-back clips as repeated cells.
        let json = r#"{"version":1,"activeId":"pack-one","packs":[{"id":"pack-one","name":"Atlas","createdAt":1,"updatedAt":2,"images":[{"id":"sheet","mime":"image/png","width":24,"height":8,"bytes":9,"grid":{"columns":3,"rows":1},"cells":[0,1,2],"durations":[100,150,200],"sourceName":"hero.png","motions":[{"name":"walk","frames":[0,1,2,1]}]}],"states":{"idle":{"imageId":"sheet","frames":[0,1,2,1],"fps":0,"loop":true,"adjust":{"scale":0.8,"offsetX":-4,"offsetY":6}}},"fit":{"scale":1,"offsetX":0,"offsetY":0,"shadow":true,"bounce":true,"pixelated":true}}]}"#;
        let library = parse_library(json).unwrap();
        assert_eq!(
            library.images.get("sheet").map(|image| image.bytes),
            Some(9)
        );
        assert!(parse_library(
            &json.replace("\"frames\":[0,1,2,1],\"fps\"", "\"frames\":[0,3],\"fps\"")
        )
        .is_err());
    }

    #[test]
    fn rejects_traversal_invalid_headers_and_immutable_overwrites() {
        let directory = TestDirectory::new();
        for id in [
            "../outside",
            "a/b",
            "a\\b",
            "",
            "UPPER",
            "con:",
            &"a".repeat(41),
        ] {
            assert!(write_image(&directory.0, id, PNG).is_err());
            assert!(image_path(&directory.0, id).is_err());
            assert!(delete_image(&directory.0, id).is_err());
        }
        assert!(write_image(&directory.0, "bad", b"<svg/>").is_err());
        write_image(&directory.0, "first", PNG).unwrap();
        write_image(&directory.0, "first", PNG).unwrap();
        let mut changed = PNG.to_vec();
        changed.push(1);
        assert!(write_image(&directory.0, "first", &changed).is_err());
        assert_eq!(fs::read(directory.0.join("first.png")).unwrap(), PNG);
    }

    #[test]
    fn metadata_replacement_is_atomic_and_rejects_stale_writers() {
        let directory = TestDirectory::new();
        write_image(&directory.0, "first", PNG).unwrap();
        let initial = library("first", PNG.len());
        save_library(&directory.0, &initial, "").unwrap();
        let updated = initial.replace("\"activeId\":\"pack-one\"", "\"activeId\":null");
        assert!(save_library(&directory.0, &updated, "").is_err());
        assert_eq!(raw_library(&directory.0).unwrap(), initial);
        save_library(&directory.0, &updated, &initial).unwrap();
        assert_eq!(raw_library(&directory.0).unwrap(), updated);
        assert_eq!(fs::read_dir(&directory.0).unwrap().count(), 2);
    }

    #[test]
    fn a_failed_image_or_list_write_preserves_the_previous_library() {
        let directory = TestDirectory::new();
        write_image(&directory.0, "first", PNG).unwrap();
        let initial = library("first", PNG.len());
        save_library(&directory.0, &initial, "").unwrap();
        assert!(save_library(&directory.0, &library("missing", PNG.len()), &initial).is_err());
        assert!(save_library(&directory.0, &library("first", PNG.len() + 1), &initial).is_err());
        assert!(save_library(&directory.0, "broken json", &initial).is_err());
        assert!(write_image(&directory.0, "bad", b"not an image").is_err());
        assert_eq!(raw_library(&directory.0).unwrap(), initial);
        assert!(delete_image(&directory.0, "first").is_err());
        assert!(directory.0.join("first.png").exists());
    }

    #[test]
    fn startup_cleanup_removes_only_owned_orphans_and_preserves_live_images() {
        let directory = TestDirectory::new();
        write_image(&directory.0, "first", PNG).unwrap();
        save_library(&directory.0, &library("first", PNG.len()), "").unwrap();
        write_image(&directory.0, "orphan", PNG).unwrap();
        fs::write(directory.0.join("library.json.12.4.tmp"), b"interrupted").unwrap();
        fs::write(directory.0.join("notes.txt"), b"user file").unwrap();
        cleanup_orphans(&directory.0).unwrap();
        assert!(directory.0.join("first.png").exists());
        assert!(!directory.0.join("orphan.png").exists());
        assert!(!directory.0.join("library.json.12.4.tmp").exists());
        assert!(directory.0.join("notes.txt").exists());
    }

    #[test]
    fn corrupt_metadata_never_triggers_image_deletion() {
        let directory = TestDirectory::new();
        write_image(&directory.0, "first", PNG).unwrap();
        write_image(&directory.0, "orphan", PNG).unwrap();
        fs::write(directory.0.join("library.json"), b"{broken").unwrap();
        cleanup_orphans(&directory.0).unwrap();
        assert!(directory.0.join("first.png").exists());
        assert!(directory.0.join("orphan.png").exists());
        assert!(delete_image(&directory.0, "orphan").is_err());
        fs::write(directory.0.join("library.json"), []).unwrap();
        cleanup_orphans(&directory.0).unwrap();
        assert!(raw_library(&directory.0).is_err());
        assert!(directory.0.join("first.png").exists());
        assert!(directory.0.join("orphan.png").exists());
    }

    #[test]
    fn larger_libraries_keep_all_packs_and_enforce_count_and_total_limits() {
        for (count, bytes, valid) in [
            (20, 2 * 1024 * 1024, true),
            (64, 9, true),
            (65, 9, false),
            (20, 7 * 1024 * 1024, false),
        ] {
            let mut value: serde_json::Value =
                serde_json::from_str(&library("image", bytes)).unwrap();
            let original = value["packs"][0].clone();
            value["activeId"] = serde_json::Value::Null;
            value["packs"] = (0..count)
                .map(|index| {
                    let mut pack = original.clone();
                    pack["id"] = format!("pack-{index}").into();
                    pack["images"][0]["id"] = format!("image-{index}").into();
                    pack["states"]["idle"]["imageId"] = format!("image-{index}").into();
                    pack
                })
                .collect();
            assert_eq!(parse_library(&value.to_string()).is_ok(), valid);
        }
    }

    #[test]
    fn enforces_total_image_and_metadata_byte_limits() {
        let directory = TestDirectory::new();
        let mut large = vec![0; 16 * 1024 * 1024];
        large[..PNG.len()].copy_from_slice(PNG);
        for index in 0..MAX_TOTAL_BYTES / large.len() as u64 {
            write_image(&directory.0, &format!("image-{index}"), &large).unwrap();
        }
        assert!(write_image(&directory.0, "second", &large).is_err());
        assert!(!directory.0.join("second.png").exists());
        let mut oversized = vec![0; MAX_IMAGE_BYTES as usize + 1];
        oversized[..PNG.len()].copy_from_slice(PNG);
        assert!(write_image(&directory.0, "too-big", &oversized).is_err());
        assert!(parse_library(&" ".repeat(MAX_METADATA_BYTES as usize + 1)).is_err());
    }
}
