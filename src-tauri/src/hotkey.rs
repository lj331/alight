use crate::scanner;
use crate::settings::{EffectiveHotkey, HotkeyMutationResult};
use crate::usage;
use crate::window;
use crate::{AppsState, SettingsState};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{mpsc, Arc, Mutex, RwLock};
use std::thread;
use tauri::{AppHandle, Manager};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    RegisterHotKey, UnregisterHotKey, HOT_KEY_MODIFIERS, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT,
    MOD_SHIFT, MOD_WIN,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetMessageW, PeekMessageW, PostThreadMessageW, MSG, PM_NOREMOVE, WM_APP, WM_HOTKEY, WM_QUIT,
};

const WM_APP_CMD: u32 = WM_APP + 42;

enum HotkeyCommand {
    ApplyBindings {
        bindings: Vec<EffectiveHotkey>,
        allow_partial: bool,
        strict_ids: HashSet<String>,
        reply: mpsc::Sender<HotkeyMutationResult>,
    },
    SetPaused(bool),
    Shutdown,
}

#[derive(Clone)]
pub struct HotkeyManager {
    thread_id: u32,
    queue: Arc<Mutex<VecDeque<HotkeyCommand>>>,
    pub startup_warning: Arc<RwLock<Option<String>>>,
    pub conflict_ids: Arc<RwLock<Vec<String>>>,
}

pub(crate) fn parse_accelerator(accel: &str) -> Option<(HOT_KEY_MODIFIERS, u32)> {
    let parts: Vec<&str> = accel
        .split('+')
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    if parts.is_empty() {
        return None;
    }

    let mut mods = MOD_NOREPEAT;
    let mut key_part: Option<&str> = None;

    for p in parts {
        match p.to_ascii_lowercase().as_str() {
            "ctrl" | "control" => mods |= MOD_CONTROL,
            "alt" | "option" => mods |= MOD_ALT,
            "shift" => mods |= MOD_SHIFT,
            "win" | "meta" | "super" | "cmd" => mods |= MOD_WIN,
            _ => {
                if key_part.is_some() {
                    return None;
                }
                key_part = Some(p);
            }
        }
    }

    let vk = match key_part?.to_ascii_lowercase().as_str() {
        "space" => 0x20,
        "enter" | "return" => 0x0D,
        "tab" => 0x09,
        "esc" | "escape" => 0x1B,
        "backspace" => 0x08,
        "delete" | "del" => 0x2E,
        "insert" | "ins" => 0x2D,
        "home" => 0x24,
        "end" => 0x23,
        "pageup" => 0x21,
        "pagedown" => 0x22,
        "up" => 0x26,
        "down" => 0x28,
        "left" => 0x25,
        "right" => 0x27,
        ";" | "semicolon" => 0xBA,
        "=" | "equal" => 0xBB,
        "," | "comma" => 0xBC,
        "-" | "minus" => 0xBD,
        "." | "period" => 0xBE,
        "/" | "slash" => 0xBF,
        "`" | "backquote" => 0xC0,
        "[" | "bracketleft" => 0xDB,
        "\\" | "backslash" => 0xDC,
        "]" | "bracketright" => 0xDD,
        "'" | "quote" => 0xDE,
        s if s.len() == 1 => {
            let b = s.as_bytes()[0];
            if b.is_ascii_lowercase() {
                b.to_ascii_uppercase() as u32
            } else if b.is_ascii_digit() {
                b as u32
            } else {
                return None;
            }
        }
        s if s.starts_with('f') => {
            let num: u32 = s[1..].parse().ok()?;
            if (1..=12).contains(&num) {
                0x70 + (num - 1)
            } else {
                return None;
            }
        }
        _ => return None,
    };

    Some((mods, vk))
}

fn unregister_all(registered: &mut HashMap<i32, EffectiveHotkey>) {
    for id in registered.keys() {
        unsafe {
            let _ = UnregisterHotKey(None, *id);
        }
    }
    registered.clear();
}

