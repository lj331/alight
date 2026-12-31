use crate::hotkey::HotkeyManager;
use crate::logger;
use crate::scanner;
use crate::settings;
use crate::stats;
use crate::window;
use crate::{AppsState, SettingsState};
use serde_json::{json, Value};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

pub fn build_tray_menu_info(app: &AppHandle) -> Value {
    let (toggle_hotkey, theme_mode) = app
        .try_state::<SettingsState>()
        .and_then(|s| {
            s.settings.read().ok().map(|g| {
                (
                    g.core.general.toggle_hotkey.clone(),
                    g.core.appearance.theme_mode.clone(),
                )
            })
        })
        .unwrap_or_else(|| ("Alt+Space".to_string(), "system".to_string()));
    let memory_mb = stats::get_process_memory_mb();
    let is_dark = window::current_effective_is_dark(app);
    let available_update_version = crate::updater::get_available_update_for_tray(app);
    json!({
        "version": env!("CARGO_PKG_VERSION"),
        "toggleHotkey": toggle_hotkey,
        "memoryMb": memory_mb,
        "isDark": is_dark,
        "themeMode": theme_mode,
        "availableUpdateVersion": available_update_version
    })
}

pub async fn execute_tray_action(app: AppHandle, action: String) -> Result<(), String> {
    window::hide_tray_menu(&app);

    match action.as_str() {
        "show" => {
            window::show_main_window(&app);
        }
        "preferences" => {
            window::open_settings_window(&app, None)?;
        }
        "hotkeys" => {
            window::open_settings_window(&app, Some("core:hotkeys".into()))?;
        }
        "diagnostics" => {
            window::open_settings_window(&app, Some("core:diagnostics".into()))?;
        }
        "rescan" => {
            let handle = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let custom_dirs = handle
                    .try_state::<SettingsState>()
                    .and_then(|s| s.settings.read().ok().map(|g| crate::extract_custom_app_dirs(&g)))
                    .unwrap_or_default();
                let apps = scanner::scan_start_menu_apps_with_dirs(&custom_dirs);
                let count = apps.len();
                if let Some(state) = handle.try_state::<AppsState>() {
                    if let Ok(mut guard) = state.apps.write() {
                        *guard = apps;
                    }
                }
                let _ = handle.emit(
                    "launcher://apps-indexed",
                    json!({ "count": count, "manual": true }),
                );
            });
        }
        "open-logs" => {
            if let Some(dir) = logger::log_dir() {
                scanner::open_path_in_explorer(&dir)?;
            }
        }
        "open-config" => {
            let dir = settings::config_dir(&app)?;
            scanner::open_path_in_explorer(&dir)?;
        }
        "quit" => {
            logger::info("tray", "quit requested");
            crate::tailremote_viewer::shutdown_all(&app);
            crate::bridges::kill_all_shell_streams(&app);
            crate::bridges::cancel_tools3000_searches(&app);
            crate::backup::maybe_backup_on_exit(&app);
            crate::signal_single_instance_shutdown();
            if let Some(hk) = app.try_state::<HotkeyManager>() {
                hk.shutdown();
            }
            app.exit(0);
        }
        _ => {}
    }

    Ok(())
}

pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let mut builder = TrayIconBuilder::with_id("alight-tray")
        .tooltip("Alight — 命令中枢")
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } => {
                let handle = tray.app_handle();
                window::hide_tray_menu(handle);
                window::toggle_main_window(handle);
            }
            TrayIconEvent::Click {
                button: MouseButton::Right,
                button_state: MouseButtonState::Up,
                ..
            } => {
                // Spawn async task so WebviewWindowBuilder::build() never deadlocks tray UI pump
                let handle = tray.app_handle().clone();
                tauri::async_runtime::spawn(async move {
                    let payload = build_tray_menu_info(&handle);
                    if let Err(e) = window::open_tray_menu(&handle, payload) {
                        logger::error("tray", &format!("open_tray_menu failed: {e}"));
                    }
                });
            }
            _ => {}
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    builder.build(app)?;
    Ok(())
}
