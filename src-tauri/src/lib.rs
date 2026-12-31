mod backdrop_luma;
mod backup;
mod bluetooth;
mod bridges;
mod clash;
mod fx;
mod hotkey;
mod hud;
mod logger;
mod recent_files;
mod scanner;
mod settings;
mod stats;
mod tailremote_hook;
mod tailremote_pill;
mod tailremote_viewer;
mod tray;
mod updater;
mod usage;
mod util;
mod vault;
mod wechat;
mod window;

use backup::{
    BackupSnapshotEntry, KitepackInspectResult, KitepackRestoreResult, SnapshotCreatedResult,
    SyncFolderSuggestion,
};
use bridges::{
    BridgesStatus, MiHyperconnectQuickStatus, MiHyperconnectStatusPayload, MiSendResult,
    MiToggleResult, ScriptCommandEntry, ScriptRunResult, ShellStreamState,
    TailremoteActionResult, TailremoteStatusPayload, Tools3000SearchState,
};
use clash::{
    ClashInitOverrideResult, ClashMutationResult, ClashOverrideOptions, ClashReloadResult,
    ClashRuntimeStatus, ClashStatePayload, ClashToggleResult,
};
use bluetooth::{BluetoothDeviceEntry, BluetoothState, BluetoothToggleResult};
use fx::{FxRatesPayload, FxState};
use hotkey::HotkeyManager;
use recent_files::{RecentFileEntry, RecentFilesState};
use scanner::AppEntry;
use serde_json::{json, Value};
use settings::{
    AppSettings, CommandSettingsEntry, CoreAppearanceSettings, CoreBackupSettings,
    CoreGeneralSettings, HotkeyMutationResult,
};
use std::collections::{HashMap, HashSet};
use usage::{AppUsageEntry, PinsState, UsageState};
use updater::{UpdateCheckResult, UpdaterState};
use vault::{VaultJobResult, VaultProbeResult, VaultRemovableDrive};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, RwLock};
use tauri::{AppHandle, Emitter, Manager, State};
use util::to_wide_null as to_wide;
use window::WindowState;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE};
use windows::Win32::System::Threading::{
    CreateEventW, CreateMutexW, OpenEventW, SetEvent, WaitForSingleObject, EVENT_MODIFY_STATE,
    INFINITE,
};

const SINGLE_INSTANCE_MUTEX: &str = "Local\\AlightSingleInstanceMutex";
const SHOW_MAIN_EVENT: &str = "Local\\AlightShowMainEvent";

static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);

pub fn signal_single_instance_shutdown() {
    SHUTTING_DOWN.store(true, Ordering::SeqCst);
    let event_name = to_wide(SHOW_MAIN_EVENT);
    unsafe {
        if let Ok(evt) = OpenEventW(EVENT_MODIFY_STATE, false, PCWSTR(event_name.as_ptr())) {
            let _ = SetEvent(evt);
            let _ = CloseHandle(evt);
        }
    }
}

struct InstanceHandles(isize, isize);
impl Drop for InstanceHandles {
    fn drop(&mut self) {
        unsafe {
            if self.0 != 0 {
                let _ = CloseHandle(HANDLE(self.0 as *mut std::ffi::c_void));
            }
            if self.1 != 0 {
                let _ = CloseHandle(HANDLE(self.1 as *mut std::ffi::c_void));
            }
        }
    }
}

pub struct AppsState {
    pub apps: RwLock<Vec<AppEntry>>,
}

pub struct SettingsState {
    pub settings: RwLock<AppSettings>,
}

pub(crate) fn extract_custom_app_dirs(settings: &AppSettings) -> Vec<String> {
    settings
        .modules
        .get("mod-app-launcher")
        .and_then(|m| m.config.get("customDirs"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn spawn_apps_rescan(app: &AppHandle, custom_dirs: Vec<String>, manual: bool) {
    let scan_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let apps = scanner::scan_start_menu_apps_with_dirs(&custom_dirs);
        let count = apps.len();
        if let Some(state) = scan_handle.try_state::<AppsState>() {
            if let Ok(mut guard) = state.apps.write() {
                *guard = apps;
            }
        }
        let _ = scan_handle.emit(
            "launcher://apps-indexed",
            json!({ "count": count, "manual": manual }),
        );
    });
}

fn broadcast_settings_updated(app: &AppHandle, settings: &AppSettings, conflict_ids: &[String]) {
    let _ = app.emit(
        "launcher://settings-updated",
        json!({
            "settings": settings,
            "conflictIds": conflict_ids
        }),
    );
}

#[tauri::command]
fn get_settings(state: State<'_, SettingsState>) -> AppSettings {
    state
        .settings
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| settings::default_settings())
}

#[tauri::command]
fn get_hotkey_conflicts(hotkey_mgr: State<'_, HotkeyManager>) -> Vec<String> {
    hotkey_mgr.get_conflict_ids()
}

#[tauri::command]
fn update_core_general(
    app: AppHandle,
    general: CoreGeneralSettings,
    settings_state: State<'_, SettingsState>,
    hotkey_mgr: State<'_, HotkeyManager>,
    window_state: State<'_, WindowState>,
) -> Result<AppSettings, String> {
    let mut next = settings_state
        .settings
        .read()
        .map_err(|_| "读取设置状态失败。".to_string())?
        .clone();

    if general.launch_at_startup != next.core.general.launch_at_startup {
        settings::apply_launch_at_startup(general.launch_at_startup)?;
    }

    let mode = if general.multi_monitor_mode == "primary" {
        "primary".to_string()
    } else {
        "cursor".to_string()
    };
    let idle_mode = if general.idle_memory_mode == "zero" {
        "zero".to_string()
    } else {
        "standby".to_string()
    };
    let idle_minutes = general.idle_destroy_minutes.clamp(1, 60);
    let default_ime =
        settings::normalize_default_input_method(&general.default_input_method).to_string();

    next.core.general.launch_at_startup = general.launch_at_startup;
    next.core.general.hide_on_blur = general.hide_on_blur;
    next.core.general.multi_monitor_mode = mode.clone();
    next.core.general.clear_query_on_hide = general.clear_query_on_hide;
    next.core.general.keep_query_modules = general.keep_query_modules;
    next.core.general.idle_memory_mode = idle_mode.clone();
    next.core.general.idle_destroy_minutes = idle_minutes;
    next.core.general.default_input_method = default_ime.clone();
    next.core.general.onboarding_completed = general.onboarding_completed;
    next.core.general.show_empty_state_dashboard = general.show_empty_state_dashboard;
    next.core.general.dashboard_quick_modules =
        settings::normalize_dashboard_quick_modules(&general.dashboard_quick_modules);
    next.core.general.dashboard_show_apps = general.dashboard_show_apps;
    next.core.general.dashboard_app_limit = general.dashboard_app_limit.clamp(1, 8);
    next.core.general.update_check_auto = general.update_check_auto;
    next.core.general.update_mirror_prefix = general.update_mirror_prefix.trim().to_string();
    next.core.general.dismissed_update_version = general
        .dismissed_update_version
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    settings::save_settings(&app, &next)?;

    if let Ok(mut guard) = settings_state.settings.write() {
        *guard = next.clone();
    }
    window_state
        .hide_on_blur
        .store(next.core.general.hide_on_blur, Ordering::SeqCst);
    if let Ok(mut m) = window_state.multi_monitor_mode.lock() {
        *m = mode;
    }
    if let Ok(mut im) = window_state.idle_memory_mode.lock() {
        *im = idle_mode;
    }
    window_state
        .idle_destroy_minutes
        .store(idle_minutes, Ordering::SeqCst);
    if let Ok(mut ime) = window_state.default_input_method.lock() {
        *ime = default_ime;
    }

    let conflicts = hotkey_mgr.get_conflict_ids();
    broadcast_settings_updated(&app, &next, &conflicts);
    Ok(next)
}

#[tauri::command]
fn set_launch_at_startup(
    app: AppHandle,
    enabled: bool,
    settings_state: State<'_, SettingsState>,
    hotkey_mgr: State<'_, HotkeyManager>,
) -> Result<AppSettings, String> {
    settings::apply_launch_at_startup(enabled)?;
    let mut next = settings_state
        .settings
        .read()
        .map_err(|_| "读取设置状态失败。".to_string())?
        .clone();
    next.core.general.launch_at_startup = enabled;
    settings::save_settings(&app, &next)?;
    if let Ok(mut guard) = settings_state.settings.write() {
        *guard = next.clone();
    }
    let conflicts = hotkey_mgr.get_conflict_ids();
    broadcast_settings_updated(&app, &next, &conflicts);
    Ok(next)
}

#[tauri::command]
fn confirm_main_backdrop_painted(app: AppHandle, show_gen: u64) {
    window::confirm_main_backdrop_painted(&app, show_gen);
}

