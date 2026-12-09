//! Work records use an explicit, fail-closed file boundary. The legacy plugin
//! store is read only for migration; it must never get a chance to ignore a
//! deserialization error or overwrite the original file.
use crate::record_archive;
use crate::record_format::{self, WriteReceipt};
use serde_json::value::RawValue;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs::{self, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

#[derive(Default)]
pub struct RecordStorage(pub Mutex<()>);
static TEMP_ID: AtomicU64 = AtomicU64::new(0);
const CONFLICT: &str = "STORAGE_CONFLICT";
mod backup_policy {
    include!(concat!(env!("OUT_DIR"), "/backup_policy.rs"));
}

fn io_error(error: std::io::Error) -> String {
    format!("기록 파일을 처리하지 못했어요: {error}")
}
fn invalid() -> String {
    "저장 파일이 손상됐어요. 원본을 보존하고 자동 저장을 멈췄어요.".into()
}
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn daily_days_limit() -> usize {
    static LIMIT: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    *LIMIT.get_or_init(|| {
        serde_json::from_str::<Value>(include_str!("../../src/config/backup-policy.json"))
            .ok()
            .and_then(|policy| policy["dailyDays"].as_u64())
            .filter(|&days| days > 0)
            .map(|days| days as usize)
            .unwrap_or(7)
    })
}

pub(crate) fn rename_with_retry(from: &Path, to: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        const ERROR_ACCESS_DENIED: i32 = 5;
        const ERROR_SHARING_VIOLATION: i32 = 32;
        let delays = [10u64, 20, 40, 80, 160];
        let mut attempt = 0;
        loop {
            match fs::rename(from, to) {
                Ok(()) => return Ok(()),
                Err(error)
                    if attempt < delays.len()
                        && matches!(
                            error.raw_os_error(),
                            Some(ERROR_ACCESS_DENIED | ERROR_SHARING_VIOLATION)
                        ) =>
                {
                    std::thread::sleep(std::time::Duration::from_millis(delays[attempt]));
                    attempt += 1;
                }
                Err(error) => return Err(error),
            }
        }
    }
    #[cfg(not(windows))]
    {
        fs::rename(from, to)
    }
}

fn path_exists(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(io_error(error)),
    }
}

fn safe_directory(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => Ok(()),
        Ok(_) => Err("기록 저장 경로가 폴더가 아니거나 외부 링크예요.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir_all(path).map_err(io_error)
        }
        Err(error) => Err(io_error(error)),
    }
}

fn read(path: &Path) -> Result<Option<String>, String> {
    let meta = match fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(io_error(error)),
        Ok(meta) => meta,
    };
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err("기록 파일 경로가 올바르지 않아요.".into());
    }
    if meta.len() > record_archive::MAX_BYTES as u64 {
        return Err(invalid());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(io_error)?
        .take(record_archive::MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(io_error)?;
    if bytes.len() > record_archive::MAX_BYTES {
        return Err(invalid());
    }
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|error| io_error(std::io::Error::new(std::io::ErrorKind::InvalidData, error)))
}

fn read_archive(path: &Path) -> Result<Option<String>, String> {
    if path.extension().is_none_or(|extension| extension != "gz") {
        return read(path);
    }
    let meta = match fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(io_error(error)),
        Ok(meta) => meta,
    };
    if !meta.is_file()
        || meta.file_type().is_symlink()
        || meta.len() > record_archive::MAX_BYTES as u64
    {
        return Err(invalid());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(io_error)?
        .take(record_archive::MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(io_error)?;
    record_archive::decode(&bytes)
        .map(Some)
        .map_err(|_| invalid())
}

fn archive_stem(name: &str) -> Option<&str> {
    name.strip_suffix(".json.gz")
        .or_else(|| name.strip_suffix(".json"))
}

fn daily_exists(directory: &Path, day: &str) -> Result<bool, String> {
    Ok(path_exists(&directory.join(format!("{day}.json")))?
        || path_exists(&directory.join(format!("{day}.json.gz")))?)
}

fn write_archive(directory: &Path, stem: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    let compressed = record_archive::compress(bytes).map_err(io_error)?;
    let path = directory.join(format!(
        "{stem}.{}",
        if compressed.is_some() {
            "json.gz"
        } else {
            "json"
        }
    ));
    atomic_write(&path, compressed.as_deref().unwrap_or(bytes))?;
    Ok(path)
}

pub(crate) enum AtomicWriteError {
    InvalidParent,
    UnsafeDirectory,
    InvalidTarget,
    Io(std::io::Error),
}

pub(crate) fn atomic_write_checked(path: &Path, bytes: &[u8]) -> Result<(), AtomicWriteError> {
    let parent = path.parent().ok_or(AtomicWriteError::InvalidParent)?;
    match fs::symlink_metadata(parent) {
        Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {}
        Ok(_) => return Err(AtomicWriteError::UnsafeDirectory),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir_all(parent).map_err(AtomicWriteError::Io)?;
        }
        Err(error) => return Err(AtomicWriteError::Io(error)),
    }
    if let Ok(meta) = fs::symlink_metadata(path) {
        if !meta.is_file() || meta.file_type().is_symlink() {
            return Err(AtomicWriteError::InvalidTarget);
        }
    }
    let temp = path.with_extension(format!(
        "{}.{}.tmp",
        std::process::id(),
        TEMP_ID.fetch_add(1, Ordering::Relaxed)
    ));
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(AtomicWriteError::Io)?;
        file.write_all(bytes).map_err(AtomicWriteError::Io)?;
        file.sync_all().map_err(AtomicWriteError::Io)?;
        drop(file);
        rename_with_retry(&temp, path).map_err(AtomicWriteError::Io)?;
        #[cfg(unix)]
        fs::File::open(parent)
            .and_then(|folder| folder.sync_all())
            .map_err(AtomicWriteError::Io)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

pub(crate) fn cleanup_orphan_temps(dir: &Path, stem: &str) {
    let prefix = format!("{stem}.");
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !name.starts_with(&prefix) || !name.ends_with(".tmp") {
            continue;
        }
        let path = entry.path();
        if let Ok(meta) = fs::symlink_metadata(&path) {
            if meta.is_file() && !meta.file_type().is_symlink() {
                let _ = fs::remove_file(path);
            }
        }
    }
}

pub(crate) fn file_stamp_token(path: &Path) -> std::io::Result<String> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "not a regular file",
        ));
    }
    let modified = match meta.modified()?.duration_since(UNIX_EPOCH) {
        Ok(duration) => duration.as_nanos().to_string(),
        Err(error) => format!("-{}", error.duration().as_nanos()),
    };
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy())
        .unwrap_or_default();
    Ok(format!(
        "{name}:{}",
        json!({ "bytes": meta.len(), "modified": modified })
    ))
}

pub(crate) fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    atomic_write_before_commit(path, bytes, || Ok(()))
}

