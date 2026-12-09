//! 개발새우 몰입로그 배포 페이지 열기(다른 주소를 열 수 있는 통로가 되지 않게 4개 언어 공식 주소만 허용한다).

const ALLOWED_RELEASE_URLS: [&str; 4] = [
    "https://shrimpdev.win/ko/programs/molliplog/",
    "https://shrimpdev.win/en/programs/molliplog/",
    "https://shrimpdev.win/ja/programs/molliplog/",
    "https://shrimpdev.win/zh/programs/molliplog/",
];

pub fn validate_release_url(url: &str) -> Result<(), String> {
    if ALLOWED_RELEASE_URLS.contains(&url) {
        Ok(())
    } else {
        Err("몰입로그 배포 페이지 주소가 아니에요.".into())
    }
}

#[tauri::command]
pub fn open_release_page(url: String) -> Result<(), String> {
    validate_release_url(&url)?;
    #[cfg(any(debug_assertions, feature = "review-profile"))]
    if let Some(directory) = std::env::var_os("MOLLIPLOG_TEST_DATA_DIR") {
        let directory = std::path::PathBuf::from(directory);
        std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
        return std::fs::write(directory.join("release-url.txt"), &url)
            .map_err(|error| error.to_string());
    }
    open_browser(&url)
}

#[cfg(target_os = "windows")]
fn open_browser(url: &str) -> Result<(), String> {
    std::process::Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", url])
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[cfg(target_os = "macos")]
fn open_browser(url: &str) -> Result<(), String> {
    std::process::Command::new("open")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[cfg(all(unix, not(target_os = "macos"), desktop))]
fn open_browser(url: &str) -> Result<(), String> {
    std::process::Command::new("xdg-open")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[cfg(mobile)]
fn open_browser(_url: &str) -> Result<(), String> {
    Err("이 기기에서는 외부 브라우저를 열 수 없어요.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_only_official_localized_molliplog_release_pages() {
        for valid in ALLOWED_RELEASE_URLS {
            assert!(
                validate_release_url(valid).is_ok(),
                "expected valid: {valid}"
            );
        }
        for invalid in [
            "",
            "http://shrimpdev.win/ko/programs/molliplog/",
            "https://shrimpdev.win/ko/programs/molliplog",
            "https://shrimpdev.win/ko/programs/molliplog/?next=https://evil.example",
            "https://shrimpdev.win/ko/programs/molliplog/#frag",
            "https://shrimpdev.win/fr/programs/molliplog/",
            "https://shrimpdev.win/ko/programs/other/",
            "https://shrimpdev.win.evil.example/ko/programs/molliplog/",
            "javascript:alert(1)",
            "file:///C:/Windows/System32/calc.exe",
        ] {
            assert!(
                validate_release_url(invalid).is_err(),
                "expected invalid: {invalid}"
            );
        }
    }
}