#[tauri::command]
fn update_core_appearance(
    app: AppHandle,
    appearance: CoreAppearanceSettings,
    settings_state: State<'_, SettingsState>,
    hotkey_mgr: State<'_, HotkeyManager>,
) -> Result<AppSettings, String> {
    let mut next = settings_state
        .settings
        .read()
        .map_err(|_| "读取设置状态失败。".to_string())?
        .clone();

    let theme_mode = match appearance.theme_mode.as_str() {
        "dark" => "dark".to_string(),
        "light" => "light".to_string(),
        _ => "system".to_string(),
    };
    let mat = match appearance.material.as_str() {
        "mica" => "mica".to_string(),
        "solid" => "solid".to_string(),
        _ => "acrylic".to_string(),
    };
    let preset = settings::normalize_glass_preset(&appearance.glass_preset).to_string();
    let opacity = appearance.glass_opacity.clamp(0.18, 0.68);

    next.core.appearance = CoreAppearanceSettings {
        theme_mode: theme_mode.clone(),
        material: mat.clone(),
        glass_opacity: opacity,
        accent_color: if appearance.accent_color.trim().is_empty() {
            "#38bdf8".to_string()
        } else {
            appearance.accent_color.trim().to_string()
        },
        show_memory_in_footer: appearance.show_memory_in_footer,
        glass_preset: preset,
        specular_rim: appearance.specular_rim,
        keyboard_fx: appearance.keyboard_fx,
        contrast_guard: appearance.contrast_guard,
        optical_icon_balance: appearance.optical_icon_balance,
    };

    window::apply_theme_to_all_windows(&app, &mat, opacity, &theme_mode);
    if let Some(ws) = app.try_state::<WindowState>() {
        ws.contrast_guard
            .store(appearance.contrast_guard, Ordering::SeqCst);
    }
    window::refresh_backdrop_luma_if_visible(&app);
    settings::save_settings(&app, &next)?;
    if let Ok(mut guard) = settings_state.settings.write() {
        *guard = next.clone();
    }

    let conflicts = hotkey_mgr.get_conflict_ids();
    broadcast_settings_updated(&app, &next, &conflicts);
    Ok(next)
}

#[tauri::command]
fn update_core_backup(
    app: AppHandle,
    backup: CoreBackupSettings,
    settings_state: State<'_, SettingsState>,
    hotkey_mgr: State<'_, HotkeyManager>,
) -> Result<AppSettings, String> {
    let mut next = settings_state
        .settings
        .read()
        .map_err(|_| "读取设置状态失败。".to_string())?
        .clone();

    next.core.backup = CoreBackupSettings {
        auto_backup_on_exit: backup.auto_backup_on_exit,
        sync_dir: backup.sync_dir.trim().to_string(),
        keep_snapshots: backup.keep_snapshots.clamp(1, 50),
        include_settings: backup.include_settings,
        include_scripts: backup.include_scripts,
        include_usage: backup.include_usage,
        preserve_local_paths: backup.preserve_local_paths,
        last_backup_at: next.core.backup.last_backup_at,
        last_backup_path: next.core.backup.last_backup_path.clone(),
    };

    settings::save_settings(&app, &next)?;
    if let Ok(mut guard) = settings_state.settings.write() {
        *guard = next.clone();
    }

    let conflicts = hotkey_mgr.get_conflict_ids();
    broadcast_settings_updated(&app, &next, &conflicts);
    Ok(next)
}

#[tauri::command]
fn detect_sync_folders() -> Vec<SyncFolderSuggestion> {
    backup::detect_sync_folders()
}

#[tauri::command]
async fn pick_local_folder(app: AppHandle) -> Result<Option<String>, String> {
    let _guard = window::BlurSuppressGuard::enter(app.clone());
    let res = tauri::async_runtime::spawn_blocking(scanner::pick_local_folder)
        .await
        .map_err(|e| format!("目录选择任务异常：{e}"))?;
    window::refocus_main_if_visible(&app);
    res
}

#[tauri::command]
async fn pick_open_kitepack() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(scanner::pick_open_kitepack)
        .await
        .map_err(|e| format!("文件选择任务异常：{e}"))?
}

#[tauri::command]
async fn pick_save_kitepack(default_name: Option<String>) -> Result<Option<String>, String> {
    let name = default_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(backup::default_backup_filename);
    tauri::async_runtime::spawn_blocking(move || scanner::pick_save_kitepack(&name))
        .await
        .map_err(|e| format!("保存对话框任务异常：{e}"))?
}

#[tauri::command]
async fn export_kitepack(app: AppHandle, target_path: String) -> Result<AppSettings, String> {
    tauri::async_runtime::spawn_blocking(move || backup::export_kitepack(&app, &target_path))
        .await
        .map_err(|e| format!("导出备份任务异常：{e}"))?
}

#[tauri::command]
async fn create_backup_snapshot(app: AppHandle) -> Result<SnapshotCreatedResult, String> {
    tauri::async_runtime::spawn_blocking(move || backup::create_backup_snapshot(&app))
        .await
        .map_err(|e| format!("创建快照任务异常：{e}"))?
}

#[tauri::command]
fn list_backup_snapshots(app: AppHandle) -> Vec<BackupSnapshotEntry> {
    backup::list_backup_snapshots(&app)
}

#[tauri::command]
fn delete_backup_snapshot(app: AppHandle, path: String) -> Result<(), String> {
    backup::delete_backup_snapshot(&app, &path)
}

#[tauri::command]
async fn inspect_kitepack(path: String) -> Result<KitepackInspectResult, String> {
    tauri::async_runtime::spawn_blocking(move || backup::inspect_kitepack(&path))
        .await
        .map_err(|e| format!("检查备份包任务异常：{e}"))?
}

#[tauri::command]
async fn restore_kitepack(
    app: AppHandle,
    path: String,
    preserve_local_paths: bool,
    restore_settings: bool,
    restore_scripts: bool,
    restore_usage: bool,
) -> Result<KitepackRestoreResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        backup::restore_kitepack(
            &app,
            &path,
            preserve_local_paths,
            restore_settings,
            restore_scripts,
            restore_usage,
        )
    })
    .await
    .map_err(|e| format!("还原备份任务异常：{e}"))?
}

