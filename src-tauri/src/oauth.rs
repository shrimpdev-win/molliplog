//! 구글 로그인(설치형 앱 방식): 시스템 브라우저로 동의 화면을 열고
//! http://127.0.0.1:<port> 로 돌아오는 요청 한 번을 받아 그 쿼리를 프런트엔드에 넘긴다.
//! 코드 교환 · PKCE 검증 · state 비교는 프런트엔드가 한다.

use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        mpsc, Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::Manager;
use tauri_plugin_store::StoreExt;

const WAIT_LIMIT: Duration = Duration::from_secs(5 * 60);
const MAX_PENDING: usize = 8;
const MAX_CONCURRENT_CONNS: usize = 8;
const GOOGLE_AUTH: &str = "https://accounts.google.com/o/oauth2/v2/auth?";
const ACCOUNT_STORE: &str = "google-account.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SavedGoogleAccountInfo {
    pub email: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SavedGoogleAuth {
    pub refresh_token: String,
    pub account: SavedGoogleAccountInfo,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredGoogleAuthRecord {
    #[serde(skip_serializing_if = "Option::is_none")]
    refresh_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    refresh_token_protected: Option<String>,
    account: SavedGoogleAccountInfo,
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn hex_decode(input: &str) -> Option<Vec<u8>> {
    if !input.len().is_multiple_of(2) {
        return None;
    }
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.as_chunks::<2>().0 {
        let hi = (pair[0] as char).to_digit(16)?;
        let lo = (pair[1] as char).to_digit(16)?;
        out.push(((hi << 4) | lo) as u8);
    }
    Some(out)
}

#[cfg(windows)]
fn zeroize_bytes(buf: &mut [u8]) {
    for byte in buf.iter_mut() {
        // SAFETY: `byte` is a valid, aligned, exclusively borrowed mutable reference within `buf`.
        unsafe {
            std::ptr::write_volatile(byte, 0);
        }
    }
    std::sync::atomic::compiler_fence(Ordering::SeqCst);
}

#[cfg(windows)]
mod dpapi {
    use windows_sys::Win32::Foundation::LocalFree;

    #[repr(C)]
    struct DataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }

    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x1;

    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            p_data_in: *const DataBlob,
            sz_data_descr: *const u16,
            p_optional_entropy: *const DataBlob,
            pv_reserved: *mut std::ffi::c_void,
            p_prompt_struct: *mut std::ffi::c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> i32;
        fn CryptUnprotectData(
            p_data_in: *const DataBlob,
            ppsz_data_descr: *mut *mut u16,
            p_optional_entropy: *const DataBlob,
            pv_reserved: *mut std::ffi::c_void,
            p_prompt_struct: *mut std::ffi::c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> i32;
    }

    pub fn protect(plaintext: &[u8]) -> Result<Vec<u8>, String> {
        let mut input_bytes = plaintext.to_vec();
        let cb_data = match u32::try_from(input_bytes.len()) {
            Ok(len) => len,
            Err(_) => {
                super::zeroize_bytes(&mut input_bytes);
                return Err("토큰 크기가 너무 커요.".to_string());
            }
        };
        let data_in = DataBlob {
            cb_data,
            pb_data: input_bytes.as_mut_ptr(),
        };
        let mut data_out = DataBlob {
            cb_data: 0,
            pb_data: std::ptr::null_mut(),
        };
        // SAFETY: `data_in` points to valid `input_bytes` for the duration of the call;
        // `CryptProtectData` allocates `data_out.pb_data` on success which we zero and free via `LocalFree`.
        let ok = unsafe {
            CryptProtectData(
                &data_in,
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut data_out,
            )
        };
        super::zeroize_bytes(&mut input_bytes);
        if ok == 0 {
            return Err("로그인 정보를 안전하게 암호화하지 못했어요.".into());
        }
        if data_out.pb_data.is_null() {
            return if data_out.cb_data == 0 {
                Ok(Vec::new())
            } else {
                Err("로그인 정보를 안전하게 암호화하지 못했어요.".into())
            };
        }
        // SAFETY: `CryptProtectData` succeeded and returned a non-null `LocalAlloc` buffer of `cb_data` bytes;
        // we copy its contents, volatile-zero the buffer, and release it exactly once with `LocalFree`.
        let result = unsafe {
            let len = data_out.cb_data as usize;
            let vec = if len == 0 {
                Vec::new()
            } else {
                let slice = std::slice::from_raw_parts_mut(data_out.pb_data, len);
                let copied = slice.to_vec();
                super::zeroize_bytes(slice);
                copied
            };
            LocalFree(data_out.pb_data as *mut std::ffi::c_void);
            vec
        };
        Ok(result)
    }

    pub fn unprotect(ciphertext: &[u8]) -> Result<Vec<u8>, String> {
        let mut input_bytes = ciphertext.to_vec();
        let cb_data = match u32::try_from(input_bytes.len()) {
            Ok(len) => len,
            Err(_) => {
                super::zeroize_bytes(&mut input_bytes);
                return Err("암호화된 로그인 정보를 읽지 못했어요.".to_string());
            }
        };
        let data_in = DataBlob {
            cb_data,
            pb_data: input_bytes.as_mut_ptr(),
        };
        let mut data_out = DataBlob {
            cb_data: 0,
            pb_data: std::ptr::null_mut(),
        };
        // SAFETY: `data_in` points to valid `input_bytes` for the duration of the call;
        // `CryptUnprotectData` allocates `data_out.pb_data` on success which we zero and free via `LocalFree`.
        let ok = unsafe {
            CryptUnprotectData(
                &data_in,
                std::ptr::null_mut(),
                std::ptr::null(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut data_out,
            )
        };
        super::zeroize_bytes(&mut input_bytes);
        if ok == 0 {
            return Err("저장된 로그인 정보를 복호화하지 못했어요.".into());
        }
        if data_out.pb_data.is_null() {
            return if data_out.cb_data == 0 {
                Ok(Vec::new())
            } else {
                Err("저장된 로그인 정보를 복호화하지 못했어요.".into())
            };
        }
        // SAFETY: `CryptUnprotectData` succeeded and returned a non-null `LocalAlloc` buffer of `cb_data` bytes;
        // we copy its plaintext, volatile-zero the buffer, and release it exactly once with `LocalFree`.
        let result = unsafe {
            let len = data_out.cb_data as usize;
            let vec = if len == 0 {
                Vec::new()
            } else {
                let slice = std::slice::from_raw_parts_mut(data_out.pb_data, len);
                let copied = slice.to_vec();
                super::zeroize_bytes(slice);
                copied
            };
            LocalFree(data_out.pb_data as *mut std::ffi::c_void);
            vec
        };
        Ok(result)
    }
}

fn protect_token(token: &str) -> Result<StoredGoogleAuthRecord, String> {
    #[cfg(windows)]
    {
        let protected = dpapi::protect(token.as_bytes())?;
        Ok(StoredGoogleAuthRecord {
            refresh_token: None,
            refresh_token_protected: Some(hex_encode(&protected)),
            account: SavedGoogleAccountInfo {
                email: String::new(),
                name: String::new(),
            },
        })
    }
    #[cfg(not(windows))]
    {
        Ok(StoredGoogleAuthRecord {
            refresh_token: Some(token.to_string()),
            refresh_token_protected: None,
            account: SavedGoogleAccountInfo {
                email: String::new(),
                name: String::new(),
            },
        })
    }
}

fn unprotect_token(record: &StoredGoogleAuthRecord) -> Result<(Option<String>, bool), String> {
    if let Some(hex) = &record.refresh_token_protected {
        #[cfg(windows)]
        {
            let bytes = hex_decode(hex)
                .ok_or_else(|| "저장된 로그인 정보 형식이 올바르지 않아요.".to_string())?;
            let plain = dpapi::unprotect(&bytes)?;
            let token = String::from_utf8(plain).map_err(|err| {
                let mut raw = err.into_bytes();
                zeroize_bytes(&mut raw);
                "저장된 로그인 정보를 읽지 못했어요.".to_string()
            })?;
            if token.is_empty() {
                return Ok((None, false));
            }
            return Ok((Some(token), false));
        }
        #[cfg(not(windows))]
        {
            let _ = hex;
            return Ok((None, false));
        }
    }
    if let Some(plain) = &record.refresh_token {
        if !plain.is_empty() {
            return Ok((Some(plain.clone()), cfg!(windows)));
        }
    }
    Ok((None, false))
}

#[tauri::command]
pub fn google_account_save(app: tauri::AppHandle, auth: SavedGoogleAuth) -> Result<(), String> {
    if auth.refresh_token.is_empty() {
        return Err("저장된 로그인 정보 형식이 올바르지 않아요.".into());
    }
    let store = app.store(ACCOUNT_STORE).map_err(|e| e.to_string())?;
    let mut record = protect_token(&auth.refresh_token)?;
    record.account = auth.account;
    let value = serde_json::to_value(record).map_err(|e| e.to_string())?;
    store.set("auth", value);
    store.save().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn google_account_load(app: tauri::AppHandle) -> Result<Option<SavedGoogleAuth>, String> {
    let store = app.store(ACCOUNT_STORE).map_err(|e| e.to_string())?;
    let Some(raw) = store.get("auth") else {
        return Ok(None);
    };
    let Ok(record) = serde_json::from_value::<StoredGoogleAuthRecord>(raw) else {
        return Ok(None);
    };
    let (token, needs_migration) = match unprotect_token(&record) {
        Ok(res) => res,
        Err(_) => return Ok(None),
    };
    let Some(refresh_token) = token else {
        return Ok(None);
    };
    if needs_migration {
        if let Ok(mut migrated) = protect_token(&refresh_token) {
            migrated.account = record.account.clone();
            if let Ok(value) = serde_json::to_value(migrated) {
                store.set("auth", value);
                let _ = store.save();
            }
        }
    }
    Ok(Some(SavedGoogleAuth {
        refresh_token,
        account: record.account,
    }))
}

#[tauri::command]
pub fn google_account_clear(app: tauri::AppHandle) -> Result<(), String> {
    let store = app.store(ACCOUNT_STORE).map_err(|e| e.to_string())?;
    store.delete("auth");
    store.save().map_err(|e| e.to_string())
}

#[derive(Default)]
pub struct OAuthState {
    pending: Mutex<HashMap<u16, PendingRedirect>>,
    next_seq: AtomicU64,
}

struct PendingRedirect {
    listener: Option<TcpListener>,
    cancel: Arc<AtomicBool>,
    created: Instant,
    seq: u64,
}

impl OAuthState {
    fn wait_handle(&self, port: u16) -> Result<(TcpListener, Arc<AtomicBool>), String> {
        let mut pending = self.pending.lock().map_err(|e| e.to_string())?;
        let entry = pending
            .get_mut(&port)
            .ok_or("구글 연결을 다시 시작해 주세요.")?;
        let listener = entry
            .listener
            .take()
            .ok_or("구글 연결을 다시 시작해 주세요.")?;
        Ok((listener, Arc::clone(&entry.cancel)))
    }

    fn cancel(&self, port: u16) {
        if let Ok(mut pending) = self.pending.lock() {
            if let Some(entry) = pending.remove(&port) {
                entry.cancel.store(true, Ordering::SeqCst);
            }
        }
    }

    fn has_active_port(&self, port: u16) -> bool {
        let Ok(pending) = self.pending.lock() else {
            return false;
        };
        pending.get(&port).is_some_and(|entry| {
            entry.created.elapsed() <= WAIT_LIMIT && !entry.cancel.load(Ordering::SeqCst)
        })
    }
}

fn evict_stale_at(pending: &mut HashMap<u16, PendingRedirect>, now: Instant) {
    pending.retain(|_, entry| {
        let keep = now.saturating_duration_since(entry.created) <= WAIT_LIMIT;
        if !keep {
            entry.cancel.store(true, Ordering::SeqCst);
        }
        keep
    });
    while pending.len() >= MAX_PENDING {
        let Some(&oldest_port) = pending
            .iter()
            .min_by_key(|(_, entry)| (entry.created, entry.seq))
            .map(|(port, _)| port)
        else {
            break;
        };
        if let Some(entry) = pending.remove(&oldest_port) {
            entry.cancel.store(true, Ordering::SeqCst);
        }
    }
}

fn evict_stale(pending: &mut HashMap<u16, PendingRedirect>) {
    evict_stale_at(pending, Instant::now());
}

fn listen(state: &OAuthState) -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|error| error.to_string())?;
    listener
        .set_nonblocking(true)
        .map_err(|error| error.to_string())?;
    let port = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    let seq = state.next_seq.fetch_add(1, Ordering::Relaxed);
    let mut pending = state.pending.lock().map_err(|e| e.to_string())?;
    evict_stale(&mut pending);
    pending.insert(
        port,
        PendingRedirect {
            listener: Some(listener),
            cancel: Arc::new(AtomicBool::new(false)),
            created: Instant::now(),
            seq,
        },
    );
    Ok(port)
}

fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' => {
                if i + 2 >= bytes.len() {
                    return None;
                }
                let hi = (bytes[i + 1] as char).to_digit(16)?;
                let lo = (bytes[i + 2] as char).to_digit(16)?;
                out.push(((hi << 4) | lo) as u8);
                i += 3;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8(out).ok()
}