fn try_register_bindings(
    bindings: &[EffectiveHotkey],
    allow_partial: bool,
    strict_ids: &HashSet<String>,
    prev_conflict_ids: &[String],
) -> Result<(HashMap<i32, EffectiveHotkey>, Vec<String>, Vec<String>), HotkeyMutationResult> {
    let mut map = HashMap::new();
    let mut conflict_labels = Vec::new();
    let mut conflict_ids = Vec::new();
    let mut next_id = 1i32;

    for b in bindings {
        let is_strict = !allow_partial && (strict_ids.is_empty() || strict_ids.contains(&b.id));
        let Some((mods, vk)) = parse_accelerator(&b.accelerator) else {
            if !is_strict {
                conflict_labels.push(format!("「{}」({}) 无法解析", b.label, b.accelerator));
                conflict_ids.push(b.id.clone());
                continue;
            }
            unregister_all(&mut map);
            return Err(HotkeyMutationResult::fail(
                "invalid",
                format!("无法识别快捷键「{}」。", b.accelerator),
                None,
                prev_conflict_ids.to_vec(),
            ));
        };

        let ok = unsafe { RegisterHotKey(None, next_id, mods, vk).is_ok() };
        if ok {
            map.insert(next_id, b.clone());
            next_id += 1;
        } else if !is_strict {
            conflict_labels.push(format!("{}（{}）", b.label, b.accelerator));
            conflict_ids.push(b.id.clone());
        } else {
            unregister_all(&mut map);
            return Err(HotkeyMutationResult::fail(
                "occupied",
                format!(
                    "快捷键「{}」已被其他程序（如 Raycast）占用，已保留原有热键。",
                    b.accelerator
                ),
                None,
                prev_conflict_ids.to_vec(),
            ));
        }
    }

    Ok((map, conflict_labels, conflict_ids))
}