#[tauri::command]
fn open_backup_dir(path: String) -> Result<(), String> {
    let dir = std::path::PathBuf::from(path.trim());
    if !dir.is_dir() {
        std::fs::create_dir_all(&dir).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    scanner::open_path_in_explorer(&dir)
}

#[tauri::command]
fn set_toggle_hotkey(
    app: AppHandle,
    accelerator: String,
    settings_state: State<'_, SettingsState>,
    hotkey_mgr: State<'_, HotkeyManager>,
) -> HotkeyMutationResult {
    let current = match settings_state.settings.read() {
        Ok(g) => g.clone(),
        Err(_) => {
            return HotkeyMutationResult::fail(
                "invalid",
                "读取设置状态失败。".into(),
                None,
                hotkey_mgr.get_conflict_ids(),
            )
        }
    };
    let prev_conflicts = hotkey_mgr.get_conflict_ids();

    let norm = match settings::validate_toggle_hotkey(&current, &accelerator, &prev_conflicts) {
        Ok(n) => n,
        Err(err) => return err,
    };

    let mut next = current.clone();
    next.core.general.toggle_hotkey = norm;

    let effective = settings::build_effective_global_bindings(&next);
    let strict = HashSet::from(["core.toggle".to_string()]);
    let res = hotkey_mgr.apply_effective_bindings(effective, false, strict);
    if !res.ok {
        return HotkeyMutationResult::fail(
            res.reason.as_deref().unwrap_or("occupied"),
            res.message.unwrap_or_else(|| "热键注册失败。".into()),
            Some(current),
            res.conflict_ids,
        );
    }

    match settings::save_settings(&app, &next) {
        Ok(()) => {
            if let Ok(mut guard) = settings_state.settings.write() {
                *guard = next.clone();
            }
            logger::info("hotkey", &format!("toggle hotkey updated to {}", next.core.general.toggle_hotkey));
            broadcast_settings_updated(&app, &next, &res.conflict_ids);
            HotkeyMutationResult::success(Some(next), res.conflict_ids, res.message)
        }
        Err(msg) => {
            let rollback = settings::build_effective_global_bindings(&current);
            let rb = hotkey_mgr.apply_effective_bindings(rollback, true, HashSet::new());
            HotkeyMutationResult::fail("invalid", msg, Some(current), rb.conflict_ids)
        }
    }
}

#[tauri::command]
fn toggle_module(
    app: AppHandle,
    module_id: String,
    enabled: bool,
    settings_state: State<'_, SettingsState>,
    hotkey_mgr: State<'_, HotkeyManager>,
) -> Result<AppSettings, String> {
    let current = settings_state
        .settings
        .read()
        .map_err(|_| "读取设置状态失败。".to_string())?
        .clone();
    let mut next = current.clone();

    let entry = next
        .modules
        .get_mut(&module_id)
        .ok_or_else(|| format!("未找到模块「{module_id}」。"))?;
    entry.enabled = enabled;

    let effective = settings::build_effective_global_bindings(&next);
    let res = hotkey_mgr.apply_effective_bindings(effective, true, HashSet::new());

    if let Err(e) = settings::save_settings(&app, &next) {
        let rollback = settings::build_effective_global_bindings(&current);
        let _ = hotkey_mgr.apply_effective_bindings(rollback, true, HashSet::new());
        return Err(e);
    }
    if let Ok(mut guard) = settings_state.settings.write() {
        *guard = next.clone();
    }
    broadcast_settings_updated(&app, &next, &res.conflict_ids);
    Ok(next)
}

#[tauri::command]
fn update_module_config(
    app: AppHandle,
    module_id: String,
    config: Value,
    settings_state: State<'_, SettingsState>,
    hotkey_mgr: State<'_, HotkeyManager>,
) -> Result<AppSettings, String> {
    let current = settings_state
        .settings
        .read()
        .map_err(|_| "读取设置状态失败。".to_string())?
        .clone();
    let prev_dirs = extract_custom_app_dirs(&current);
    let mut next = current;

    let entry = next
        .modules
        .get_mut(&module_id)
        .ok_or_else(|| format!("未找到模块「{module_id}」。"))?;

    match (&mut entry.config, config) {
        (Value::Object(existing), Value::Object(patch)) => {
            for (k, v) in patch {
                existing.insert(k, v);
            }
        }
        (_, new_val) => {
            entry.config = new_val;
        }
    }

    settings::save_settings(&app, &next)?;
    if let Ok(mut guard) = settings_state.settings.write() {
        *guard = next.clone();
    }
    if module_id == "mod-private-vault" {
        let _ = vault::vault_sync_engine_settings(&app);
    } else if module_id == "mod-app-launcher" {
        let next_dirs = extract_custom_app_dirs(&next);
        if prev_dirs != next_dirs {
            spawn_apps_rescan(&app, next_dirs, false);
        }
    } else if module_id == "bridge-tailremote" {
        let mode = next
            .modules
            .get("bridge-tailremote")
            .and_then(|m| m.config.get("viewerEscapeKey"))
            .and_then(|v| v.as_str())
            .unwrap_or("double_rctrl");
        tailremote_hook::set_escape_key_mode(mode);
    }
    let conflicts = hotkey_mgr.get_conflict_ids();
    broadcast_settings_updated(&app, &next, &conflicts);
    Ok(next)
}

#[tauri::command]
fn update_command_state(
    app: AppHandle,
    command_id: String,
    enabled: Option<bool>,
    alias: Option<String>,
    settings_state: State<'_, SettingsState>,
    hotkey_mgr: State<'_, HotkeyManager>,
) -> Result<AppSettings, String> {
    let current = settings_state
        .settings
        .read()
        .map_err(|_| "读取设置状态失败。".to_string())?
        .clone();
    let mut next = current.clone();

    let validated_alias = match alias.as_deref() {
        Some(al) => Some(settings::validate_command_alias(&current, &command_id, al)?),
        None => None,
    };

    let need_hotkey_reapply = {
        let cmd = next
            .commands
            .get_mut(&command_id)
            .ok_or_else(|| format!("未找到命令「{command_id}」。"))?;
        let old_enabled = cmd.enabled;
        if let Some(en) = enabled {
            cmd.enabled = en;
        }
        if let Some(al) = validated_alias {
            cmd.alias = Some(al);
        }
        enabled.is_some()
            && enabled != Some(old_enabled)
            && cmd.scope == "global"
            && !cmd.hotkey.is_empty()
    };

    let conflict_ids = if need_hotkey_reapply {
        let effective = settings::build_effective_global_bindings(&next);
        hotkey_mgr
            .apply_effective_bindings(effective, true, HashSet::new())
            .conflict_ids
    } else {
        hotkey_mgr.get_conflict_ids()
    };

    if let Err(e) = settings::save_settings(&app, &next) {
        if need_hotkey_reapply {
            let rollback = settings::build_effective_global_bindings(&current);
            let _ = hotkey_mgr.apply_effective_bindings(rollback, true, HashSet::new());
        }
        return Err(e);
    }
    if let Ok(mut guard) = settings_state.settings.write() {
        *guard = next.clone();
    }
    broadcast_settings_updated(&app, &next, &conflict_ids);
    Ok(next)
}

#[tauri::command]
fn set_command_hotkey(
    app: AppHandle,
    command_id: String,
    accelerator: String,
    settings_state: State<'_, SettingsState>,
    hotkey_mgr: State<'_, HotkeyManager>,
) -> HotkeyMutationResult {
    let current = match settings_state.settings.read() {
        Ok(g) => g.clone(),
        Err(_) => {
            return HotkeyMutationResult::fail(
                "invalid",
                "读取设置状态失败。".into(),
                None,
                hotkey_mgr.get_conflict_ids(),
            )
        }
    };
    let prev_conflicts = hotkey_mgr.get_conflict_ids();

    let norm = match settings::validate_command_hotkey(
        &current,
        &command_id,
        &accelerator,
        &prev_conflicts,
    ) {
        Ok(n) => n,
        Err(err) => return err,
    };

    let mut next = current.clone();
    let scope = next
        .commands
        .get(&command_id)
        .map(|c| c.scope.clone())
        .unwrap_or_default();
    if let Some(cmd) = next.commands.get_mut(&command_id) {
        cmd.hotkey = norm.clone();
    }

    let was_effectively_enabled = settings::is_command_effectively_enabled(&current, &command_id);
    let is_effectively_enabled = settings::is_command_effectively_enabled(&next, &command_id);

    let (conflict_ids, msg) =
        if scope == "global" && (is_effectively_enabled || was_effectively_enabled) {
            let effective = settings::build_effective_global_bindings(&next);
            let strict = if is_effectively_enabled && !norm.is_empty() {
                HashSet::from([command_id.clone()])
            } else {
                HashSet::new()
            };
            let allow_partial = strict.is_empty();
            let res = hotkey_mgr.apply_effective_bindings(effective, allow_partial, strict);
            if !res.ok {
                return HotkeyMutationResult::fail(
                    res.reason.as_deref().unwrap_or("occupied"),
                    res.message.unwrap_or_else(|| "热键注册失败。".into()),
                    Some(current),
                    res.conflict_ids,
                );
            }
            (res.conflict_ids, res.message)
        } else {
            (prev_conflicts, None)
        };

    match settings::save_settings(&app, &next) {
        Ok(()) => {
            if let Ok(mut guard) = settings_state.settings.write() {
                *guard = next.clone();
            }
            logger::info("hotkey", &format!("command hotkey updated: {command_id} -> {norm}"));
            broadcast_settings_updated(&app, &next, &conflict_ids);
            HotkeyMutationResult::success(Some(next), conflict_ids, msg)
        }
        Err(err_msg) => {
            let rollback_conflicts = if scope == "global"
                && (is_effectively_enabled || was_effectively_enabled)
            {
                let rollback = settings::build_effective_global_bindings(&current);
                hotkey_mgr
                    .apply_effective_bindings(rollback, true, HashSet::new())
                    .conflict_ids
            } else {
                conflict_ids
            };
            HotkeyMutationResult::fail("invalid", err_msg, Some(current), rollback_conflicts)
        }
    }
}

#[tauri::command]
fn upsert_dynamic_command(
    app: AppHandle,
    command_id: String,
    enabled: bool,
    alias: Option<String>,
    hotkey: String,
    scope: String,
    settings_state: State<'_, SettingsState>,
    hotkey_mgr: State<'_, HotkeyManager>,
) -> HotkeyMutationResult {
    let current = match settings_state.settings.read() {
        Ok(g) => g.clone(),
        Err(_) => {
            return HotkeyMutationResult::fail(
                "invalid",
                "读取设置状态失败。".into(),
                None,
                hotkey_mgr.get_conflict_ids(),
            )
        }
    };
    let prev_conflicts = hotkey_mgr.get_conflict_ids();
    let cmd_id = command_id.trim().to_string();
    if cmd_id.is_empty() || !cmd_id.contains('.') {
        return HotkeyMutationResult::fail(
            "invalid",
            "命令 ID 格式无效。".into(),
            Some(current),
            prev_conflicts,
        );
    }
    let mod_id = settings::command_module_id(&cmd_id);
    if !current.modules.contains_key(mod_id) {
        return HotkeyMutationResult::fail(
            "invalid",
            format!("未找到所属模块「{mod_id}」。"),
            Some(current),
            prev_conflicts,
        );
    }

    let scope_norm = if scope.trim() == "window" {
        "window".to_string()
    } else {
        "global".to_string()
    };

    let validated_alias = match alias.as_deref() {
        Some(al) => match settings::validate_command_alias(&current, &cmd_id, al) {
            Ok(v) => Some(v),
            Err(err_msg) => {
                return HotkeyMutationResult::fail("duplicate", err_msg, Some(current), prev_conflicts);
            }
        },
        None => None,
    };

    let mut next = current.clone();
    next.commands.insert(
        cmd_id.clone(),
        CommandSettingsEntry {
            enabled,
            alias: validated_alias,
            hotkey: String::new(),
            scope: scope_norm.clone(),
        },
    );

    let norm = match settings::validate_command_hotkey(&next, &cmd_id, &hotkey, &prev_conflicts) {
        Ok(n) => n,
        Err(mut err) => {
            err.settings = Some(current);
            return err;
        }
    };

    if let Some(cmd) = next.commands.get_mut(&cmd_id) {
        cmd.hotkey = norm.clone();
    }

    let was_effective_global = current
        .commands
        .get(&cmd_id)
        .map(|c| c.scope == "global" && !c.hotkey.trim().is_empty())
        .unwrap_or(false)
        && settings::is_command_effectively_enabled(&current, &cmd_id);
    let is_effective_global = scope_norm == "global"
        && !norm.is_empty()
        && settings::is_command_effectively_enabled(&next, &cmd_id);

    let (conflict_ids, msg) = if was_effective_global || is_effective_global {
        let effective = settings::build_effective_global_bindings(&next);
        let strict = if is_effective_global {
            HashSet::from([cmd_id.clone()])
        } else {
            HashSet::new()
        };
        let allow_partial = strict.is_empty();
        let res = hotkey_mgr.apply_effective_bindings(effective, allow_partial, strict);
        if !res.ok {
            return HotkeyMutationResult::fail(
                res.reason.as_deref().unwrap_or("occupied"),
                res.message.unwrap_or_else(|| "热键注册失败。".into()),
                Some(current),
                res.conflict_ids,
            );
        }
        (res.conflict_ids, res.message)
    } else {
        (prev_conflicts, None)
    };

    match settings::save_settings(&app, &next) {
        Ok(()) => {
            if let Ok(mut guard) = settings_state.settings.write() {
                *guard = next.clone();
            }
            logger::info("hotkey", &format!("dynamic command upserted: {cmd_id} ({norm})"));
            broadcast_settings_updated(&app, &next, &conflict_ids);
            HotkeyMutationResult::success(Some(next), conflict_ids, msg)
        }
        Err(err_msg) => {
            let rollback_conflicts = if was_effective_global || is_effective_global {
                let rollback = settings::build_effective_global_bindings(&current);
                hotkey_mgr
                    .apply_effective_bindings(rollback, true, HashSet::new())
                    .conflict_ids
            } else {
                conflict_ids
            };
            HotkeyMutationResult::fail("invalid", err_msg, Some(current), rollback_conflicts)
        }
    }
}

#[tauri::command]
fn delete_dynamic_command(
    app: AppHandle,
    command_id: String,
    settings_state: State<'_, SettingsState>,
    hotkey_mgr: State<'_, HotkeyManager>,
) -> Result<AppSettings, String> {
    let current = settings_state
        .settings
        .read()
        .map_err(|_| "读取设置状态失败。".to_string())?
        .clone();
    let mut next = current.clone();

    let removed = next.commands.remove(command_id.trim());
    let need_reapply = removed
        .as_ref()
        .map(|c| c.scope == "global" && !c.hotkey.trim().is_empty())
        .unwrap_or(false);

    let conflict_ids = if need_reapply {
        let effective = settings::build_effective_global_bindings(&next);
        hotkey_mgr
            .apply_effective_bindings(effective, true, HashSet::new())
            .conflict_ids
    } else {
        hotkey_mgr.get_conflict_ids()
    };

    if let Err(e) = settings::save_settings(&app, &next) {
        if need_reapply {
            let rollback = settings::build_effective_global_bindings(&current);
            let _ = hotkey_mgr.apply_effective_bindings(rollback, true, HashSet::new());
        }
        return Err(e);
    }
    if let Ok(mut guard) = settings_state.settings.write() {
        *guard = next.clone();
    }
    broadcast_settings_updated(&app, &next, &conflict_ids);
    Ok(next)
}

#[tauri::command]
fn pause_global_hotkeys(paused: bool, hotkey_mgr: State<'_, HotkeyManager>) {
    hotkey_mgr.set_paused(paused);
}

#[tauri::command]
fn get_apps(state: State<'_, AppsState>) -> Vec<AppEntry> {
    state.apps.read().map(|g| g.clone()).unwrap_or_default()
}

#[tauri::command]
async fn rescan_apps(
    app: AppHandle,
    state: State<'_, AppsState>,
    settings_state: State<'_, SettingsState>,
) -> Result<Vec<AppEntry>, String> {
    let custom_dirs = settings_state
        .settings
        .read()
        .map(|s| extract_custom_app_dirs(&s))
        .unwrap_or_default();
    let apps = tauri::async_runtime::spawn_blocking(move || {
        scanner::scan_start_menu_apps_with_dirs(&custom_dirs)
    })
    .await
    .map_err(|e| format!("扫描任务异常：{e}"))?;
    let count = apps.len();
    if let Ok(mut guard) = state.apps.write() {
        *guard = apps.clone();
    }
    let _ = app.emit(
        "launcher://apps-indexed",
        json!({ "count": count, "manual": true }),
    );
    Ok(apps)
}

#[tauri::command]
async fn launch_app(app: AppHandle, path: String, force_new: Option<bool>) -> Result<(), String> {
    let force = force_new.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        if !force {
            let resolved = if path.to_ascii_lowercase().ends_with(".lnk") {
                scanner::resolve_lnk_target(std::path::Path::new(&path))
                    .map(|p| p.to_string_lossy().into_owned())
            } else {
                None
            };
            if wechat::try_recall_wechat_window(&path, resolved.as_deref()) {
                logger::info("wechat", &format!("recalled existing WeChat window for {path}"));
                usage::record_app_launch(&app, &path);
                return Ok(());
            }
        }
        scanner::launch_lnk_path(&path)?;
        usage::record_app_launch(&app, &path);
        Ok(())
    })
    .await
    .map_err(|e| format!("启动应用任务异常：{e}"))?
}

