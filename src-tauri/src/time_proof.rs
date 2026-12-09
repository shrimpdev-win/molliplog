use serde::Serialize;
use std::{fs::OpenOptions, io::Write, path::Path};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedCapture {
    file_name: String,
    directory: String,
}

fn write_capture(directory: &Path, name: &str, bytes: &[u8]) -> Result<String, String> {
    let stem = name
        .strip_suffix(".png")
        .ok_or("잘못된 캡처 파일 이름이에요.")?;
    if !stem.starts_with("molliplog-time-")
        || stem.len() > 100
        || !stem
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        return Err("잘못된 캡처 파일 이름이에요.".into());
    }
    if bytes.len() < 24
        || bytes.len() > 8 * 1024 * 1024
        || &bytes[..8] != b"\x89PNG\r\n\x1a\n"
        || &bytes[12..16] != b"IHDR"
        || bytes[16..20] != 1080_u32.to_be_bytes()
        || !(1080..=8192).contains(&u32::from_be_bytes([
            bytes[20], bytes[21], bytes[22], bytes[23],
        ]))
    {
        return Err("캡처 이미지를 확인하지 못했어요.".into());
    }
    crate::capture_location::ensure_local_directory(directory)?;
    for suffix in 0..1000 {
        let filename = if suffix == 0 {
            name.to_string()
        } else {
            format!("{stem}-{suffix}.png")
        };
        let path = directory.join(&filename);
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                if let Err(error) = file.write_all(bytes).and_then(|_| file.sync_all()) {
                    drop(file);
                    let _ = std::fs::remove_file(&path);
                    return Err(format!("캡처를 저장하지 못했어요: {error}"));
                }
                return Ok(filename);
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(format!("캡처를 저장하지 못했어요: {error}")),
        }
    }
    Err("같은 이름의 캡처가 너무 많아요. 잠시 후 다시 눌러 주세요.".into())
}

/// Save directly: WebView2's download flyout otherwise covers the entire mini window.
#[tauri::command]
pub async fn save_time_proof(
    app: tauri::AppHandle,
    file_name: String,
    bytes: Vec<u8>,
) -> Result<SavedCapture, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let directory = crate::capture_location::save_directory(&app)?;
        let file_name = write_capture(&directory, &file_name, &bytes)?;
        Ok(SavedCapture {
            file_name,
            directory: directory.to_string_lossy().into_owned(),
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserves_existing_captures_and_rejects_paths_outside_capture_folder() {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let directory = std::env::temp_dir().join(format!("molliplog-capture-{nonce}"));
        let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        png.extend_from_slice(&1080_u32.to_be_bytes());
        png.extend_from_slice(&1080_u32.to_be_bytes());
        let name = "molliplog-time-2026-11-02-123.png";
        assert_eq!(write_capture(&directory, name, &png).unwrap(), name);
        assert_eq!(
            write_capture(&directory, name, &png).unwrap(),
            "molliplog-time-2026-11-02-123-1.png"
        );
        assert_eq!(std::fs::read(directory.join(name)).unwrap(), png);
        assert!(write_capture(&directory, "../escape.png", &png).is_err());
        assert!(write_capture(&directory, "molliplog-time-bad.png", b"invalid").is_err());
        assert!(!directory.join("molliplog-time-bad.png").exists());
        png[20..24].copy_from_slice(&8193_u32.to_be_bytes());
        assert!(write_capture(&directory, name, &png).is_err());
        for file in std::fs::read_dir(&directory).unwrap() {
            std::fs::remove_file(file.unwrap().path()).unwrap();
        }
        std::fs::remove_dir(directory).unwrap();
    }
}