fn atomic_write_before_commit(
    path: &Path,
    bytes: &[u8],
    before_commit: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let parent = path.parent().ok_or_else(invalid)?;
    safe_directory(parent)?;
    if let Ok(meta) = fs::symlink_metadata(path) {
        if !meta.is_file() || meta.file_type().is_symlink() {
            return Err("기록 파일 경로가 올바르지 않아요.".into());
        }
    }
    let temp = path.with_extension(format!(
        "{}.{}.tmp",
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
        before_commit()?;
        // Same-directory rename replaces the destination atomically. Never remove
        // the old file first, including on Windows when a file handle blocks it.
        rename_with_retry(&temp, path).map_err(io_error)?;
        #[cfg(unix)]
        fs::File::open(parent)
            .and_then(|folder| folder.sync_all())
            .map_err(io_error)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

fn cleanup_records_orphans_once(base: &Path) {
    static CLEANED: std::sync::OnceLock<Mutex<std::collections::HashSet<PathBuf>>> =
        std::sync::OnceLock::new();
    let set = CLEANED.get_or_init(|| Mutex::new(std::collections::HashSet::new()));
    let should_clean = match set.lock() {
        Ok(mut guard) => {
            if guard.len() > 64 {
                guard.clear();
            }
            guard.insert(base.to_path_buf())
        }
        Err(_) => false,
    };
    if should_clean {
        cleanup_orphan_temps(&base.join("records"), "current");
    }
}

fn source(base: &Path) -> Result<Option<String>, String> {
    cleanup_records_orphans_once(base);
    match read(&base.join("records/current.json"))? {
        Some(raw) => Ok(Some(raw)),
        None => read(&base.join("molliplog-v2.json")),
    }
}

fn source_path(base: &Path) -> Result<PathBuf, String> {
    let primary = base.join("records/current.json");
    Ok(if path_exists(&primary)? {
        primary
    } else {
        base.join("molliplog-v2.json")
    })
}

fn check_source_token(base: &Path, expected: &str) -> Result<(), String> {
    if read_token(&source_path(base)?)? != expected {
        return Err(CONFLICT.into());
    }
    Ok(())
}

fn valid_data(value: &Value) -> bool {
    matches!(value.get("version").and_then(Value::as_u64), Some(1 | 2))
        && ["timers", "sessions", "projects"]
            .iter()
            .all(|key| value.get(key).is_some_and(Value::is_array))
        && value.get("settings").is_some_and(Value::is_object)
}

fn current(raw: &str) -> Result<Value, String> {
    let envelope: Value = serde_json::from_str(raw).map_err(|_| invalid())?;
    let record = envelope.get("current").ok_or_else(invalid)?;
    if record
        .get("revision")
        .and_then(Value::as_u64)
        .is_none_or(|n| n == 0 || n >= 9_007_199_254_740_991)
        || !record.get("writer").is_some_and(Value::is_string)
        || record
            .get("savedAt")
            .and_then(Value::as_f64)
            .is_none_or(|n| !n.is_finite())
        || !record.get("data").is_some_and(valid_data)
    {
        return Err(invalid());
    }
    Ok(record.clone())
}

fn valid_day(day: &str) -> bool {
    if day.len() != 10
        || !day.bytes().enumerate().all(|(i, c)| {
            if i == 4 || i == 7 {
                c == b'-'
            } else {
                c.is_ascii_digit()
            }
        })
    {
        return false;
    }
    let (Ok(year), Ok(month), Ok(date)) = (
        day[0..4].parse::<u32>(),
        day[5..7].parse::<u32>(),
        day[8..10].parse::<u32>(),
    ) else {
        return false;
    };
    if year == 0 || !(1..=12).contains(&month) || date == 0 {
        return false;
    }
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    date <= max_day
}

fn valid_daily_range(day: &str, oldest: &str) -> bool {
    valid_day(day) && valid_day(oldest) && oldest <= day
}

fn save(
    base: &Path,
    data: &RawValue,
    writer: &str,
    expected: Option<u64>,
) -> Result<WriteReceipt, String> {
    if !record_format::valid_data(data) || writer.is_empty() {
        return Err(invalid());
    }
    let original = source(base)?;
    let previous = original
        .as_deref()
        .map(|raw| record_format::revision(raw).map_err(|_| invalid()))
        .transpose();
    let previous = match previous {
        Ok(value) => value,
        Err(error) if expected.is_some() => return Err(error),
        Err(_) => None, // Only an explicit replacement may overwrite invalid data.
    };
    let revision = previous.unwrap_or(0);
    if expected.is_some_and(|expected| expected != revision) {
        return Err(CONFLICT.into());
    }
    commit_save(base, data, writer, previous)
}

/// Both full and incremental writes arrive here only after validating the base
/// under the same lock. Do not read/parse a 40 MB base again for a small patch.
fn commit_save(
    base: &Path,
    data: &RawValue,
    writer: &str,
    previous: Option<u64>,
) -> Result<WriteReceipt, String> {
    let receipt = WriteReceipt {
        revision: previous.unwrap_or(0) + 1,
        writer: writer.into(),
        saved_at: now_ms(),
    };
    atomic_write(
        &base.join("records/current.json"),
        &record_format::encode(data, &receipt).map_err(|_| invalid())?,
    )?;
    Ok(receipt)
}

fn snapshot_summary(row: &Value, key: &str) -> Result<Value, String> {
    if !row.get("data").is_some_and(valid_data)
        || row.get("day").and_then(Value::as_str).is_none()
        || row.get("createdAt").and_then(Value::as_u64).is_none()
    {
        return Err(invalid());
    }
    let mut summary = json!({
        "day": row["day"], "createdAt": row["createdAt"], "key": key,
        "sessions": row["data"]["sessions"].as_array().map_or(0, Vec::len)
    });
    let object = summary.as_object_mut().ok_or_else(invalid)?;
    for field in ["id", "reason"] {
        if let Some(value) = row.get(field) {
            object.insert(field.into(), value.clone());
        }
    }
    Ok(summary)
}

fn snapshot_error(key: &str, error: String) -> Value {
    let day = key
        .strip_prefix("daily:")
        .or_else(|| key.strip_prefix("legacy:"))
        .unwrap_or(key);
    json!({ "key": key, "day": day, "createdAt": 0, "sessions": null, "error": error })
}

// Rebuildable summaries are never the source of a restore. Size and modification
// time invalidate the cache; the selected original is read and checked again.
fn snapshot_stamp(path: &Path) -> Result<Value, String> {
    let meta = fs::symlink_metadata(path).map_err(io_error)?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err(invalid());
    }
    let modified = match meta
        .modified()
        .map_err(io_error)?
        .duration_since(UNIX_EPOCH)
    {
        Ok(duration) => duration.as_nanos().to_string(),
        Err(error) => format!("-{}", error.duration().as_nanos()),
    };
    Ok(json!({ "bytes": meta.len(), "modified": modified }))
}

fn cache_raw_summary(
    path: &Path,
    data: &RawValue,
    day: &str,
    created_at: u64,
    key: &str,
    reason: Option<(&str, &str)>,
) {
    if let (Ok(stamp), Ok(sessions)) = (snapshot_stamp(path), record_format::session_count(data)) {
        let mut summary =
            json!({"key": key, "day": day, "createdAt": created_at, "sessions": sessions});
        if let Some((id, reason)) = reason {
            summary["id"] = json!(id);
            summary["reason"] = json!(reason);
        }
        let _ = atomic_write(
            &path.with_extension("summary"),
            json!({"stamp": stamp, "rows": [summary]})
                .to_string()
                .as_bytes(),
        );
    }
}

fn cached_summaries(
    path: &Path,
    build: impl FnOnce(&str) -> Result<Vec<Value>, String>,
) -> Result<Vec<Value>, String> {
    let stamp = snapshot_stamp(path)?;
    let cache_path = path.with_extension("summary");
    if let Ok(Some(raw)) = read(&cache_path) {
        if let Ok(cache) = serde_json::from_str::<Value>(&raw) {
            if cache["stamp"] == stamp {
                if let Some(rows) = cache["rows"].as_array() {
                    return Ok(rows.clone());
                }
            }
        }
    }
    // Missing/stale metadata must recheck the complete gzip CRC and payload.
    let rows = build(&read_archive(path)?.ok_or_else(invalid)?)?;
    // A read-only/full disk must not make otherwise readable backups inaccessible.
    let _ = atomic_write(
        &cache_path,
        json!({ "stamp": stamp, "rows": rows })
            .to_string()
            .as_bytes(),
    );
    Ok(rows)
}

fn snapshot_files(base: &Path) -> Result<BTreeMap<String, PathBuf>, String> {
    let mut files = BTreeMap::new();
    for (folder, prefix) in [("backups", "daily"), ("checkpoints", "backup")] {
        let directory = base.join("records").join(folder);
        if !path_exists(&directory)? {
            continue;
        }
        safe_directory(&directory)?;
        for entry in fs::read_dir(directory).map_err(io_error)? {
            let entry = entry.map_err(io_error)?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if let Some(stem) = archive_stem(&name) {
                let key = format!("{prefix}:{stem}");
                // Existing JSON wins if external tools created both formats.
                if name.ends_with(".json") || !files.contains_key(&key) {
                    files.insert(key, entry.path());
                }
            }
        }
    }
    let previous = base.join("records/previous.json");
    if path_exists(&previous)? {
        files.insert("previous".into(), previous);
    }
    Ok(files)
}

fn saved_at_u64(value: &Value) -> Result<u64, String> {
    if let Some(number) = value.as_u64() {
        return Ok(number);
    }
    let float = value.as_f64().ok_or_else(invalid)?;
    if !float.is_finite() || float < 0.0 || float > 9_007_199_254_740_991.0 {
        return Err(invalid());
    }
    Ok(float.trunc() as u64)
}

fn decode_snapshot(raw: &str, key: &str) -> Result<Value, String> {
    let row = if key == "previous" {
        let record = current(raw)?;
        let created_at = saved_at_u64(&record["savedAt"])?;
        json!({ "day": "이전 정상 저장본", "id": "previous", "createdAt": created_at, "data": record["data"] })
    } else {
        serde_json::from_str(raw).map_err(|_| invalid())?
    };
    snapshot_summary(&row, key)?;
    Ok(row)
}

fn list_snapshot_summaries(base: &Path) -> Result<Vec<Value>, String> {
    let files = snapshot_files(base)?;
    let mut rows = Vec::new();
    // Legacy arrays remain available, without reparsing every archived record on
    // every visit to Settings. A damaged legacy file cannot hide newer backups.
    let legacy = base.join("molliplog-v2.json");
    if path_exists(&legacy)? {
        match cached_summaries(&legacy, |raw| {
            let value: Value = serde_json::from_str(raw).map_err(|_| invalid())?;
            Ok(value["snapshots"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|row| {
                    let day = row["day"].as_str().filter(|day| valid_day(day))?;
                    let key = format!("legacy:{day}");
                    Some(
                        snapshot_summary(row, &key)
                            .unwrap_or_else(|error| snapshot_error(&key, error)),
                    )
                })
                .collect())
        }) {
            Ok(old) => rows.extend(old.into_iter().filter(|row| {
                !files.contains_key(&format!(
                    "daily:{}",
                    row["day"].as_str().unwrap_or_default()
                ))
            })),
            Err(error) => rows.push(snapshot_error("legacy", error)),
        }
    }
    for (key, path) in files {
        match cached_summaries(&path, |raw| {
            Ok(vec![snapshot_summary(&decode_snapshot(raw, &key)?, &key)?])
        }) {
            Ok(summary) => rows.extend(summary),
            Err(error) => rows.push(snapshot_error(&key, error)),
        }
    }
    Ok(rows)
}

fn read_snapshot(base: &Path, key: &str) -> Result<Value, String> {
    if let Some(day) = key.strip_prefix("legacy:").filter(|day| valid_day(day)) {
        let raw = read(&base.join("molliplog-v2.json"))?.ok_or_else(invalid)?;
        let parsed: Value = serde_json::from_str(&raw).map_err(|_| invalid())?;
        let row = parsed["snapshots"]
            .as_array()
            .and_then(|rows| rows.iter().find(|row| row["day"] == day))
            .ok_or_else(invalid)?;
        snapshot_summary(row, key)?;
        return Ok(row.clone());
    }
    let files = snapshot_files(base)?;
    let path = files
        .get(key)
        .ok_or_else(|| "백업이 더 이상 없어요. 목록을 새로고침해 주세요.".to_string())?;
    decode_snapshot(&read_archive(path)?.ok_or_else(invalid)?, key)
}

fn list_snapshots(base: &Path) -> Result<Vec<Value>, String> {
    Ok(list_snapshot_summaries(base)?
        .iter()
        .filter_map(|row| read_snapshot(base, row["key"].as_str()?).ok())
        .collect())
}

fn snapshot(
    base: &Path,
    data: &RawValue,
    day: &str,
    created_at: u64,
    oldest: &str,
) -> Result<(), String> {
    if !valid_daily_range(day, oldest) || !record_format::valid_data(data) {
        return Err(invalid());
    }
    let directory = base.join("records/backups");
    safe_directory(&directory)?;
    if !daily_exists(&directory, day)? {
        let path = write_archive(
            &directory,
            day,
            &record_format::encode_snapshot(data, day, created_at, None, None)
                .map_err(|_| invalid())?,
        )?;
        cache_raw_summary(&path, data, day, created_at, &format!("daily:{day}"), None);
    }
    prune_daily(&directory, oldest)
}

fn prune_daily(directory: &Path, oldest: &str) -> Result<(), String> {
    let mut retained: BTreeMap<String, Vec<PathBuf>> = BTreeMap::new();
    for entry in fs::read_dir(directory).map_err(io_error)? {
        let entry = entry.map_err(io_error)?;
        let filename = entry.file_name().to_string_lossy().into_owned();
        if let Some(key) = archive_stem(&filename).filter(|key| valid_day(key)) {
            if !entry.file_type().map_err(io_error)?.is_file() {
                continue;
            }
            if key < oldest {
                fs::remove_file(entry.path()).map_err(io_error)?;
                let _ = fs::remove_file(entry.path().with_extension("summary"));
            } else {
                retained
                    .entry(key.to_owned())
                    .or_default()
                    .push(entry.path());
            }
        }
    }
    let limit = daily_days_limit();
    while retained.len() > limit {
        let Some((_, paths)) = retained.pop_first() else {
            break;
        };
        for path in paths {
            fs::remove_file(&path).map_err(io_error)?;
            let _ = fs::remove_file(path.with_extension("summary"));
        }
    }
    Ok(())
}

fn with_base<T>(
    app: &tauri::AppHandle,
    action: impl FnOnce(&Path) -> Result<T, String>,
) -> Result<T, String> {
    let state = app.state::<RecordStorage>();
    let _guard = state
        .0
        .lock()
        .map_err(|_| "기록 저장소 잠금을 얻지 못했어요.")?;
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    safe_directory(&base)?;
    safe_directory(&base.join("records"))?;
    action(&base)
}

async fn run_storage<T: Send + 'static>(
    app: tauri::AppHandle,
    action: impl FnOnce(&Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    // Serialization, disk flush and waiting for another write must not block
    // the native window event loop. The same mutex still orders every write.
    tauri::async_runtime::spawn_blocking(move || with_base(&app, action))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn records_read_raw(app: tauri::AppHandle) -> Result<Option<String>, String> {
    run_storage(app, source).await
}

fn read_if_changed(base: &Path, token: Option<&str>) -> Result<Value, String> {
    cleanup_records_orphans_once(base);
    let path = source_path(base)?;
    if !path_exists(&path)? {
        return Ok(json!({"token": "missing", "raw": null}));
    }
    let next = read_token(&path)?;
    if token == Some(next.as_str()) {
        return Ok(json!({"token": next, "raw": null}));
    }
    Ok(json!({"token": next, "raw": read(&path)?}))
}

fn read_token(path: &Path) -> Result<String, String> {
    let name = path
        .file_name()
        .ok_or_else(|| "기록 파일 경로가 올바르지 않아요.".to_string())?
        .to_string_lossy();
    Ok(format!("{name}:{}", snapshot_stamp(path)?))
}

#[tauri::command]
pub async fn records_read_if_changed(
    app: tauri::AppHandle,
    token: Option<String>,
) -> Result<Value, String> {
    run_storage(app, move |base| read_if_changed(base, token.as_deref())).await
}

fn decode_body_bytes(body: &tauri::ipc::InvokeBody, max_bytes: usize) -> Result<Vec<u8>, String> {
    match body {
        tauri::ipc::InvokeBody::Raw(bytes) => {
            if bytes.len() > max_bytes {
                return Err(invalid());
            }
            Ok(bytes.clone())
        }
        // Android converts a raw body to a JSON byte array. Keep old object
        // arguments working for existing callers and recovery scripts too.
        tauri::ipc::InvokeBody::Json(Value::Array(items)) => {
            if items.len() > max_bytes {
                return Err(invalid());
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
        tauri::ipc::InvokeBody::Json(value) => {
            struct BoundedWriter {
                buf: Vec<u8>,
                limit: usize,
            }
            impl Write for BoundedWriter {
                fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
                    if self.buf.len().saturating_add(data.len()) > self.limit {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::InvalidData,
                            "payload exceeds limit",
                        ));
                    }
                    self.buf.extend_from_slice(data);
                    Ok(data.len())
                }
                fn flush(&mut self) -> std::io::Result<()> {
                    Ok(())
                }
            }
            let mut writer = BoundedWriter {
                buf: Vec::new(),
                limit: max_bytes,
            };
            serde_json::to_writer(&mut writer, value).map_err(|_| invalid())?;
            Ok(writer.buf)
        }
    }
}

fn request_bytes(request: &tauri::ipc::Request<'_>) -> Result<Vec<u8>, String> {
    decode_body_bytes(request.body(), record_archive::MAX_BYTES)
}

fn with_input_data<T>(
    data: &RawValue,
    operation: impl FnOnce(&RawValue) -> Result<T, String>,
) -> Result<T, String> {
    if data.get().starts_with('"') {
        let legacy: String = serde_json::from_str(data.get()).map_err(|_| invalid())?;
        operation(serde_json::from_str(&legacy).map_err(|_| invalid())?)
    } else {
        operation(data)
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct WriteInput<'a> {
    #[serde(borrow)]
    data: &'a RawValue,
    writer: String,
    expected_revision: Option<u64>,
}

fn write_input(base: &Path, bytes: &[u8]) -> Result<WriteReceipt, String> {
    let args: WriteInput<'_> = serde_json::from_slice(bytes).map_err(|_| invalid())?;
    with_input_data(args.data, |data| {
        save(base, data, &args.writer, args.expected_revision)
    })
}

fn write_patch_input(base: &Path, bytes: &[u8]) -> Result<WriteReceipt, String> {
    let patch: record_format::WritePatch<'_> =
        serde_json::from_slice(bytes).map_err(|_| invalid())?;
    if patch.writer.is_empty() || patch.expected_revision == 0 {
        return Err(invalid());
    }
    let original = source(base)?.ok_or_else(|| CONFLICT.to_string())?;
    if let Some(token) = &patch.expected_token {
        check_source_token(base, token)?;
    }
    let (revision, data) = record_format::current_data(&original).map_err(|_| invalid())?;
    if revision != patch.expected_revision {
        return Err(CONFLICT.into());
    }
    let updated = record_format::apply_patch(data, &patch).map_err(|_| invalid())?;
    // The same storage lock surrounds this read and commit. Both write paths
    // share revision checks and atomic writes without making backup copies.
    commit_save(base, &updated, &patch.writer, Some(revision))
}

#[tauri::command]
pub async fn records_write(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<WriteResponse, String> {
    let bytes = request_bytes(&request)?;
    run_storage(app, move |base| {
        write_input(base, &bytes).map(|receipt| write_response(base, receipt))
    })
    .await
}

#[derive(serde::Serialize)]
pub struct WriteResponse {
    #[serde(flatten)]
    receipt: WriteReceipt,
    #[serde(rename = "readToken", skip_serializing_if = "Option::is_none")]
    read_token: Option<String>,
}

fn write_response(base: &Path, receipt: WriteReceipt) -> WriteResponse {
    // The optional focus token is metadata for IPC only. A stat failure after a
    // successful commit must not turn the durable save into a reported failure.
    WriteResponse {
        receipt,
        read_token: read_token(&base.join("records/current.json")).ok(),
    }
}

#[tauri::command]
pub async fn records_write_patch(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<WriteResponse, String> {
    let bytes = request_bytes(&request)?;
    run_storage(app, move |base| {
        write_patch_input(base, &bytes).map(|receipt| write_response(base, receipt))
    })
    .await
}

#[tauri::command]
pub async fn records_list_snapshots(app: tauri::AppHandle) -> Result<Vec<Value>, String> {
    run_storage(app, list_snapshots).await
}

#[tauri::command]
pub async fn records_list_snapshot_summaries(app: tauri::AppHandle) -> Result<Vec<Value>, String> {
    run_storage(app, list_snapshot_summaries).await
}

#[tauri::command]
pub async fn records_read_snapshot(app: tauri::AppHandle, key: String) -> Result<Value, String> {
    run_storage(app, move |base| read_snapshot(base, &key)).await
}

#[tauri::command]
pub async fn records_snapshot(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<bool, String> {
    let bytes = request_bytes(&request)?;
    run_storage(app, move |base| {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Input<'a> {
            #[serde(borrow)]
            data: Option<&'a RawValue>,
            day: String,
            created_at: u64,
            oldest: String,
        }
        let Input {
            data,
            day,
            created_at,
            oldest,
        } = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
        if !valid_daily_range(&day, &oldest) {
            return Err(invalid());
        }
        let directory = base.join("records/backups");
        safe_directory(&directory)?;
        if daily_exists(&directory, &day)? {
            prune_daily(&directory, &oldest)?;
            return Ok(true);
        }
        let Some(data) = data else {
            return Ok(false);
        };
        with_input_data(data, |data| snapshot(base, data, &day, created_at, &oldest))?;
        Ok(true)
    })
    .await
}

fn capture_current_input(base: &Path, bytes: &[u8]) -> Result<(), String> {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Input<'a> {
        expected_revision: u64,
        expected_token: String,
        #[serde(borrow)]
        timers: &'a RawValue,
        day: String,
        created_at: u64,
        oldest: Option<String>,
        reason: Option<String>,
    }
    let args: Input<'_> = serde_json::from_slice(bytes).map_err(|_| invalid())?;
    if args.expected_revision == 0 || !valid_day(&args.day) {
        return Err(invalid());
    }
    match (&args.oldest, &args.reason) {
        (Some(oldest), None) if valid_daily_range(&args.day, oldest) => {}
        (None, Some(reason)) if ["checkpoint", "before-restore"].contains(&reason.as_str()) => {}
        _ => return Err(invalid()),
    }
    let original = source(base)?.ok_or_else(|| CONFLICT.to_string())?;
    check_source_token(base, &args.expected_token)?;
    let (revision, data) = record_format::current_data(&original).map_err(|_| invalid())?;
    if revision != args.expected_revision {
        return Err(CONFLICT.into());
    }
    let captured = record_format::with_frozen_timers(data, args.timers).map_err(|_| invalid())?;
    if let Some(oldest) = args.oldest {
        snapshot(base, &captured, &args.day, args.created_at, &oldest)
    } else {
        checkpoint(
            base,
            &captured,
            &args.day,
            args.created_at,
            args.reason.as_deref().ok_or_else(invalid)?,
        )
    }
}

#[tauri::command]
pub async fn records_capture_current(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let bytes = request_bytes(&request)?;
    run_storage(app, move |base| capture_current_input(base, &bytes)).await
}

fn checkpoint(
    base: &Path,
    data: &RawValue,
    day: &str,
    created_at: u64,
    reason: &str,
) -> Result<(), String> {
    if !valid_day(day)
        || !record_format::valid_data(data)
        || !["checkpoint", "before-restore"].contains(&reason)
    {
        return Err(invalid());
    }
    let directory = base.join("records/checkpoints");
    safe_directory(&directory)?;
    let id = format!(
        "{}-{}-{}",
        reason,
        created_at,
        TEMP_ID.fetch_add(1, Ordering::Relaxed)
    );
    let path = write_archive(
        &directory,
        &id,
        &record_format::encode_snapshot(data, day, created_at, Some(&id), Some(reason))
            .map_err(|_| invalid())?,
    )?;
    cache_raw_summary(
        &path,
        data,
        day,
        created_at,
        &format!("backup:{id}"),
        Some((&id, reason)),
    );
    let mut old = Vec::new();
    for entry in fs::read_dir(&directory).map_err(io_error)? {
        let entry = entry.map_err(io_error)?;
        if !entry.file_type().map_err(io_error)?.is_file() {
            continue;
        }
        // Creation time is part of every checkpoint filename. Retention must not
        // read all retained databases just to remove the oldest copy.
        let name = entry.file_name().to_string_lossy().into_owned();
        if let Some(tail) =
            archive_stem(&name).and_then(|name| name.strip_prefix(&format!("{reason}-")))
        {
            if let Some(at) = tail.split('-').next().and_then(|s| s.parse::<u64>().ok()) {
                old.push((at, entry.path()));
            }
        }
    }
    old.sort_by_key(|a| std::cmp::Reverse(a.0));
    for (_, path) in old.into_iter().skip(if reason == "checkpoint" {
        backup_policy::CHECKPOINT_COPIES
    } else {
        backup_policy::BEFORE_RESTORE_COPIES
    }) {
        fs::remove_file(&path).map_err(io_error)?;
        let _ = fs::remove_file(path.with_extension("summary"));
    }
    Ok(())
}

#[tauri::command]
pub async fn records_checkpoint(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let bytes = request_bytes(&request)?;
    run_storage(app, move |base| {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Input<'a> {
            #[serde(borrow)]
            data: &'a RawValue,
            day: String,
            created_at: u64,
            reason: String,
        }
        let args: Input<'_> = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
        with_input_data(args.data, |data| {
            checkpoint(base, data, &args.day, args.created_at, &args.reason)
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn snapshot(
        base: &Path,
        data: Value,
        day: &str,
        created_at: u64,
        oldest: &str,
    ) -> Result<(), String> {
        let raw = serde_json::value::to_raw_value(&data).unwrap();
        super::snapshot(base, &raw, day, created_at, oldest)
    }
    fn checkpoint(
        base: &Path,
        data: Value,
        day: &str,
        created_at: u64,
        reason: &str,
    ) -> Result<(), String> {
        let raw = serde_json::value::to_raw_value(&data).unwrap();
        super::checkpoint(base, &raw, day, created_at, reason)
    }
    fn save(
        base: &Path,
        data: Value,
        writer: &str,
        expected: Option<u64>,
    ) -> Result<Value, String> {
        let raw = serde_json::value::to_raw_value(&data).unwrap();
        super::save(base, &raw, writer, expected)
            .map(|receipt| serde_json::to_value(receipt).unwrap())
    }
    fn temp() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "molliplog-records-{}-{}-{}",
            std::process::id(),
            now_ms(),
            TEMP_ID.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }
    fn cleanup(dir: std::path::PathBuf) {
        let resolved = dir.canonicalize().unwrap();
        let expected_parent = std::env::temp_dir().canonicalize().unwrap();
        assert_eq!(resolved.parent(), Some(expected_parent.as_path()));
        assert!(resolved
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("molliplog-records-"));
        fs::remove_dir_all(resolved).unwrap();
    }
    fn data() -> Value {
        json!({"version":2,"timers":[],"sessions":[{"id":"saved"}],"projects":[],"settings":{}})
    }

    #[test]
    #[ignore = "isolated native storage stage profile; requires MOLLIPLOG_PROFILE_FIXTURE"]
    fn profile_native_storage_stages() {
        let fixture = std::env::var("MOLLIPLOG_PROFILE_FIXTURE").unwrap();
        let original = fs::read_to_string(fixture).unwrap();
        let envelope: BTreeMap<String, &RawValue> = serde_json::from_str(&original).unwrap();
        let record: BTreeMap<String, &RawValue> =
            serde_json::from_str(envelope["current"].get()).unwrap();
        let raw = record["data"];
        let dir = temp();
        let mut report = json!({"bytes": raw.get().len()});
        let started = std::time::Instant::now();
        assert!(record_format::valid_data(raw));
        report["validateMs"] = json!(started.elapsed().as_secs_f64() * 1000.0);
        let started = std::time::Instant::now();
        assert!(record_format::revision(&original).is_ok());
        report["revisionMs"] = json!(started.elapsed().as_secs_f64() * 1000.0);
        let started = std::time::Instant::now();
        super::save(&dir, raw, "profile", Some(0)).unwrap();
        report["writeFirstMs"] = json!(started.elapsed().as_secs_f64() * 1000.0);
        let started = std::time::Instant::now();
        super::save(&dir, raw, "profile", Some(1)).unwrap();
        report["writeExistingMs"] = json!(started.elapsed().as_secs_f64() * 1000.0);
        let fields: BTreeMap<String, &RawValue> = serde_json::from_str(raw.get()).unwrap();
        let patch = serde_json::to_vec(&json!({"writer":"profile", "expectedRevision":2,
            "expectedToken":read_token(&dir.join("records/current.json")).unwrap(),
            "replace":{"settings":fields["settings"]}}))
        .unwrap();
        let started = std::time::Instant::now();
        assert_eq!(write_patch_input(&dir, &patch).unwrap().revision, 3);
        report["patchSettingsMs"] = json!(started.elapsed().as_secs_f64() * 1000.0);
        report["patchBytes"] = json!(patch.len());
        let started = std::time::Instant::now();
        super::snapshot(&dir, raw, "2026-10-31", 1234, "2026-10-18").unwrap();
        report["dailyFirstMs"] = json!(started.elapsed().as_secs_f64() * 1000.0);
        let started = std::time::Instant::now();
        super::checkpoint(&dir, raw, "2026-10-31", 1235, "checkpoint").unwrap();
        report["checkpointMs"] = json!(started.elapsed().as_secs_f64() * 1000.0);
        let capture = serde_json::to_vec(&json!({"expectedRevision":3,
            "expectedToken":read_token(&dir.join("records/current.json")).unwrap(),
            "timers":fields["timers"],"day":"2026-11-01","createdAt":1236,"oldest":"2026-10-18"}))
        .unwrap();
        let started = std::time::Instant::now();
        capture_current_input(&dir, &capture).unwrap();
        report["captureCurrentDailyMs"] = json!(started.elapsed().as_secs_f64() * 1000.0);
        report["captureCurrentBytes"] = json!(capture.len());
        println!("NATIVE_STORAGE_PROFILE {report}");
        cleanup(dir);
    }

    #[test]
    fn binary_and_legacy_write_inputs_preserve_data_and_conflict_rules() {
        let dir = temp();
        let data = json!({"version":2,"timers":[],"sessions":[{"name":"원문 🚀", "note":"문자열 \"인용\"", "duration":1.2345}],"projects":[],"settings":{}});
        let binary =
            serde_json::to_vec(&json!({"data":data,"writer":"binary","expectedRevision":0}))
                .unwrap();
        assert_eq!(write_input(&dir, &binary).unwrap().revision, 1);
        assert!(write_input(&dir, &binary).is_err());
        let legacy = serde_json::to_vec(
            &json!({"data":data.to_string(),"writer":"legacy","expectedRevision":1}),
        )
        .unwrap();
        assert_eq!(write_input(&dir, &legacy).unwrap().revision, 2);
        assert_eq!(
            current(&source(&dir).unwrap().unwrap()).unwrap()["data"],
            data
        );
        assert!(write_input(&dir, b"{malformed").is_err());
        assert_eq!(
            current(&source(&dir).unwrap().unwrap()).unwrap()["revision"],
            2
        );
        cleanup(dir);
    }

    #[test]
    fn patches_preserve_raw_values_and_order_without_automatic_copies() {
        let dir = temp();
        let source = r#"{"version":2,"timers":[],"sessions":[{"id":"a"},{"id":"b","name":"원문 🚀"}],"projects":[],"settings":{},"history":[],"versions":{"old":{"id":"v0"}},"future":{ "exact" : 1.234567890123456789, "escaped":"\u0022" }}"#;
        let raw: &RawValue = serde_json::from_str(source).unwrap();
        super::save(&dir, raw, "original", Some(0)).unwrap();
        let patch = serde_json::to_vec(&json!({"writer":"patch","expectedRevision":1,
            "replace":{"settings":{"sound":false}},
            "arrays":{"sessions":[{"index":0,"deleteCount":1,"items":[]},{"index":1,"deleteCount":0,"items":[{"id":"c"}]}],
                "history":[{"index":0,"deleteCount":0,"items":[{"id":"h1"}]}]},
            "maps":{"versions":{"remove":["old"],"set":{"sessions:c":{"id":"v1"}}}}
        })).unwrap();
        assert_eq!(write_patch_input(&dir, &patch).unwrap().revision, 2);
        let saved = self::source(&dir).unwrap().unwrap();
        assert!(saved.contains(r#"{ "exact" : 1.234567890123456789, "escaped":"\u0022" }"#));
        let data = current(&saved).unwrap()["data"].clone();
        assert_eq!(
            data["sessions"],
            json!([{"id":"b","name":"원문 🚀"},{"id":"c"}])
        );
        assert_eq!(data["history"], json!([{"id":"h1"}]));
        assert_eq!(data["versions"], json!({"sessions:c":{"id":"v1"}}));
        assert!(!dir.join("records/previous.json").exists());
        assert_eq!(write_patch_input(&dir, &patch).err().unwrap(), CONFLICT);
        assert_eq!(self::source(&dir).unwrap().unwrap(), saved);
        cleanup(dir);
    }

    #[test]
    fn malformed_out_of_bounds_and_conflicting_patches_never_write() {
        let dir = temp();
        save(&dir, data(), "original", Some(0)).unwrap();
        let original = source(&dir).unwrap().unwrap();
        for patch in [
            json!({"writer":"patch","replace":{"settings":{}}}),
            json!({"writer":"patch","expectedRevision":0}),
            json!({"writer":"patch","expectedRevision":1,"arrays":{"sessions":[{"index":2,"deleteCount":0,"items":[]}]}}),
            json!({"writer":"patch","expectedRevision":1,"arrays":{"sessions":[{"index":0,"deleteCount":2,"items":[]}]}}),
            json!({"writer":"patch","expectedRevision":1,"replace":{"sessions":[]},"arrays":{"sessions":[]}}),
            json!({"writer":"patch","expectedRevision":1,"replace":{"settings":[]}}),
            json!({"writer":"patch","expectedRevision":1,"maps":{"versions":{"set":{"x":{}},"remove":["x"]}}}),
            json!({"writer":"patch","expectedRevision":1,"arrays":{"future":[]}}),
        ] {
            assert!(write_patch_input(&dir, &serde_json::to_vec(&patch).unwrap()).is_err());
            assert_eq!(source(&dir).unwrap().unwrap(), original);
            assert!(!dir.join("records/previous.json").exists());
        }
        assert!(write_patch_input(
            &dir,
            br#"{"writer":"patch","expectedRevision":1,"replace":{"settings":{},"settings":{}}}"#
        )
        .is_err());
        assert_eq!(source(&dir).unwrap().unwrap(), original);
        fs::write(dir.join("records/current.json"), "{damaged-original").unwrap();
        let patch = br#"{"writer":"patch","expectedRevision":1,"replace":{"settings":{}}}"#;
        assert!(write_patch_input(&dir, patch).is_err());
        assert_eq!(source(&dir).unwrap().unwrap(), "{damaged-original");
        cleanup(dir);
    }

    #[test]
    fn compressed_and_legacy_archives_coexist_and_stale_cache_rechecks_crc() {
        let dir = temp();
        snapshot(&dir, data(), "2026-10-29", 1000, "2026-10-16").unwrap();
        let mut large = data();
        large["future"] = json!("보존 원문 🚀 ".repeat(10000));
        snapshot(&dir, large.clone(), "2026-10-30", 2000, "2026-10-17").unwrap();
        let path = dir.join("records/backups/2026-10-30.json.gz");
        assert!(path.exists());
        assert!(dir.join("records/backups/2026-10-29.json").exists());
        let before = fs::read(&path).unwrap();
        snapshot(&dir, data(), "2026-10-30", 3000, "2026-10-17").unwrap();
        assert_eq!(fs::read(&path).unwrap(), before);
        assert!(!dir.join("records/backups/2026-10-30.json").exists());
        fs::remove_file(path.with_extension("summary")).unwrap();
        assert_eq!(list_snapshot_summaries(&dir).unwrap().len(), 2);
        assert_eq!(
            read_snapshot(&dir, "daily:2026-10-30").unwrap()["data"],
            large
        );
        let mut damaged = before;
        let trailer = damaged.len() - 8;
        damaged[trailer] ^= 1;
        fs::write(&path, damaged).unwrap();
        fs::remove_file(path.with_extension("summary")).unwrap();
        let rows = list_snapshot_summaries(&dir).unwrap();
        assert!(rows
            .iter()
            .any(|row| row["key"] == "daily:2026-10-30" && row["error"].is_string()));
        assert!(read_snapshot(&dir, "daily:2026-10-30").is_err());
        assert_eq!(
            read_snapshot(&dir, "daily:2026-10-29").unwrap()["data"],
            data()
        );
        snapshot(&dir, data(), "2026-11-15", 4000, "2026-11-02").unwrap();
        assert!(!path.exists());
        assert!(!path.with_extension("summary").exists());
        cleanup(dir);
    }

    #[test]
    fn oversized_compressed_file_is_rejected_before_reading_its_contents() {
        let dir = temp();
        let path = dir.join("oversized.json.gz");
        fs::File::create(&path)
            .unwrap()
            .set_len(record_archive::MAX_BYTES as u64 + 1)
            .unwrap();
        assert!(read_archive(&path).is_err());
        cleanup(dir);
    }

    #[test]
    fn unchanged_read_skips_payload_but_changed_corrupt_bytes_are_returned() {
        let dir = temp();
        save(&dir, data(), "device", Some(0)).unwrap();
        let first = read_if_changed(&dir, None).unwrap();
        assert!(first["raw"].as_str().unwrap().contains("current"));
        let token = first["token"].as_str().unwrap();
        assert_eq!(
            read_if_changed(&dir, Some(token)).unwrap()["raw"],
            Value::Null
        );
        fs::write(dir.join("records/current.json"), "{broken-original").unwrap();
        let changed = read_if_changed(&dir, Some(token)).unwrap();
        assert_ne!(changed["token"], token);
        assert_eq!(changed["raw"], "{broken-original");
        cleanup(dir);
    }

    #[test]
    fn write_response_returns_a_small_focus_token_without_persisting_it() {
        let dir = temp();
        let request =
            serde_json::to_vec(&json!({"data":data(),"writer":"device","expectedRevision":0}))
                .unwrap();
        let receipt = write_input(&dir, &request).unwrap();
        let response = serde_json::to_value(write_response(&dir, receipt)).unwrap();
        let token = response["readToken"].as_str().unwrap();
        assert!(token.len() < 100);
        assert!(serde_json::to_vec(&response).unwrap().len() < 512);
        assert_eq!(
            read_if_changed(&dir, Some(token)).unwrap()["raw"],
            Value::Null
        );
        assert!(current(&source(&dir).unwrap().unwrap())
            .unwrap()
            .get("readToken")
            .is_none());
        cleanup(dir);
    }

    #[test]
    fn capture_current_matches_full_frozen_backup_without_changing_live_records() {
        let dir = temp();
        let full = temp();
        let mut live = data();
        live["timers"] = json!([{"id":"timer-a","running":true,"startedAt":1000,"elapsed":500,"sessionStart":500,"segments":[],"future":"preserved"}]);
        live["future"] = json!({"unknown":["원문 🚀", 1.23456789]});
        save(&dir, live.clone(), "device", Some(0)).unwrap();
        let original = source(&dir).unwrap().unwrap();
        let token = read_token(&dir.join("records/current.json")).unwrap();
        let frozen = json!([{"id":"timer-a","running":false,"startedAt":null,"elapsed":1500,"sessionStart":500,"segments":[{"start":1000,"end":2000}],"future":"preserved"}]);
        let mut expected = live;
        expected["timers"] = frozen.clone();
        snapshot(&full, expected.clone(), "2026-10-31", 2000, "2026-10-18").unwrap();
        capture_current_input(&dir, &serde_json::to_vec(&json!({"expectedRevision":1,"expectedToken":token,"timers":frozen,"day":"2026-10-31","createdAt":2000,"oldest":"2026-10-18"})).unwrap()).unwrap();
        assert_eq!(
            read_snapshot(&dir, "daily:2026-10-31").unwrap(),
            read_snapshot(&full, "daily:2026-10-31").unwrap()
        );
        capture_current_input(&dir, &serde_json::to_vec(&json!({"expectedRevision":1,"expectedToken":token,"timers":expected["timers"],"day":"2026-10-31","createdAt":2001,"reason":"checkpoint"})).unwrap()).unwrap();
        let key = list_snapshot_summaries(&dir)
            .unwrap()
            .into_iter()
            .find(|row| row["reason"] == "checkpoint")
            .unwrap()["key"]
            .as_str()
            .unwrap()
            .to_string();
        assert_eq!(read_snapshot(&dir, &key).unwrap()["data"], expected);
        assert_eq!(source(&dir).unwrap().unwrap(), original);
        assert!(!dir.join("records/previous.json").exists());
        cleanup(dir);
        cleanup(full);
    }

    #[test]
    fn capture_current_rejects_stale_revision_and_malformed_or_reordered_timers_before_writes() {
        let dir = temp();
        let mut live = data();
        live["timers"] = json!([{"id":"a","running":true,"startedAt":1000},{"id":"b","running":false,"startedAt":null}]);
        save(&dir, live, "device", Some(0)).unwrap();
        let original = source(&dir).unwrap().unwrap();
        let token = read_token(&dir.join("records/current.json")).unwrap();
        let frozen = json!([{"id":"a","running":false,"startedAt":null},{"id":"b","running":false,"startedAt":null}]);
        let mut request = json!({"expectedRevision":2,"expectedToken":token,"timers":frozen,"day":"2026-10-31","createdAt":2000,"oldest":"2026-10-18"});
        assert_eq!(
            capture_current_input(&dir, &serde_json::to_vec(&request).unwrap()).unwrap_err(),
            CONFLICT
        );
        request["expectedRevision"] = json!(1);
        for timers in [
            json!([]),
            json!({}),
            json!([{"id":"b","running":false,"startedAt":null},{"id":"a","running":false,"startedAt":null}]),
            json!([{"id":"a","running":true,"startedAt":null},{"id":"b","running":false,"startedAt":null}]),
            json!([{"id":"a","running":false},{"id":"b","running":false,"startedAt":null}]),
            json!([{"id":"a","running":false,"startedAt":1000},{"id":"b","running":false,"startedAt":null}]),
            json!([{"id":"a","running":false,"startedAt":null},{"id":"other","running":false,"startedAt":null}]),
        ] {
            request["timers"] = timers;
            assert!(capture_current_input(&dir, &serde_json::to_vec(&request).unwrap()).is_err());
        }
        assert_eq!(source(&dir).unwrap().unwrap(), original);
        assert!(!dir.join("records/backups").exists());
        assert!(!dir.join("records/checkpoints").exists());
        cleanup(dir);
    }

    #[test]
    fn optimized_writes_and_captures_reject_external_changes_even_with_the_same_revision() {
        let dir = temp();
        save(&dir, data(), "device", Some(0)).unwrap();
        let path = dir.join("records/current.json");
        let token = read_token(&path).unwrap();
        let mut external: Value = serde_json::from_str(&source(&dir).unwrap().unwrap()).unwrap();
        external["current"]["data"]["sessions"] = json!([null, null]);
        let bytes = external.to_string();
        fs::write(&path, &bytes).unwrap();
        assert_ne!(read_token(&path).unwrap(), token);
        let patch = json!({"writer":"patch","expectedRevision":1,"expectedToken":token,"replace":{"settings":{"sound":true}}});
        assert_eq!(
            write_patch_input(&dir, &serde_json::to_vec(&patch).unwrap())
                .err()
                .unwrap(),
            CONFLICT
        );
        let capture = json!({"expectedRevision":1,"expectedToken":token,"timers":[],"day":"2026-10-31","createdAt":2000,"oldest":"2026-10-18"});
        assert_eq!(
            capture_current_input(&dir, &serde_json::to_vec(&capture).unwrap()).unwrap_err(),
            CONFLICT
        );
        assert_eq!(source(&dir).unwrap().unwrap(), bytes);
        assert!(!dir.join("records/previous.json").exists());
        assert!(!dir.join("records/backups").exists());
        assert!(!dir.join("records/checkpoints").exists());
        cleanup(dir);
    }

    #[test]
    fn raw_backups_keep_original_fields_and_write_count_summary() {
        let dir = temp();
        let input = r#"{ "version":2, "timers":[], "sessions":[{"name":"원문 🚀", "duration":1.23456789}], "projects":[], "settings":{}, "unknown":{"kept":true} }"#;
        let raw: &RawValue = serde_json::from_str(input).unwrap();
        super::snapshot(&dir, raw, "2026-10-30", 1234, "2026-10-17").unwrap();
        let disk = fs::read_to_string(dir.join("records/backups/2026-10-30.json")).unwrap();
        assert!(disk.contains(input));
        let summaries = list_snapshot_summaries(&dir).unwrap();
        assert_eq!(summaries[0]["sessions"], 1);
        assert!(summaries[0].get("data").is_none());
        let restored = read_snapshot(&dir, "daily:2026-10-30").unwrap();
        assert_eq!(
            restored["data"],
            serde_json::from_str::<Value>(input).unwrap()
        );
        cleanup(dir);
    }

    #[test]
    fn corrupt_legacy_is_not_empty_and_cannot_be_overwritten_implicitly() {
        let dir = temp();
        let raw = "{\"current\":{\"sessions\":[\"recover-me\"]";
        fs::write(dir.join("molliplog-v2.json"), raw).unwrap();
        assert_eq!(source(&dir).unwrap(), Some(raw.into()));
        assert!(save(&dir, data(), "device", Some(0)).is_err());
        assert_eq!(
            fs::read_to_string(dir.join("molliplog-v2.json")).unwrap(),
            raw
        );
        assert!(!dir.join("records/current.json").exists());
        save(&dir, data(), "device", None).unwrap();
        assert_eq!(
            fs::read_to_string(dir.join("molliplog-v2.json")).unwrap(),
            raw
        );
        assert!(!dir.join("records/recovery").exists());
        cleanup(dir);
    }

    #[test]
    fn failed_replace_preserves_old_file_and_restart_reads_it() {
        let dir = temp();
        let target = dir.join("current.json");
        atomic_write(&target, b"old valid data").unwrap();
        assert!(atomic_write_before_commit(&target, b"new data", || Err(
            "simulated failure after flush".into()
        ))
        .is_err());
        assert_eq!(read(&target).unwrap().as_deref(), Some("old valid data"));
        atomic_write(&target, b"committed").unwrap();
        assert_eq!(read(&target).unwrap().as_deref(), Some("committed"));
        cleanup(dir);
    }

    #[test]
    fn migration_and_independent_backup_survive_primary_corruption() {
        let dir = temp();
        let legacy = json!({"current":{"revision":3,"writer":"old","savedAt":1000,"data":data()},"snapshots":[{"day":"2026-10-29","createdAt":1000,"data":data()}]});
        fs::write(dir.join("molliplog-v2.json"), legacy.to_string()).unwrap();
        assert_eq!(save(&dir, data(), "new", Some(3)).unwrap()["revision"], 4);
        assert_eq!(
            serde_json::from_str::<Value>(
                &fs::read_to_string(dir.join("molliplog-v2.json")).unwrap()
            )
            .unwrap(),
            legacy
        );
        fs::write(dir.join("records/current.json"), "broken").unwrap();
        assert!(current(&source(&dir).unwrap().unwrap()).is_err());
        let snapshots = list_snapshots(&dir).unwrap();
        assert!(snapshots.iter().any(|row| row["day"] == "2026-10-29"));
        assert!(!snapshots.iter().any(|row| row["id"] == "previous"));
        assert!(save(&dir, data(), "new", Some(4)).is_err());
        cleanup(dir);
    }

    #[test]
    fn stale_revision_cannot_replace_a_committed_record() {
        let dir = temp();
        save(&dir, data(), "first", Some(0)).unwrap();
        assert_eq!(save(&dir, data(), "second", Some(0)).unwrap_err(), CONFLICT);
        assert_eq!(
            current(&source(&dir).unwrap().unwrap()).unwrap()["writer"],
            "first"
        );
        cleanup(dir);
    }

    #[test]
    fn snapshots_are_independent_and_retained_by_calendar_day() {
        let dir = temp();
        snapshot(&dir, data(), "2026-10-01", 1000, "2026-09-18").unwrap();
        assert!(snapshot(&dir, data(), "2026-10-02", 1500, "2026-10-03").is_err());
        assert!(dir.join("records/backups/2026-10-01.json").exists());
        assert!(!dir.join("records/backups/2026-10-02.json").exists());
        snapshot(&dir, data(), "2026-10-30", 2000, "2026-10-17").unwrap();
        assert!(!dir.join("records/backups/2026-10-01.json").exists());
        assert!(dir.join("records/backups/2026-10-30.json").exists());
        assert!(!dir.join("records/current.json").exists());
        cleanup(dir);
    }

    #[test]
    fn corrupt_backups_are_isolated_and_changed_files_invalidate_summaries() {
        let dir = temp();
        snapshot(&dir, data(), "2026-10-29", 1000, "2026-10-16").unwrap();
        snapshot(&dir, data(), "2026-10-30", 2000, "2026-10-17").unwrap();
        let before = list_snapshot_summaries(&dir).unwrap();
        assert_eq!(before.len(), 2);
        assert!(before.iter().all(|row| row.get("data").is_none()));
        fs::write(dir.join("records/backups/2026-10-30.json"), "truncated").unwrap();
        let after = list_snapshot_summaries(&dir).unwrap();
        assert_eq!(after.len(), 2);
        assert!(after
            .iter()
            .any(|row| row["key"] == "daily:2026-10-30" && row["error"].is_string()));
        assert!(read_snapshot(&dir, "daily:2026-10-30").is_err());
        assert_eq!(
            read_snapshot(&dir, "daily:2026-10-29").unwrap()["data"],
            data()
        );
        assert_eq!(list_snapshots(&dir).unwrap().len(), 1);
        cleanup(dir);
    }

    #[test]
    fn checkpoint_retention_ignores_damaged_payloads_and_keeps_other_backup_kinds() {
        let dir = temp();
        checkpoint(&dir, data(), "2026-10-30", 1, "before-restore").unwrap();
        for at in 2..=101 {
            let mut input = data();
            if at % 2 == 0 {
                input["future"] = json!("compressed archive ".repeat(5000));
            }
            checkpoint(&dir, input, "2026-10-30", at, "checkpoint").unwrap();
        }
        let files = snapshot_files(&dir).unwrap();
        assert_eq!(files.len(), backup_policy::CHECKPOINT_COPIES + 1);
        assert!(files
            .values()
            .any(|path| path.extension().is_some_and(|extension| extension == "gz")));
        assert!(files.values().any(|path| path
            .extension()
            .is_some_and(|extension| extension == "json")));
        let oldest = files
            .iter()
            .find(|(key, _)| {
                key.starts_with(&format!(
                    "backup:checkpoint-{}-",
                    102 - backup_policy::CHECKPOINT_COPIES
                ))
            })
            .unwrap()
            .1;
        fs::write(oldest, "broken").unwrap();
        checkpoint(&dir, data(), "2026-10-30", 102, "checkpoint").unwrap();
        assert!(!oldest.exists());
        let summaries = list_snapshot_summaries(&dir).unwrap();
        assert_eq!(summaries.len(), backup_policy::CHECKPOINT_COPIES + 1);
        assert_eq!(
            summaries
                .iter()
                .filter(|row| row["reason"] == "before-restore")
                .count(),
            1
        );
        assert!(summaries.iter().all(|row| row.get("data").is_none()));
        cleanup(dir);
    }

    #[test]
    fn daily_snapshots_reject_invalid_calendar_dates_and_cap_retained_days() {
        let dir = temp();
        for bad_day in [
            "2026-02-29",
            "1900-02-29",
            "2026-04-31",
            "2026-13-01",
            "2026-00-10",
            "2026-01-00",
            "0000-01-01",
            "+026-01-01",
        ] {
            assert!(
                snapshot(&dir, data(), bad_day, 1000, "2020-01-01").is_err(),
                "expected invalid calendar date rejection for {bad_day}"
            );
        }
        // Leap years must still be accepted.
        snapshot(&dir, data(), "2024-02-29", 1000, "2024-02-01").unwrap();
        snapshot(&dir, data(), "2000-02-29", 1000, "2000-02-01").unwrap();
        // Even with a far-past `oldest`, daily backups are capped to daily_days_limit().
        let limit = daily_days_limit();
        for day in 1..=(limit + 4) {
            let day_str = format!("2026-10-{day:02}");
            snapshot(&dir, data(), &day_str, 1000 + day as u64, "2000-01-01").unwrap();
        }
        let files = snapshot_files(&dir).unwrap();
        let daily_keys: Vec<_> = files
            .keys()
            .filter(|key| key.starts_with("daily:"))
            .cloned()
            .collect();
        assert_eq!(daily_keys.len(), limit);
        assert!(daily_keys.contains(&format!("daily:2026-10-{:02}", limit + 4)));
        cleanup(dir);
    }

    #[test]
    fn corrupt_legacy_snapshot_strips_prefix_and_deduplicates_against_daily() {
        let dir = temp();
        let legacy = json!({
            "current": {"revision": 1, "writer": "old", "savedAt": 1000, "data": data()},
            "snapshots": [
                {"day": "2026-10-29", "createdAt": 1000, "data": "corrupt"},
                {"day": "2026-10-28", "createdAt": 1000, "data": "corrupt"}
            ]
        });
        fs::write(dir.join("molliplog-v2.json"), legacy.to_string()).unwrap();
        snapshot(&dir, data(), "2026-10-29", 2000, "2026-10-16").unwrap();
        let summaries = list_snapshot_summaries(&dir).unwrap();
        assert!(
            !summaries
                .iter()
                .any(|row| row["key"] == "legacy:2026-10-29"),
            "corrupt legacy:2026-10-29 should be deduplicated when daily:2026-10-29 exists"
        );
        let legacy_err = summaries
            .iter()
            .find(|row| row["key"] == "legacy:2026-10-28")
            .unwrap();
        assert_eq!(legacy_err["day"], "2026-10-28");
        assert!(legacy_err["error"].is_string());
        cleanup(dir);
    }

    #[test]
    fn oversized_requests_and_uncompressed_files_are_rejected_and_previous_float_saved_at_decodes()
    {
        assert!(decode_body_bytes(&tauri::ipc::InvokeBody::Raw(vec![0u8; 17]), 16).is_err());
        assert_eq!(
            decode_body_bytes(&tauri::ipc::InvokeBody::Raw(vec![1, 2, 3]), 16).unwrap(),
            vec![1, 2, 3]
        );
        assert!(
            decode_body_bytes(&tauri::ipc::InvokeBody::Json(json!([1, 2, 3, 4, 5])), 4).is_err()
        );
        assert_eq!(
            decode_body_bytes(&tauri::ipc::InvokeBody::Json(json!([65, 66])), 4).unwrap(),
            vec![65, 66]
        );
        assert!(decode_body_bytes(
            &tauri::ipc::InvokeBody::Json(json!({"payload": "0123456789abcdef"})),
            10
        )
        .is_err());

        let dir = temp();
        let oversized_json = dir.join("oversized.json");
        fs::File::create(&oversized_json)
            .unwrap()
            .set_len(record_archive::MAX_BYTES as u64 + 1)
            .unwrap();
        assert!(read(&oversized_json).is_err());

        let previous_float = json!({
            "current": {
                "revision": 2,
                "writer": "device",
                "savedAt": 1700000000000.0,
                "data": data()
            }
        });
        let decoded = decode_snapshot(&previous_float.to_string(), "previous").unwrap();
        assert_eq!(decoded["createdAt"], json!(1700000000000u64));
        cleanup(dir);
    }

    #[test]
    fn first_read_cleans_up_orphan_current_temp_files_without_touching_valid_files() {
        let dir = temp();
        let records = dir.join("records");
        fs::create_dir_all(&records).unwrap();
        let orphan = records.join("current.99999.0.tmp");
        let unrelated = records.join("other.99999.0.tmp");
        fs::write(&orphan, b"partial-write").unwrap();
        fs::write(&unrelated, b"keep-me").unwrap();
        assert!(source(&dir).unwrap().is_none());
        assert!(!orphan.exists());
        assert!(unrelated.exists());
        cleanup(dir);

        let dir2 = temp();
        let records2 = dir2.join("records");
        fs::create_dir_all(&records2).unwrap();
        let orphan2 = records2.join("current.88888.1.tmp");
        fs::write(&orphan2, b"partial-write").unwrap();
        let res = read_if_changed(&dir2, None).unwrap();
        assert_eq!(res["token"], "missing");
        assert!(!orphan2.exists());
        cleanup(dir2);
    }
}