#[tauri::command]
async fn open_ms_settings(uri: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || scanner::open_ms_settings(&uri))
        .await
        .map_err(|e| format!("打开系统设置任务异常：{e}"))?
}

#[tauri::command]
async fn list_bluetooth_devices(
    app: AppHandle,
    refresh: Option<bool>,
) -> Result<Vec<BluetoothDeviceEntry>, String> {
    let force = refresh.unwrap_or(false);
    if !force {
        if let Some(state) = app.try_state::<BluetoothState>() {
            if let Ok(guard) = state.0.read() {
                if !guard.is_empty() {
                    return Ok(guard.clone());
                }
            }
        }
    }
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let list = bluetooth::list_paired_devices();
        if let Some(state) = handle.try_state::<BluetoothState>() {
            if let Ok(mut guard) = state.0.write() {
                *guard = list.clone();
            }
        }
        list
    })
    .await
    .map_err(|e| format!("查询蓝牙设备任务异常：{e}"))
}

#[tauri::command]
async fn toggle_bluetooth_device(
    app: AppHandle,
    address_u64: u64,
    name: String,
    connect: bool,
) -> Result<BluetoothToggleResult, String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let res = bluetooth::toggle_device_connection(address_u64, &name, connect)?;
        if !res.opened_settings_fallback && res.ok {
            let masked = address_u64 & 0x0000_FFFF_FFFF_FFFF;
            if let Some(state) = handle.try_state::<BluetoothState>() {
                if let Ok(mut guard) = state.0.write() {
                    if let Some(entry) = guard.iter_mut().find(|d| d.address_u64 == masked) {
                        entry.connected = res.connected;
                    }
                    bluetooth::sort_devices(&mut guard);
                }
            }
        }
        Ok(res)
    })
    .await
    .map_err(|e| format!("切换蓝牙设备任务异常：{e}"))?
}

#[tauri::command]
async fn list_recent_files(
    app: AppHandle,
    refresh: Option<bool>,
) -> Result<Vec<RecentFileEntry>, String> {
    let force = refresh.unwrap_or(false);
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(state) = handle.try_state::<RecentFilesState>() else {
            return recent_files::scan_recent_files();
        };
        recent_files::get_cached_or_scan(&state, force)
    })
    .await
    .map_err(|e| format!("读取最近文件任务异常：{e}"))
}

#[tauri::command]
async fn launch_recent_file(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || scanner::launch_lnk_path(&path))
        .await
        .map_err(|e| format!("打开最近文件任务异常：{e}"))?
}

#[tauri::command]
async fn reveal_recent_file(app: AppHandle, path: String) -> Result<(), String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        bridges::open_in_arke_or_explorer(&handle, path, true)
    })
    .await
    .map_err(|e| format!("打开文件目录任务异常：{e}"))?
}

