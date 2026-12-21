use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};

pub(super) const DEFAULT_TOGGLE: &str = "Ctrl+Alt+Space";
pub(super) const DEFAULT_MINI: &str = "Ctrl+Alt+M";

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Binding {
    pub shortcut: Shortcut,
    pub action: &'static str,
    pub label: String,
}

pub(super) fn parse_shortcut(raw: &str) -> Option<(Shortcut, String)> {
    let mut parts = raw.trim().split('+');
    let key = match parts.next_back()? {
        "ArrowUp" => "Up",
        "ArrowDown" => "Down",
        "ArrowLeft" => "Left",
        "ArrowRight" => "Right",
        key => key,
    };
    let code = match key {
        "A" => Code::KeyA,
        "B" => Code::KeyB,
        "C" => Code::KeyC,
        "D" => Code::KeyD,
        "E" => Code::KeyE,
        "F" => Code::KeyF,
        "G" => Code::KeyG,
        "H" => Code::KeyH,
        "I" => Code::KeyI,
        "J" => Code::KeyJ,
        "K" => Code::KeyK,
        "L" => Code::KeyL,
        "M" => Code::KeyM,
        "N" => Code::KeyN,
        "O" => Code::KeyO,
        "P" => Code::KeyP,
        "Q" => Code::KeyQ,
        "R" => Code::KeyR,
        "S" => Code::KeyS,
        "T" => Code::KeyT,
        "U" => Code::KeyU,
        "V" => Code::KeyV,
        "W" => Code::KeyW,
        "X" => Code::KeyX,
        "Y" => Code::KeyY,
        "Z" => Code::KeyZ,
        "0" => Code::Digit0,
        "1" => Code::Digit1,
        "2" => Code::Digit2,
        "3" => Code::Digit3,
        "4" => Code::Digit4,
        "5" => Code::Digit5,
        "6" => Code::Digit6,
        "7" => Code::Digit7,
        "8" => Code::Digit8,
        "9" => Code::Digit9,
        "F1" => Code::F1,
        "F2" => Code::F2,
        "F3" => Code::F3,
        "F4" => Code::F4,
        "F5" => Code::F5,
        "F6" => Code::F6,
        "F7" => Code::F7,
        "F8" => Code::F8,
        "F9" => Code::F9,
        "F10" => Code::F10,
        "F11" => Code::F11,
        "F12" => Code::F12,
        "Space" => Code::Space,
        "Up" => Code::ArrowUp,
        "Down" => Code::ArrowDown,
        "Left" => Code::ArrowLeft,
        "Right" => Code::ArrowRight,
        "Home" => Code::Home,
        "End" => Code::End,
        "PageUp" => Code::PageUp,
        "PageDown" => Code::PageDown,
        "Insert" => Code::Insert,
        "Delete" => Code::Delete,
        "Backspace" => Code::Backspace,
        "Enter" => Code::Enter,
        "-" => Code::Minus,
        "=" => Code::Equal,
        "[" => Code::BracketLeft,
        "]" => Code::BracketRight,
        ";" => Code::Semicolon,
        "'" => Code::Quote,
        "," => Code::Comma,
        "." => Code::Period,
        "/" => Code::Slash,
        "`" => Code::Backquote,
        "\\" => Code::Backslash,
        _ => return None,
    };

    let mut mods = Modifiers::empty();
    for part in parts {
        let flag = match part.to_ascii_lowercase().as_str() {
            "ctrl" | "control" => Modifiers::CONTROL,
            "alt" => Modifiers::ALT,
            "shift" => Modifiers::SHIFT,
            _ => return None,
        };
        if mods.contains(flag) {
            return None;
        }
        mods.insert(flag);
    }

    let ctrl_alt = Modifiers::CONTROL | Modifiers::ALT;
    // Only function keys in the allowlist start with F and have multiple characters.
    let function_key = key.starts_with('F') && key.len() > 1;
    if mods.is_empty()
        || (!function_key && !mods.intersects(ctrl_alt))
        || (code == Code::F4 && mods == Modifiers::ALT)
        || (code == Code::Delete && mods.contains(ctrl_alt))
    {
        return None;
    }

    let mut label = String::new();
    for (flag, prefix) in [
        (Modifiers::CONTROL, "Ctrl+"),
        (Modifiers::ALT, "Alt+"),
        (Modifiers::SHIFT, "Shift+"),
    ] {
        if mods.contains(flag) {
            label.push_str(prefix);
        }
    }
    label.push_str(key);
    Some((Shortcut::new(Some(mods), code), label))
}