fn validate_oauth_url(state: &OAuthState, url: &str) -> Result<(), String> {
    if !url.starts_with(GOOGLE_AUTH)
        || url
            .chars()
            .any(|c| c.is_whitespace() || c == '"' || c == '#' || c.is_control())
    {
        return Err("구글 로그인 주소가 아니에요.".into());
    }
    let query = &url[GOOGLE_AUTH.len()..];
    let mut seen_redirect = false;
    for part in query.split('&') {
        let (key, value) = match part.split_once('=') {
            Some((k, v)) => (k, Some(v)),
            None => (part, None),
        };
        let decoded_key =
            percent_decode(key).ok_or_else(|| "구글 로그인 주소가 아니에요.".to_string())?;
        if decoded_key.eq_ignore_ascii_case("redirect_uri") {
            if key != "redirect_uri" || seen_redirect {
                return Err("구글 로그인 주소가 아니에요.".into());
            }
            seen_redirect = true;
            let raw_value = value.ok_or_else(|| "구글 로그인 주소가 아니에요.".to_string())?;
            let decoded = percent_decode(raw_value)
                .ok_or_else(|| "구글 로그인 주소가 아니에요.".to_string())?;
            let rest = decoded
                .strip_prefix("http://127.0.0.1:")
                .ok_or_else(|| "구글 로그인 주소가 아니에요.".to_string())?;
            let port_str = rest.strip_suffix('/').unwrap_or(rest);
            if port_str.is_empty() || !port_str.bytes().all(|b| b.is_ascii_digit()) {
                return Err("구글 로그인 주소가 아니에요.".into());
            }
            let port: u16 = port_str
                .parse()
                .map_err(|_| "구글 로그인 주소가 아니에요.".to_string())?;
            if !state.has_active_port(port) {
                return Err("구글 로그인 주소가 아니에요.".into());
            }
        }
    }
    if !seen_redirect {
        return Err("구글 로그인 주소가 아니에요.".into());
    }
    Ok(())
}