#[tauri::command]
fn get_app_usage(state: State<'_, UsageState>) -> HashMap<String, AppUsageEntry> {
    state.0.read().map(|g| g.clone()).unwrap_or_default()
}

#[tauri::command]
fn get_pinned_items(state: State<'_, PinsState>) -> Vec<String> {
    state.0.read().map(|g| g.clone()).unwrap_or_default()
}

#[tauri::command]
fn toggle_pin_item(app: AppHandle, item_id: String) -> Result<Vec<String>, String> {
    usage::toggle_pin_item(&app, &item_id)
}

#[tauri::command]
async fn check_app_update(app: AppHandle, silent: Option<bool>) -> UpdateCheckResult {
    updater::check_for_update(&app, silent.unwrap_or(false)).await
}

#[tauri::command]
fn get_update_status(app: AppHandle) -> Option<UpdateCheckResult> {
    updater::get_cached_status(&app)
}

#[tauri::command]
fn take_just_updated_info(app: AppHandle) -> Option<updater::JustUpdatedInfo> {
    updater::take_just_updated_info(&app)
}

#[tauri::command]
async fn install_app_update(app: AppHandle) -> Result<(), String> {
    updater::install_update(&app).await
}

#[tauri::command]
fn get_fx_rates(state: State<'_, FxState>) -> Option<FxRatesPayload> {
    state.0.read().ok().and_then(|g| g.clone())
}

#[tauri::command]
async fn refresh_fx_rates(app: AppHandle, force: bool) -> Result<FxRatesPayload, String> {
    tauri::async_runtime::spawn_blocking(move || fx::refresh_fx_rates_blocking(&app, force))
        .await
        .map_err(|e| format!("汇率刷新任务异常：{e}"))?
}

#[tauri::command]
async fn pick_local_file(app: AppHandle) -> Result<Option<String>, String> {
    let _guard = window::BlurSuppressGuard::enter(app.clone());
    let res = tauri::async_runtime::spawn_blocking(scanner::pick_local_executable)
        .await
        .map_err(|e| format!("文件选择任务异常：{e}"))?;
    window::refocus_main_if_visible(&app);
    res
}

#[tauri::command]
async fn open_url(url: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || scanner::open_http_url(&url))
        .await
        .map_err(|e| format!("打开网页任务异常：{e}"))?
}

#[tauri::command]
fn show_main_window(app: AppHandle) {
    window::show_main_window(&app);
}

#[tauri::command]
fn hide_window(app: AppHandle) {
    window::hide_main_window(&app);
}

#[tauri::command]
fn is_main_visible(app: AppHandle) -> bool {
    window::is_main_visible(&app)
}

#[tauri::command]
fn get_window_material(state: State<'_, WindowState>) -> String {
    state
        .material
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "acrylic".into())
}

#[tauri::command]
fn get_memory_mb() -> f64 {
    stats::get_process_memory_mb()
}

#[tauri::command]
fn get_memory_breakdown() -> stats::MemoryBreakdown {
    stats::get_memory_breakdown()
}

#[tauri::command]
async fn trim_memory_now() -> Result<stats::MemoryBreakdown, String> {
    tauri::async_runtime::spawn_blocking(stats::trim_and_measure)
        .await
        .map_err(|e| format!("释放内存任务异常：{e}"))
}

#[tauri::command]
fn main_window_ready(app: AppHandle) {
    window::on_main_window_ready(&app);
}

// CRITICAL: async command avoids WebviewWindowBuilder::build() deadlock on Windows Tauri v2
#[tauri::command]
async fn open_settings_window(app: AppHandle, tab: Option<String>) -> Result<(), String> {
    window::open_settings_window(&app, tab)
}

#[tauri::command]
fn show_settings_window(app: AppHandle) {
    window::show_settings_window(&app);
}

#[tauri::command]
fn minimize_settings_window(app: AppHandle) {
    window::minimize_settings_window(&app);
}

#[tauri::command]
async fn close_settings_window(app: AppHandle) {
    window::close_settings_window(&app);
}

#[tauri::command]
fn get_tray_menu_info(app: AppHandle) -> Value {
    tray::build_tray_menu_info(&app)
}

#[tauri::command]
fn show_tray_menu_ready(app: AppHandle) {
    window::show_tray_menu_ready(&app);
}

#[tauri::command]
fn hide_tray_menu(app: AppHandle) {
    window::hide_tray_menu(&app);
}

#[tauri::command]
async fn tray_menu_action(app: AppHandle, action: String) -> Result<(), String> {
    tray::execute_tray_action(app, action).await
}

#[tauri::command]
fn copy_to_clipboard(text: String) -> Result<(), String> {
    scanner::copy_text_to_clipboard(&text)
}

#[tauri::command]
fn get_startup_warning(hotkey_mgr: State<'_, HotkeyManager>) -> Option<String> {
    hotkey_mgr
        .startup_warning
        .read()
        .ok()
        .and_then(|g| g.clone())
}

#[tauri::command]
fn log_frontend(level: String, target: String, message: String) {
    logger::log(&level.to_uppercase(), &format!("fe:{target}"), &message);
}

#[tauri::command]
fn open_logs_dir() -> Result<(), String> {
    let dir = logger::log_dir().ok_or_else(|| "日志目录尚未初始化。".to_string())?;
    scanner::open_path_in_explorer(&dir)
}

#[tauri::command]
fn open_config_dir(app: AppHandle) -> Result<(), String> {
    let dir = settings::config_dir(&app)?;
    scanner::open_path_in_explorer(&dir)
}

#[tauri::command]
fn open_scripts_dir(app: AppHandle) -> Result<(), String> {
    let dir = settings::scripts_dir(&app)?;
    scanner::open_path_in_explorer(&dir)
}

#[tauri::command]
async fn open_in_arke_or_explorer(
    app: AppHandle,
    path: String,
    select_file: Option<bool>,
) -> Result<(), String> {
    let select = select_file.unwrap_or(true);
    tauri::async_runtime::spawn_blocking(move || {
        bridges::open_in_arke_or_explorer(&app, path, select)
    })
    .await
    .map_err(|e| format!("打开路径任务异常：{e}"))?
}

#[tauri::command]
async fn detect_bridges_status(app: AppHandle) -> Result<BridgesStatus, String> {
    tauri::async_runtime::spawn_blocking(move || bridges::detect_bridges_status(&app))
        .await
        .map_err(|e| format!("检测桥接状态异常：{e}"))
}

#[tauri::command]
async fn arke_api(app: AppHandle, request: Value) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || bridges::arke_api(&app, request))
        .await
        .map_err(|e| format!("Arke 调度任务异常：{e}"))?
}

#[tauri::command]
async fn tools3000_todo(app: AppHandle, args: Vec<String>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || bridges::tools3000_todo(&app, args))
        .await
        .map_err(|e| format!("Tools3000 待办任务异常：{e}"))?
}

#[tauri::command]
async fn tools3000_status(app: AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || bridges::tools3000_status(&app))
        .await
        .map_err(|e| format!("Tools3000 状态任务异常：{e}"))?
}

#[tauri::command]
async fn tools3000_file_search(
    app: AppHandle,
    query: String,
    limit: Option<u32>,
    both: Option<bool>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        bridges::tools3000_file_search(&app, query, limit, both)
    })
    .await
    .map_err(|e| format!("Tools3000 文件搜索任务异常：{e}"))?
}

#[tauri::command]
async fn tools3000_content_search(
    app: AppHandle,
    query: String,
    limit: Option<u32>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        bridges::tools3000_content_search(&app, query, limit)
    })
    .await
    .map_err(|e| format!("Tools3000 搜索任务异常：{e}"))?
}

#[tauri::command]
async fn argus_mcp_call(
    app: AppHandle,
    tool_name: String,
    arguments: Option<Value>,
) -> Result<Value, String> {
    let args = arguments.unwrap_or_else(|| json!({}));
    tauri::async_runtime::spawn_blocking(move || bridges::argus_mcp_call(&app, tool_name, args))
        .await
        .map_err(|e| format!("Argus MCP 任务异常：{e}"))?
}

#[tauri::command]
fn open_argus_ui(app: AppHandle) -> Result<(), String> {
    bridges::open_argus_ui(&app)
}

#[tauri::command]
async fn tailremote_quick_status(
    app: AppHandle,
    full: Option<bool>,
) -> Result<TailremoteStatusPayload, String> {
    tauri::async_runtime::spawn_blocking(move || {
        bridges::tailremote_quick_status(&app, full.unwrap_or(false))
    })
    .await
    .map_err(|e| format!("查询 TailRemote 状态任务异常：{e}"))
}

#[tauri::command]
async fn tailremote_action(
    app: AppHandle,
    action: String,
    arg: Option<String>,
) -> Result<TailremoteActionResult, String> {
    tauri::async_runtime::spawn_blocking(move || bridges::tailremote_action(&app, &action, arg))
        .await
        .map_err(|e| format!("执行 TailRemote 操作任务异常：{e}"))?
}

