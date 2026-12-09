use serde::Serialize;
use std::collections::VecDeque;
use std::sync::{Condvar, Mutex};

#[derive(Clone, Serialize)]
pub struct Program {
    executable: String,
    title: String,
}

#[derive(Serialize)]
pub struct WatchedProcess {
    executable: String,
    pid: u32,
}

#[derive(Clone, Serialize)]
pub struct Segment {
    start: u64,
    end: u64,
    executable: String,
}

#[derive(Default)]
pub struct ProgramTracking {
    tracker: Mutex<Tracker>,
    configured: Condvar,
}

#[derive(Default)]
struct Tracker {
    programs: Vec<String>,
    idle: Vec<IdleTracker>,
    through: u64,
    executable: Option<String>,
    segments: VecDeque<Segment>,
}

#[derive(Serialize)]
pub struct Activity {
    through: u64,
    executable: Option<String>,
    segments: Vec<Segment>,
    idle: Vec<IdleActivity>,
}

#[derive(Clone, Serialize, Debug, PartialEq)]
struct WorkInterval {
    start: u64,
    end: u64,
}

#[derive(Default)]
struct IdleTracker {
    timeout_ms: u64,
    through: u64,
    last_input: Option<u64>,
    active: bool,
    segments: VecDeque<WorkInterval>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct IdleActivity {
    timeout_ms: u64,
    active: bool,
    segments: Vec<WorkInterval>,
}

impl IdleTracker {
    fn append(&mut self, start: u64, end: u64) {
        if end <= start {
            return;
        }
        if let Some(last) = self.segments.back_mut().filter(|s| s.end >= start) {
            last.end = last.end.max(end);
        } else {
            self.segments.push_back(WorkInterval { start, end });
        }
    }