#[tauri::command]
pub fn google_oauth_listen(app: tauri::AppHandle) -> Result<u16, String> {
    listen(&app.state::<OAuthState>())
}

/// 구글 동의 화면 주소만 연다(다른 주소를 열 수 있는 통로가 되지 않게).
#[tauri::command]
pub fn google_oauth_open(app: tauri::AppHandle, url: String) -> Result<(), String> {
    validate_oauth_url(&app.state::<OAuthState>(), &url)?;
    // 격리된 테스트 실행에서는 실제 브라우저를 열지 않는다. 주소를 격리 폴더에 남기면
    // 테스트가 그 주소의 redirect_uri 로 돌아오기 요청을 직접 보낸다
    #[cfg(any(debug_assertions, feature = "review-profile"))]
    if let Some(directory) = std::env::var_os("MOLLIPLOG_TEST_DATA_DIR") {
        let directory = std::path::PathBuf::from(directory);
        std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
        return std::fs::write(directory.join("oauth-url.txt"), &url)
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
    Err("휴대폰 앱에서는 아직 구글 연결을 지원하지 않아요.".into())
}

#[tauri::command]
pub async fn google_oauth_wait(
    app: tauri::AppHandle,
    port: u16,
    expected_state: Option<String>,
) -> Result<String, String> {
    let state = app.state::<OAuthState>();
    let (listener, cancel) = state.wait_handle(port)?;
    let worker_cancel = Arc::clone(&cancel);
    let result = tauri::async_runtime::spawn_blocking(move || {
        accept_redirect(listener, &worker_cancel, expected_state.as_deref())
    })
    .await
    .map_err(|error| error.to_string());
    if let Ok(mut pending) = state.pending.lock() {
        if pending
            .get(&port)
            .is_some_and(|entry| Arc::ptr_eq(&entry.cancel, &cancel))
        {
            pending.remove(&port);
        }
    }
    result?
}

#[tauri::command]
pub fn google_oauth_cancel(app: tauri::AppHandle, port: u16) {
    app.state::<OAuthState>().cancel(port);
}

fn accept_redirect(
    listener: TcpListener,
    cancel: &Arc<AtomicBool>,
    expected_state: Option<&str>,
) -> Result<String, String> {
    let port = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    let deadline = Instant::now() + WAIT_LIMIT;
    let done = Arc::new(AtomicBool::new(false));
    let winner = Arc::new(AtomicBool::new(false));
    let active_workers = Arc::new(AtomicUsize::new(0));
    let expected = expected_state.map(str::to_owned);
    let (tx, rx) = mpsc::channel::<String>();

    loop {
        if let Ok(query) = rx.try_recv() {
            done.store(true, Ordering::SeqCst);
            return Ok(query);
        }
        if cancel.load(Ordering::SeqCst) {
            done.store(true, Ordering::SeqCst);
            return Err("구글 연결을 취소했어요.".into());
        }
        if Instant::now() >= deadline {
            done.store(true, Ordering::SeqCst);
            return Err("구글 연결 시간이 지났어요. 다시 시도해 주세요.".into());
        }
        match listener.accept() {
            Ok((stream, _)) => {
                if active_workers.load(Ordering::SeqCst) >= MAX_CONCURRENT_CONNS {
                    drop(stream);
                    continue;
                }
                active_workers.fetch_add(1, Ordering::SeqCst);
                let worker_cancel = Arc::clone(cancel);
                let worker_done = Arc::clone(&done);
                let worker_winner = Arc::clone(&winner);
                let worker_active = Arc::clone(&active_workers);
                let worker_expected = expected.clone();
                let worker_tx = tx.clone();
                if std::thread::Builder::new()
                    .name("oauth-conn".into())
                    .spawn(move || {
                        struct ActiveGuard(Arc<AtomicUsize>);
                        impl Drop for ActiveGuard {
                            fn drop(&mut self) {
                                self.0.fetch_sub(1, Ordering::SeqCst);
                            }
                        }
                        let _guard = ActiveGuard(worker_active);
                        if let Ok(Some(query)) = handle(
                            stream,
                            port,
                            &worker_cancel,
                            &worker_done,
                            &worker_winner,
                            deadline,
                            worker_expected.as_deref(),
                        ) {
                            let _ = worker_tx.send(query);
                        }
                    })
                    .is_err()
                {
                    active_workers.fetch_sub(1, Ordering::SeqCst);
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(error) => {
                done.store(true, Ordering::SeqCst);
                return Err(error.to_string());
            }
        }
    }
}

fn valid_host(request: &str, port: u16) -> bool {
    let expected_ip = format!("127.0.0.1:{port}");
    let expected_localhost = format!("localhost:{port}");
    let mut matched = false;
    let mut host_count = 0usize;
    for line in request.lines().skip(1) {
        let trimmed = line.trim_end_matches('\r');
        if trimmed.is_empty() {
            break;
        }
        if let Some((name, value)) = trimmed.split_once(':') {
            if name.trim().eq_ignore_ascii_case("host") {
                host_count += 1;
                let host = value.trim();
                if host == expected_ip || host.eq_ignore_ascii_case(&expected_localhost) {
                    matched = true;
                }
            }
        }
    }
    host_count == 1 && matched
}

fn has_oauth_param(query: &str) -> bool {
    query
        .split('&')
        .any(|part| part.starts_with("code=") || part.starts_with("error="))
}

fn matches_expected_state(query: &str, expected_state: Option<&str>) -> bool {
    let Some(expected) = expected_state else {
        return true;
    };
    let mut matched = false;
    let mut count = 0usize;
    for part in query.split('&') {
        if let Some((key, value)) = part.split_once('=') {
            if key == "state" {
                count += 1;
                if percent_decode(value).as_deref() == Some(expected) {
                    matched = true;
                }
            }
        }
    }
    count == 1 && matched
}

/// 첫 줄 `GET /?code=…&state=… HTTP/1.1` 의 쿼리를 돌려준다. 다른 경로(파비콘 등)나 state 불일치는 무시한다.
fn handle(
    mut stream: TcpStream,
    port: u16,
    cancel: &AtomicBool,
    done: &AtomicBool,
    winner: &AtomicBool,
    deadline: Instant,
    expected_state: Option<&str>,
) -> Result<Option<String>, String> {
    let conn_deadline = (Instant::now() + Duration::from_secs(5)).min(deadline);
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_millis(100)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 2048];
    while buffer.len() < 16 * 1024 && !buffer.windows(4).any(|w| w == b"\r\n\r\n") {
        if cancel.load(Ordering::SeqCst) || done.load(Ordering::SeqCst) {
            return Ok(None);
        }
        let now = Instant::now();
        if now >= deadline || now >= conn_deadline {
            break;
        }
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => buffer.extend_from_slice(&chunk[..read]),
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock
                        | std::io::ErrorKind::TimedOut
                        | std::io::ErrorKind::Interrupted
                ) =>
            {
                continue;
            }
            Err(_) => break,
        }
    }
    if cancel.load(Ordering::SeqCst) || done.load(Ordering::SeqCst) || buffer.is_empty() {
        return Ok(None);
    }
    let request = String::from_utf8_lossy(&buffer);
    let target = request
        .lines()
        .next()
        .and_then(|line| line.strip_prefix("GET "))
        .and_then(|rest| rest.split(' ').next())
        .unwrap_or("");
    let candidate = if valid_host(&request, port) {
        target
            .strip_prefix("/?")
            .filter(|query| has_oauth_param(query) && matches_expected_state(query, expected_state))
            .map(str::to_owned)
    } else {
        None
    };
    let query = candidate.filter(|_| {
        winner
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
    });
    let (status, body) = if query.is_some() {
        ("200 OK", landing_page(crate::language::current_locale()))
    } else {
        ("404 Not Found", String::new())
    };
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
    Ok(query)
}