#[tauri::command]
fn open_tailremote_ui(app: AppHandle) -> Result<(), String> {
    bridges::open_tailremote_ui(&app)
}

#[tauri::command]
async fn open_tailremote_viewer(
    app: AppHandle,
    name: String,
    url: String,
    meta: Option<String>,
    prefer_offline_check: Option<bool>,
) -> Result<(), String> {
    let meta_str = meta.unwrap_or_default();
    let check_offline = prefer_offline_check.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        tailremote_viewer::open_viewer(&app, &name, &url, &meta_str, check_offline)
    })
    .await
    .map_err(|e| format!("打开内置远控窗口任务异常：{e}"))?
}

#[tauri::command]
async fn tailremote_viewer_command(
    app: AppHandle,
    device_id: String,
    action: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        tailremote_viewer::execute_viewer_command(&app, &device_id, &action)
    })
    .await
    .map_err(|e| format!("执行远控窗口操作异常：{e}"))?
}

#[tauri::command]
fn tailremote_viewer_get_offline_info(
    app: AppHandle,
    device_id: String,
) -> Option<tailremote_viewer::OfflineInfoPayload> {
    tailremote_viewer::get_offline_info(&app, &device_id)
}

#[tauri::command]
fn tailremote_viewer_start_wake(app: AppHandle, device_id: String) -> Result<(), String> {
    tailremote_viewer::start_wake_and_connect(&app, &device_id)
}

#[tauri::command]
fn tailremote_viewer_cancel_wake(app: AppHandle, device_id: String) {
    tailremote_viewer::cancel_wake(&app, &device_id);
}

#[tauri::command]
async fn tailremote_viewer_retry_connect(app: AppHandle, device_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        tailremote_viewer::retry_offline_connect(&app, &device_id)
    })
    .await
    .map_err(|e| format!("重试连接任务异常：{e}"))?
}

#[tauri::command]
fn tailremote_viewer_close_offline(app: AppHandle, device_id: String) {
    tailremote_viewer::close_offline_window(&app, &device_id);
}

#[tauri::command]
async fn mi_hyperconnect_quick_status(
    app: AppHandle,
) -> Result<MiHyperconnectQuickStatus, String> {
    tauri::async_runtime::spawn_blocking(move || bridges::mi_hyperconnect_quick_status(&app))
        .await
        .map_err(|e| format!("查询小米互联状态任务异常：{e}"))
}

#[tauri::command]
async fn mi_hyperconnect_status(app: AppHandle) -> Result<MiHyperconnectStatusPayload, String> {
    tauri::async_runtime::spawn_blocking(move || bridges::mi_hyperconnect_status(&app))
        .await
        .map_err(|e| format!("查询小米互联设备任务异常：{e}"))
}

#[tauri::command]
async fn mi_hyperconnect_toggle_daemon(
    app: AppHandle,
    start: bool,
) -> Result<MiToggleResult, String> {
    tauri::async_runtime::spawn_blocking(move || bridges::mi_hyperconnect_toggle_daemon(&app, start))
        .await
        .map_err(|e| format!("切换小米互联服务任务异常：{e}"))?
}

#[tauri::command]
async fn mi_hyperconnect_send_ui(
    app: AppHandle,
    paths: Option<Vec<String>>,
) -> Result<MiSendResult, String> {
    tauri::async_runtime::spawn_blocking(move || bridges::mi_hyperconnect_send_ui(&app, paths))
        .await
        .map_err(|e| format!("打开小米互联发送窗任务异常：{e}"))?
}

#[tauri::command]
fn mi_hyperconnect_open_settings(app: AppHandle) -> Result<(), String> {
    bridges::mi_hyperconnect_open_settings(&app)
}

#[tauri::command]
fn mi_hyperconnect_open_receive_dir(app: AppHandle) -> Result<(), String> {
    bridges::mi_hyperconnect_open_receive_dir(&app)
}

#[tauri::command]
async fn open_arke_ui(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || bridges::open_arke_ui(&app))
        .await
        .map_err(|e| format!("打开 Arke 主界面任务异常：{e}"))?
}

#[tauri::command]
async fn run_shell_command(
    command: String,
    shell: String,
    mode: String,
    working_dir: Option<String>,
) -> Result<ScriptRunResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        bridges::run_shell_command(command, shell, mode, working_dir)
    })
    .await
    .map_err(|e| format!("命令执行任务异常：{e}"))?
}

#[tauri::command]
fn start_shell_stream(
    app: AppHandle,
    run_id: String,
    command: String,
    shell: String,
    working_dir: Option<String>,
    state: State<'_, ShellStreamState>,
) -> Result<(), String> {
    bridges::start_shell_stream(app, run_id, command, shell, working_dir, &state)
}

#[tauri::command]
fn start_script_stream(
    app: AppHandle,
    run_id: String,
    path: String,
    arg: Option<String>,
    state: State<'_, ShellStreamState>,
) -> Result<(), String> {
    bridges::start_script_stream(app, run_id, path, arg, &state)
}

#[tauri::command]
fn cancel_shell_stream(
    run_id: String,
    state: State<'_, ShellStreamState>,
) -> Result<(), String> {
    bridges::cancel_shell_stream(&run_id, &state)
}

#[tauri::command]
async fn run_system_action(app: AppHandle, action_id: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || bridges::run_system_action(&app, &action_id))
        .await
        .map_err(|e| format!("系统动作执行异常：{e}"))?
}

#[tauri::command]
async fn scan_script_commands(app: AppHandle) -> Result<Vec<ScriptCommandEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || bridges::scan_script_commands(&app))
        .await
        .map_err(|e| format!("扫描本地脚本异常：{e}"))
}

#[tauri::command]
async fn run_script_command(
    path: String,
    arg: Option<String>,
    mode: Option<String>,
) -> Result<ScriptRunResult, String> {
    tauri::async_runtime::spawn_blocking(move || bridges::run_script_command(path, arg, mode))
        .await
        .map_err(|e| format!("脚本执行任务异常：{e}"))?
}

#[tauri::command]
async fn vault_probe(app: AppHandle) -> Result<VaultProbeResult, String> {
    tauri::async_runtime::spawn_blocking(move || vault::vault_probe(&app))
        .await
        .map_err(|e| format!("保险库状态探测异常：{e}"))
}

#[tauri::command]
async fn vault_submit_job(
    app: AppHandle,
    action: String,
    params: Option<Value>,
) -> Result<VaultJobResult, String> {
    let payload = params.unwrap_or_else(|| json!({}));
    tauri::async_runtime::spawn_blocking(move || vault::vault_submit_job(&app, &action, payload))
        .await
        .map_err(|e| format!("保险库任务执行异常：{e}"))?
}

#[tauri::command]
fn vault_sync_engine_settings(app: AppHandle) -> Result<(), String> {
    vault::vault_sync_engine_settings(&app)
}

#[tauri::command]
async fn vault_list_removable_drives() -> Result<Vec<VaultRemovableDrive>, String> {
    tauri::async_runtime::spawn_blocking(vault::vault_list_removable_drives)
        .await
        .map_err(|e| format!("枚举可移动设备异常：{e}"))
}

#[tauri::command]
fn vault_trigger_bootstrap(app: AppHandle) -> Result<(), String> {
    vault::vault_trigger_bootstrap(&app)
}

#[tauri::command]
fn vault_open_logs_dir(app: AppHandle) -> Result<(), String> {
    vault::vault_open_logs_dir(&app)
}

#[tauri::command]
fn show_hud(app: AppHandle, message: String, kind: Option<String>) {
    hud::show(&app, &message, hud::HudKind::from_opt_str(kind.as_deref()));
}

#[tauri::command]
async fn set_appearance_live_preview(app: AppHandle, enabled: bool) -> Result<bool, String> {
    window::set_appearance_live_preview(&app, enabled)
}

#[tauri::command]
fn set_blur_suppress(app: AppHandle, suppressed: bool) {
    window::set_frontend_blur_suppress(&app, suppressed);
}

#[tauri::command]
fn focus_main_window(app: AppHandle) {
    window::refocus_main_if_visible(&app);
}

#[tauri::command]
fn mark_main_typed(app: AppHandle) {
    window::mark_main_typed(&app);
}

#[tauri::command]
async fn apply_default_ime(app: AppHandle) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        window::apply_default_ime(&app);
    })
    .await;
}

#[tauri::command]
async fn cancel_tools3000_search(app: AppHandle) {
    bridges::cancel_tools3000_searches(&app);
}

#[tauri::command]
fn get_system_theme() -> String {
    if window::is_system_dark_theme() {
        "dark".into()
    } else {
        "light".into()
    }
}

#[tauri::command]
fn vault_inspect_vhdx_size(path: String) -> Option<f64> {
    let clean = path.trim().trim_matches(['"', '\'']);
    if clean.is_empty() {
        return None;
    }
    vault::read_vhdx_virtual_size_gb(std::path::Path::new(clean))
}