pub(super) trait ShortcutBackend {
    fn is_registered(&self, shortcut: Shortcut) -> bool;
    fn register(&mut self, shortcut: Shortcut) -> Result<(), String>;
    fn unregister(&mut self, shortcut: Shortcut) -> Result<(), String>;
}

pub(super) struct TauriBackend<'a>(pub &'a tauri::AppHandle);

impl ShortcutBackend for TauriBackend<'_> {
    fn is_registered(&self, shortcut: Shortcut) -> bool {
        self.0.global_shortcut().is_registered(shortcut)
    }

    fn register(&mut self, shortcut: Shortcut) -> Result<(), String> {
        self.0
            .global_shortcut()
            .register(shortcut)
            .map_err(|e| e.to_string())
    }

    fn unregister(&mut self, shortcut: Shortcut) -> Result<(), String> {
        self.0
            .global_shortcut()
            .unregister(shortcut)
            .map_err(|e| e.to_string())
    }
}

fn already_registered(error: &str) -> bool {
    let message = error.to_ascii_lowercase();
    message.contains("already registered") || message.contains("os error 1409")
}

pub(super) fn configure_shortcuts(
    backend: &mut impl ShortcutBackend,
    active: &mut Vec<Binding>,
    enabled: bool,
    toggle: Option<&str>,
    mini: Option<&str>,
) -> Vec<String> {
    let mut desired = Vec::new();
    let mut invalid = Vec::new();
    let mut in_use = Vec::new();
    let mut register_failed = Vec::new();
    let mut unregister_failed = Vec::new();

    if enabled {
        for (action, input, default) in [
            ("toggle", toggle, DEFAULT_TOGGLE),
            ("mini", mini, DEFAULT_MINI),
        ] {
            let raw = input
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(default);
            match parse_shortcut(raw) {
                Some((shortcut, label)) => desired.push(Binding {
                    shortcut,
                    action,
                    label,
                }),
                None => invalid.push(raw.to_owned()),
            }
        }
        if desired.len() == 2 && desired[0].shortcut == desired[1].shortcut {
            return vec![crate::language::text(
                "같은 전역 단축키는 중복으로 설정할 수 없어요.",
            )];
        }
    }

    // Keep failed removals for routing and retry. Rebuild desired actions even on swaps.
    active.retain(|old| {
        if !desired.iter().any(|b| b.shortcut == old.shortcut)
            && backend.is_registered(old.shortcut)
            && backend.unregister(old.shortcut).is_err()
        {
            unregister_failed.push(old.label.clone());
            return true;
        }
        false
    });

    for binding in desired {
        let shortcut = binding.shortcut;
        if !backend.is_registered(shortcut) {
            let result = match backend.register(shortcut) {
                Err(error) if already_registered(&error) => {
                    // The plugin may have forgotten a hotkey still owned by our HWND.
                    let _ = backend.unregister(shortcut);
                    backend.register(shortcut)
                }
                result => result,
            };
            if let Err(error) = result {
                if already_registered(&error) {
                    in_use.push(binding.label);
                } else {
                    register_failed.push(binding.label);
                }
                continue;
            }
        }
        active.push(binding);
    }

    [
        (in_use, "{0} 단축키는 다른 프로그램에서 이미 사용 중이에요."),
        (invalid, "지원하지 않는 전역 단축키 조합이에요: {0}"),
        (register_failed, "{0} 전역 단축키를 등록하지 못했어요."),
        (unregister_failed, "{0} 전역 단축키를 해제하지 못했어요."),
    ]
    .into_iter()
    .filter(|(labels, _)| !labels.is_empty())
    .map(|(labels, template)| crate::language::text(template).replace("{0}", &labels.join(", ")))
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{HashSet, VecDeque};
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Barrier,
    };

    const BUSY: &str = "HotKey ALREADY registered: HotKey { key: KeyM }";
    const OS_BUSY: &str = "conflict (os error 1409)";
    const OTHER: &str = "access denied (os error 5)";

    #[derive(Default)]
    struct Fake {
        registered: HashSet<Shortcut>,
        results: VecDeque<Result<(), &'static str>>,
        calls: Vec<(&'static str, Shortcut)>,
        fail_disable: Option<Shortcut>,
    }

    impl ShortcutBackend for Fake {
        fn is_registered(&self, key: Shortcut) -> bool {
            self.registered.contains(&key)
        }

        fn register(&mut self, key: Shortcut) -> Result<(), String> {
            self.calls.push(("register", key));
            self.results.pop_front().unwrap_or(Ok(()))?;
            self.registered.insert(key);
            Ok(())
        }

        fn unregister(&mut self, key: Shortcut) -> Result<(), String> {
            self.calls.push(("unregister", key));
            if self.fail_disable == Some(key) {
                return Err(OTHER.into());
            }
            self.registered.remove(&key);
            Ok(())
        }
    }

    fn key(label: &str) -> Shortcut {
        parse_shortcut(label).unwrap().0
    }

    #[test]
    fn normalizes_supported_keys() {
        for (raw, canonical, code, mods) in [
            (
                "  sHift+Control+M ",
                "Ctrl+Shift+M",
                Code::KeyM,
                Modifiers::CONTROL | Modifiers::SHIFT,
            ),
            (
                "ALT+ctrl+ArrowUp",
                "Ctrl+Alt+Up",
                Code::ArrowUp,
                Modifiers::CONTROL | Modifiers::ALT,
            ),
            ("Alt+\\", "Alt+\\", Code::Backslash, Modifiers::ALT),
            ("Shift+F12", "Shift+F12", Code::F12, Modifiers::SHIFT),
            ("Ctrl+0", "Ctrl+0", Code::Digit0, Modifiers::CONTROL),
            (
                "Alt+Shift+F4",
                "Alt+Shift+F4",
                Code::F4,
                Modifiers::ALT | Modifiers::SHIFT,
            ),
        ] {
            assert_eq!(
                parse_shortcut(raw),
                Some((Shortcut::new(Some(mods), code), canonical.into()))
            );
        }
    }

    #[test]
    fn rejects_malformed_and_reserved_keys() {
        for raw in [
            "",
            "Shift+A",
            "Shift+F",
            "Space",
            "F1",
            "Alt+F4",
            "Ctrl+Alt+Delete",
            "Alt+Shift+Ctrl+Delete",
            "Ctrl+Unknown",
            "Ctrl+m",
            "Ctrl+ F1",
            "Ctrl++A",
            "Ctrl+Control+A",
            "Alt+A+B",
            "Ctrl+F13",
            "Ctrl+",
            "Meta+M",
        ] {
            assert_eq!(parse_shortcut(raw), None, "{raw}");
        }
    }

    #[test]
    fn changing_mini_only_updates_that_key() {
        let mut fake = Fake::default();
        let state = crate::NativeIntegrationState::default();
        let custom = "Ctrl+Shift+M";
        {
            let mut active = state.active_shortcuts.lock().unwrap();
            assert!(configure_shortcuts(&mut fake, &mut active, true, None, None).is_empty());
            fake.calls.clear();
            assert!(
                configure_shortcuts(&mut fake, &mut active, true, Some(" "), Some(custom))
                    .is_empty()
            );
        }
        assert_eq!(
            fake.calls,
            [("unregister", key(DEFAULT_MINI)), ("register", key(custom))]
        );
        assert_eq!(state.shortcut_action(&key(custom)), Some("mini"));
        assert_eq!(state.shortcut_action(&key(DEFAULT_MINI)), None);
        assert_eq!(state.shortcut_action(&key(DEFAULT_TOGGLE)), Some("toggle"));
    }

    #[test]
    fn swapping_only_changes_actions() {
        let mut fake = Fake::default();
        let state = crate::NativeIntegrationState::default();
        {
            let mut active = state.active_shortcuts.lock().unwrap();
            assert!(configure_shortcuts(&mut fake, &mut active, true, None, None).is_empty());
            fake.calls.clear();
            assert!(configure_shortcuts(
                &mut fake,
                &mut active,
                true,
                Some(DEFAULT_MINI),
                Some(DEFAULT_TOGGLE)
            )
            .is_empty());
        }
        assert!(fake.calls.is_empty());
        assert_eq!(state.shortcut_action(&key(DEFAULT_MINI)), Some("toggle"));
        assert_eq!(state.shortcut_action(&key(DEFAULT_TOGGLE)), Some("mini"));
    }

    #[test]
    fn duplicates_preserve_active_until_disabled() {
        let mut fake = Fake::default();
        let mut active = Vec::new();
        assert!(configure_shortcuts(
            &mut fake,
            &mut active,
            true,
            Some("Alt+1"),
            Some("Shift+F2")
        )
        .is_empty());
        let before = active.clone();
        fake.calls.clear();
        assert_eq!(
            configure_shortcuts(
                &mut fake,
                &mut active,
                true,
                Some("Control+ArrowUp"),
                Some("Ctrl+Up")
            ),
            ["같은 전역 단축키는 중복으로 설정할 수 없어요."]
        );
        assert_eq!(active, before);
        assert!(fake.calls.is_empty());
        assert!(configure_shortcuts(
            &mut fake,
            &mut active,
            false,
            Some("Ctrl+A"),
            Some("Ctrl+A")
        )
        .is_empty());
        assert_eq!(
            fake.calls,
            [
                ("unregister", key("Alt+1")),
                ("unregister", key("Shift+F2"))
            ]
        );
        assert!(active.is_empty());
        assert!(fake.registered.is_empty());
    }

    #[test]
    fn invalid_toggle_does_not_block_mini() {
        let mut fake = Fake::default();
        let mut active = Vec::new();
        assert_eq!(
            configure_shortcuts(
                &mut fake,
                &mut active,
                true,
                Some(" Shift+A "),
                Some("Alt+2")
            ),
            ["지원하지 않는 전역 단축키 조합이에요: Shift+A"]
        );
        assert_eq!(fake.registered, HashSet::from([key("Alt+2")]));
        assert_eq!(active.len(), 1);
        assert_eq!(active[0].action, "mini");
    }

    #[test]
    fn repeated_enable_is_idle() {
        let mut fake = Fake::default();
        let mut active = Vec::new();
        assert!(configure_shortcuts(&mut fake, &mut active, true, None, None).is_empty());
        assert_eq!(fake.registered.len(), 2);
        fake.calls.clear();
        assert!(configure_shortcuts(&mut fake, &mut active, true, None, None).is_empty());
        assert!(fake.calls.is_empty());
    }

    #[test]
    fn stale_registration_recovers_once() {
        let [space, m] = [DEFAULT_TOGGLE, DEFAULT_MINI].map(key);
        let mut fake = Fake::default();
        let mut active = Vec::new();
        fake.results.push_back(Err(OS_BUSY));
        assert!(configure_shortcuts(&mut fake, &mut active, true, None, None).is_empty());
        assert_eq!(
            fake.calls,
            [
                ("register", space),
                ("unregister", space),
                ("register", space),
                ("register", m)
            ]
        );
    }

    #[test]
    fn external_conflict_preserves_space() {
        let [space, m] = [DEFAULT_TOGGLE, DEFAULT_MINI].map(key);
        let mut fake = Fake::default();
        let mut active = Vec::new();
        fake.results.extend([Ok(()), Err(BUSY), Err(BUSY)]);
        fake.fail_disable = Some(m);
        let errors = configure_shortcuts(&mut fake, &mut active, true, None, None);
        assert_eq!(fake.registered, HashSet::from([space]));
        assert_eq!(
            errors,
            ["Ctrl+Alt+M 단축키는 다른 프로그램에서 이미 사용 중이에요."]
        );
        assert!(!errors[0].contains("HotKey {"));
        assert_eq!(fake.calls.len(), 4);
    }

    #[test]
    fn conflicts_are_grouped() {
        let mut fake = Fake::default();
        let mut active = Vec::new();
        fake.results.extend([Err(OS_BUSY); 4]);
        assert_eq!(
            configure_shortcuts(&mut fake, &mut active, true, None, None),
            ["Ctrl+Alt+Space, Ctrl+Alt+M 단축키는 다른 프로그램에서 이미 사용 중이에요."]
        );
    }

    #[test]
    fn disable_continues_after_failure_and_skips_absent_keys() {
        let [space, m] = [DEFAULT_TOGGLE, DEFAULT_MINI].map(key);
        let mut fake = Fake::default();
        let mut active = Vec::new();
        assert!(configure_shortcuts(&mut fake, &mut active, true, None, None).is_empty());
        fake.calls.clear();
        fake.fail_disable = Some(space);
        assert_eq!(
            configure_shortcuts(&mut fake, &mut active, false, None, None),
            ["Ctrl+Alt+Space 전역 단축키를 해제하지 못했어요."]
        );
        assert_eq!(fake.calls, [("unregister", space), ("unregister", m)]);
        fake.calls.clear();
        assert_eq!(active.len(), 1);
        assert_eq!(active[0].shortcut, space);
        fake.fail_disable = None;
        assert!(configure_shortcuts(&mut fake, &mut active, false, None, None).is_empty());
        assert_eq!(fake.calls, [("unregister", space)]);
        assert!(active.is_empty());
    }

    #[test]
    fn generic_failure_is_sanitized_and_conflicts_come_first() {
        let mut fake = Fake::default();
        let mut active = Vec::new();
        fake.results.extend([Err(OTHER), Err(BUSY), Err(OS_BUSY)]);
        assert_eq!(
            configure_shortcuts(&mut fake, &mut active, true, None, None),
            [
                "Ctrl+Alt+M 단축키는 다른 프로그램에서 이미 사용 중이에요.",
                "Ctrl+Alt+Space 전역 단축키를 등록하지 못했어요.",
            ]
        );
        assert_eq!(fake.calls.len(), 4);
    }

    #[test]
    fn retry_reports_final_failure() {
        let mut fake = Fake::default();
        let mut active = Vec::new();
        fake.results.extend([Err(BUSY), Err(OTHER)]);
        assert_eq!(
            configure_shortcuts(&mut fake, &mut active, true, None, None),
            ["Ctrl+Alt+Space 전역 단축키를 등록하지 못했어요."]
        );
        assert!(fake.is_registered(key(DEFAULT_MINI)));
    }

    #[test]
    fn concurrent_updates_are_serialized() {
        let state = crate::NativeIntegrationState::default();
        let start = Barrier::new(8);
        let active = AtomicUsize::new(0);
        std::thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| {
                    start.wait();
                    state.apply_shortcuts(|| {
                        assert_eq!(active.fetch_add(1, Ordering::SeqCst), 0);
                        std::thread::sleep(std::time::Duration::from_millis(2));
                        active.fetch_sub(1, Ordering::SeqCst);
                        vec!["updated".into()]
                    });
                });
            }
        });
        assert_eq!(*state.errors.lock().unwrap(), ["updated"]);
    }
}