fn handle_hotkey_trigger(app: &AppHandle, binding: &EffectiveHotkey) {
    match binding.id.as_str() {
        "core.toggle" => window::toggle_main_window(app),
        id if id.starts_with("mod-app-launcher.") => {
            let configured_path = app.try_state::<SettingsState>().and_then(|state| {
                let settings = state.settings.read().ok()?;
                let shortcuts = settings
                    .modules
                    .get("mod-app-launcher")?
                    .config
                    .get("shortcuts")?
                    .as_array()?;
                shortcuts.iter().find_map(|item| {
                    if item.get("id").and_then(|v| v.as_str()) == Some(id) {
                        item.get("appPath")
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(|s| s.to_string())
                    } else {
                        None
                    }
                })
            });

            if let Some(app_path) = configured_path {
                let app_handle = app.clone();
                let id_owned = id.to_string();
                std::thread::spawn(move || match scanner::launch_lnk_path(&app_path) {
                    Ok(()) => usage::record_app_launch(&app_handle, &app_path),
                    Err(e) => crate::logger::error(
                        "hotkey",
                        &format!("app shortcut {id_owned} launch failed: {e}"),
                    ),
                });
            } else if id == "mod-app-launcher.wechat" {
                let found_path = app.try_state::<AppsState>().and_then(|state| {
                    let apps = state.apps.read().ok()?;
                    apps.iter()
                        .find(|a| {
                            let lower = a.name.to_lowercase();
                            (lower.contains("微信") && !lower.contains("企业微信"))
                                || lower.contains("wechat")
                        })
                        .or_else(|| apps.iter().find(|a| a.name.contains("微信")))
                        .map(|a| a.path.clone())
                });
                if let Some(path) = found_path {
                    let app_handle = app.clone();
                    std::thread::spawn(move || match scanner::launch_lnk_path(&path) {
                        Ok(()) => usage::record_app_launch(&app_handle, &path),
                        Err(e) => {
                            crate::logger::error("hotkey", &format!("wechat hotkey launch failed: {e}"));
                        }
                    });
                } else {
                    window::dispatch_main_action(app, true, Some("wechat".into()), None);
                }
            } else {
                crate::logger::warn("hotkey", &format!("app shortcut {id} has empty appPath"));
                window::show_main_window(app);
            }
        }
        "mod-system-actions.lock" | "mod-system-actions.mute" | "mod-system-actions.logs" => {
            let action = binding
                .id
                .strip_prefix("mod-system-actions.")
                .unwrap_or("")
                .to_string();
            let app_handle = app.clone();
            std::thread::spawn(move || {
                match crate::bridges::run_system_action(&app_handle, &action) {
                    Ok(msg) => {
                        if action == "mute" {
                            crate::hud::show(&app_handle, &msg, crate::hud::HudKind::Info);
                        }
                    }
                    Err(e) => {
                        crate::logger::error(
                            "hotkey",
                            &format!("system action {action} failed: {e}"),
                        );
                        crate::hud::show(&app_handle, &e, crate::hud::HudKind::Warn);
                    }
                }
            });
        }
        "bridge-tailremote.toggle"
        | "bridge-tailremote.direct"
        | "bridge-tailremote.panel"
        | "bridge-mi-hyperconnect.send"
        | "bridge-mi-hyperconnect.toggle"
        | "bridge-mi-hyperconnect.receive_dir"
        | "bridge-mi-hyperconnect.settings" => {
            let id = binding.id.clone();
            let app_handle = app.clone();
            std::thread::spawn(move || {
                let res: Result<Option<String>, String> = match id.as_str() {
                    "bridge-tailremote.toggle" => {
                        crate::bridges::tailremote_toggle_host(&app_handle)
                            .map(|r| Some(r.message))
                    }
                    "bridge-tailremote.direct" => {
                        crate::bridges::tailremote_toggle_direct(&app_handle)
                            .map(|r| Some(r.message))
                    }
                    "bridge-tailremote.panel" => {
                        crate::bridges::open_tailremote_ui(&app_handle).map(|_| None)
                    }
                    "bridge-mi-hyperconnect.send" => {
                        crate::bridges::mi_hyperconnect_send_ui(&app_handle, None)
                            .map(|r| Some(r.message))
                    }
                    "bridge-mi-hyperconnect.toggle" => {
                        crate::bridges::mi_hyperconnect_toggle_auto(&app_handle)
                            .map(|r| Some(r.message))
                    }
                    "bridge-mi-hyperconnect.receive_dir" => {
                        crate::bridges::mi_hyperconnect_open_receive_dir(&app_handle).map(|_| None)
                    }
                    "bridge-mi-hyperconnect.settings" => {
                        crate::bridges::mi_hyperconnect_open_settings(&app_handle).map(|_| None)
                    }
                    _ => Ok(None),
                };
                match res {
                    Ok(Some(msg)) => crate::hud::show(&app_handle, &msg, crate::hud::HudKind::Success),
                    Ok(None) => {}
                    Err(e) => {
                        crate::logger::error("hotkey", &format!("bridge hotkey {id} failed: {e}"));
                        crate::hud::show(&app_handle, &e, crate::hud::HudKind::Warn);
                    }
                }
            });
        }
        other_id => {
            let needs_ui = other_id.starts_with("mod-web-search.")
                || other_id.starts_with("mod-run.")
                || (other_id.starts_with("mod-private-vault.")
                    && other_id != "mod-private-vault.lock")
                || other_id.starts_with("mod-clash-rules.")
                || other_id.starts_with("bridge-arke.")
                || other_id.starts_with("bridge-tools3000.")
                || other_id.starts_with("bridge-argus.")
                || other_id.starts_with("bridge-tailremote.")
                || other_id.starts_with("bridge-mi-hyperconnect.")
                || other_id == "mod-system-actions.sleep"
                || other_id == "mod-system-actions.trash";
            window::dispatch_main_action(app, needs_ui, None, Some(other_id.to_string()));
        }
    }
}

