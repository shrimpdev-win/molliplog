//! Windows 시작 시 자동 실행: 현재 사용자 Run 키에 등록한다. 설치 프로그램의 제거 단계가 같은 값(Molliplog)을 지운다.

#[cfg(any(windows, test))]
fn matches_current_exe(registered: &str, current_exe: &std::path::Path) -> bool {
    let trimmed = registered.trim().trim_end_matches('\0').trim();
    if trimmed.is_empty() {
        return false;
    }
    let extracted = if let Some(rest) = trimmed.strip_prefix('"') {
        let Some(end) = rest.find('"') else {
            return false;
        };
        if !rest[end + 1..].trim().is_empty() {
            return false;
        }
        &rest[..end]
    } else {
        trimmed
    };
    fn normalize(s: &str) -> &str {
        s.strip_prefix(r"\\?\").unwrap_or(s)
    }
    let current = current_exe.to_string_lossy();
    normalize(extracted).eq_ignore_ascii_case(normalize(&current))
}

#[cfg(any(windows, test))]
fn registry_error(status: u32, fallback: &str) -> String {
    const ERROR_ACCESS_DENIED: u32 = 5;
    match status {
        ERROR_ACCESS_DENIED => "권한이 부족해 시작 프로그램 설정을 바꿀 수 없어요.".into(),
        _ => fallback.into(),
    }
}

#[cfg(windows)]
mod imp {
    use super::{matches_current_exe, registry_error};
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW,
        RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE,
        REG_OPTION_NON_VOLATILE, REG_SZ,
    };

    const ERROR_SUCCESS: u32 = 0;
    const ERROR_FILE_NOT_FOUND: u32 = 2;
    const RUN_KEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";

    struct RegKey(HKEY);
    impl Drop for RegKey {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: `self.0` is a non-null `HKEY` opened by `RegOpenKeyExW` or `RegCreateKeyExW`
                // and exclusively owned by this `RegKey` guard.
                unsafe {
                    RegCloseKey(self.0);
                }
            }
        }
    }

    fn wide(text: &str) -> Vec<u16> {
        std::ffi::OsStr::new(text)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn open(access: u32) -> Result<Option<RegKey>, String> {
        let key = wide(RUN_KEY);
        let mut handle: HKEY = std::ptr::null_mut();
        // SAFETY: `key` is NUL-terminated UTF-16 and `handle` is a valid out-pointer; on `ERROR_SUCCESS`
        // the returned `HKEY` is wrapped in `RegKey` for RAII cleanup.
        let status =
            unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, key.as_ptr(), 0, access, &mut handle) };
        match status {
            ERROR_SUCCESS => Ok(Some(RegKey(handle))),
            ERROR_FILE_NOT_FOUND => Ok(None),
            other => Err(registry_error(
                other,
                "시작 프로그램 설정을 열지 못했어요. Windows 설정에서 다시 확인해 주세요.",
            )),
        }
    }

    fn create(access: u32) -> Result<RegKey, String> {
        let key = wide(RUN_KEY);
        let mut handle: HKEY = std::ptr::null_mut();
        // SAFETY: `key` is NUL-terminated UTF-16 and `handle` is a valid out-pointer; on `ERROR_SUCCESS`
        // the returned `HKEY` is wrapped in `RegKey` for RAII cleanup.
        let status = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                0,
                std::ptr::null(),
                REG_OPTION_NON_VOLATILE,
                access,
                std::ptr::null(),
                &mut handle,
                std::ptr::null_mut(),
            )
        };
        if status == ERROR_SUCCESS {
            Ok(RegKey(handle))
        } else {
            Err(registry_error(
                status,
                "시작 프로그램 설정을 열지 못했어요. Windows 설정에서 다시 확인해 주세요.",
            ))
        }
    }

    pub fn enabled() -> Result<bool, String> {
        let Some(key) = open(KEY_QUERY_VALUE)? else {
            return Ok(false);
        };
        let name = wide("Molliplog");
        let mut value_type = 0u32;
        let mut size = 0u32;
        // SAFETY: `key.0` is a live `HKEY`, `name` is NUL-terminated UTF-16, and passing null `lpData`
        // queries the required byte size without writing to any buffer.
        let status = unsafe {
            RegQueryValueExW(
                key.0,
                name.as_ptr(),
                std::ptr::null(),
                &mut value_type,
                std::ptr::null_mut(),
                &mut size,
            )
        };
        match status {
            ERROR_SUCCESS => {}
            ERROR_FILE_NOT_FOUND => return Ok(false),
            other => {
                return Err(registry_error(
                    other,
                    "시작 프로그램 설정을 읽지 못했어요. Windows 설정에서 다시 확인해 주세요.",
                ))
            }
        }
        if value_type != REG_SZ || size == 0 || size > 65_536 {
            return Ok(false);
        }
        let mut buf = vec![0u16; (size as usize).div_ceil(2)];
        let mut buf_bytes = (buf.len() * 2) as u32;
        // SAFETY: `key.0` is a live `HKEY`, `name` is NUL-terminated UTF-16, and `buf` provides
        // `buf_bytes` writable bytes matching the allocated `Vec<u16>` capacity.
        let status = unsafe {
            RegQueryValueExW(
                key.0,
                name.as_ptr(),
                std::ptr::null(),
                &mut value_type,
                buf.as_mut_ptr() as *mut u8,
                &mut buf_bytes,
            )
        };
        match status {
            ERROR_SUCCESS => {}
            ERROR_FILE_NOT_FOUND => return Ok(false),
            other => {
                return Err(registry_error(
                    other,
                    "시작 프로그램 설정을 읽지 못했어요. Windows 설정에서 다시 확인해 주세요.",
                ))
            }
        }
        if value_type != REG_SZ {
            return Ok(false);
        }
        let units = (buf_bytes as usize) / 2;
        let slice = &buf[..units.min(buf.len())];
        let len = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
        let registered = String::from_utf16_lossy(&slice[..len]);
        let exe =
            std::env::current_exe().map_err(|_| "현재 앱 경로를 확인하지 못했어요.".to_string())?;
        Ok(matches_current_exe(&registered, &exe))
    }

    pub fn set(enable: bool) -> Result<(), String> {
        let name = wide("Molliplog");
        let status = if enable {
            let exe = std::env::current_exe()
                .map_err(|_| "현재 앱 경로를 확인하지 못했어요.".to_string())?;
            let command = wide(&format!("\"{}\"", exe.display()));
            let key = create(KEY_SET_VALUE)?;
            // SAFETY: `key.0` is a live `HKEY`, `name` and `command` are NUL-terminated UTF-16 buffers,
            // and `command.len() * 2` matches the exact byte size of `command`.
            unsafe {
                RegSetValueExW(
                    key.0,
                    name.as_ptr(),
                    0,
                    REG_SZ,
                    command.as_ptr() as *const u8,
                    (command.len() * 2) as u32,
                )
            }
        } else {
            let Some(key) = open(KEY_SET_VALUE)? else {
                return Ok(());
            };
            // SAFETY: `key.0` is a live `HKEY` opened with `KEY_SET_VALUE` and `name` is NUL-terminated UTF-16.
            let status = unsafe { RegDeleteValueW(key.0, name.as_ptr()) };
            if status == ERROR_FILE_NOT_FOUND {
                ERROR_SUCCESS
            } else {
                status
            }
        };
        if status == ERROR_SUCCESS {
            Ok(())
        } else {
            Err(registry_error(
                status,
                "시작 프로그램 설정을 바꾸지 못했어요. Windows 설정에서 다시 확인해 주세요.",
            ))
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn enabled() -> Result<bool, String> {
        Ok(false)
    }
    pub fn set(_enable: bool) -> Result<(), String> {
        Err("이 운영체제에서는 지원하지 않아요".into())
    }
}

#[tauri::command]
pub fn autostart_get() -> Result<bool, String> {
    imp::enabled()
}

#[tauri::command]
pub fn autostart_set(enabled: bool) -> Result<bool, String> {
    imp::set(enabled)?;
    imp::enabled()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn matches_registered_exe_case_insensitively_and_rejects_mismatches() {
        let current = Path::new(r"C:\Users\me\AppData\Local\Molliplog\Molliplog.exe");
        assert!(matches_current_exe(
            r#""C:\Users\me\AppData\Local\Molliplog\Molliplog.exe""#,
            current
        ));
        assert!(matches_current_exe(
            r#""c:\users\me\appdata\local\molliplog\molliplog.exe""#,
            current
        ));
        assert!(matches_current_exe(
            r"C:\Users\me\AppData\Local\Molliplog\Molliplog.exe",
            current
        ));
        assert!(!matches_current_exe(
            r#""D:\Old\Molliplog\Molliplog.exe""#,
            current
        ));
        assert!(!matches_current_exe(
            r#""C:\Users\me\AppData\Local\Molliplog\Molliplog.exe" --extra"#,
            current
        ));
        assert!(!matches_current_exe("", current));
    }

    #[test]
    fn maps_access_denied_and_hides_raw_win32_codes() {
        assert_eq!(
            registry_error(5, "fallback"),
            "권한이 부족해 시작 프로그램 설정을 바꿀 수 없어요."
        );
        let other = registry_error(
            1018,
            "시작 프로그램 설정을 바꾸지 못했어요. Windows 설정에서 다시 확인해 주세요.",
        );
        assert!(!other.contains("1018"));
    }
}