fn landing_page(locale: &str) -> String {
    let heading = crate::language::text_in(locale, "몰입로그로 돌아가 주세요");
    let instruction = crate::language::text_in(
        locale,
        "이 창을 닫고 앱에서 구글 연결 결과를 확인해 주세요.",
    );
    format!("<!doctype html><html lang=\"{locale}\"><meta charset=\"utf-8\"><title>{heading}</title>\
<body style=\"margin:0;min-height:100vh;display:grid;place-items:center;background:#FEF0EA;color:#3D2A26;font-family:system-ui,sans-serif;text-align:center\">\
<div><div aria-hidden=\"true\" style=\"font-size:56px\">🍅</div><h1 style=\"font-size:22px\">{heading}</h1>\
<p>{instruction}</p></div></body></html>")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_releases_pending_and_waiting_redirects() {
        let state = OAuthState::default();
        let unopened = listen(&state).unwrap();
        state.cancel(unopened);
        assert!(state.pending.lock().unwrap().is_empty());
        assert!(state.wait_handle(unopened).is_err());

        let waiting = listen(&state).unwrap();
        let (_listener, flag) = state.wait_handle(waiting).unwrap();
        assert!(state.wait_handle(waiting).is_err());
        state.cancel(waiting);
        assert!(flag.load(Ordering::SeqCst));
        assert!(state.pending.lock().unwrap().is_empty());
    }

    #[test]
    fn landing_page_uses_the_app_language_for_the_return_instruction() {
        for (locale, heading) in [
            ("ko", "몰입로그로 돌아가 주세요"),
            ("en", "Return to Molliplog"),
            ("ja", "Molliplog に戻ってください"),
            ("zh", "请返回 Molliplog"),
        ] {
            let html = landing_page(locale);
            assert!(html.contains(&format!("lang=\"{locale}\"")));
            assert!(html.contains(&format!("<title>{heading}</title>")));
        }
    }

    #[test]
    fn unrelated_local_requests_return_404_without_terminating_wait() {
        let state = OAuthState::default();
        let port = listen(&state).unwrap();
        let (listener, cancel) = state.wait_handle(port).unwrap();
        let worker = std::thread::spawn(move || accept_redirect(listener, &cancel, None));

        let send = |request: &str| {
            let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            stream.write_all(request.as_bytes()).unwrap();
            let mut response = String::new();
            let _ = stream.read_to_string(&mut response);
            response
        };

        for bad in [
            format!("GET /favicon.ico HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"),
            format!("GET /?unrelated=1&notcode=abc HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"),
            "GET /?code=spoof&state=1 HTTP/1.1\r\nHost: evil.example\r\n\r\n".to_string(),
        ] {
            let response = send(&bad);
            assert!(
                response.starts_with("HTTP/1.1 404 Not Found"),
                "expected 404 for {bad:?}, got {response:?}"
            );
        }

        let valid = send(&format!(
            "GET /?code=real-code&state=s1 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
        ));
        assert!(valid.starts_with("HTTP/1.1 200 OK"));
        assert_eq!(worker.join().unwrap().unwrap(), "code=real-code&state=s1");
    }

    #[test]
    fn stale_and_excess_pending_redirects_are_evicted() {
        let state = OAuthState::default();
        let expired_port = listen(&state).unwrap();
        let expired_flag = {
            let pending = state.pending.lock().unwrap();
            Arc::clone(&pending.get(&expired_port).unwrap().cancel)
        };
        {
            let mut pending = state.pending.lock().unwrap();
            evict_stale_at(
                &mut pending,
                Instant::now() + WAIT_LIMIT + Duration::from_secs(1),
            );
            assert!(pending.is_empty());
        }
        assert!(expired_flag.load(Ordering::SeqCst));

        let mut ports = Vec::new();
        let mut flags = Vec::new();
        for _ in 0..(MAX_PENDING + 3) {
            let port = listen(&state).unwrap();
            let flag = Arc::clone(&state.pending.lock().unwrap().get(&port).unwrap().cancel);
            ports.push(port);
            flags.push(flag);
        }
        let pending = state.pending.lock().unwrap();
        assert_eq!(pending.len(), MAX_PENDING);
        for index in 0..3 {
            assert!(!pending.contains_key(&ports[index]));
            assert!(flags[index].load(Ordering::SeqCst));
        }
        for index in 3..ports.len() {
            assert!(pending.contains_key(&ports[index]));
            assert!(!flags[index].load(Ordering::SeqCst));
        }
    }

    #[test]
    fn cancel_interrupts_idle_preconnect_socket_promptly() {
        let state = OAuthState::default();
        let port = listen(&state).unwrap();
        let (listener, cancel) = state.wait_handle(port).unwrap();
        let worker_cancel = Arc::clone(&cancel);
        let worker = std::thread::spawn(move || accept_redirect(listener, &worker_cancel, None));

        let _idle_socket = TcpStream::connect(("127.0.0.1", port)).unwrap();
        std::thread::sleep(Duration::from_millis(150));
        let started = Instant::now();
        cancel.store(true, Ordering::SeqCst);
        let result = worker.join().unwrap();
        assert!(result.is_err());
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "cancel took too long: {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn oauth_url_validation_checks_control_chars_and_active_redirect_uri() {
        let state = OAuthState::default();
        let port = listen(&state).unwrap();
        assert!(validate_oauth_url(
            &state,
            &format!("{GOOGLE_AUTH}client_id=abc&redirect_uri=http%3A%2F%2F127.0.0.1%3A{port}&response_type=code")
        )
        .is_ok());
        // Missing redirect_uri must be rejected.
        assert!(validate_oauth_url(&state, &format!("{GOOGLE_AUTH}client_id=abc")).is_err());
        // ASCII and Unicode C1 control characters must be rejected.
        assert!(validate_oauth_url(
            &state,
            &format!("{GOOGLE_AUTH}client_id=a\x00b&redirect_uri=http%3A%2F%2F127.0.0.1%3A{port}")
        )
        .is_err());
        assert!(validate_oauth_url(
            &state,
            &format!("{GOOGLE_AUTH}client_id=a\x7fb&redirect_uri=http%3A%2F%2F127.0.0.1%3A{port}")
        )
        .is_err());
        assert!(validate_oauth_url(
            &state,
            &format!(
                "{GOOGLE_AUTH}client_id=a\u{0085}b&redirect_uri=http%3A%2F%2F127.0.0.1%3A{port}"
            )
        )
        .is_err());
        assert!(validate_oauth_url(
            &state,
            &format!(
                "{GOOGLE_AUTH}client_id=a\u{009b}b&redirect_uri=http%3A%2F%2F127.0.0.1%3A{port}"
            )
        )
        .is_err());
        // Percent-encoded or non-canonical redirect_uri keys and fragments must be rejected.
        assert!(validate_oauth_url(
            &state,
            &format!("{GOOGLE_AUTH}%72edirect_uri=https%3A%2F%2Fevil.example")
        )
        .is_err());
        assert!(validate_oauth_url(
            &state,
            &format!("{GOOGLE_AUTH}%72edirect_uri=http%3A%2F%2F127.0.0.1%3A{port}")
        )
        .is_err());
        assert!(validate_oauth_url(
            &state,
            &format!("{GOOGLE_AUTH}redirect_uri=http%3A%2F%2F127.0.0.1%3A{port}&%72edirect_uri=https%3A%2F%2Fevil.example")
        )
        .is_err());
        assert!(validate_oauth_url(
            &state,
            &format!("{GOOGLE_AUTH}client_id=abc#&redirect_uri=http%3A%2F%2F127.0.0.1%3A{port}")
        )
        .is_err());
        assert!(validate_oauth_url(
            &state,
            &format!("{GOOGLE_AUTH}redirect_uri=http%3A%2F%2F127.0.0.1%3A{port}#frag")
        )
        .is_err());
        // Unregistered port, non-loopback host, and duplicate redirect_uri must be rejected.
        assert!(validate_oauth_url(
            &state,
            &format!("{GOOGLE_AUTH}redirect_uri=http%3A%2F%2F127.0.0.1%3A1")
        )
        .is_err());
        assert!(validate_oauth_url(
            &state,
            &format!("{GOOGLE_AUTH}redirect_uri=https%3A%2F%2Fevil.example")
        )
        .is_err());
        assert!(validate_oauth_url(
            &state,
            &format!("{GOOGLE_AUTH}redirect_uri=http%3A%2F%2F127.0.0.1%3A{port}&redirect_uri=http%3A%2F%2F127.0.0.1%3A{port}")
        )
        .is_err());
    }

    #[test]
    fn wrong_state_returns_404_and_keeps_listener_open_for_real_callback() {
        let state = OAuthState::default();
        let port = listen(&state).unwrap();
        let (listener, cancel) = state.wait_handle(port).unwrap();
        let worker = std::thread::spawn(move || {
            accept_redirect(listener, &cancel, Some("expected-secret-state"))
        });

        let send = |request: &str| {
            let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            stream.write_all(request.as_bytes()).unwrap();
            let mut response = String::new();
            let _ = stream.read_to_string(&mut response);
            response
        };

        let forged = send(&format!(
            "GET /?code=fake&state=wrong-state HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
        ));
        assert!(
            forged.starts_with("HTTP/1.1 404 Not Found"),
            "got: {forged:?}"
        );

        let missing = send(&format!(
            "GET /?error=access_denied HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
        ));
        assert!(
            missing.starts_with("HTTP/1.1 404 Not Found"),
            "got: {missing:?}"
        );

        let valid = send(&format!(
            "GET /?code=real&state=expected-secret-state HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
        ));
        assert!(valid.starts_with("HTTP/1.1 200 OK"), "got: {valid:?}");
        assert_eq!(
            worker.join().unwrap().unwrap(),
            "code=real&state=expected-secret-state"
        );
    }

    #[test]
    fn idle_preconnect_socket_does_not_block_valid_redirect() {
        let state = OAuthState::default();
        let port = listen(&state).unwrap();
        let (listener, cancel) = state.wait_handle(port).unwrap();
        let worker = std::thread::spawn(move || accept_redirect(listener, &cancel, Some("s-ok")));

        // Open an idle preconnect socket that never sends bytes.
        let _idle = TcpStream::connect(("127.0.0.1", port)).unwrap();
        std::thread::sleep(Duration::from_millis(80));

        let started = Instant::now();
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        stream
            .write_all(
                format!("GET /?code=fast&state=s-ok HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n")
                    .as_bytes(),
            )
            .unwrap();
        let mut response = String::new();
        let _ = stream.read_to_string(&mut response);
        assert!(response.starts_with("HTTP/1.1 200 OK"));
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "redirect blocked by preconnect socket: {:?}",
            started.elapsed()
        );
        assert_eq!(worker.join().unwrap().unwrap(), "code=fast&state=s-ok");
    }

    #[cfg(windows)]
    #[test]
    fn dpapi_round_trip_protects_and_restores_refresh_token() {
        let secret = "1//0g-test-refresh-token-value";
        let encrypted = dpapi::protect(secret.as_bytes()).unwrap();
        assert_ne!(encrypted, secret.as_bytes());
        let decrypted = dpapi::unprotect(&encrypted).unwrap();
        assert_eq!(String::from_utf8(decrypted).unwrap(), secret);
    }
}