#[tauri::command]
async fn pick_local_vhdx(app: AppHandle) -> Result<Option<String>, String> {
    let _guard = window::BlurSuppressGuard::enter(app.clone());
    let res = tauri::async_runtime::spawn_blocking(scanner::pick_local_vhdx)
        .await
        .map_err(|e| format!("虚拟盘选择任务异常：{e}"))?;
    window::refocus_main_if_visible(&app);
    res
}

#[tauri::command]
async fn vault_attach_existing(
    app: AppHandle,
    vhd_path: String,
    letter: String,
    label: String,
    size_gb: f64,
) -> Result<VaultProbeResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        vault::vault_attach_existing(&app, &vhd_path, &letter, &label, size_gb)
    })
    .await
    .map_err(|e| format!("接管已有容器异常：{e}"))?
}

#[tauri::command]
fn vault_open_drive(letter: String) -> Result<(), String> {
    vault::vault_open_drive(&letter)
}

#[tauri::command]
async fn clash_init_override(
    app: AppHandle,
    options: ClashOverrideOptions,
) -> Result<ClashInitOverrideResult, String> {
    tauri::async_runtime::spawn_blocking(move || clash::clash_init_override(&app, options))
        .await
        .map_err(|e| format!("初始化 Clash 扩展脚本异常：{e}"))?
}

#[tauri::command]
async fn clash_get_state(app: AppHandle) -> Result<ClashStatePayload, String> {
    tauri::async_runtime::spawn_blocking(move || clash::clash_get_state(&app))
        .await
        .map_err(|e| format!("读取 Clash 状态异常：{e}"))
}

#[tauri::command]
async fn clash_add_rule(
    app: AppHandle,
    rule_type: Option<String>,
    target: String,
    proxy: String,
    auto_reload: bool,
) -> Result<ClashMutationResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        clash::clash_add_rule(&app, rule_type, target, proxy, auto_reload)
    })
    .await
    .map_err(|e| format!("写入 Clash 规则异常：{e}"))?
}

#[tauri::command]
async fn clash_remove_rule(
    app: AppHandle,
    rule_type: String,
    target: String,
    auto_reload: bool,
) -> Result<ClashMutationResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        clash::clash_remove_rule(&app, rule_type, target, auto_reload)
    })
    .await
    .map_err(|e| format!("移除 Clash 规则异常：{e}"))?
}

#[tauri::command]
async fn clash_reload_core(app: AppHandle, mode: Option<String>) -> Result<ClashReloadResult, String> {
    let m = mode.unwrap_or_else(|| "reload".into());
    tauri::async_runtime::spawn_blocking(move || clash::clash_reload_core(&app, &m))
        .await
        .map_err(|e| format!("重载 Clash 内核异常：{e}"))?
}

#[tauri::command]
async fn clash_list_processes() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(clash::clash_list_processes)
        .await
        .map_err(|e| format!("枚举运行进程异常：{e}"))
}

#[tauri::command]
async fn clash_get_runtime_status(app: AppHandle) -> Result<ClashRuntimeStatus, String> {
    tauri::async_runtime::spawn_blocking(move || clash::clash_get_runtime_status(&app))
        .await
        .map_err(|e| format!("读取 Clash 运行状态异常：{e}"))
}

#[tauri::command]
async fn clash_toggle_proxy(app: AppHandle) -> Result<ClashToggleResult, String> {
    tauri::async_runtime::spawn_blocking(move || clash::clash_toggle_proxy(&app))
        .await
        .map_err(|e| format!("切换 Clash 代理异常：{e}"))?
}

#[tauri::command]
async fn clash_set_sysproxy(app: AppHandle, enable: bool) -> Result<ClashToggleResult, String> {
    tauri::async_runtime::spawn_blocking(move || clash::clash_set_sysproxy(&app, enable))
        .await
        .map_err(|e| format!("切换系统代理异常：{e}"))?
}

#[tauri::command]
async fn clash_set_tun(app: AppHandle, enable: bool) -> Result<ClashToggleResult, String> {
    tauri::async_runtime::spawn_blocking(move || clash::clash_set_tun(&app, enable))
        .await
        .map_err(|e| format!("切换 TUN 模式异常：{e}"))?
}

#[tauri::command]
async fn clash_set_mode(app: AppHandle, mode: String) -> Result<ClashToggleResult, String> {
    tauri::async_runtime::spawn_blocking(move || clash::clash_set_mode(&app, &mode))
        .await
        .map_err(|e| format!("切换代理模式异常：{e}"))?
}