impl HotkeyManager {
    pub fn start(app: AppHandle, initial_bindings: Vec<EffectiveHotkey>) -> Self {
        let queue: Arc<Mutex<VecDeque<HotkeyCommand>>> = Arc::new(Mutex::new(VecDeque::new()));
        let startup_warning: Arc<RwLock<Option<String>>> = Arc::new(RwLock::new(None));
        let conflict_ids: Arc<RwLock<Vec<String>>> = Arc::new(RwLock::new(Vec::new()));
        let (ready_tx, ready_rx) = mpsc::channel::<u32>();

        let q_clone = Arc::clone(&queue);
        let warn_clone = Arc::clone(&startup_warning);
        let conflicts_clone = Arc::clone(&conflict_ids);

        thread::spawn(move || {
            let thread_id = unsafe { windows::Win32::System::Threading::GetCurrentThreadId() };
            unsafe {
                let mut msg = MSG::default();
                let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE);
            }

            let mut active_bindings = initial_bindings;
            let empty_strict = HashSet::new();
            let mut registered = match try_register_bindings(
                &active_bindings,
                true,
                &empty_strict,
                &[],
            ) {
                Ok((map, conflict_labels, occ_ids)) => {
                    if !conflict_labels.is_empty() {
                        if let Ok(mut w) = warn_clone.write() {
                            *w = Some(format!(
                                "以下热键启动时已被其他程序占用：{}。可在「偏好设置 → 快捷键总览」中调整。",
                                conflict_labels.join("、")
                            ));
                        }
                    }
                    if let Ok(mut c) = conflicts_clone.write() {
                        *c = occ_ids;
                    }
                    map
                }
                Err(_) => HashMap::new(),
            };
            let mut paused = false;

            let _ = ready_tx.send(thread_id);

            unsafe {
                let mut msg = MSG::default();
                loop {
                    let ret = GetMessageW(&mut msg, None, 0, 0);
                    if ret.0 <= 0 {
                        break;
                    }
                    match msg.message {
                        WM_HOTKEY => {
                            let id = msg.wParam.0 as i32;
                            if let Some(binding) = registered.get(&id).cloned() {
                                handle_hotkey_trigger(&app, &binding);
                            }
                        }
                        WM_APP_CMD => {
                            let cmds: Vec<HotkeyCommand> = q_clone
                                .lock()
                                .map(|mut q| q.drain(..).collect())
                                .unwrap_or_default();
                            for cmd in cmds {
                                match cmd {
                                    HotkeyCommand::ApplyBindings {
                                        bindings,
                                        allow_partial,
                                        strict_ids,
                                        reply,
                                    } => {
                                        let prev_conflicts = conflicts_clone
                                            .read()
                                            .map(|g| g.clone())
                                            .unwrap_or_default();

                                        unregister_all(&mut registered);
                                        match try_register_bindings(
                                            &bindings,
                                            allow_partial,
                                            &strict_ids,
                                            &prev_conflicts,
                                        ) {
                                            Ok((new_map, conflict_labels, new_conflict_ids)) => {
                                                active_bindings = bindings;
                                                paused = false;
                                                registered = new_map;
                                                let warn_text = if conflict_labels.is_empty() {
                                                    None
                                                } else {
                                                    Some(format!(
                                                        "以下热键当前已被其他程序占用：{}。可在「快捷键总览」中调整。",
                                                        conflict_labels.join("、")
                                                    ))
                                                };
                                                if let Ok(mut w) = warn_clone.write() {
                                                    *w = warn_text.clone();
                                                }
                                                if let Ok(mut c) = conflicts_clone.write() {
                                                    *c = new_conflict_ids.clone();
                                                }
                                                let _ = reply.send(HotkeyMutationResult::success(
                                                    None,
                                                    new_conflict_ids,
                                                    warn_text,
                                                ));
                                            }
                                            Err(err) => {
                                                // Atomic rollback to previous bindings
                                                if !paused {
                                                    if let Ok((old_map, _, old_occ)) =
                                                        try_register_bindings(
                                                            &active_bindings,
                                                            true,
                                                            &empty_strict,
                                                            &prev_conflicts,
                                                        )
                                                    {
                                                        registered = old_map;
                                                        if let Ok(mut c) = conflicts_clone.write() {
                                                            *c = old_occ;
                                                        }
                                                    }
                                                }
                                                let _ = reply.send(err);
                                            }
                                        }
                                    }
                                    HotkeyCommand::SetPaused(should_pause) => {
                                        if should_pause && !paused {
                                            paused = true;
                                            unregister_all(&mut registered);
                                        } else if !should_pause && paused {
                                            paused = false;
                                            let prev_conflicts = conflicts_clone
                                                .read()
                                                .map(|g| g.clone())
                                                .unwrap_or_default();
                                            if let Ok((map, _, occ)) = try_register_bindings(
                                                &active_bindings,
                                                true,
                                                &empty_strict,
                                                &prev_conflicts,
                                            ) {
                                                registered = map;
                                                if let Ok(mut c) = conflicts_clone.write() {
                                                    *c = occ;
                                                }
                                            }
                                        }
                                    }
                                    HotkeyCommand::Shutdown => {
                                        unregister_all(&mut registered);
                                        return;
                                    }
                                }
                            }
                        }
                        WM_QUIT => break,
                        _ => {}
                    }
                }
            }

            unregister_all(&mut registered);
        });