    fn sample(&mut self, now: u64, last_input: Option<u64>) {
        // Both ends must be observable. Sleep, lock and failed reads add no time.
        if now > self.through && now - self.through <= 1_500 {
            if let (Some(previous), Some(current)) = (self.last_input, last_input) {
                self.append(
                    self.through,
                    now.min(previous.saturating_add(self.timeout_ms)),
                );
                // The wall-time estimate can jitter without a new Windows input.
                // Even a newer estimate only counts until its own idle deadline.
                if current > previous && current <= now {
                    self.append(
                        self.through.max(current),
                        now.min(current.saturating_add(self.timeout_ms)),
                    );
                }
            }
        }
        self.through = now;
        self.last_input = last_input;
        self.active = last_input.is_some_and(|input| input <= now && now - input < self.timeout_ms);
        while self.segments.len() > 4_096
            || self
                .segments
                .front()
                .is_some_and(|s| s.end < now.saturating_sub(86_400_000))
        {
            self.segments.pop_front();
        }
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

impl Tracker {
    fn reconfigure_programs(&mut self, programs: Vec<String>, now: u64) {
        if self.programs != programs {
            let was_empty = self.programs.is_empty();
            self.programs = programs;
            self.segments.retain(|segment| {
                self.programs
                    .iter()
                    .any(|p| p.eq_ignore_ascii_case(&segment.executable))
            });
            if !self
                .executable
                .as_ref()
                .is_some_and(|exe| self.programs.iter().any(|p| p.eq_ignore_ascii_case(exe)))
            {
                self.executable = None;
            }
            if was_empty || self.programs.is_empty() {
                self.through = now;
            }
        }
    }

    fn sample(&mut self, now: u64, executable: Option<String>) {
        let executable =
            executable.filter(|exe| self.programs.iter().any(|p| p.eq_ignore_ascii_case(exe)));
        // A delayed sample (sleep/suspend) cannot prove foreground activity.
        if now > self.through && now - self.through <= 1_500 {
            if let Some(ref exe) = executable {
                if self
                    .executable
                    .as_ref()
                    .is_some_and(|previous| previous.eq_ignore_ascii_case(exe))
                {
                    if let Some(last) = self
                        .segments
                        .back_mut()
                        .filter(|s| s.end == self.through && s.executable.eq_ignore_ascii_case(exe))
                    {
                        last.end = now;
                    } else {
                        self.segments.push_back(Segment {
                            start: self.through,
                            end: now,
                            executable: exe.clone(),
                        });
                    }
                }
            }
        }
        self.through = now;
        self.executable = executable;
        // Only configured program names and bounded intervals live in memory.
        while self.segments.len() > 16_384
            || self
                .segments
                .front()
                .is_some_and(|s| s.end < now.saturating_sub(86_400_000))
        {
            self.segments.pop_front();
        }
    }
}

#[tauri::command]
pub fn configure_program_tracking(
    state: tauri::State<ProgramTracking>,
    programs: Vec<String>,
    idle_timeouts: Option<Vec<u64>>,
) -> Result<(), String> {
    let mut idle_timeouts = idle_timeouts.unwrap_or_default();
    if idle_timeouts.len() > 120
        || idle_timeouts
            .iter()
            .any(|t| !(1_000..=7_200_000).contains(t))
    {
        return Err("무입력 대기 시간을 확인해 주세요.".into());
    }
    idle_timeouts.sort_unstable();
    idle_timeouts.dedup();
    if !cfg!(windows) && (!programs.is_empty() || !idle_timeouts.is_empty()) {
        return Err("Windows 앱에서 사용할 수 있어요.".into());
    }
    if programs.len() > 1024
        || programs.iter().any(|p| {
            p.len() > 1040
                || !p.to_ascii_lowercase().ends_with(".exe")
                || p.contains(['\\', '/'])
                || p.chars().any(char::is_control)
        })
    {
        return Err("실행 파일 이름을 확인해 주세요.".into());
    }
    let mut tracker = state.tracker.lock().map_err(|e| e.to_string())?;
    tracker.reconfigure_programs(programs, now_ms());
    tracker
        .idle
        .retain(|idle| idle_timeouts.contains(&idle.timeout_ms));
    for timeout_ms in idle_timeouts {
        if !tracker
            .idle
            .iter()
            .any(|idle| idle.timeout_ms == timeout_ms)
        {
            tracker.idle.push(IdleTracker {
                timeout_ms,
                through: now_ms(),
                ..Default::default()
            });
        }
    }
    state.configured.notify_one();
    Ok(())
}

#[tauri::command]
pub fn read_program_activity(
    state: tauri::State<ProgramTracking>,
    since: u64,
) -> Result<Activity, String> {
    let tracker = state.tracker.lock().map_err(|e| e.to_string())?;
    Ok(Activity {
        through: tracker.through,
        executable: tracker.executable.clone(),
        segments: tracker
            .segments
            .iter()
            .filter(|s| s.end > since)
            .map(|s| Segment {
                start: s.start.max(since),
                ..s.clone()
            })
            .collect(),
        idle: tracker
            .idle
            .iter()
            .map(|idle| IdleActivity {
                timeout_ms: idle.timeout_ms,
                active: idle.active,
                segments: idle
                    .segments
                    .iter()
                    .filter(|s| s.end > since)
                    .map(|s| WorkInterval {
                        start: s.start.max(since),
                        end: s.end,
                    })
                    .collect(),
            })
            .collect(),
    })
}

#[cfg(any(windows, test))]
fn last_input_from_ticks(now: u64, tick_now: u32, last_input_tick: u32) -> u64 {
    // Windows input ticks and GetTickCount share the wrapping 32-bit clock.
    // Clamp slightly-ahead input ticks so active input never wraps into ~49.7 days idle.
    let elapsed = tick_now.wrapping_sub(last_input_tick);
    let idle_ms = if elapsed > u32::MAX - 60_000 {
        0
    } else {
        elapsed as u64
    };
    now.saturating_sub(idle_ms)
}

#[tauri::command]
pub async fn find_watched_processes(programs: Vec<String>) -> Result<Vec<WatchedProcess>, String> {
    if programs.len() > 1024 {
        return Err("실행 파일 이름을 확인해 주세요.".into());
    }
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            windows::find_watched_processes(&programs).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = programs;
        Err("Windows 앱에서 사용할 수 있어요.".into())
    }
}

#[tauri::command]
pub async fn list_running_programs() -> Result<Vec<Program>, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(windows::list)
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    Err("Windows 앱에서 사용할 수 있어요.".into())
}

pub fn initialize(app: &tauri::AppHandle) {
    #[cfg(windows)]
    {
        use tauri::Manager;
        let app = app.clone();
        std::thread::spawn(move || {
            let state = app.state::<ProgramTracking>();
            let mut path_buffer = vec![0u16; 32_768];
            loop {
                let (track_programs, track_idle) = {
                    let Ok(guard) = state.tracker.lock() else {
                        return;
                    };
                    let Ok(tracker) = state.configured.wait_while(guard, |tracker| {
                        tracker.programs.is_empty() && tracker.idle.is_empty()
                    }) else {
                        return;
                    };
                    (!tracker.programs.is_empty(), !tracker.idle.is_empty())
                };
                let now = now_ms();
                let unlocked = windows::desktop_unlocked();
                let foreground = if unlocked && track_programs {
                    windows::foreground(&mut path_buffer)
                } else {
                    None
                };
                let last_input = if unlocked && track_idle {
                    windows::last_input(now)
                } else {
                    None
                };
                {
                    let Ok(mut tracker) = state.tracker.lock() else {
                        return;
                    };
                    tracker.sample(now, foreground);
                    if !tracker.idle.is_empty() {
                        for idle in &mut tracker.idle {
                            idle.sample(now, last_input);
                        }
                    }
                }
                std::thread::sleep(std::time::Duration::from_millis(250));
            }
        });
    }
    #[cfg(not(windows))]
    let _ = app;
}

#[cfg(windows)]
mod windows {
    use super::{Program, WatchedProcess};
    use std::collections::HashSet;
    use std::io;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows_sys::core::BOOL;
    use windows_sys::Win32::{
        Foundation::{CloseHandle, ERROR_NO_MORE_FILES, HWND, INVALID_HANDLE_VALUE, LPARAM},
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
                TH32CS_SNAPPROCESS,
            },
            RemoteDesktop::ProcessIdToSessionId,
            StationsAndDesktops::{
                CloseDesktop, GetUserObjectInformationW, OpenInputDesktop, DESKTOP_READOBJECTS,
                UOI_NAME,
            },
            SystemInformation::GetTickCount,
            Threading::{
                OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
            },
        },
        UI::{
            Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO},
            WindowsAndMessaging::{
                EnumChildWindows, EnumWindows, GetForegroundWindow, GetWindowTextW,
                GetWindowThreadProcessId, IsWindowVisible,
            },
        },
    };

    // SAFETY: Caller ensures `buffer` is a valid writable UTF-16 scratch slice; Win32 handles opened
    // via `OpenProcess` are closed with `CloseHandle` before returning.
    unsafe fn executable_by_pid(pid: u32, buffer: &mut [u16]) -> Option<String> {
        if pid == 0 || pid == std::process::id() {
            return None;
        }
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let mut length = buffer.len() as u32;
        let result = QueryFullProcessImageNameW(process, 0, buffer.as_mut_ptr(), &mut length);
        CloseHandle(process);
        if result == 0 {
            return None;
        }
        let path = String::from_utf16_lossy(&buffer[..length as usize]);
        path.rsplit('\\')
            .next()
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    }

    struct UwpChildContext<'a> {
        host_pid: u32,
        buffer: &'a mut [u16],
        executable: Option<String>,
    }

    // SAFETY: Invoked by Win32 `EnumChildWindows` with a valid child `HWND` and `data` pointing
    // to a live `UwpChildContext` on the caller's stack for the duration of enumeration.
    unsafe extern "system" fn find_uwp_child(child: HWND, data: LPARAM) -> BOOL {
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            if data == 0 {
                return 0;
            }
            // SAFETY: `child` is provided by `EnumChildWindows` and `data` is the non-null pointer
            // to `UwpChildContext` alive on the current thread's stack in `executable()`.
            unsafe {
                let ctx = &mut *(data as *mut UwpChildContext<'_>);
                let mut child_pid = 0;
                GetWindowThreadProcessId(child, &mut child_pid);
                if child_pid != 0 && child_pid != ctx.host_pid {
                    if let Some(exe) = executable_by_pid(child_pid, ctx.buffer) {
                        if !exe.eq_ignore_ascii_case("ApplicationFrameHost.exe") {
                            ctx.executable = Some(exe);
                            return 0;
                        }
                    }
                }
                1
            }
        }))
        .unwrap_or(0)
    }

    // SAFETY: Caller supplies a non-null `HWND` obtained from Win32 window queries and a valid
    // mutable UTF-16 buffer; `ctx` stays alive on the stack for the synchronous `EnumChildWindows` call.
    unsafe fn executable(window: HWND, buffer: &mut [u16]) -> Option<String> {
        let mut pid = 0;
        GetWindowThreadProcessId(window, &mut pid);
        let exe = executable_by_pid(pid, buffer)?;
        if exe.eq_ignore_ascii_case("ApplicationFrameHost.exe") {
            let mut ctx = UwpChildContext {
                host_pid: pid,
                buffer,
                executable: None,
            };
            EnumChildWindows(window, Some(find_uwp_child), &mut ctx as *mut _ as LPARAM);
            if let Some(uwp_exe) = ctx.executable {
                return Some(uwp_exe);
            }
        }
        Some(exe)
    }

    pub fn find_watched_processes(programs: &[String]) -> io::Result<Vec<WatchedProcess>> {
        let names: HashSet<_> = programs
            .iter()
            .map(|name| name.to_ascii_lowercase())
            .collect();
        let mut matches = Vec::new();
        if names.is_empty() {
            return Ok(matches);
        }
        // SAFETY: `CreateToolhelp32Snapshot` returns a valid handle checked against `INVALID_HANDLE_VALUE`,
        // immediately wrapped in `OwnedHandle`; `entry.dwSize` is initialized before `Process32FirstW`/`NextW`.
        unsafe {
            let mut own_session = 0;
            if ProcessIdToSessionId(std::process::id(), &mut own_session) == 0 {
                return Err(io::Error::last_os_error());
            }
            let handle = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if handle == INVALID_HANDLE_VALUE {
                return Err(io::Error::last_os_error());
            }
            let snapshot = OwnedHandle::from_raw_handle(handle);
            let mut entry = PROCESSENTRY32W {
                dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
                ..Default::default()
            };
            let mut found = Process32FirstW(snapshot.as_raw_handle(), &mut entry);
            while found != 0 {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let executable = String::from_utf16_lossy(&entry.szExeFile[..len]);
                let mut session = 0;
                if names.contains(&executable.to_ascii_lowercase())
                    && entry.th32ProcessID != std::process::id()
                    && ProcessIdToSessionId(entry.th32ProcessID, &mut session) != 0
                    && session == own_session
                {
                    matches.push(WatchedProcess {
                        executable,
                        pid: entry.th32ProcessID,
                    });
                }
                found = Process32NextW(snapshot.as_raw_handle(), &mut entry);
            }
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(ERROR_NO_MORE_FILES as i32) {
                return Err(error);
            }
        }
        Ok(matches)
    }

    pub fn desktop_unlocked() -> bool {
        // SAFETY: `OpenInputDesktop` handle is checked for null and closed with `CloseDesktop`;
        // `name` buffer length matches `size_of_val(&name)` passed to `GetUserObjectInformationW`.
        unsafe {
            // A lock screen or secure desktop must never keep the old app active.
            let desktop = OpenInputDesktop(0, 0, DESKTOP_READOBJECTS);
            if desktop.is_null() {
                return false;
            }
            let mut name = [0u16; 128];
            let mut needed = 0;
            let result = GetUserObjectInformationW(
                desktop,
                UOI_NAME,
                name.as_mut_ptr().cast(),
                std::mem::size_of_val(&name) as u32,
                &mut needed,
            );
            CloseDesktop(desktop);
            let length = name.iter().position(|c| *c == 0).unwrap_or(name.len());
            result != 0 && String::from_utf16_lossy(&name[..length]).eq_ignore_ascii_case("default")
        }
    }

    pub fn last_input(now: u64) -> Option<u64> {
        // SAFETY: `LASTINPUTINFO.cbSize` is initialized to the exact struct size before `GetLastInputInfo`.
        unsafe {
            let mut input = LASTINPUTINFO {
                cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
                dwTime: 0,
            };
            if GetLastInputInfo(&mut input) == 0 {
                return None;
            }
            Some(super::last_input_from_ticks(
                now,
                GetTickCount(),
                input.dwTime,
            ))
        }
    }

    pub fn foreground(buffer: &mut [u16]) -> Option<String> {
        // SAFETY: `GetForegroundWindow` returns either null or a valid `HWND`, checked before calling `executable`.
        unsafe {
            let window = GetForegroundWindow();
            if window.is_null() {
                None
            } else {
                executable(window, buffer)
            }
        }
    }

    struct ListContext {
        programs: Vec<Program>,
        buffer: Vec<u16>,
    }

    // SAFETY: Invoked by Win32 `EnumWindows` with a valid top-level `HWND` and `data` pointing
    // to a live `ListContext` on the caller's stack for the duration of enumeration.
    unsafe extern "system" fn visit(window: HWND, data: LPARAM) -> BOOL {
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            if data == 0 {
                return 0;
            }
            // SAFETY: `window` is supplied by `EnumWindows` and `data` is the non-null pointer
            // to `ListContext` alive on the current thread's stack in `list()`.
            unsafe {
                if IsWindowVisible(window) == 0 {
                    return 1;
                }
                let mut text = [0u16; 512];
                let length = GetWindowTextW(window, text.as_mut_ptr(), text.len() as i32);
                if length <= 0 {
                    return 1;
                }
                let ctx = &mut *(data as *mut ListContext);
                if let Some(executable) = executable(window, &mut ctx.buffer) {
                    if !ctx
                        .programs
                        .iter()
                        .any(|p| p.executable.eq_ignore_ascii_case(&executable))
                    {
                        ctx.programs.push(Program {
                            executable,
                            title: String::from_utf16_lossy(&text[..length as usize]),
                        });
                    }
                }
                1
            }
        }))
        .unwrap_or(0)
    }

    pub fn list() -> Result<Vec<Program>, String> {
        let mut ctx = ListContext {
            programs: Vec::new(),
            buffer: vec![0u16; 32_768],
        };
        // SAFETY: `EnumWindows` is synchronous on this thread, so `&mut ctx` remains uniquely
        // borrowed and valid for every invocation of `visit`.
        if unsafe { EnumWindows(Some(visit), &mut ctx as *mut _ as LPARAM) } == 0 {
            return Err("실행 중인 프로그램을 읽지 못했어요. 새로고침하거나 실행 파일 이름을 직접 입력해 주세요.".into());
        }
        ctx.programs.sort_by_key(|p| p.executable.to_lowercase());
        Ok(ctx.programs)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn idle_stops_at_deadline_and_resumes_at_new_input_without_filling_gap() {
        let mut idle = IdleTracker {
            timeout_ms: 1_000,
            ..Default::default()
        };
        idle.sample(1_000, Some(900));
        idle.sample(1_750, Some(900));
        assert!(idle.active);
        idle.sample(2_000, Some(900));
        assert!(!idle.active);
        idle.sample(2_250, Some(2_100));
        assert!(idle.active);
        idle.sample(2_500, Some(2_400));
        assert_eq!(
            idle.segments.into_iter().collect::<Vec<_>>(),
            vec![
                WorkInterval {
                    start: 1_000,
                    end: 1_900
                },
                WorkInterval {
                    start: 2_100,
                    end: 2_500
                },
            ]
        );
    }

    #[test]
    fn idle_thresholds_are_independent_and_exact_deadline_is_inactive() {
        let mut short = IdleTracker {
            timeout_ms: 1_000,
            ..Default::default()
        };
        let mut long = IdleTracker {
            timeout_ms: 2_000,
            ..Default::default()
        };
        for now in [1_000, 1_500, 2_000, 2_500] {
            short.sample(now, Some(1_000));
            long.sample(now, Some(1_000));
        }
        assert!(!short.active);
        assert!(long.active);
        assert_eq!(short.segments.back().unwrap().end, 2_000);
        assert_eq!(long.segments.back().unwrap().end, 2_500);
    }

    #[test]
    fn expired_input_timestamp_jitter_never_adds_idle_time() {
        let mut idle = IdleTracker {
            timeout_ms: 1_000,
            ..Default::default()
        };
        idle.sample(1_000, Some(900));
        idle.sample(1_750, Some(900));
        idle.sample(2_000, Some(900));
        let measured = idle.segments.clone();
        // Converting Windows uptime ticks to wall time can shift the estimated
        // timestamp even though GetLastInputInfo still reports the same input.
        for index in 1..=60 {
            idle.sample(
                2_000 + index * 250,
                Some([900, 907, 898, 901][index as usize % 4]),
            );
            assert!(!idle.active);
            assert_eq!(idle.segments, measured, "idle sample {index} added time");
        }
        idle.sample(17_250, Some(17_100));
        assert!(idle.active);
        assert_eq!(
            idle.segments.back(),
            Some(&WorkInterval {
                start: 17_100,
                end: 17_250
            })
        );
    }

    #[test]
    fn input_that_expires_between_samples_counts_only_until_its_deadline() {
        let mut idle = IdleTracker {
            timeout_ms: 1_000,
            ..Default::default()
        };
        idle.sample(2_000, Some(900));
        idle.sample(3_500, Some(2_100));
        assert!(!idle.active);
        assert_eq!(
            idle.segments.into_iter().collect::<Vec<_>>(),
            vec![WorkInterval {
                start: 2_100,
                end: 3_100
            }]
        );
    }

    #[test]
    fn idle_excludes_sleep_lock_failed_observations_and_clock_reversal() {
        let mut idle = IdleTracker {
            timeout_ms: 60_000,
            ..Default::default()
        };
        for (now, input) in [
            (1_000, Some(900)),
            (1_250, Some(900)),
            (1_500, None),
            (1_750, Some(1_700)),
            (2_000, Some(1_700)),
            (60_000, Some(59_900)),
            (60_250, Some(59_900)),
            (50_000, Some(49_900)),
        ] {
            idle.sample(now, input);
        }
        assert_eq!(
            idle.segments.into_iter().collect::<Vec<_>>(),
            vec![
                WorkInterval {
                    start: 1_000,
                    end: 1_250
                },
                WorkInterval {
                    start: 1_750,
                    end: 2_000
                },
                WorkInterval {
                    start: 60_000,
                    end: 60_250
                },
            ]
        );
    }

    #[test]
    fn multiple_programs_keep_separate_confirmed_intervals() {
        let mut tracker = Tracker {
            programs: vec!["Code.exe".into(), "Photoshop.exe".into()],
            ..Default::default()
        };
        tracker.sample(1000, Some("CODE.EXE".into()));
        tracker.sample(1250, Some("code.exe".into()));
        tracker.sample(1500, Some("Photoshop.exe".into()));
        tracker.sample(1750, Some("PHOTOSHOP.EXE".into()));
        tracker.sample(2000, Some("chrome.exe".into()));
        tracker.sample(2250, Some("chrome.exe".into()));
        assert!(tracker.executable.is_none());
        tracker.sample(2500, Some("Code.exe".into()));
        tracker.sample(2750, Some("Code.exe".into()));
        assert_eq!(
            tracker
                .segments
                .iter()
                .map(|s| (s.start, s.end))
                .collect::<Vec<_>>(),
            vec![(1000, 1250), (1500, 1750), (2500, 2750)]
        );
    }

    #[test]
    fn samples_only_confirmed_foreground_and_excludes_sleep() {
        let mut tracker = Tracker {
            programs: vec!["Code.exe".into()],
            ..Default::default()
        };
        tracker.sample(1000, Some("CODE.EXE".into()));
        tracker.sample(1250, Some("Code.exe".into()));
        tracker.sample(1500, Some("chrome.exe".into()));
        tracker.sample(1750, Some("Code.exe".into()));
        tracker.sample(2000, Some("Code.exe".into()));
        tracker.sample(60000, Some("Code.exe".into()));
        tracker.sample(60250, None);
        assert_eq!(
            tracker
                .segments
                .iter()
                .map(|s| (s.start, s.end))
                .collect::<Vec<_>>(),
            vec![(1000, 1250), (1750, 2000)]
        );
        assert!(tracker.executable.is_none());
    }

    #[test]
    fn tick_helper_handles_32bit_wrap_and_clamps_ahead_input_ticks() {
        let now = 1_700_000_000_000u64;
        // Normal elapsed interval
        assert_eq!(last_input_from_ticks(now, 10_000, 9_250), now - 750);
        // Normal 32-bit uptime wraparound across u32::MAX
        assert_eq!(last_input_from_ticks(now, 200, u32::MAX - 100), now - 301);
        // Input timestamp slightly ahead of GetTickCount clamps idle to 0 instead of ~49.7 days
        assert_eq!(last_input_from_ticks(now, 10_000, 10_016), now);
        assert_eq!(last_input_from_ticks(now, 10_000, 10_000 + 59_999), now);
        // Ahead across 32-bit wrap boundary
        assert_eq!(last_input_from_ticks(now, u32::MAX - 5, 10), now);
        // Ahead by 60_000ms (elapsed == u32::MAX - 59_999) is clamped to 0.
        assert_eq!(last_input_from_ticks(now, 0, 60_000), now);
        // Exact boundary (elapsed == u32::MAX - 60_000) is not treated as ahead.
        assert_eq!(
            last_input_from_ticks(now, 0, 60_001),
            now.saturating_sub((u32::MAX - 60_000) as u64)
        );
    }

    #[test]
    fn reconfigure_programs_preserves_retained_segments_executable_and_through() {
        let mut tracker = Tracker::default();
        tracker.reconfigure_programs(vec!["Code.exe".into()], 1_000);
        assert_eq!(tracker.through, 1_000);

        tracker.sample(1_250, Some("Code.exe".into()));
        tracker.sample(1_500, Some("Code.exe".into()));
        assert_eq!(tracker.segments.len(), 1);
        assert_eq!(tracker.executable.as_deref(), Some("Code.exe"));

        // Adding another watched project must not wipe Code.exe segments or current executable.
        tracker.reconfigure_programs(vec!["Code.exe".into(), "Photoshop.exe".into()], 9_999);
        assert_eq!(tracker.through, 1_500);
        assert_eq!(tracker.executable.as_deref(), Some("Code.exe"));
        assert_eq!(tracker.segments.len(), 1);

        // Seamless continuation without losing milliseconds between polls.
        tracker.sample(1_750, Some("Code.exe".into()));
        assert_eq!(tracker.segments.len(), 1);
        assert_eq!(
            (tracker.segments[0].start, tracker.segments[0].end),
            (1_250, 1_750)
        );

        // Sample Photoshop.exe too, then drop Code.exe: Photoshop.exe survives, Code.exe is removed.
        tracker.sample(2_000, Some("Photoshop.exe".into()));
        tracker.sample(2_250, Some("Photoshop.exe".into()));
        tracker.reconfigure_programs(vec!["Photoshop.exe".into()], 9_999);
        assert_eq!(tracker.through, 2_250);
        assert_eq!(tracker.executable.as_deref(), Some("Photoshop.exe"));
        assert_eq!(tracker.segments.len(), 1);
        assert_eq!(tracker.segments[0].executable, "Photoshop.exe");

        // Replacing Photoshop.exe with another app drops Photoshop.exe segments & executable, keeps through.
        tracker.reconfigure_programs(vec!["Blender.exe".into()], 9_999);
        assert_eq!(tracker.through, 2_250);
        assert!(tracker.executable.is_none());
        assert!(tracker.segments.is_empty());

        // Clearing all watched programs resets through.
        tracker.reconfigure_programs(vec![], 5_000);
        assert_eq!(tracker.through, 5_000);
        assert!(tracker.executable.is_none());
        assert!(tracker.segments.is_empty());
    }
}