#[tauri::command]
async fn clash_control_client(app: AppHandle, action: String) -> Result<ClashToggleResult, String> {
    tauri::async_runtime::spawn_blocking(move || clash::clash_control_client(&app, &action))
        .await
        .map_err(|e| format!("控制 Clash 客户端异常：{e}"))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mutex_name = to_wide(SINGLE_INSTANCE_MUTEX);
    let event_name = to_wide(SHOW_MAIN_EVENT);

    let (mutex_raw, event_raw) = unsafe {
        let mutex = match CreateMutexW(None, false, PCWSTR(mutex_name.as_ptr())) {
            Ok(h) => h,
            Err(_) => HANDLE::default(),
        };
        if GetLastError() == ERROR_ALREADY_EXISTS {
            if let Ok(evt) = OpenEventW(EVENT_MODIFY_STATE, false, PCWSTR(event_name.as_ptr())) {
                let _ = SetEvent(evt);
                let _ = CloseHandle(evt);
            }
            if !mutex.is_invalid() {
                let _ = CloseHandle(mutex);
            }
            return;
        }
        let evt = match CreateEventW(None, false, false, PCWSTR(event_name.as_ptr())) {
            Ok(h) => h,
            Err(_) => HANDLE::default(),
        };
        (mutex.0 as isize, evt.0 as isize)
    };
    let _instance_handles = InstanceHandles(mutex_raw, event_raw);

    if std::env::var_os("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_none() {
        std::env::set_var(
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "--disable-background-networking --disable-sync --disable-extensions --disable-component-update --disable-default-apps --no-pings --disable-gpu-shader-disk-cache --disk-cache-size=1048576 --media-cache-size=1 --renderer-process-limit=2 --disable-webgl --disable-webgl2 --disable-3d-apis --disable-speech-api --disable-spell-checking --disable-breakpad --disable-domain-reliability --disable-features=Translate,OptimizationHints,MediaRouter,AutofillServerCommunication,CertificateTransparencyComponentUpdater,msEdgeOnRamp,msSmartScreenProtection --js-flags=--max-old-space-size=64",
        );
    }

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(AppsState {
            apps: RwLock::new(Vec::new()),
        })
        .manage(BluetoothState::default())
        .manage(RecentFilesState::default())
        .manage(ShellStreamState::default())
        .manage(Tools3000SearchState::default())
        .manage(tailremote_viewer::TailremoteViewerState::default())
        .manage(UpdaterState::default())
        .setup(move |app| {
            let handle = app.handle().clone();
            let _log_path = logger::init(&handle);

            if event_raw != 0 {
                let wake_handle = handle.clone();
                std::thread::spawn(move || {
                    let evt = HANDLE(event_raw as *mut std::ffi::c_void);
                    loop {
                        unsafe {
                            let _ = WaitForSingleObject(evt, INFINITE);
                        }
                        if SHUTTING_DOWN.load(Ordering::SeqCst) {
                            break;
                        }
                        logger::info("app", "single-instance wakeup received; showing main window");
                        window::show_main_window(&wake_handle);
                    }
                });
            }

            let initial_settings = settings::load_settings(&handle);
            let _ = settings::scripts_dir(&handle);
            if let Err(e) = vault::ensure_vault_runtime(&handle) {
                logger::warn("vault", &format!("runtime init failed: {e}"));
            }
            let initial_usage = usage::load_usage(&handle);
            let initial_pins = usage::load_pins(&handle);
            let initial_onboarding_completed = initial_settings.core.general.onboarding_completed;
            let initial_fx = fx::load_cached_fx(&handle);
            let initial_bindings = settings::build_effective_global_bindings(&initial_settings);
            let initial_custom_dirs = extract_custom_app_dirs(&initial_settings);
            let initial_theme_mode = initial_settings.core.appearance.theme_mode.clone();
            let initial_default_ime = initial_settings.core.general.default_input_method.clone();
            let initial_material = initial_settings.core.appearance.material.clone();
            let initial_opacity = initial_settings.core.appearance.glass_opacity;
            let initial_contrast_guard = initial_settings.core.appearance.contrast_guard;
            let initial_monitor_mode = initial_settings.core.general.multi_monitor_mode.clone();
            let initial_hide_on_blur = initial_settings.core.general.hide_on_blur;
            let initial_idle_mode = initial_settings.core.general.idle_memory_mode.clone();
            let initial_idle_destroy_min = initial_settings.core.general.idle_destroy_minutes;
            let initial_tr_escape = initial_settings
                .modules
                .get("bridge-tailremote")
                .and_then(|m| m.config.get("viewerEscapeKey"))
                .and_then(|v| v.as_str())
                .unwrap_or("double_rctrl")
                .to_string();
            tailremote_hook::set_escape_key_mode(&initial_tr_escape);

            app.manage(SettingsState {
                settings: RwLock::new(initial_settings),
            });
            app.manage(UsageState(RwLock::new(initial_usage)));
            app.manage(PinsState(RwLock::new(initial_pins)));
            app.manage(FxState(RwLock::new(initial_fx)));

            let initial_positions = window::load_window_positions(&handle);

            app.manage(WindowState {
                theme_mode: Mutex::new(initial_theme_mode),
                default_input_method: Mutex::new(initial_default_ime),
                material: Mutex::new(initial_material.clone()),
                multi_monitor_mode: Mutex::new(initial_monitor_mode.clone()),
                hide_on_blur: AtomicBool::new(initial_hide_on_blur),
                idle_memory_mode: Mutex::new(initial_idle_mode),
                idle_destroy_minutes: std::sync::atomic::AtomicU32::new(initial_idle_destroy_min),
                extended_frame: AtomicBool::new(false),
                visible: AtomicBool::new(false),
                last_shown: Mutex::new(None),
                prev_foreground: Mutex::new(None),
                tray_visible: AtomicBool::new(false),
                tray_pending_show: AtomicBool::new(false),
                tray_last_shown: Mutex::new(None),
                tray_anchor: Mutex::new((0, 0)),
                tray_hide_gen: AtomicU64::new(0),
                main_hide_gen: AtomicU64::new(0),
                main_show_gen: AtomicU64::new(0),
                main_user_typed: AtomicBool::new(false),
                main_pending_show: AtomicBool::new(false),
                pending_prefill: Mutex::new(None),
                pending_command_id: Mutex::new(None),
                positions: Mutex::new(initial_positions),
                positions_save_gen: AtomicU64::new(0),
                main_programmatic_move_until: Mutex::new(None),
                settings_programmatic_move_until: Mutex::new(None),
                blur_suppress_count: std::sync::atomic::AtomicU32::new(0),
                frontend_blur_suppress: AtomicBool::new(false),
                appearance_preview_active: AtomicBool::new(false),
                preview_dock_side: std::sync::atomic::AtomicI8::new(1),
                contrast_guard: AtomicBool::new(initial_contrast_guard),
                backdrop_luma_grid: Mutex::new(None),
                backdrop_luma_gen: AtomicU64::new(0),
                backdrop_luma_last_emit: Mutex::new(None),
                backdrop_luma_last: Mutex::new(None),
                main_uncloaked_gen: AtomicU64::new(0),
                main_ready: AtomicBool::new(false),
                main_paint_sync_started: Mutex::new(None),
            });

            let applied_material = window::configure_main_window(
                &handle,
                &initial_material,
                initial_opacity,
                &initial_monitor_mode,
            );
            if let Some(ws) = handle.try_state::<WindowState>() {
                if let Ok(mut guard) = ws.material.lock() {
                    *guard = applied_material;
                }
            }

            let hotkey_mgr = HotkeyManager::start(handle.clone(), initial_bindings);
            if let Ok(w) = hotkey_mgr.startup_warning.read() {
                if let Some(msg) = w.as_deref() {
                    logger::warn("hotkey", msg);
                }
            }
            app.manage(hotkey_mgr);

            tray::setup_tray(&handle)?;
            logger::info("tray", "tray icon initialized");

            if let Some(main_win) = app.get_webview_window("main") {
                window::attach_main_window_handlers(&handle, &main_win);
            }

            // One-time background Start Menu .lnk scan
            spawn_apps_rescan(&handle, initial_custom_dirs, false);

            // One-time cached Bluetooth device snapshot (no radio scan, no polling)
            let bt_handle = handle.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let list = bluetooth::list_paired_devices();
                if let Some(state) = bt_handle.try_state::<BluetoothState>() {
                    if let Ok(mut guard) = state.0.write() {
                        *guard = list;
                    }
                }
            });

            // Auto-open single-screen welcome onboarding for brand-new installations
            if !initial_onboarding_completed {
                let onboard_handle = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(650));
                    let _ = window::open_settings_window(&onboard_handle, Some("core:welcome".into()));
                });
            }

            // Notify user once after a silent in-app self-update relaunch and show release notes
            if let Some(updated_info) = updater::consume_just_updated_info(&handle) {
                let hud_handle = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(900));
                    hud::show(
                        &hud_handle,
                        &format!("Alight 已自动更新至 v{}", updated_info.version),
                        hud::HudKind::Success,
                    );
                    if initial_onboarding_completed {
                        let _ = window::open_settings_window(
                            &hud_handle,
                            Some("core:diagnostics".into()),
                        );
                    }
                });
            }

            // Check for updates after startup and periodically while online (non-forced)
            updater::spawn_update_monitor(handle.clone());

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            get_hotkey_conflicts,
            update_core_general,
            set_launch_at_startup,
            confirm_main_backdrop_painted,
            update_core_appearance,
            update_core_backup,
            detect_sync_folders,
            pick_local_folder,
            pick_open_kitepack,
            pick_save_kitepack,
            export_kitepack,
            create_backup_snapshot,
            list_backup_snapshots,
            delete_backup_snapshot,
            inspect_kitepack,
            restore_kitepack,
            open_backup_dir,
            set_toggle_hotkey,
            toggle_module,
            update_module_config,
            update_command_state,
            set_command_hotkey,
            upsert_dynamic_command,
            delete_dynamic_command,
            pause_global_hotkeys,
            get_apps,
            rescan_apps,
            launch_app,
            open_ms_settings,
            list_bluetooth_devices,
            toggle_bluetooth_device,
            list_recent_files,
            launch_recent_file,
            reveal_recent_file,
            get_app_usage,
            get_pinned_items,
            toggle_pin_item,
            check_app_update,
            get_update_status,
            take_just_updated_info,
            install_app_update,
            get_fx_rates,
            refresh_fx_rates,
            pick_local_file,
            open_url,
            show_main_window,
            hide_window,
            is_main_visible,
            get_window_material,
            get_memory_mb,
            get_memory_breakdown,
            trim_memory_now,
            main_window_ready,
            show_hud,
            set_appearance_live_preview,
            set_blur_suppress,
            focus_main_window,
            mark_main_typed,
            apply_default_ime,
            cancel_tools3000_search,
            get_system_theme,
            open_settings_window,
            show_settings_window,
            minimize_settings_window,
            close_settings_window,
            get_tray_menu_info,
            show_tray_menu_ready,
            hide_tray_menu,
            tray_menu_action,
            copy_to_clipboard,
            get_startup_warning,
            log_frontend,
            open_logs_dir,
            open_config_dir,
            open_scripts_dir,
            open_in_arke_or_explorer,
            detect_bridges_status,
            arke_api,
            open_arke_ui,
            tools3000_todo,
            tools3000_status,
            tools3000_file_search,
            tools3000_content_search,
            argus_mcp_call,
            open_argus_ui,
            tailremote_quick_status,
            tailremote_action,
            open_tailremote_ui,
            open_tailremote_viewer,
            tailremote_viewer_command,
            tailremote_viewer_get_offline_info,
            tailremote_viewer_start_wake,
            tailremote_viewer_cancel_wake,
            tailremote_viewer_retry_connect,
            tailremote_viewer_close_offline,
            mi_hyperconnect_quick_status,
            mi_hyperconnect_status,
            mi_hyperconnect_toggle_daemon,
            mi_hyperconnect_send_ui,
            mi_hyperconnect_open_settings,
            mi_hyperconnect_open_receive_dir,
            run_system_action,
            scan_script_commands,
            run_script_command,
            run_shell_command,
            start_shell_stream,
            start_script_stream,
            cancel_shell_stream,
            vault_probe,
            vault_submit_job,
            vault_sync_engine_settings,
            vault_list_removable_drives,
            vault_trigger_bootstrap,
            vault_open_logs_dir,
            vault_open_drive,
            vault_attach_existing,
            vault_inspect_vhdx_size,
            pick_local_vhdx,
            clash_init_override,
            clash_get_state,
            clash_add_rule,
            clash_remove_rule,
            clash_reload_core,
            clash_list_processes,
            clash_get_runtime_status,
            clash_toggle_proxy,
            clash_set_sysproxy,
            clash_set_tun,
            clash_set_mode,
            clash_control_client
        ])
        .build(tauri::generate_context!())
        .expect("error while building alight application");

    app.run(|_app_handle, event| {
        if let tauri::RunEvent::ExitRequested { api, .. } = event {
            if !SHUTTING_DOWN.load(Ordering::SeqCst) {
                api.prevent_exit();
            }
        }
    });
}
