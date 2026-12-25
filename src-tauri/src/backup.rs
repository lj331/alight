use crate::hotkey::HotkeyManager;
use crate::logger;
use crate::settings::{self, AppSettings, CoreBackupSettings};
use crate::usage::{self, AppUsageEntry, UsageState};
use crate::util::{atomic_write_bytes, format_utc_stamp, strip_utf8_bom};
use crate::window;
use crate::SettingsState;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

const KITEPACK_FORMAT: &str = "alight-backup";
const LEGACY_KITEPACK_FORMAT: &str = "kite-backup";
const KITEPACK_SCHEMA_VERSION: u32 = 1;
const SCRIPT_EXTS: &[&str] = &["ps1", "bat", "cmd", "py"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KitepackIncludes {
    pub settings: bool,
    pub scripts: bool,
    pub usage: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KitepackScriptFile {
    pub relative_path: String,
    pub content_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KitepackPayload {
    pub format: String,
    pub schema_version: u32,
    pub app_version: String,
    pub created_at: String,
    pub created_at_unix: u64,
    pub machine_name: String,
    pub includes: KitepackIncludes,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settings: Option<Value>,
    #[serde(default)]
    pub scripts: Vec<KitepackScriptFile>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage: Option<HashMap<String, AppUsageEntry>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncFolderSuggestion {
    pub label: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSnapshotEntry {
    pub path: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub modified_at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KitepackInspectResult {
    pub path: String,
    pub format: String,
    pub schema_version: u32,
    pub app_version: String,
    pub created_at: String,
    pub machine_name: String,
    pub has_settings: bool,
    pub has_scripts: bool,
    pub has_usage: bool,
    pub module_count: usize,
    pub command_count: usize,
    pub script_count: usize,
    pub usage_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KitepackRestoreResult {
    pub settings: AppSettings,
    pub conflict_ids: Vec<String>,
    pub restored_settings: bool,
    pub restored_scripts: usize,
    pub restored_usage: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotCreatedResult {
    pub path: String,
    pub settings: AppSettings,
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Convert Unix seconds to UTC YYYYMMDD-HHMMSS and RFC3339-like string without external crates.
fn format_utc_from_unix(secs: u64) -> (String, String) {
    format_utc_stamp(secs)
}

pub fn default_backup_filename() -> String {
    let (stamp, _) = format_utc_from_unix(now_unix_secs());
    format!("alight-backup-{stamp}.alightpack")
}

fn machine_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "Windows-PC".into())
}

fn is_safe_relative_script_path(rel: &str) -> bool {
    let trimmed = rel.trim();
    if trimmed.is_empty() || trimmed.contains(':') {
        return false;
    }
    let path = Path::new(trimmed);
    if path.is_absolute() {
        return false;
    }
    let mut has_normal = false;
    for comp in path.components() {
        match comp {
            Component::Normal(_) => has_normal = true,
            _ => return false,
        }
    }
    has_normal
}

fn collect_scripts_recursive(base: &Path, dir: &Path, out: &mut Vec<KitepackScriptFile>) {
    let Ok(rd) = fs::read_dir(dir) else {
        return;
    };
    for entry in rd.flatten() {
        let p = entry.path();
        if p.is_dir() {
            collect_scripts_recursive(base, &p, out);
            continue;
        }
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        if !SCRIPT_EXTS.contains(&ext.as_str()) {
            continue;
        }
        let Ok(rel) = p.strip_prefix(base) else {
            continue;
        };
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if !is_safe_relative_script_path(&rel_str) {
            continue;
        }
        if let Ok(bytes) = fs::read(&p) {
            out.push(KitepackScriptFile {
                relative_path: rel_str,
                content_base64: BASE64.encode(&bytes),
            });
        }
    }
}

fn deep_merge_json(base: &mut Value, incoming: &Value) {
    match (base, incoming) {
        (Value::Object(b_map), Value::Object(i_map)) => {
            for (k, v) in i_map {
                match b_map.get_mut(k) {
                    Some(existing) if existing.is_object() && v.is_object() => {
                        deep_merge_json(existing, v);
                    }
                    _ => {
                        b_map.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        (b, i) => *b = i.clone(),
    }
}

pub fn merge_settings_with_policy(
    incoming_val: &Value,
    current: &AppSettings,
    preserve_local_paths: bool,
) -> Result<AppSettings, String> {
    let mut base_val = serde_json::to_value(settings::default_settings())
        .map_err(|e| format!("序列化默认配置失败：{e}"))?;
    deep_merge_json(&mut base_val, incoming_val);
    if let Some(incoming_cmds) = incoming_val.get("commands").and_then(|v| v.as_object()) {
        if let Some(base_obj) = base_val.as_object_mut() {
            base_obj.insert("commands".into(), Value::Object(incoming_cmds.clone()));
        }
    }

    let mut merged: AppSettings = serde_json::from_value(base_val)
        .map_err(|e| format!("解析备份配置结构失败：{e}"))?;
    settings::sanitize_and_merge_defaults(&mut merged);

    if preserve_local_paths {
        merged.core.backup.sync_dir = current.core.backup.sync_dir.clone();
        merged.core.backup.last_backup_at = current.core.backup.last_backup_at;
        merged.core.backup.last_backup_path = current.core.backup.last_backup_path.clone();

        for (mod_id, cur_mod) in &current.modules {
            let Some(dst_mod) = merged.modules.get_mut(mod_id) else {
                continue;
            };
            let (Some(cur_obj), Some(dst_obj)) =
                (cur_mod.config.as_object(), dst_mod.config.as_object_mut())
            else {
                continue;
            };

            if mod_id.starts_with("bridge-") {
                if let Some(bp) = cur_obj.get("binaryPath") {
                    dst_obj.insert("binaryPath".into(), bp.clone());
                }
            }
            if mod_id == "mod-app-launcher" {
                if let Some(dirs) = cur_obj.get("customDirs") {
                    dst_obj.insert("customDirs".into(), dirs.clone());
                }
                if let (Some(cur_shortcuts), Some(dst_shortcuts)) = (
                    cur_obj.get("shortcuts").and_then(|v| v.as_array()),
                    dst_obj.get_mut("shortcuts").and_then(|v| v.as_array_mut()),
                ) {
                    let cur_paths: HashMap<&str, &Value> = cur_shortcuts
                        .iter()
                        .filter_map(|item| {
                            let id = item.get("id").and_then(|v| v.as_str())?;
                            let p = item.get("appPath")?;
                            Some((id, p))
                        })
                        .collect();
                    for item in dst_shortcuts.iter_mut() {
                        if let Some(obj) = item.as_object_mut() {
                            if let Some(id) = obj.get("id").and_then(|v| v.as_str()) {
                                if let Some(cur_path) = cur_paths.get(id) {
                                    obj.insert("appPath".into(), (*cur_path).clone());
                                }
                            }
                        }
                    }
                }
            }
            if mod_id == "mod-script-commands" {
                if let Some(dirs) = cur_obj.get("scriptDirs") {
                    dst_obj.insert("scriptDirs".into(), dirs.clone());
                }
            }
            if mod_id == "mod-private-vault" {
                if let Some(val) = cur_obj.get("backupDir") {
                    dst_obj.insert("backupDir".into(), val.clone());
                }
            }
            if mod_id == "mod-clash-rules" {
                if let Some(val) = cur_obj.get("overridePath") {
                    dst_obj.insert(key_override(), val.clone());
                }
            }
        }
    }

    // Never silently alter Windows startup registry state from a cross-machine backup.
    merged.core.general.launch_at_startup = current.core.general.launch_at_startup;

    Ok(merged)
}

fn key_override() -> String {
    "overridePath".into()
}

fn parse_kitepack_file(path: &Path) -> Result<(String, KitepackPayload), String> {
    let raw = fs::read_to_string(path).map_err(|e| format!("读取备份文件失败：{e}"))?;
    let trimmed = strip_utf8_bom(&raw);
    let val: Value =
        serde_json::from_str(trimmed).map_err(|e| format!("备份文件不是有效的 JSON：{e}"))?;

    let fmt = val
        .get("format")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if fmt == KITEPACK_FORMAT || fmt == LEGACY_KITEPACK_FORMAT {
        let payload: KitepackPayload = serde_json::from_value(val)
            .map_err(|e| format!("解析备份包内容失败：{e}"))?;
        return Ok((fmt, payload));
    }

    // Legacy / raw settings.json compatibility
    if val.get("core").is_some() && val.get("modules").is_some() && val.get("commands").is_some() {
        let modified_unix = fs::metadata(path)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let (_, iso) = format_utc_from_unix(modified_unix);
        let payload = KitepackPayload {
            format: "legacy-settings".into(),
            schema_version: 0,
            app_version: "settings.json".into(),
            created_at: iso,
            created_at_unix: modified_unix,
            machine_name: "未知".into(),
            includes: KitepackIncludes {
                settings: true,
                scripts: false,
                usage: false,
            },
            settings: Some(val),
            scripts: Vec::new(),
            usage: None,
        };
        return Ok(("legacy-settings".to_string(), payload));
    }

    Err("无法识别的备份文件格式，请选择 .alightpack、.kitepack 或 settings.json。".into())
}

pub fn prune_old_snapshots(dir: &Path, keep: usize) -> usize {
    let keep = keep.max(1);
    let mut entries: Vec<(PathBuf, u64)> = fs::read_dir(dir)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            if !p.is_file() {
                return None;
            }
            let name = p.file_name()?.to_str()?;
            let is_alight = name.starts_with("alight-backup-") && name.ends_with(".alightpack");
            let is_legacy = name.starts_with("kite-backup-") && name.ends_with(".kitepack");
            if !is_alight && !is_legacy {
                return None;
            }
            let mtime = e
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            Some((p, mtime))
        })
        .collect();

    if entries.len() <= keep {
        return 0;
    }
    entries.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.0.cmp(&a.0)));
    let mut removed = 0;
    for (old_path, _) in entries.into_iter().skip(keep) {
        if fs::remove_file(&old_path).is_ok() {
            removed += 1;
        }
    }
    removed
}

pub fn build_payload(
    app: &AppHandle,
    current_settings: &AppSettings,
    backup_cfg: &CoreBackupSettings,
) -> KitepackPayload {
    let now_s = now_unix_secs();
    let (_, iso) = format_utc_from_unix(now_s);

    let settings_val = if backup_cfg.include_settings {
        serde_json::to_value(current_settings).ok()
    } else {
        None
    };

    let mut scripts = Vec::new();
    if backup_cfg.include_scripts {
        if let Ok(sdir) = settings::scripts_dir(app) {
            collect_scripts_recursive(&sdir, &sdir, &mut scripts);
        }
    }

    let usage_map = if backup_cfg.include_usage {
        app.try_state::<UsageState>()
            .and_then(|u| u.0.read().ok().map(|g| g.clone()))
    } else {
        None
    };

    KitepackPayload {
        format: KITEPACK_FORMAT.into(),
        schema_version: KITEPACK_SCHEMA_VERSION,
        app_version: env!("CARGO_PKG_VERSION").into(),
        created_at: iso,
        created_at_unix: now_s,
        machine_name: machine_name(),
        includes: KitepackIncludes {
            settings: backup_cfg.include_settings,
            scripts: backup_cfg.include_scripts,
            usage: backup_cfg.include_usage,
        },
        settings: settings_val,
        scripts,
        usage: usage_map,
    }
}

pub fn detect_sync_folders() -> Vec<SyncFolderSuggestion> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();

    let mut push_if_exists = |label: &str, root: PathBuf| {
        if root.is_dir() {
            let target = root.join("AlightBackups");
            let key = target.to_string_lossy().to_lowercase();
            if seen.insert(key) {
                out.push(SyncFolderSuggestion {
                    label: label.to_string(),
                    path: target.to_string_lossy().to_string(),
                });
            }
        }
    };

    if let Ok(od) = std::env::var("OneDrive") {
        push_if_exists("Microsoft OneDrive", PathBuf::from(od));
    }
    if let Ok(odc) = std::env::var("OneDriveConsumer") {
        push_if_exists("Microsoft OneDrive", PathBuf::from(odc));
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let base = PathBuf::from(&profile);
        push_if_exists("Microsoft OneDrive", base.join("OneDrive"));
        push_if_exists("Google Drive", base.join("Google Drive"));
    }
    push_if_exists("Google Drive", PathBuf::from(r"G:\My Drive"));
    push_if_exists("Google Drive", PathBuf::from(r"G:\我的云端硬盘"));

    out
}

pub fn export_kitepack(app: &AppHandle, target_path: &str) -> Result<AppSettings, String> {
    let trimmed = target_path.trim();
    if trimmed.is_empty() {
        return Err("导出路径不能为空。".into());
    }
    let state = app
        .try_state::<SettingsState>()
        .ok_or_else(|| "无法访问设置状态。".to_string())?;
    let mut next = state
        .settings
        .read()
        .map_err(|_| "读取设置失败。".to_string())?
        .clone();

    let payload = build_payload(app, &next, &next.core.backup);
    let json_bytes = serde_json::to_vec_pretty(&payload)
        .map_err(|e| format!("序列化备份包失败：{e}"))?;
    atomic_write_bytes(Path::new(trimmed), &json_bytes)?;

    next.core.backup.last_backup_at = Some(now_unix_ms());
    next.core.backup.last_backup_path = Some(trimmed.to_string());
    settings::save_settings(app, &next)?;
    if let Ok(mut guard) = state.settings.write() {
        *guard = next.clone();
    }
    let conflicts = app
        .try_state::<HotkeyManager>()
        .map(|h| h.get_conflict_ids())
        .unwrap_or_default();
    let _ = app.emit(
        "launcher://settings-updated",
        json!({ "settings": next, "conflictIds": conflicts }),
    );
    Ok(next)
}

pub fn create_backup_snapshot(app: &AppHandle) -> Result<SnapshotCreatedResult, String> {
    let state = app
        .try_state::<SettingsState>()
        .ok_or_else(|| "无法访问设置状态。".to_string())?;
    let mut next = state
        .settings
        .read()
        .map_err(|_| "读取设置失败。".to_string())?
        .clone();

    let sync_dir_str = next.core.backup.sync_dir.trim().to_string();
    if sync_dir_str.is_empty() {
        return Err("请先设置备份同步目录。".into());
    }
    let sync_dir = PathBuf::from(&sync_dir_str);
    fs::create_dir_all(&sync_dir).map_err(|e| format!("创建备份目录失败：{e}"))?;

    let target = sync_dir.join(default_backup_filename());
    let payload = build_payload(app, &next, &next.core.backup);
    let json_bytes = serde_json::to_vec_pretty(&payload)
        .map_err(|e| format!("序列化备份快照失败：{e}"))?;
    atomic_write_bytes(&target, &json_bytes)?;

    let keep = next.core.backup.keep_snapshots.clamp(1, 50) as usize;
    let pruned = prune_old_snapshots(&sync_dir, keep);
    if pruned > 0 {
        logger::info("backup", &format!("pruned {pruned} old snapshots in {}", sync_dir.display()));
    }

    let path_str = target.to_string_lossy().to_string();
    next.core.backup.last_backup_at = Some(now_unix_ms());
    next.core.backup.last_backup_path = Some(path_str.clone());
    settings::save_settings(app, &next)?;
    if let Ok(mut guard) = state.settings.write() {
        *guard = next.clone();
    }
    let conflicts = app
        .try_state::<HotkeyManager>()
        .map(|h| h.get_conflict_ids())
        .unwrap_or_default();
    let _ = app.emit(
        "launcher://settings-updated",
        json!({ "settings": next, "conflictIds": conflicts }),
    );
    Ok(SnapshotCreatedResult {
        path: path_str,
        settings: next,
    })
}

pub fn list_backup_snapshots(app: &AppHandle) -> Vec<BackupSnapshotEntry> {
    let Some(state) = app.try_state::<SettingsState>() else {
        return Vec::new();
    };
    let sync_dir_str = state
        .settings
        .read()
        .map(|s| s.core.backup.sync_dir.trim().to_string())
        .unwrap_or_default();
    if sync_dir_str.is_empty() {
        return Vec::new();
    }
    let dir = PathBuf::from(&sync_dir_str);
    let Ok(rd) = fs::read_dir(&dir) else {
        return Vec::new();
    };

    let mut list = Vec::new();
    for entry in rd.flatten() {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let Some(name) = p.file_name().and_then(|n| n.to_str()).map(|s| s.to_string()) else {
            continue;
        };
        let lower_name = name.to_ascii_lowercase();
        if !lower_name.ends_with(".alightpack") && !lower_name.ends_with(".kitepack") {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let modified_at = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        list.push(BackupSnapshotEntry {
            path: p.to_string_lossy().to_string(),
            file_name: name,
            size_bytes: meta.len(),
            modified_at,
        });
    }
    list.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
    list
}

pub fn delete_backup_snapshot(app: &AppHandle, target_path: &str) -> Result<(), String> {
    let state = app
        .try_state::<SettingsState>()
        .ok_or_else(|| "无法访问设置状态。".to_string())?;
    let sync_dir_str = state
        .settings
        .read()
        .map(|s| s.core.backup.sync_dir.trim().to_string())
        .unwrap_or_default();
    if sync_dir_str.is_empty() {
        return Err("未配置备份目录。".into());
    }
    let sync_canon = fs::canonicalize(&sync_dir_str)
        .map_err(|_| "备份目录不存在。".to_string())?;
    let target_canon = fs::canonicalize(target_path.trim())
        .map_err(|_| "快照文件不存在。".to_string())?;
    if !target_canon.starts_with(&sync_canon) {
        return Err("安全拦截：只能删除备份目录内的快照文件。".into());
    }
    let is_pack = target_canon
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("alightpack") || e.eq_ignore_ascii_case("kitepack"));
    if !is_pack {
        return Err("只能删除 .alightpack 或 .kitepack 快照文件。".into());
    }
    fs::remove_file(&target_canon).map_err(|e| format!("删除快照失败：{e}"))?;
    Ok(())
}

pub fn inspect_kitepack(path: &str) -> Result<KitepackInspectResult, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("备份文件路径不能为空。".into());
    }
    let (format, payload) = parse_kitepack_file(Path::new(trimmed))?;
    let module_count = payload
        .settings
        .as_ref()
        .and_then(|v| v.get("modules"))
        .and_then(|v| v.as_object())
        .map(|m| m.len())
        .unwrap_or(0);
    let command_count = payload
        .settings
        .as_ref()
        .and_then(|v| v.get("commands"))
        .and_then(|v| v.as_object())
        .map(|m| m.len())
        .unwrap_or(0);
    let script_count = payload.scripts.len();
    let usage_count = payload.usage.as_ref().map(|u| u.len()).unwrap_or(0);

    Ok(KitepackInspectResult {
        path: trimmed.to_string(),
        format,
        schema_version: payload.schema_version,
        app_version: payload.app_version,
        created_at: payload.created_at,
        machine_name: payload.machine_name,
        has_settings: payload.settings.is_some(),
        has_scripts: script_count > 0,
        has_usage: payload.usage.is_some(),
        module_count,
        command_count,
        script_count,
        usage_count,
    })
}

pub fn restore_kitepack(
    app: &AppHandle,
    path: &str,
    preserve_local_paths: bool,
    restore_settings: bool,
    restore_scripts: bool,
    restore_usage: bool,
) -> Result<KitepackRestoreResult, String> {
    let (_, payload) = parse_kitepack_file(Path::new(path.trim()))?;
    let settings_state = app
        .try_state::<SettingsState>()
        .ok_or_else(|| "无法访问设置状态。".to_string())?;
    let current = settings_state
        .settings
        .read()
        .map_err(|_| "读取当前设置失败。".to_string())?
        .clone();

    let mut next_settings = current.clone();
    let mut restored_settings_flag = false;
    let mut conflict_ids = app
        .try_state::<HotkeyManager>()
        .map(|h| h.get_conflict_ids())
        .unwrap_or_default();

    if restore_settings {
        if let Some(ref incoming_val) = payload.settings {
            if let Ok(settings_file) = settings::settings_path(app) {
                if settings_file.exists() {
                    let bak = settings_file.with_file_name("settings.json.pre-restore.bak");
                    let _ = fs::copy(&settings_file, &bak);
                }
            }
            next_settings = merge_settings_with_policy(incoming_val, &current, preserve_local_paths)?;
            let mode = if next_settings.core.general.multi_monitor_mode == "primary" {
                "primary".to_string()
            } else {
                "cursor".to_string()
            };
            let idle_mode = if next_settings.core.general.idle_memory_mode == "zero" {
                "zero".to_string()
            } else {
                "standby".to_string()
            };
            let idle_minutes = next_settings.core.general.idle_destroy_minutes.clamp(1, 60);
            let default_ime = if next_settings.core.general.default_input_method == "zh" {
                "zh".to_string()
            } else {
                "en".to_string()
            };
            next_settings.core.general.launch_at_startup = current.core.general.launch_at_startup;
            next_settings.core.general.multi_monitor_mode = mode.clone();
            next_settings.core.general.idle_memory_mode = idle_mode.clone();
            next_settings.core.general.idle_destroy_minutes = idle_minutes;
            next_settings.core.general.default_input_method = default_ime.clone();

            settings::save_settings(app, &next_settings)?;
            if let Ok(mut guard) = settings_state.settings.write() {
                *guard = next_settings.clone();
            }
            window::apply_theme_to_all_windows(
                app,
                &next_settings.core.appearance.material,
                next_settings.core.appearance.glass_opacity,
                &next_settings.core.appearance.theme_mode,
            );
            if let Some(ws) = app.try_state::<window::WindowState>() {
                ws.hide_on_blur.store(
                    next_settings.core.general.hide_on_blur,
                    std::sync::atomic::Ordering::SeqCst,
                );
                if let Ok(mut guard) = ws.multi_monitor_mode.lock() {
                    *guard = mode;
                }
                if let Ok(mut guard) = ws.idle_memory_mode.lock() {
                    *guard = idle_mode;
                }
                ws.idle_destroy_minutes
                    .store(idle_minutes, std::sync::atomic::Ordering::SeqCst);
                if let Ok(mut guard) = ws.default_input_method.lock() {
                    *guard = default_ime;
                }
            }
            let prev_dirs = crate::extract_custom_app_dirs(&current);
            let next_dirs = crate::extract_custom_app_dirs(&next_settings);
            if prev_dirs != next_dirs {
                crate::spawn_apps_rescan(app, next_dirs, false);
            }
            if let Err(e) = crate::vault::vault_sync_engine_settings(app) {
                logger::warn("backup", &format!("post-restore vault sync skipped: {e}"));
            }
            if let Some(hk) = app.try_state::<HotkeyManager>() {
                let effective = settings::build_effective_global_bindings(&next_settings);
                let res = hk.apply_effective_bindings(
                    effective,
                    true,
                    std::collections::HashSet::new(),
                );
                conflict_ids = res.conflict_ids;
            }
            restored_settings_flag = true;
        }
    }

    let mut restored_scripts = 0usize;
    if restore_scripts && !payload.scripts.is_empty() {
        let sdir = settings::scripts_dir(app)?;
        for sf in &payload.scripts {
            if !is_safe_relative_script_path(&sf.relative_path) {
                logger::warn(
                    "backup",
                    &format!("skipped unsafe script path in backup: {}", sf.relative_path),
                );
                continue;
            }
            let Ok(bytes) = BASE64.decode(&sf.content_base64) else {
                continue;
            };
            let dest = sdir.join(&sf.relative_path);
            if let Some(parent) = dest.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if fs::write(&dest, &bytes).is_ok() {
                restored_scripts += 1;
            }
        }
    }

    let mut restored_usage_flag = false;
    if restore_usage {
        if let Some(ref map) = payload.usage {
            let mut normalized = HashMap::with_capacity(map.len());
            for (k, v) in map {
                let nk = usage::normalize_usage_key(k);
                if !nk.is_empty() {
                    normalized.insert(nk, v.clone());
                }
            }
            usage::save_usage(app, &normalized)?;
            if let Some(usage_state) = app.try_state::<UsageState>() {
                if let Ok(mut guard) = usage_state.0.write() {
                    *guard = normalized.clone();
                }
            }
            let _ = app.emit("launcher://usage-updated", &normalized);
            restored_usage_flag = true;
        }
    }

    let _ = app.emit(
        "launcher://settings-updated",
        json!({ "settings": next_settings, "conflictIds": conflict_ids }),
    );

    Ok(KitepackRestoreResult {
        settings: next_settings,
        conflict_ids,
        restored_settings: restored_settings_flag,
        restored_scripts,
        restored_usage: restored_usage_flag,
    })
}

pub fn maybe_backup_on_exit(app: &AppHandle) {
    let should = app
        .try_state::<SettingsState>()
        .and_then(|s| s.settings.read().ok().map(|g| g.core.backup.clone()))
        .map(|b| b.auto_backup_on_exit && !b.sync_dir.trim().is_empty())
        .unwrap_or(false);
    if !should {
        return;
    }
    if let Err(e) = create_backup_snapshot(app) {
        logger::warn("backup", &format!("auto backup on exit failed: {e}"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_relative_script_paths_against_traversal() {
        assert!(is_safe_relative_script_path("hello.ps1"));
        assert!(is_safe_relative_script_path("sub/clean.bat"));
        assert!(!is_safe_relative_script_path("../evil.ps1"));
        assert!(!is_safe_relative_script_path(r"C:\Windows\cmd.exe"));
        assert!(!is_safe_relative_script_path("/etc/passwd"));
        assert!(!is_safe_relative_script_path(""));
    }

    #[test]
    fn deep_merge_preserves_local_paths_and_new_default_keys() {
        let mut current = settings::default_settings();
        current.core.backup.sync_dir = r"D:\OneDrive\AlightBackups".into();
        if let Some(m) = current.modules.get_mut("bridge-tools3000") {
            m.config["binaryPath"] = json!(r"D:\Custom\tools3000-cli.exe");
        }
        if let Some(m) = current.modules.get_mut("mod-app-launcher") {
            m.config["customDirs"] = json!([r"D:\PortableApps"]);
        }

        let incoming = json!({
            "version": 2,
            "core": {
                "appearance": { "accentColor": "#ff7348" },
                "backup": { "syncDir": r"E:\OtherMachine\Backups", "keepSnapshots": 25 }
            },
            "modules": {
                "bridge-tools3000": { "enabled": true, "config": { "binaryPath": r"C:\Wrong\cli.exe" } },
                "mod-app-launcher": { "enabled": true, "config": { "customDirs": [r"C:\Wrong"] } }
            }
        });

        let merged = merge_settings_with_policy(&incoming, &current, true).unwrap();
        assert_eq!(merged.core.appearance.accent_color, "#ff7348");
        assert_eq!(merged.core.backup.keep_snapshots, 25);
        assert_eq!(merged.core.backup.sync_dir, r"D:\OneDrive\AlightBackups");
        assert_eq!(
            merged.modules["bridge-tools3000"].config["binaryPath"],
            json!(r"D:\Custom\tools3000-cli.exe")
        );
        assert_eq!(
            merged.modules["mod-app-launcher"].config["customDirs"],
            json!([r"D:\PortableApps"])
        );
        // Default key missing in incoming is preserved
        assert_eq!(merged.core.general.toggle_hotkey, "Alt+Space");
    }

    #[test]
    fn prunes_old_snapshots_keeping_newest() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("alight_backup_prune_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        for i in 1..=5 {
            let ext = if i % 2 == 0 {
                format!("alight-backup-2026120{i}-000000.alightpack")
            } else {
                format!("kite-backup-2026120{i}-000000.kitepack")
            };
            let p = dir.join(ext);
            fs::write(&p, b"{}").unwrap();
            std::thread::sleep(std::time::Duration::from_millis(15));
        }
        let removed = prune_old_snapshots(&dir, 2);
        assert_eq!(removed, 3);
        let remaining = fs::read_dir(&dir).unwrap().count();
        assert_eq!(remaining, 2);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn merge_respects_deleted_default_commands_and_preserves_shortcut_app_path() {
        let mut current = settings::default_settings();
        current.modules.get_mut("mod-app-launcher").unwrap().config["shortcuts"] = json!([
            { "id": "mod-app-launcher.wechat", "title": "微信", "appPath": r"C:\Local\WeChat.lnk" }
        ]);

        let mut incoming_settings = settings::default_settings();
        if let Some(engines) = incoming_settings
            .modules
            .get_mut("mod-web-search")
            .and_then(|m| m.config.get_mut("engines"))
            .and_then(|v| v.as_array_mut())
        {
            engines.retain(|e| e.get("id").and_then(|v| v.as_str()) != Some("mod-web-search.google"));
        }
        incoming_settings.commands.remove("mod-web-search.google");
        incoming_settings.modules.get_mut("mod-app-launcher").unwrap().config["shortcuts"] = json!([
            { "id": "mod-app-launcher.wechat", "title": "微信", "appPath": r"Z:\Other\WeChat.lnk" }
        ]);

        let incoming_val = serde_json::to_value(&incoming_settings).unwrap();
        let merged = merge_settings_with_policy(&incoming_val, &current, true).unwrap();
        assert!(!merged.commands.contains_key("mod-web-search.google"));
        assert_eq!(
            merged.modules["mod-app-launcher"].config["shortcuts"][0]["appPath"],
            json!(r"C:\Local\WeChat.lnk")
        );
    }

    #[test]
    fn merge_preserves_local_launch_at_startup_regardless_of_path_policy() {
        let mut current = settings::default_settings();
        current.core.general.launch_at_startup = false;

        let mut incoming_settings = settings::default_settings();
        incoming_settings.core.general.launch_at_startup = true;
        let incoming_val = serde_json::to_value(&incoming_settings).unwrap();

        let merged_preserve = merge_settings_with_policy(&incoming_val, &current, true).unwrap();
        assert!(!merged_preserve.core.general.launch_at_startup);

        let merged_no_preserve = merge_settings_with_policy(&incoming_val, &current, false).unwrap();
        assert!(!merged_no_preserve.core.general.launch_at_startup);
    }
}