        let thread_id = ready_rx.recv().unwrap_or(0);
        Self {
            thread_id,
            queue,
            startup_warning,
            conflict_ids,
        }
    }

    fn send(&self, cmd: HotkeyCommand) {
        if let Ok(mut q) = self.queue.lock() {
            q.push_back(cmd);
        }
        if self.thread_id != 0 {
            unsafe {
                let _ = PostThreadMessageW(
                    self.thread_id,
                    WM_APP_CMD,
                    windows::Win32::Foundation::WPARAM(0),
                    windows::Win32::Foundation::LPARAM(0),
                );
            }
        }
    }

    pub fn apply_effective_bindings(
        &self,
        bindings: Vec<EffectiveHotkey>,
        allow_partial: bool,
        strict_ids: HashSet<String>,
    ) -> HotkeyMutationResult {
        let (tx, rx) = mpsc::channel();
        self.send(HotkeyCommand::ApplyBindings {
            bindings,
            allow_partial,
            strict_ids,
            reply: tx,
        });
        rx.recv().unwrap_or_else(|_| {
            let conflicts = self
                .conflict_ids
                .read()
                .map(|g| g.clone())
                .unwrap_or_default();
            HotkeyMutationResult::fail("invalid", "热键管理线程无响应。".into(), None, conflicts)
        })
    }

    pub fn get_conflict_ids(&self) -> Vec<String> {
        self.conflict_ids
            .read()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn set_paused(&self, paused: bool) {
        self.send(HotkeyCommand::SetPaused(paused));
    }

    pub fn shutdown(&self) {
        self.send(HotkeyCommand::Shutdown);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_accelerator_cases() {
        assert_eq!(parse_accelerator("Alt+Space"), Some((MOD_NOREPEAT | MOD_ALT, 0x20)));
        assert_eq!(parse_accelerator("Alt+`"), Some((MOD_NOREPEAT | MOD_ALT, 0xC0)));
        assert_eq!(
            parse_accelerator("Alt+Backquote"),
            Some((MOD_NOREPEAT | MOD_ALT, 0xC0))
        );
        assert_eq!(
            parse_accelerator("Ctrl+Comma"),
            Some((MOD_NOREPEAT | MOD_CONTROL, 0xBC))
        );
        assert_eq!(
            parse_accelerator("Ctrl+Shift+;"),
            Some((MOD_NOREPEAT | MOD_CONTROL | MOD_SHIFT, 0xBA))
        );
        assert_eq!(parse_accelerator("Alt+F12"), Some((MOD_NOREPEAT | MOD_ALT, 0x7B)));
        assert_eq!(parse_accelerator("Alt+F13"), None);
        assert_eq!(parse_accelerator("Alt+A+B"), None);
        assert_eq!(parse_accelerator("Ctrl+Shift"), None);
        assert_eq!(parse_accelerator(""), None);
        assert_eq!(parse_accelerator("Alt+InvalidKey"), None);
    }
}
