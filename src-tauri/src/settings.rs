use crate::util::{atomic_write_str, strip_utf8_bom};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};
use windows::core::PCWSTR;
use windows::Win32::Foundation::ERROR_FILE_NOT_FOUND;
use windows::Win32::System::Registry::{
    RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
    KEY_SET_VALUE, REG_SZ,
};

fn default_empty_obj() -> serde_json::Value {
    json!({})
}

fn default_version() -> u32 {
    2
}

fn default_keep_query_modules() -> Vec<String> {
    vec!["mod-calculator".into(), "mod-quick-tools".into()]
}

fn default_idle_memory_mode() -> String {
    "standby".into()
}

fn default_idle_destroy_minutes() -> u32 {
    3
}

fn default_input_method() -> String {
    "en".into()
}

pub fn normalize_default_input_method(value: &str) -> &'static str {
    match value {
        "zh" => "zh",
        "off" => "off",
        _ => "en",
    }
}

fn default_theme_mode() -> String {
    "system".into()
}

fn default_glass_preset() -> String {
    "native".into()
}

fn default_true() -> bool {
    true
}

pub fn normalize_glass_preset(value: &str) -> &'static str {
    match value {
        "crystal" => "crystal",
        "frosted" => "frosted",
        "solid" => "solid",
        _ => "native",
    }
}

fn default_dashboard_quick_modules() -> Vec<String> {
    vec!["mod-clash-rules".into()]
}

fn default_dashboard_app_limit() -> u32 {
    5
}

pub const KNOWN_DASHBOARD_QUICK_MODULES: &[&str] = &[
    "mod-clash-rules",
    "mod-private-vault",
    "bridge-tailremote",
    "bridge-mi-hyperconnect",
];

pub fn normalize_dashboard_quick_modules(raw: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for id in raw {
        let trimmed = id.trim();
        if KNOWN_DASHBOARD_QUICK_MODULES.contains(&trimmed) && seen.insert(trimmed) {
            out.push(trimmed.to_string());
        }
    }
    out
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CoreGeneralSettings {
    pub launch_at_startup: bool,
    pub hide_on_blur: bool,
    pub multi_monitor_mode: String, // "cursor" | "primary"
    pub clear_query_on_hide: bool,
    pub toggle_hotkey: String,
    #[serde(default = "default_keep_query_modules")]
    pub keep_query_modules: Vec<String>,
    #[serde(default = "default_idle_memory_mode")]
    pub idle_memory_mode: String, // "standby" | "zero"
    #[serde(default = "default_idle_destroy_minutes")]
    pub idle_destroy_minutes: u32, // 1..=60
    #[serde(default = "default_input_method")]
    pub default_input_method: String, // "en" | "zh" | "off"
    #[serde(default = "default_true")]
    pub onboarding_completed: bool,
    #[serde(default = "default_true")]
    pub show_empty_state_dashboard: bool,
    #[serde(default = "default_dashboard_quick_modules")]
    pub dashboard_quick_modules: Vec<String>,
    #[serde(default = "default_true")]
    pub dashboard_show_apps: bool,
    #[serde(default = "default_dashboard_app_limit")]
    pub dashboard_app_limit: u32,
    #[serde(default = "default_true")]
    pub update_check_auto: bool,
    #[serde(default)]
    pub update_mirror_prefix: String,
    #[serde(default)]
    pub last_update_check_at: Option<u64>,
    #[serde(default)]
    pub dismissed_update_version: Option<String>,
}

impl Default for CoreGeneralSettings {
    fn default() -> Self {
        Self {
            launch_at_startup: false,
            hide_on_blur: true,
            multi_monitor_mode: "cursor".into(),
            clear_query_on_hide: false,
            toggle_hotkey: "Alt+Space".into(),
            keep_query_modules: default_keep_query_modules(),
            idle_memory_mode: default_idle_memory_mode(),
            idle_destroy_minutes: default_idle_destroy_minutes(),
            default_input_method: default_input_method(),
            onboarding_completed: false,
            show_empty_state_dashboard: true,
            dashboard_quick_modules: default_dashboard_quick_modules(),
            dashboard_show_apps: true,
            dashboard_app_limit: default_dashboard_app_limit(),
            update_check_auto: true,
            update_mirror_prefix: String::new(),
            last_update_check_at: None,
            dismissed_update_version: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CoreAppearanceSettings {
    #[serde(default = "default_theme_mode")]
    pub theme_mode: String, // "system" | "dark" | "light"
    pub material: String, // "acrylic" | "mica" | "solid"
    pub glass_opacity: f64,
    pub accent_color: String,
    pub show_memory_in_footer: bool,
    #[serde(default = "default_glass_preset")]
    pub glass_preset: String, // "crystal" | "native" | "frosted" | "solid"
    #[serde(default = "default_true")]
    pub specular_rim: bool,
    #[serde(default = "default_true")]
    pub keyboard_fx: bool,
    #[serde(default = "default_true")]
    pub contrast_guard: bool,
    #[serde(default = "default_true")]
    pub optical_icon_balance: bool,
}

impl Default for CoreAppearanceSettings {
    fn default() -> Self {
        Self {
            theme_mode: default_theme_mode(),
            material: "acrylic".into(),
            glass_opacity: 0.34,
            accent_color: "#38bdf8".into(),
            show_memory_in_footer: true,
            glass_preset: default_glass_preset(),
            specular_rim: true,
            keyboard_fx: true,
            contrast_guard: true,
            optical_icon_balance: true,
        }
    }
}

fn default_keep_snapshots() -> u32 {
    10
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CoreBackupSettings {
    #[serde(default)]
    pub auto_backup_on_exit: bool,
    #[serde(default)]
    pub sync_dir: String,
    #[serde(default = "default_keep_snapshots")]
    pub keep_snapshots: u32,
    #[serde(default = "default_true")]
    pub include_settings: bool,
    #[serde(default = "default_true")]
    pub include_scripts: bool,
    #[serde(default = "default_true")]
    pub include_usage: bool,
    #[serde(default = "default_true")]
    pub preserve_local_paths: bool,
    #[serde(default)]
    pub last_backup_at: Option<u64>,
    #[serde(default)]
    pub last_backup_path: Option<String>,
}

impl Default for CoreBackupSettings {
    fn default() -> Self {
        Self {
            auto_backup_on_exit: false,
            sync_dir: String::new(),
            keep_snapshots: 10,
            include_settings: true,
            include_scripts: true,
            include_usage: true,
            preserve_local_paths: true,
            last_backup_at: None,
            last_backup_path: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct CoreSettings {
    #[serde(default)]
    pub general: CoreGeneralSettings,
    #[serde(default)]
    pub appearance: CoreAppearanceSettings,
    #[serde(default)]
    pub backup: CoreBackupSettings,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModuleSettingsEntry {
    pub enabled: bool,
    #[serde(default = "default_empty_obj")]
    pub config: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommandSettingsEntry {
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alias: Option<String>,
    pub hotkey: String,
    pub scope: String, // "global" | "window"
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub core: CoreSettings,
    #[serde(default)]
    pub modules: BTreeMap<String, ModuleSettingsEntry>,
    #[serde(default)]
    pub commands: BTreeMap<String, CommandSettingsEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyMutationResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>, // "duplicate" | "reserved" | "occupied" | "invalid"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settings: Option<AppSettings>,
    pub conflict_ids: Vec<String>,
}

impl HotkeyMutationResult {
    pub fn success(settings: Option<AppSettings>, conflict_ids: Vec<String>, message: Option<String>) -> Self {
        Self {
            ok: true,
            reason: None,
            message,
            settings,
            conflict_ids,
        }
    }

    pub fn fail(
        reason: &str,
        message: String,
        settings: Option<AppSettings>,
        conflict_ids: Vec<String>,
    ) -> Self {
        Self {
            ok: false,
            reason: Some(reason.to_string()),
            message: Some(message),
            settings,
            conflict_ids,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EffectiveHotkey {
    pub id: String,
    pub label: String,
    pub accelerator: String,
    pub module_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyHotkeyBinding {
    id: String,
    accelerator: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyHotkeyConfig {
    #[allow(dead_code)]
    version: Option<u32>,
    bindings: Vec<LegacyHotkeyBinding>,
}

pub fn command_module_id(command_id: &str) -> &str {
    match command_id.rfind('.') {
        Some(idx) => &command_id[..idx],
        None => command_id,
    }
}

pub fn command_label(command_id: &str) -> &'static str {
    match command_id {
        "core.toggle" => "全局呼出 / 隐藏",
        "mod-app-launcher.wechat" => "微信 (WeChat)",
        "mod-calculator.copy" => "计算器 · 复制结果",
        "mod-calculator.backfill" => "计算器 · 回填继续算",
        "mod-web-search.google" => "Google 搜索",
        "mod-web-search.bilibili" => "哔哩哔哩搜索",
        "mod-web-search.github" => "GitHub 搜索",
        "mod-system-actions.lock" => "锁定电脑",
        "mod-system-actions.sleep" => "系统睡眠",
        "mod-system-actions.trash" => "清空回收站",
        "mod-system-actions.mute" => "系统静音切换",
        "mod-system-actions.logs" => "打开日志目录",
        "mod-system-actions.settings_open" => "浏览全部系统设置页",
        "mod-bluetooth.list" => "蓝牙设备快速切换",
        "mod-recent-files.open" => "最近文件快速检索",
        "mod-private-vault.open" => "私密保险库 · 工作台",
        "mod-private-vault.unlock" => "私密保险库 · 解锁",
        "mod-private-vault.lock" => "私密保险库 · 锁定",
        "mod-private-vault.status" => "私密保险库 · 状态",
        "mod-clash-rules.toggle" => "Clash 代理 · 一键总开关",
        "mod-clash-rules.sysproxy" => "Clash 代理 · 切换系统代理",
        "mod-clash-rules.tun" => "Clash 代理 · 切换 TUN 模式",
        "mod-clash-rules.add" => "Clash 规则 · 快速写入",
        "mod-clash-rules.manage" => "Clash 代理与规则 · 管理面板",
        "mod-run.open" => "命令执行 · 打开终端执行器",
        "mod-run.history" => "命令执行 · 历史记录",
        "mod-run.preset_flushdns" => "刷新 DNS 缓存",
        "mod-run.preset_ports" => "查看本机监听端口",
        "bridge-arke.search" => "Arke 文件搜索",
        "bridge-arke.state" => "Arke 工作区状态",
        "bridge-tools3000.search" => "Tools3000 全盘文件搜索",
        "bridge-tools3000.todo" => "Tools3000 待办",
        "bridge-tools3000.content" => "Tools3000 笔记检索",
        "bridge-argus.overview" => "Argus 系统概览",
        "bridge-argus.process" => "Argus 进程巡检",
        "bridge-tailremote.status" => "TailRemote 远控总览",
        "bridge-tailremote.connect" => "TailRemote 连接在线设备",
        "bridge-tailremote.toggle" => "启停 TailRemote 被控端",
        "bridge-tailremote.direct" => "开关 TailRemote 局域网直连",
        "bridge-tailremote.panel" => "打开 TailRemote 原生面板",
        "bridge-tailremote.wake" => "TailRemote 远程唤醒",
        "bridge-tailremote.display" => "TailRemote 虚拟显示器",
        "bridge-mi-hyperconnect.status" => "小米互联总览",
        "bridge-mi-hyperconnect.send" => "小米互联发送文件",
        "bridge-mi-hyperconnect.toggle" => "启停小米互联后台服务",
        "bridge-mi-hyperconnect.receive_dir" => "打开小米互联接收目录",
        "bridge-mi-hyperconnect.settings" => "打开小米互联设置",
        id if id.starts_with("mod-system-actions.winset_") => "Windows 系统设置",
        id if id.starts_with("mod-bluetooth.dev_") => "蓝牙设备快速切换",
        id if id.starts_with("mod-app-launcher.") => "应用快捷启动",
        id if id.starts_with("mod-web-search.") => "自定义搜索引擎",
        id if id.starts_with("mod-run.") => "终端预设命令",
        _ => "命令快捷键",
    }
}

pub fn is_dynamic_command_id(command_id: &str) -> bool {
    command_id
        .strip_prefix("mod-app-launcher.")
        .is_some_and(|s| !s.is_empty())
        || command_id
            .strip_prefix("mod-web-search.")
            .is_some_and(|s| !s.is_empty())
        || command_id
            .strip_prefix("mod-run.preset_")
            .is_some_and(|s| !s.is_empty())
        || command_id
            .strip_prefix("mod-system-actions.winset_")
            .is_some_and(|s| !s.is_empty())
        || command_id
            .strip_prefix("mod-bluetooth.dev_")
            .is_some_and(|s| !s.is_empty())
}

pub fn default_modules() -> BTreeMap<String, ModuleSettingsEntry> {
    let mut m = BTreeMap::new();
    m.insert(
        "mod-app-launcher".into(),
        ModuleSettingsEntry {
            enabled: true,
            config: json!({
                "enablePinyin": true,
                "openFolderWithArke": true,
                "customDirs": [],
                "shortcuts": [
                    {
                        "id": "mod-app-launcher.wechat",
                        "title": "快速启动微信",
                        "appPath": ""
                    }
                ]
            }),
        },
    );
    m.insert(
        "mod-calculator".into(),
        ModuleSettingsEntry {
            enabled: true,
            config: json!({
                "precision": 6,
                "thousandsSeparator": true,
                "persistHistory": true,
                "maxHistory": 30
            }),
        },
    );
    m.insert(
        "mod-web-search".into(),
        ModuleSettingsEntry {
            enabled: true,
            config: json!({
                "fallbackEnabled": true,
                "fallbackPrefix": "g",
                "engines": [
                    {
                        "id": "mod-web-search.google",
                        "prefix": "g",
                        "label": "Google 搜索",
                        "subtitle": "输入关键词直接用 Google 搜索",
                        "url": "https://www.google.com/search?q={query}",
                        "color": "#4285f4",
                        "badgeText": "G",
                        "enabled": true
                    },
                    {
                        "id": "mod-web-search.bilibili",
                        "prefix": "b",
                        "label": "哔哩哔哩搜索",
                        "subtitle": "输入关键词在哔哩哔哩搜索视频",
                        "url": "https://search.bilibili.com/all?keyword={query}",
                        "color": "#fb7299",
                        "badgeText": "B",
                        "enabled": true
                    },
                    {
                        "id": "mod-web-search.github",
                        "prefix": "gh",
                        "label": "GitHub 搜索",
                        "subtitle": "输入关键词在 GitHub 搜索项目",
                        "url": "https://github.com/search?q={query}",
                        "color": "#8b949e",
                        "badgeText": "GH",
                        "enabled": true
                    }
                ]
            }),
        },
    );
    m.insert(
        "mod-quick-tools".into(),
        ModuleSettingsEntry {
            enabled: true,
            config: json!({
                "enableLiveFx": true,
                "defaultTargetCurrency": "CNY",
                "basePx": 16,
                "copyColorFormat": "hex"
            }),
        },
    );
    m.insert(
        "mod-run".into(),
        ModuleSettingsEntry {
            enabled: true,
            config: json!({
                "defaultShell": "powershell",
                "defaultMode": "output",
                "presets": [
                    {
                        "id": "mod-run.preset_flushdns",
                        "title": "刷新 DNS 缓存",
                        "command": "ipconfig /flushdns",
                        "shell": "cmd",
                        "mode": "output"
                    },
                    {
                        "id": "mod-run.preset_ports",
                        "title": "查看本机监听端口",
                        "command": "netstat -ano | findstr LISTENING",
                        "shell": "cmd",
                        "mode": "output"
                    }
                ]
            }),
        },
    );
    m.insert(
        "mod-system-actions".into(),
        ModuleSettingsEntry {
            enabled: true,
            config: json!({
                "confirmDanger": true
            }),
        },
    );
    m.insert(
        "mod-bluetooth".into(),
        ModuleSettingsEntry {
            enabled: true,
            config: json!({
                "defaultDeviceAddress": ""
            }),
        },
    );
    m.insert(
        "mod-recent-files".into(),
        ModuleSettingsEntry {
            enabled: true,
            config: json!({}),
        },
    );
    m.insert(
        "mod-private-vault".into(),
        ModuleSettingsEntry {
            enabled: true,
            config: json!({
                "autoLockEnabled": true,
                "autoLockMinutes": 15,
                "backupEnabled": false,
                "backupIntervalUnit": "days",
                "backupIntervalValue": 7,
                "backupKeep": 3,
                "backupDir": ""
            }),
        },
    );
    m.insert(
        "mod-clash-rules".into(),
        ModuleSettingsEntry {
            enabled: true,
            config: json!({
                "clientType": "auto",
                "toggleStrategy": "remember",
                "lastTakeoverSysProxy": true,
                "lastTakeoverTun": false,
                "controllerUrl": "",
                "controllerSecret": "",
                "clientExePath": "",
                "overridePath": "",
                "defaultProxy": "DIRECT",
                "autoReloadCore": true
            }),
        },
    );
    m.insert(
        "mod-script-commands".into(),
        ModuleSettingsEntry {
            enabled: true,
            config: json!({
                "scriptDirs": []
            }),
        },
    );
    m.insert(
        "bridge-arke".into(),
        ModuleSettingsEntry {
            enabled: false,
            config: json!({ "binaryPath": "" }),
        },
    );
    m.insert(
        "bridge-tools3000".into(),
        ModuleSettingsEntry {
            enabled: false,
            config: json!({ "binaryPath": "", "fileSearchEngine": "tools3000" }),
        },
    );
    m.insert(
        "bridge-argus".into(),
        ModuleSettingsEntry {
            enabled: false,
            config: json!({ "binaryPath": "" }),
        },
    );
    m.insert(
        "bridge-tailremote".into(),
        ModuleSettingsEntry {
            enabled: false,
            config: json!({ "binaryPath": "" }),
        },
    );
    m.insert(
        "bridge-mi-hyperconnect".into(),
        ModuleSettingsEntry {
            enabled: false,
            config: json!({ "binaryPath": "" }),
        },
    );
    m
}

pub fn default_commands() -> BTreeMap<String, CommandSettingsEntry> {
    let mut c = BTreeMap::new();
    let entries = [
        ("mod-app-launcher.wechat", Some("wx"), "Alt+W", "global"),
        ("mod-calculator.copy", None, "Enter", "window"),
        ("mod-calculator.backfill", None, "Shift+Enter", "window"),
        ("mod-web-search.google", Some("g"), "Alt+G", "global"),
        ("mod-web-search.bilibili", Some("b"), "Alt+B", "global"),
        ("mod-web-search.github", Some("gh"), "", "global"),
        ("mod-system-actions.lock", Some("lock"), "", "global"),
        ("mod-system-actions.sleep", Some("sleep"), "", "global"),
        ("mod-system-actions.trash", Some("trash"), "", "global"),
        ("mod-system-actions.mute", Some("mute"), "", "global"),
        ("mod-system-actions.logs", Some("logs"), "", "global"),
        ("mod-system-actions.settings_open", None, "", "global"),
        ("mod-bluetooth.list", Some("bt"), "", "global"),
        ("mod-recent-files.open", None, "", "global"),
        ("mod-private-vault.open", Some("pv"), "", "global"),
        ("mod-private-vault.unlock", Some("unlock"), "", "global"),
        ("mod-private-vault.lock", Some("pvlock"), "", "global"),
        ("mod-private-vault.status", Some("vault"), "", "global"),
        ("mod-clash-rules.toggle", Some("proxy"), "", "global"),
        ("mod-clash-rules.sysproxy", Some("sysproxy"), "", "global"),
        ("mod-clash-rules.tun", Some("tun"), "", "global"),
        ("mod-clash-rules.add", Some("rule"), "", "global"),
        ("mod-clash-rules.manage", Some("clash"), "", "global"),
        ("mod-run.open", Some("."), "", "global"),
        ("mod-run.history", Some(""), "", "global"),
        ("mod-run.preset_flushdns", Some("dns"), "", "global"),
        ("mod-run.preset_ports", Some("ports"), "", "global"),
        ("bridge-arke.search", Some("f"), "", "global"),
        ("bridge-arke.state", Some("arke"), "", "global"),
        ("bridge-tools3000.search", Some("f"), "", "global"),
        ("bridge-tools3000.todo", Some("todo"), "", "global"),
        ("bridge-tools3000.content", Some("doc"), "", "global"),
        ("bridge-argus.overview", Some("sys"), "", "global"),
        ("bridge-argus.process", Some("proc"), "", "global"),
        ("bridge-tailremote.status", Some("tr"), "", "global"),
        ("bridge-tailremote.connect", Some("trc"), "", "global"),
        ("bridge-tailremote.toggle", Some(""), "", "global"),
        ("bridge-tailremote.direct", Some(""), "", "global"),
        ("bridge-tailremote.panel", Some(""), "", "global"),
        ("bridge-tailremote.wake", Some("wake"), "", "global"),
        ("bridge-tailremote.display", Some("vdisp"), "", "global"),
        ("bridge-mi-hyperconnect.status", Some("mi"), "", "global"),
        ("bridge-mi-hyperconnect.send", Some("misend"), "", "global"),
        ("bridge-mi-hyperconnect.toggle", Some(""), "", "global"),
        ("bridge-mi-hyperconnect.receive_dir", Some(""), "", "global"),
        ("bridge-mi-hyperconnect.settings", Some(""), "", "global"),
    ];
    for (id, alias, hotkey, scope) in entries {
        c.insert(
            id.to_string(),
            CommandSettingsEntry {
                enabled: true,
                alias: alias.map(|s| s.to_string()),
                hotkey: hotkey.to_string(),
                scope: scope.to_string(),
            },
        );
    }
    c
}

pub fn default_settings() -> AppSettings {
    AppSettings {
        version: 2,
        core: CoreSettings::default(),
        modules: default_modules(),
        commands: default_commands(),
    }
}

pub fn config_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("无法获取配置目录：{e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建配置目录：{e}"))?;
    Ok(dir)
}

pub fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(config_dir(app)?.join("settings.json"))
}

pub fn scripts_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = config_dir(app)?.join("scripts");
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建脚本目录：{e}"))?;
    Ok(dir)
}

pub fn sanitize_and_merge_defaults(settings: &mut AppSettings) -> bool {
    let mut changed = false;
    if settings.version < 2 {
        settings.version = 2;
        changed = true;
    }

    if !matches!(
        settings.core.general.multi_monitor_mode.as_str(),
        "cursor" | "primary"
    ) {
        settings.core.general.multi_monitor_mode = "cursor".into();
        changed = true;
    }

    if !matches!(
        settings.core.general.idle_memory_mode.as_str(),
        "standby" | "zero"
    ) {
        settings.core.general.idle_memory_mode = "standby".into();
        changed = true;
    }

    let clamped_destroy = settings.core.general.idle_destroy_minutes.clamp(1, 60);
    if clamped_destroy != settings.core.general.idle_destroy_minutes {
        settings.core.general.idle_destroy_minutes = clamped_destroy;
        changed = true;
    }

    let norm_toggle = normalize_accelerator(&settings.core.general.toggle_hotkey);
    if !norm_toggle.is_empty() && norm_toggle != settings.core.general.toggle_hotkey {
        settings.core.general.toggle_hotkey = norm_toggle;
        changed = true;
    }

    let normalized_ime =
        normalize_default_input_method(&settings.core.general.default_input_method);
    if settings.core.general.default_input_method != normalized_ime {
        settings.core.general.default_input_method = normalized_ime.into();
        changed = true;
    }

    let normalized_quick =
        normalize_dashboard_quick_modules(&settings.core.general.dashboard_quick_modules);
    if normalized_quick != settings.core.general.dashboard_quick_modules {
        settings.core.general.dashboard_quick_modules = normalized_quick;
        changed = true;
    }

    let clamped_app_limit = settings.core.general.dashboard_app_limit.clamp(1, 8);
    if clamped_app_limit != settings.core.general.dashboard_app_limit {
        settings.core.general.dashboard_app_limit = clamped_app_limit;
        changed = true;
    }

    if !matches!(
        settings.core.appearance.theme_mode.as_str(),
        "system" | "dark" | "light"
    ) {
        settings.core.appearance.theme_mode = "system".into();
        changed = true;
    }

    if !matches!(
        settings.core.appearance.material.as_str(),
        "acrylic" | "mica" | "solid"
    ) {
        settings.core.appearance.material = "acrylic".into();
        changed = true;
    }

    let clamped_opacity = settings.core.appearance.glass_opacity.clamp(0.18, 0.68);
    if (clamped_opacity - settings.core.appearance.glass_opacity).abs() > f64::EPSILON {
        settings.core.appearance.glass_opacity = clamped_opacity;
        changed = true;
    }

    let norm_preset = normalize_glass_preset(&settings.core.appearance.glass_preset);
    if settings.core.appearance.glass_preset != norm_preset {
        settings.core.appearance.glass_preset = norm_preset.into();
        changed = true;
    }

    let clamped_keep = settings.core.backup.keep_snapshots.clamp(1, 50);
    if clamped_keep != settings.core.backup.keep_snapshots {
        settings.core.backup.keep_snapshots = clamped_keep;
        changed = true;
    }

    for (mod_id, def_mod) in default_modules() {
        match settings.modules.get_mut(&mod_id) {
            None => {
                settings.modules.insert(mod_id, def_mod);
                changed = true;
            }
            Some(existing) => {
                if let (Some(existing_obj), Some(def_obj)) =
                    (existing.config.as_object_mut(), def_mod.config.as_object())
                {
                    for (k, v) in def_obj {
                        if !existing_obj.contains_key(k) {
                            existing_obj.insert(k.clone(), v.clone());
                            changed = true;
                        }
                    }
                } else if !existing.config.is_object() {
                    existing.config = def_mod.config;
                    changed = true;
                }
            }
        }
    }

    let app_shortcut_ids: Option<HashSet<String>> = settings
        .modules
        .get("mod-app-launcher")
        .and_then(|m| m.config.get("shortcuts"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.get("id").and_then(|v| v.as_str()).map(|s| s.to_string()))
                .collect()
        });

    let run_preset_ids: Option<HashSet<String>> = settings
        .modules
        .get("mod-run")
        .and_then(|m| m.config.get("presets"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.get("id").and_then(|v| v.as_str()).map(|s| s.to_string()))
                .collect()
        });

    // Backfill explicit IDs on legacy built-in web search engine entries
    if let Some(web_mod) = settings.modules.get_mut("mod-web-search") {
        if let Some(engines) = web_mod.config.get_mut("engines").and_then(|v| v.as_array_mut()) {
            for item in engines.iter_mut() {
                if let Some(obj) = item.as_object_mut() {
                    let has_id = obj
                        .get("id")
                        .and_then(|v| v.as_str())
                        .is_some_and(|s| !s.trim().is_empty())
                        || obj
                            .get("commandId")
                            .and_then(|v| v.as_str())
                            .is_some_and(|s| !s.trim().is_empty());
                    if !has_id {
                        let mapped = obj
                            .get("prefix")
                            .and_then(|v| v.as_str())
                            .map(|p| match p.trim().to_ascii_lowercase().as_str() {
                                "g" => Some("mod-web-search.google"),
                                "b" => Some("mod-web-search.bilibili"),
                                "gh" => Some("mod-web-search.github"),
                                _ => None,
                            })
                            .flatten();
                        if let Some(id_str) = mapped {
                            obj.insert("id".into(), json!(id_str));
                            changed = true;
                        }
                    }
                }
            }
        }
    }

    let web_engine_ids: Option<HashSet<String>> = settings
        .modules
        .get("mod-web-search")
        .and_then(|m| m.config.get("engines"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    item.get("id")
                        .or_else(|| item.get("commandId"))
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string())
                        .or_else(|| {
                            item.get("prefix").and_then(|v| v.as_str()).map(|p| {
                                match p.trim().to_ascii_lowercase().as_str() {
                                    "g" => "mod-web-search.google".to_string(),
                                    "b" => "mod-web-search.bilibili".to_string(),
                                    "gh" => "mod-web-search.github".to_string(),
                                    other => format!("mod-web-search.custom_{other}"),
                                }
                            })
                        })
                })
                .collect()
        });

    for existing in settings.commands.values_mut() {
        let norm = normalize_accelerator(&existing.hotkey);
        if norm != existing.hotkey {
            existing.hotkey = norm;
            changed = true;
        }
        if existing.scope != "global" && existing.scope != "window" {
            existing.scope = "global".into();
            changed = true;
        }
    }

    for (cmd_id, def_cmd) in default_commands() {
        if settings.commands.contains_key(&cmd_id) {
            continue;
        }
        if cmd_id == "mod-app-launcher.wechat" {
            if let Some(ref ids) = app_shortcut_ids {
                if !ids.contains(&cmd_id) {
                    continue;
                }
            }
        }
        if matches!(
            cmd_id.as_str(),
            "mod-web-search.google" | "mod-web-search.bilibili" | "mod-web-search.github"
        ) {
            if let Some(ref ids) = web_engine_ids {
                if !ids.contains(&cmd_id) {
                    continue;
                }
            }
        }
        if cmd_id.starts_with("mod-run.preset_") {
            if let Some(ref ids) = run_preset_ids {
                if !ids.contains(&cmd_id) {
                    continue;
                }
            }
        }
        settings.commands.insert(cmd_id, def_cmd);
        changed = true;
    }

    // Migrate legacy standalone mod-windows-settings into mod-system-actions
    if let Some(legacy_open) = settings.commands.remove("mod-windows-settings.open") {
        let should_copy = settings
            .commands
            .get("mod-system-actions.settings_open")
            .map(|cur| {
                cur.alias.as_deref().unwrap_or("").is_empty() && cur.hotkey.is_empty()
            })
            .unwrap_or(true);
        if should_copy {
            settings.commands.insert(
                "mod-system-actions.settings_open".into(),
                legacy_open,
            );
        }
        changed = true;
    }
    if settings.modules.remove("mod-windows-settings").is_some() {
        changed = true;
    }

    changed
}

fn migrate_legacy_hotkeys(legacy_path: &Path) -> Option<AppSettings> {
    let raw = fs::read_to_string(legacy_path).ok()?;
    let legacy = serde_json::from_str::<LegacyHotkeyConfig>(strip_utf8_bom(&raw)).ok()?;
    if legacy.bindings.is_empty() {
        return None;
    }

    let mut settings = default_settings();
    for b in legacy.bindings {
        let norm = normalize_accelerator(&b.accelerator);
        match b.id.as_str() {
            "global-toggle" => {
                if !norm.is_empty() {
                    settings.core.general.toggle_hotkey = norm;
                }
            }
            "app-wechat" => {
                if let Some(cmd) = settings.commands.get_mut("mod-app-launcher.wechat") {
                    cmd.hotkey = norm;
                }
            }
            "calc-copy" => {
                if let Some(cmd) = settings.commands.get_mut("mod-calculator.copy") {
                    cmd.hotkey = norm;
                }
            }
            "calc-backfill" => {
                if let Some(cmd) = settings.commands.get_mut("mod-calculator.backfill") {
                    cmd.hotkey = norm;
                }
            }
            "web-google" => {
                if let Some(cmd) = settings.commands.get_mut("mod-web-search.google") {
                    cmd.hotkey = norm;
                }
            }
            "web-bilibili" => {
                if let Some(cmd) = settings.commands.get_mut("mod-web-search.bilibili") {
                    cmd.hotkey = norm;
                }
            }
            _ => {}
        }
    }
    Some(settings)
}

fn backup_corrupt_settings(path: &Path, reason: &str) -> AppSettings {
    crate::logger::warn(
        "settings",
        &format!("corrupt settings.json ({reason}), backing up and restoring defaults"),
    );
    let backup = path.with_file_name("settings.json.corrupt");
    if backup.exists() {
        let _ = fs::remove_file(&backup);
    }
    let _ = fs::rename(path, backup);
    let cfg = default_settings();
    let _ = save_settings_file(path, &cfg);
    cfg
}

pub fn load_settings_from_dir(dir: &Path) -> AppSettings {
    let settings_file = dir.join("settings.json");
    let legacy_file = dir.join("hotkeys.json");

    if !settings_file.exists() {
        if legacy_file.exists() {
            if let Some(mut migrated) = migrate_legacy_hotkeys(&legacy_file) {
                sanitize_and_merge_defaults(&mut migrated);
                if save_settings_file(&settings_file, &migrated).is_ok() {
                    let bak = dir.join("hotkeys.json.migrated.bak");
                    if bak.exists() {
                        let _ = fs::remove_file(&bak);
                    }
                    let _ = fs::rename(&legacy_file, &bak);
                    crate::logger::info(
                        "settings",
                        "migrated legacy hotkeys.json to v2 settings.json",
                    );
                }
                return migrated;
            }
            let corrupt_legacy = dir.join("hotkeys.json.corrupt");
            if corrupt_legacy.exists() {
                let _ = fs::remove_file(&corrupt_legacy);
            }
            let _ = fs::rename(&legacy_file, &corrupt_legacy);
        }

        let cfg = default_settings();
        let _ = save_settings_file(&settings_file, &cfg);
        return cfg;
    }

    match fs::read_to_string(&settings_file) {
        Ok(raw) => match serde_json::from_str::<AppSettings>(strip_utf8_bom(&raw)) {
            Ok(mut cfg) => {
                if sanitize_and_merge_defaults(&mut cfg) {
                    let _ = save_settings_file(&settings_file, &cfg);
                }
                cfg
            }
            Err(_) => backup_corrupt_settings(&settings_file, "invalid JSON"),
        },
        Err(_) => backup_corrupt_settings(&settings_file, "unreadable or invalid UTF-8"),
    }
}

pub fn migrate_legacy_app_dir_if_needed(target_dir: &Path) -> bool {
    let target_settings = target_dir.join("settings.json");
    if target_settings.exists() {
        return false;
    }
    let Some(parent) = target_dir.parent() else {
        return false;
    };
    let legacy_candidates = ["com.kite.app", "com.winlauncher.app"];
    let Some(legacy_dir) = legacy_candidates
        .iter()
        .map(|name| parent.join(name))
        .find(|dir| dir.join("settings.json").exists())
    else {
        return false;
    };
    let legacy_settings = legacy_dir.join("settings.json");
    if fs::create_dir_all(target_dir).is_err() {
        return false;
    }
    if fs::copy(&legacy_settings, &target_settings).is_err() {
        return false;
    }
    for extra in ["usage.json", "fx-rates.json", "window-positions.json", "pins.json"] {
        let src = legacy_dir.join(extra);
        let dst = target_dir.join(extra);
        if src.exists() && !dst.exists() {
            let _ = fs::copy(&src, &dst);
        }
    }
    // Preserve existing vault container metadata without touching user's VHDX or old folder.
    let legacy_vault_cfg = legacy_dir.join("vault").join("vault.json");
    if legacy_vault_cfg.exists() {
        let target_vault_dir = target_dir.join("vault");
        let target_vault_cfg = target_vault_dir.join("vault.json");
        if !target_vault_cfg.exists() && fs::create_dir_all(&target_vault_dir).is_ok() {
            let _ = fs::copy(&legacy_vault_cfg, &target_vault_cfg);
        }
    }
    // Preserve custom user scripts directory (non-destructive copy).
    let legacy_scripts_dir = legacy_dir.join("scripts");
    if legacy_scripts_dir.is_dir() {
        let target_scripts_dir = target_dir.join("scripts");
        let _ = fs::create_dir_all(&target_scripts_dir);
        if let Ok(entries) = fs::read_dir(&legacy_scripts_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_file() {
                    if let Some(name) = p.file_name() {
                        let dst = target_scripts_dir.join(name);
                        if !dst.exists() {
                            let _ = fs::copy(&p, &dst);
                        }
                    }
                }
            }
        }
    }
    crate::logger::info(
        "settings",
        &format!(
            "migrated legacy config from {} to {}",
            legacy_dir.display(),
            target_dir.display()
        ),
    );
    true
}

pub fn load_settings(app: &AppHandle) -> AppSettings {
    let Ok(dir) = config_dir(app) else {
        return default_settings();
    };
    migrate_legacy_app_dir_if_needed(&dir);
    load_settings_from_dir(&dir)
}

pub fn save_settings_file(path: &Path, cfg: &AppSettings) -> Result<(), String> {
    let json = serde_json::to_string_pretty(cfg).map_err(|e| format!("序列化配置失败：{e}"))?;
    atomic_write_str(path, &json).map_err(|e| format!("保存配置失败：{e}"))
}

pub fn save_settings(app: &AppHandle, cfg: &AppSettings) -> Result<(), String> {
    let path = settings_path(app)?;
    save_settings_file(&path, cfg)
}

pub fn normalize_accelerator(input: &str) -> String {
    let parts: Vec<&str> = input
        .split('+')
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    if parts.is_empty() {
        return String::new();
    }

    let mut has_ctrl = false;
    let mut has_alt = false;
    let mut has_shift = false;
    let mut has_win = false;
    let mut key: Option<String> = None;

    for p in parts {
        match p.to_ascii_lowercase().as_str() {
            "ctrl" | "control" => has_ctrl = true,
            "alt" | "option" => has_alt = true,
            "shift" => has_shift = true,
            "win" | "meta" | "super" | "cmd" => has_win = true,
            other => {
                let normalized = match other {
                    " " | "space" | "spacebar" => "Space".to_string(),
                    "enter" | "return" => "Enter".to_string(),
                    "tab" => "Tab".to_string(),
                    "esc" | "escape" => "Esc".to_string(),
                    "backspace" => "Backspace".to_string(),
                    "del" | "delete" => "Delete".to_string(),
                    "ins" | "insert" => "Insert".to_string(),
                    "home" => "Home".to_string(),
                    "end" => "End".to_string(),
                    "pageup" | "pgup" => "PageUp".to_string(),
                    "pagedown" | "pgdn" => "PageDown".to_string(),
                    "up" | "arrowup" => "Up".to_string(),
                    "down" | "arrowdown" => "Down".to_string(),
                    "left" | "arrowleft" => "Left".to_string(),
                    "right" | "arrowright" => "Right".to_string(),
                    "semicolon" => ";".to_string(),
                    "equal" => "=".to_string(),
                    "comma" => ",".to_string(),
                    "minus" => "-".to_string(),
                    "period" => ".".to_string(),
                    "slash" => "/".to_string(),
                    "backquote" => "`".to_string(),
                    "bracketleft" => "[".to_string(),
                    "backslash" => "\\".to_string(),
                    "bracketright" => "]".to_string(),
                    "quote" => "'".to_string(),
                    s if s.len() == 1 => s.to_ascii_uppercase(),
                    s if s.starts_with('f') => {
                        if let Ok(n) = s[1..].parse::<u8>() {
                            if (1..=12).contains(&n) {
                                s.to_ascii_uppercase()
                            } else {
                                s.to_string()
                            }
                        } else {
                            s.to_string()
                        }
                    }
                    s => s.to_string(),
                };
                key = Some(normalized);
            }
        }
    }

    let mut out = Vec::new();
    if has_ctrl {
        out.push("Ctrl".to_string());
    }
    if has_alt {
        out.push("Alt".to_string());
    }
    if has_shift {
        out.push("Shift".to_string());
    }
    if has_win {
        out.push("Win".to_string());
    }
    if let Some(k) = key {
        out.push(k);
    }
    out.join("+")
}

fn is_modifier_token(token: &str) -> bool {
    matches!(token, "Ctrl" | "Alt" | "Shift" | "Win")
}

pub fn has_modifier(normalized: &str) -> bool {
    let parts: Vec<&str> = normalized.split('+').filter(|p| !p.is_empty()).collect();
    if parts.len() < 2 {
        return false;
    }
    let last = parts[parts.len() - 1];
    if is_modifier_token(last) {
        return false;
    }
    parts[..parts.len() - 1].iter().any(|p| is_modifier_token(p))
}

pub fn is_reserved_windows_hotkey(normalized: &str) -> bool {
    matches!(
        normalized.to_ascii_lowercase().as_str(),
        "alt+tab"
            | "alt+shift+tab"
            | "alt+f4"
            | "alt+esc"
            | "ctrl+alt+delete"
            | "ctrl+alt+del"
            | "ctrl+shift+esc"
            | "win+l"
            | "win+d"
            | "win+e"
            | "win+r"
            | "win+tab"
            | "win+space"
    )
}

pub fn is_command_effectively_enabled(settings: &AppSettings, command_id: &str) -> bool {
    let Some(cmd) = settings.commands.get(command_id) else {
        return false;
    };
    if !cmd.enabled {
        return false;
    }
    let mod_id = command_module_id(command_id);
    settings
        .modules
        .get(mod_id)
        .map(|m| m.enabled)
        .unwrap_or(false)
}

pub fn build_effective_global_bindings(settings: &AppSettings) -> Vec<EffectiveHotkey> {
    let mut out = Vec::new();
    let toggle_norm = normalize_accelerator(&settings.core.general.toggle_hotkey);
    if !toggle_norm.is_empty() {
        out.push(EffectiveHotkey {
            id: "core.toggle".into(),
            label: command_label("core.toggle").into(),
            accelerator: toggle_norm,
            module_id: "core".into(),
        });
    }

    for (cmd_id, cmd) in &settings.commands {
        if cmd.scope != "global" || cmd.hotkey.trim().is_empty() || !cmd.enabled {
            continue;
        }
        let mod_id = command_module_id(cmd_id);
        let mod_enabled = settings.modules.get(mod_id).map(|m| m.enabled).unwrap_or(false);
        if !mod_enabled {
            continue;
        }
        let accel = normalize_accelerator(&cmd.hotkey);
        if accel.is_empty() {
            continue;
        }
        out.push(EffectiveHotkey {
            id: cmd_id.clone(),
            label: command_label(cmd_id).into(),
            accelerator: accel,
            module_id: mod_id.to_string(),
        });
    }

    out
}

pub fn validate_toggle_hotkey(
    settings: &AppSettings,
    accelerator: &str,
    conflict_ids: &[String],
) -> Result<String, HotkeyMutationResult> {
    let norm = normalize_accelerator(accelerator);
    if norm.is_empty() {
        return Err(HotkeyMutationResult::fail(
            "invalid",
            "全局呼出热键不能为空。".into(),
            Some(settings.clone()),
            conflict_ids.to_vec(),
        ));
    }
    if is_reserved_windows_hotkey(&norm) {
        return Err(HotkeyMutationResult::fail(
            "reserved",
            format!("「{norm}」为 Windows 系统保留快捷键，请换用其他组合键。"),
            Some(settings.clone()),
            conflict_ids.to_vec(),
        ));
    }
    if !has_modifier(&norm) || crate::hotkey::parse_accelerator(&norm).is_none() {
        return Err(HotkeyMutationResult::fail(
            "invalid",
            format!("无法识别全局快捷键「{norm}」，必须包含修饰键（Ctrl / Alt / Shift / Win）及有效主键。"),
            Some(settings.clone()),
            conflict_ids.to_vec(),
        ));
    }

    for (cmd_id, cmd) in &settings.commands {
        if cmd.scope == "global"
            && !cmd.hotkey.is_empty()
            && is_command_effectively_enabled(settings, cmd_id)
            && normalize_accelerator(&cmd.hotkey).eq_ignore_ascii_case(&norm)
        {
            return Err(HotkeyMutationResult::fail(
                "duplicate",
                format!(
                    "全局快捷键「{norm}」与「{}」冲突，请换用其他组合键。",
                    command_label(cmd_id)
                ),
                Some(settings.clone()),
                conflict_ids.to_vec(),
            ));
        }
    }

    Ok(norm)
}

pub fn validate_command_hotkey(
    settings: &AppSettings,
    command_id: &str,
    accelerator: &str,
    conflict_ids: &[String],
) -> Result<String, HotkeyMutationResult> {
    let scope = match settings.commands.get(command_id) {
        Some(target) => target.scope.as_str(),
        None if is_dynamic_command_id(command_id)
            && settings.modules.contains_key(command_module_id(command_id)) =>
        {
            "global"
        }
        None => {
            return Err(HotkeyMutationResult::fail(
                "invalid",
                format!("未找到命令「{command_id}」。"),
                Some(settings.clone()),
                conflict_ids.to_vec(),
            ));
        }
    };

    let trimmed = accelerator.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }

    let norm = normalize_accelerator(trimmed);
    if norm.is_empty() {
        return Err(HotkeyMutationResult::fail(
            "invalid",
            format!("无法识别快捷键「{accelerator}」。"),
            Some(settings.clone()),
            conflict_ids.to_vec(),
        ));
    }

    if is_reserved_windows_hotkey(&norm) {
        return Err(HotkeyMutationResult::fail(
            "reserved",
            format!("「{norm}」为 Windows 系统保留快捷键，请换用其他组合键。"),
            Some(settings.clone()),
            conflict_ids.to_vec(),
        ));
    }

    if scope == "global" {
        if !has_modifier(&norm) || crate::hotkey::parse_accelerator(&norm).is_none() {
            return Err(HotkeyMutationResult::fail(
                "invalid",
                format!(
                    "全局快捷键「{}」必须包含至少一个修饰键（Ctrl / Alt / Shift / Win）及有效主键。",
                    command_label(command_id)
                ),
                Some(settings.clone()),
                conflict_ids.to_vec(),
            ));
        }

        let mut active_set = HashSet::new();
        let toggle_norm = normalize_accelerator(&settings.core.general.toggle_hotkey);
        if !toggle_norm.is_empty() {
            active_set.insert((toggle_norm.to_ascii_lowercase(), "core.toggle".to_string()));
        }
        for (other_id, other) in &settings.commands {
            if other_id == command_id
                || other.scope != "global"
                || other.hotkey.trim().is_empty()
                || !is_command_effectively_enabled(settings, other_id)
            {
                continue;
            }
            active_set.insert((
                normalize_accelerator(&other.hotkey).to_ascii_lowercase(),
                other_id.clone(),
            ));
        }
        let needle = norm.to_ascii_lowercase();
        if let Some((_, conflict_with)) = active_set.into_iter().find(|(k, _)| k == &needle) {
            return Err(HotkeyMutationResult::fail(
                "duplicate",
                format!(
                    "全局快捷键「{norm}」与「{}」冲突，请换用其他组合键。",
                    command_label(&conflict_with)
                ),
                Some(settings.clone()),
                conflict_ids.to_vec(),
            ));
        }
    } else {
        let last_token = norm.split('+').last().unwrap_or("");
        if is_modifier_token(last_token) {
            return Err(HotkeyMutationResult::fail(
                "invalid",
                format!("窗内快捷键「{}」不能仅包含修饰键。", command_label(command_id)),
                Some(settings.clone()),
                conflict_ids.to_vec(),
            ));
        }
        if matches!(norm.as_str(), "Esc" | "Escape") {
            return Err(HotkeyMutationResult::fail(
                "reserved",
                "Esc 已固定用于清空输入或隐藏窗口，不能绑定为其他窗内动作。".into(),
                Some(settings.clone()),
                conflict_ids.to_vec(),
            ));
        }
        for (other_id, other) in &settings.commands {
            if other_id == command_id
                || other.scope != "window"
                || other.hotkey.trim().is_empty()
                || !is_command_effectively_enabled(settings, other_id)
            {
                continue;
            }
            if normalize_accelerator(&other.hotkey).eq_ignore_ascii_case(&norm) {
                return Err(HotkeyMutationResult::fail(
                    "duplicate",
                    format!(
                        "窗内快捷键「{norm}」与「{}」冲突，请换用其他组合键。",
                        command_label(other_id)
                    ),
                    Some(settings.clone()),
                    conflict_ids.to_vec(),
                ));
            }
        }
    }

    Ok(norm)
}

fn resolve_command_display_name(settings: &AppSettings, command_id: &str) -> String {
    if let Some(arr) = settings
        .modules
        .get("mod-app-launcher")
        .and_then(|m| m.config.get("shortcuts"))
        .and_then(|v| v.as_array())
    {
        if let Some(title) = arr.iter().find_map(|item| {
            if item.get("id").and_then(|v| v.as_str()) == Some(command_id) {
                item.get("title").and_then(|v| v.as_str()).map(|s| s.to_string())
            } else {
                None
            }
        }) {
            return title;
        }
    }
    if let Some(arr) = settings
        .modules
        .get("mod-web-search")
        .and_then(|m| m.config.get("engines"))
        .and_then(|v| v.as_array())
    {
        if let Some(label) = arr.iter().find_map(|item| {
            let id = item
                .get("id")
                .or_else(|| item.get("commandId"))
                .and_then(|v| v.as_str());
            if id == Some(command_id) {
                item.get("label").and_then(|v| v.as_str()).map(|s| s.to_string())
            } else {
                None
            }
        }) {
            return label;
        }
    }
    if let Some(arr) = settings
        .modules
        .get("mod-run")
        .and_then(|m| m.config.get("presets"))
        .and_then(|v| v.as_array())
    {
        if let Some(title) = arr.iter().find_map(|item| {
            if item.get("id").and_then(|v| v.as_str()) == Some(command_id) {
                item.get("title").and_then(|v| v.as_str()).map(|s| s.to_string())
            } else {
                None
            }
        }) {
            return title;
        }
    }
    command_label(command_id).to_string()
}

pub fn validate_command_alias(
    settings: &AppSettings,
    command_id: &str,
    raw_alias: &str,
) -> Result<String, String> {
    let trimmed = raw_alias.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if trimmed.chars().any(char::is_whitespace) {
        return Err("触发别名不能包含空格。".into());
    }
    let needle = trimmed.to_ascii_lowercase();
    for (other_id, other) in &settings.commands {
        if other_id == command_id {
            continue;
        }
        let Some(other_alias) = other.alias.as_deref().map(str::trim).filter(|s| !s.is_empty())
        else {
            continue;
        };
        if other_alias.to_ascii_lowercase() == needle {
            let label = resolve_command_display_name(settings, other_id);
            return Err(format!(
                "别名「{trimmed}」已被「{label}」占用，请换用其他别名。"
            ));
        }
    }
    if let Some(engines) = settings
        .modules
        .get("mod-web-search")
        .and_then(|m| m.config.get("engines"))
        .and_then(|v| v.as_array())
    {
        for eng in engines {
            let eng_id = eng
                .get("id")
                .or_else(|| eng.get("commandId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if eng_id == command_id {
                continue;
            }
            if let Some(prefix) = eng.get("prefix").and_then(|v| v.as_str()).map(str::trim) {
                if !prefix.is_empty() && prefix.to_ascii_lowercase() == needle {
                    let label = eng
                        .get("label")
                        .and_then(|v| v.as_str())
                        .unwrap_or("网页搜索引擎");
                    return Err(format!(
                        "别名「{trimmed}」已被「{label}」占用，请换用其他别名。"
                    ));
                }
            }
        }
    }
    Ok(trimmed.to_string())
}

fn to_wide_null(s: &str) -> Vec<u16> {
    crate::util::to_wide_null(s)
}

pub fn apply_launch_at_startup(enabled: bool) -> Result<(), String> {
    const RUN_SUBKEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
    const VALUE_NAME: &str = "Alight";
    const LEGACY_VALUE_NAMES: &[&str] = &["Kite", "WinLauncher", "Lumen", "win-launcher"];

    let subkey_w = to_wide_null(RUN_SUBKEY);
    let value_w = to_wide_null(VALUE_NAME);

    unsafe {
        let mut hkey = HKEY::default();
        let open_err = RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey_w.as_ptr()),
            0,
            KEY_SET_VALUE,
            &mut hkey,
        );
        if open_err.is_err() {
            return Err(format!("打开启动项注册表失败：{:?}", open_err));
        }

        let res = if enabled {
            let exe = std::env::current_exe().map_err(|e| format!("获取当前程序路径失败：{e}"))?;
            let cmd = format!("\"{}\"", exe.display());
            let cmd_w = to_wide_null(&cmd);
            let bytes = std::slice::from_raw_parts(cmd_w.as_ptr() as *const u8, cmd_w.len() * 2);
            let set_err = RegSetValueExW(hkey, PCWSTR(value_w.as_ptr()), 0, REG_SZ, Some(bytes));
            if set_err.is_err() {
                Err(format!("写入开机自启注册表失败：{:?}", set_err))
            } else {
                for legacy in LEGACY_VALUE_NAMES {
                    let legacy_w = to_wide_null(legacy);
                    let _ = RegDeleteValueW(hkey, PCWSTR(legacy_w.as_ptr()));
                }
                Ok(())
            }
        } else {
            let del_err = RegDeleteValueW(hkey, PCWSTR(value_w.as_ptr()));
            for legacy in LEGACY_VALUE_NAMES {
                let legacy_w = to_wide_null(legacy);
                let _ = RegDeleteValueW(hkey, PCWSTR(legacy_w.as_ptr()));
            }
            if del_err.is_ok() || del_err == ERROR_FILE_NOT_FOUND {
                Ok(())
            } else {
                Err(format!("移除开机自启注册表失败：{:?}", del_err))
            }
        };

        let _ = RegCloseKey(hkey);
        res
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("kite_settings_test_{tag}_{nanos}"));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn default_schema_has_16_modules_and_46_commands() {
        let s = default_settings();
        assert_eq!(s.version, 2);
        assert_eq!(s.modules.len(), 16);
        assert_eq!(s.commands.len(), 46);
        assert_eq!(s.core.general.toggle_hotkey, "Alt+Space");
        assert_eq!(
            s.core.general.keep_query_modules,
            vec!["mod-calculator".to_string(), "mod-quick-tools".to_string()]
        );
        assert_eq!(s.core.appearance.material, "acrylic");
        assert!((s.core.appearance.glass_opacity - 0.34).abs() < f64::EPSILON);
        assert_eq!(s.core.appearance.glass_preset, "native");
        assert!(s.core.appearance.specular_rim);
        assert!(s.core.appearance.keyboard_fx);
        assert!(s.core.appearance.contrast_guard);
        assert!(s.core.appearance.optical_icon_balance);
        assert_eq!(command_module_id("mod-web-search.google"), "mod-web-search");
        assert_eq!(command_module_id("bridge-argus.overview"), "bridge-argus");
        assert_eq!(command_module_id("mod-run.preset_flushdns"), "mod-run");
        assert_eq!(command_module_id("mod-bluetooth.list"), "mod-bluetooth");
        assert!(is_dynamic_command_id("mod-system-actions.winset_display"));
    }

    #[test]
    fn old_settings_without_new_appearance_fields_deserialize_cleanly() {
        let raw = r##"{
            "version": 2,
            "core": {
                "appearance": {
                    "themeMode": "dark",
                    "material": "acrylic",
                    "glassOpacity": 0.34,
                    "accentColor": "#38bdf8",
                    "showMemoryInFooter": true
                }
            },
            "modules": {
                "mod-windows-settings": { "enabled": true, "config": {} }
            },
            "commands": {
                "mod-windows-settings.open": {
                    "enabled": true,
                    "alias": "cfg",
                    "hotkey": "Alt+S",
                    "scope": "global"
                }
            }
        }"##;
        let mut parsed: AppSettings = serde_json::from_str(raw).expect("parse legacy settings");
        let changed = sanitize_and_merge_defaults(&mut parsed);
        assert!(changed);
        assert_eq!(parsed.core.appearance.glass_preset, "native");
        assert!(parsed.core.appearance.specular_rim);
        assert!(parsed.core.appearance.keyboard_fx);
        assert!(parsed.core.appearance.contrast_guard);
        assert!(parsed.core.appearance.optical_icon_balance);
        assert!(!parsed.modules.contains_key("mod-windows-settings"));
        assert!(!parsed.commands.contains_key("mod-windows-settings.open"));
        let migrated = parsed
            .commands
            .get("mod-system-actions.settings_open")
            .expect("migrated settings_open command");
        assert_eq!(migrated.alias.as_deref(), Some("cfg"));
        assert_eq!(migrated.hotkey, "Alt+S");
        assert!(parsed.modules.contains_key("mod-bluetooth"));
        assert!(parsed.modules.contains_key("mod-recent-files"));
    }

    #[test]
    fn deleted_shortcuts_presets_and_empty_keep_query_not_reseeded() {
        let dir = temp_dir("preserve_deletions");
        let mut s = default_settings();
        s.core.general.keep_query_modules = vec![];
        s.modules.get_mut("mod-app-launcher").unwrap().config["shortcuts"] = json!([]);
        s.commands.remove("mod-app-launcher.wechat");
        s.modules.get_mut("mod-run").unwrap().config["presets"] = json!([]);
        s.commands.remove("mod-run.preset_flushdns");
        s.commands.remove("mod-run.preset_ports");
        save_settings_file(&dir.join("settings.json"), &s).unwrap();

        let loaded = load_settings_from_dir(&dir);
        assert!(loaded.core.general.keep_query_modules.is_empty());
        assert_eq!(
            loaded.modules["mod-app-launcher"].config["shortcuts"],
            json!([])
        );
        assert!(!loaded.commands.contains_key("mod-app-launcher.wechat"));
        assert_eq!(loaded.modules["mod-run"].config["presets"], json!([]));
        assert!(!loaded.commands.contains_key("mod-run.preset_flushdns"));
        assert!(!loaded.commands.contains_key("mod-run.preset_ports"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn lossless_migration_from_legacy_hotkeys_json() {
        let dir = temp_dir("migrate");
        let legacy = json!({
            "version": 1,
            "bindings": [
                { "id": "global-toggle", "label": "呼出", "scope": "global", "accelerator": "Ctrl+Space", "commandType": "toggle", "editable": true },
                { "id": "app-wechat", "label": "微信", "scope": "global", "accelerator": "Alt+Q", "commandType": "app", "target": "wechat", "editable": true },
                { "id": "calc-copy", "label": "复制", "scope": "window", "accelerator": "Ctrl+Enter", "commandType": "calculator", "target": "copy", "editable": true },
                { "id": "calc-backfill", "label": "回填", "scope": "window", "accelerator": "Shift+Enter", "commandType": "calculator", "target": "backfill", "editable": true },
                { "id": "web-google", "label": "G", "scope": "global", "accelerator": "Alt+1", "commandType": "web", "target": "g", "editable": true },
                { "id": "web-bilibili", "label": "B", "scope": "global", "accelerator": "Alt+2", "commandType": "web", "target": "b", "editable": true }
            ]
        });
        fs::write(dir.join("hotkeys.json"), serde_json::to_string_pretty(&legacy).unwrap()).unwrap();

        let loaded = load_settings_from_dir(&dir);
        assert_eq!(loaded.core.general.toggle_hotkey, "Ctrl+Space");
        assert_eq!(loaded.commands["mod-app-launcher.wechat"].hotkey, "Alt+Q");
        assert_eq!(loaded.commands["mod-calculator.copy"].hotkey, "Ctrl+Enter");
        assert_eq!(loaded.commands["mod-web-search.google"].hotkey, "Alt+1");
        assert_eq!(loaded.commands["mod-web-search.bilibili"].hotkey, "Alt+2");
        assert!(dir.join("settings.json").exists());
        assert!(dir.join("hotkeys.json.migrated.bak").exists());
        assert!(!dir.join("hotkeys.json").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_settings_json_recovers_and_merges_missing() {
        let dir = temp_dir("corrupt");
        fs::write(dir.join("settings.json"), "{broken json").unwrap();
        let loaded = load_settings_from_dir(&dir);
        assert_eq!(loaded.modules.len(), 16);
        assert_eq!(loaded.commands.len(), 46);
        assert!(dir.join("settings.json.corrupt").exists());

        // Partial settings missing modules/commands get merged on load
        let mut partial = default_settings();
        partial.modules.remove("bridge-argus");
        partial.commands.remove("bridge-argus.overview");
        save_settings_file(&dir.join("settings.json"), &partial).unwrap();
        let merged = load_settings_from_dir(&dir);
        assert!(merged.modules.contains_key("bridge-argus"));
        assert!(merged.commands.contains_key("bridge-argus.overview"));

        // Legacy settings JSON without dashboardQuickModules/dashboardShowApps/dashboardAppLimit
        let legacy_json = r#"{
            "version": 2,
            "core": {
                "general": {
                    "launchAtStartup": false,
                    "hideOnBlur": true,
                    "multiMonitorMode": "cursor",
                    "clearQueryOnHide": false,
                    "toggleHotkey": "Alt+Space"
                }
            },
            "modules": {},
            "commands": {}
        }"#;
        fs::write(dir.join("settings.json"), legacy_json).unwrap();
        let migrated = load_settings_from_dir(&dir);
        assert_eq!(
            migrated.core.general.dashboard_quick_modules,
            vec!["mod-clash-rules".to_string()]
        );
        assert!(migrated.core.general.dashboard_show_apps);
        assert_eq!(migrated.core.general.dashboard_app_limit, 5);
        assert!(!migrated.modules["bridge-tailremote"].enabled);
        assert!(!migrated.modules["bridge-mi-hyperconnect"].enabled);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn disabled_module_or_command_excluded_from_effective_bindings() {
        let mut s = default_settings();
        let all = build_effective_global_bindings(&s);
        // core.toggle + wechat + google + bilibili = 4
        assert_eq!(all.len(), 4);

        s.commands.get_mut("mod-app-launcher.wechat").unwrap().enabled = false;
        let after_cmd_off = build_effective_global_bindings(&s);
        assert!(!after_cmd_off.iter().any(|b| b.id == "mod-app-launcher.wechat"));
        assert_eq!(after_cmd_off.len(), 3);

        s.modules.get_mut("mod-web-search").unwrap().enabled = false;
        let after_mod_off = build_effective_global_bindings(&s);
        assert_eq!(after_mod_off.len(), 1);
        assert_eq!(after_mod_off[0].id, "core.toggle");
    }

    #[test]
    fn validation_rejects_reserved_duplicate_and_invalid_accelerators() {
        let s = default_settings();
        assert_eq!(
            validate_toggle_hotkey(&s, "Alt+Tab", &[]).unwrap_err().reason.as_deref(),
            Some("reserved")
        );
        assert_eq!(
            validate_toggle_hotkey(&s, "Alt+W", &[]).unwrap_err().reason.as_deref(),
            Some("duplicate")
        );
        assert_eq!(
            validate_toggle_hotkey(&s, "Ctrl+Shift", &[]).unwrap_err().reason.as_deref(),
            Some("invalid")
        );
        assert_eq!(
            validate_command_hotkey(&s, "mod-web-search.github", "Alt+Space", &[])
                .unwrap_err()
                .reason
                .as_deref(),
            Some("duplicate")
        );
        assert_eq!(
            validate_command_hotkey(&s, "mod-calculator.copy", "Esc", &[])
                .unwrap_err()
                .reason
                .as_deref(),
            Some("reserved")
        );
        assert_eq!(
            validate_command_hotkey(&s, "mod-web-search.github", "", &[]).unwrap(),
            ""
        );
    }

    #[test]
    fn accelerator_normalization_cases() {
        assert_eq!(normalize_accelerator("ctrl + alt + space"), "Ctrl+Alt+Space");
        assert_eq!(normalize_accelerator("Option + Backquote"), "Alt+`");
        assert_eq!(normalize_accelerator("Ctrl + Comma"), "Ctrl+,");
        assert_eq!(normalize_accelerator("shift+f12"), "Shift+F12");
    }

    #[test]
    fn cleared_alias_round_trips_as_empty_string() {
        let dir = temp_dir("cleared_alias");
        let mut s = default_settings();
        s.commands.get_mut("mod-web-search.google").unwrap().alias = Some(String::new());
        save_settings_file(&dir.join("settings.json"), &s).unwrap();

        let raw = fs::read_to_string(dir.join("settings.json")).unwrap();
        assert!(raw.contains(r#""alias": """#));

        let loaded = load_settings_from_dir(&dir);
        assert_eq!(
            loaded.commands["mod-web-search.google"].alias.as_deref(),
            Some("")
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn command_label_and_validation_support_dynamic_command_ids() {
        assert_eq!(command_label("mod-web-search.custom_baidu"), "自定义搜索引擎");
        assert_eq!(command_label("mod-app-launcher.app_123"), "应用快捷启动");
        assert_eq!(command_label("mod-run.preset_ping"), "终端预设命令");

        let mut s = default_settings();
        assert_eq!(
            validate_command_hotkey(&s, "mod-web-search.custom_baidu", "Ctrl+Shift+K", &[]).unwrap(),
            "Ctrl+Shift+K"
        );
        assert_eq!(
            validate_command_hotkey(&s, "mod-app-launcher.app_123", "Ctrl+Alt+A", &[]).unwrap(),
            "Ctrl+Alt+A"
        );
        assert_eq!(
            validate_command_hotkey(&s, "mod-run.preset_ping", "Ctrl+Alt+P", &[]).unwrap(),
            "Ctrl+Alt+P"
        );

        let err_no_mod =
            validate_command_hotkey(&s, "mod-web-search.custom_baidu", "K", &[]).unwrap_err();
        assert_eq!(err_no_mod.reason.as_deref(), Some("invalid"));
        assert!(err_no_mod.message.as_deref().unwrap_or("").contains("自定义搜索引擎"));

        s.commands.insert(
            "mod-web-search.custom_baidu".into(),
            CommandSettingsEntry {
                enabled: true,
                alias: Some("bd".into()),
                hotkey: "Ctrl+Shift+K".into(),
                scope: "global".into(),
            },
        );
        let err_dup =
            validate_command_hotkey(&s, "mod-web-search.google", "Ctrl+Shift+K", &[]).unwrap_err();
        assert_eq!(err_dup.reason.as_deref(), Some("duplicate"));
        assert!(err_dup.message.as_deref().unwrap_or("").contains("自定义搜索引擎"));

        let err_unknown = validate_command_hotkey(&s, "unknown.cmd", "Ctrl+Alt+X", &[]).unwrap_err();
        assert_eq!(err_unknown.reason.as_deref(), Some("invalid"));
        assert!(err_unknown.message.as_deref().unwrap_or("").contains("unknown.cmd"));
    }

    #[test]
    fn migrates_legacy_kite_app_dir_and_prefers_kite_over_winlauncher() {
        let root = temp_dir("legacy_kite_dir");
        let old_winlauncher = root.join("com.winlauncher.app");
        let legacy_kite = root.join("com.kite.app");
        let target_dir = root.join("com.alight.app");
        fs::create_dir_all(&old_winlauncher).unwrap();
        fs::create_dir_all(legacy_kite.join("vault")).unwrap();
        fs::create_dir_all(&target_dir).unwrap();

        let mut old_s = default_settings();
        old_s.core.general.toggle_hotkey = "Ctrl+Alt+W".into();
        save_settings_file(&old_winlauncher.join("settings.json"), &old_s).unwrap();

        let mut kite_s = serde_json::to_value(default_settings()).unwrap();
        kite_s["core"]["general"]["toggleHotkey"] = json!("Alt+`");
        // Simulate pre-v0.2.0 settings without onboardingCompleted field
        kite_s["core"]["general"].as_object_mut().unwrap().remove("onboardingCompleted");
        fs::write(
            legacy_kite.join("settings.json"),
            serde_json::to_string_pretty(&kite_s).unwrap(),
        )
        .unwrap();
        fs::write(legacy_kite.join("pins.json"), r#"["c:\\apps\\code.lnk"]"#).unwrap();
        fs::write(legacy_kite.join("vault").join("vault.json"), r#"{"containers":[]}"#).unwrap();

        assert!(migrate_legacy_app_dir_if_needed(&target_dir));
        let migrated = load_settings_from_dir(&target_dir);
        assert_eq!(migrated.core.general.toggle_hotkey, "Alt+`");
        assert!(migrated.core.general.onboarding_completed);
        assert!(target_dir.join("pins.json").exists());
        assert!(target_dir.join("vault").join("vault.json").exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn migrates_legacy_winlauncher_app_dir_once_without_overwriting() {
        let root = temp_dir("legacy_app_dir");
        let legacy_dir = root.join("com.winlauncher.app");
        let target_dir = root.join("com.kite.app");
        fs::create_dir_all(&legacy_dir).unwrap();
        fs::create_dir_all(&target_dir).unwrap();

        let mut legacy_settings = default_settings();
        legacy_settings.core.general.toggle_hotkey = "Alt+`".into();
        save_settings_file(&legacy_dir.join("settings.json"), &legacy_settings).unwrap();
        fs::write(legacy_dir.join("usage.json"), r#"{"c:\\app.exe":{"lastUsedAt":1,"count":3}}"#).unwrap();
        fs::write(legacy_dir.join("fx-rates.json"), r#"{"base":"USD","rates":{"CNY":7.2},"source":"test","updatedAt":1}"#).unwrap();

        assert!(migrate_legacy_app_dir_if_needed(&target_dir));
        let migrated = load_settings_from_dir(&target_dir);
        assert_eq!(migrated.core.general.toggle_hotkey, "Alt+`");
        assert!(target_dir.join("usage.json").exists());
        assert!(target_dir.join("fx-rates.json").exists());

        // Second run must not overwrite existing target settings.json
        let mut updated = migrated.clone();
        updated.core.general.toggle_hotkey = "Ctrl+Space".into();
        save_settings_file(&target_dir.join("settings.json"), &updated).unwrap();
        assert!(!migrate_legacy_app_dir_if_needed(&target_dir));
        assert_eq!(
            load_settings_from_dir(&target_dir).core.general.toggle_hotkey,
            "Ctrl+Space"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn deleted_builtin_web_engine_is_not_resurrected_on_reload() {
        let dir = temp_dir("deleted_web_engine");
        let mut s = default_settings();
        if let Some(engines) = s
            .modules
            .get_mut("mod-web-search")
            .and_then(|m| m.config.get_mut("engines"))
            .and_then(|v| v.as_array_mut())
        {
            engines.retain(|e| e.get("id").and_then(|v| v.as_str()) != Some("mod-web-search.google"));
        }
        s.commands.remove("mod-web-search.google");
        save_settings_file(&dir.join("settings.json"), &s).unwrap();

        let loaded = load_settings_from_dir(&dir);
        let loaded_engines = loaded.modules["mod-web-search"].config["engines"]
            .as_array()
            .unwrap();
        assert!(!loaded_engines
            .iter()
            .any(|e| e.get("id").and_then(|v| v.as_str()) == Some("mod-web-search.google")));
        assert!(!loaded.commands.contains_key("mod-web-search.google"));
        assert!(loaded.commands.contains_key("mod-web-search.bilibili"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn validate_command_alias_rejects_spaces_and_conflicts() {
        let s = default_settings();
        assert_eq!(validate_command_alias(&s, "mod-run.open", "   ").unwrap(), "");
        assert!(validate_command_alias(&s, "mod-run.open", "a b").is_err());
        // 'g' is occupied by mod-web-search.google
        assert!(validate_command_alias(&s, "mod-run.open", "g").is_err());
        assert!(validate_command_alias(&s, "mod-run.open", "G").is_err());
        // Keeping its own alias is allowed
        assert_eq!(
            validate_command_alias(&s, "mod-web-search.google", "g").unwrap(),
            "g"
        );
        // Unique alias passes
        assert_eq!(
            validate_command_alias(&s, "mod-run.open", "shx").unwrap(),
            "shx"
        );
    }

    #[test]
    fn idle_memory_settings_default_and_sanitize() {
        let mut s = default_settings();
        assert_eq!(s.core.general.idle_memory_mode, "standby");
        assert_eq!(s.core.general.idle_destroy_minutes, 3);

        s.core.general.idle_memory_mode = "invalid".into();
        s.core.general.idle_destroy_minutes = 0;
        assert!(sanitize_and_merge_defaults(&mut s));
        assert_eq!(s.core.general.idle_memory_mode, "standby");
        assert_eq!(s.core.general.idle_destroy_minutes, 1);

        s.core.general.idle_memory_mode = "zero".into();
        s.core.general.idle_destroy_minutes = 120;
        assert!(sanitize_and_merge_defaults(&mut s));
        assert_eq!(s.core.general.idle_memory_mode, "zero");
        assert_eq!(s.core.general.idle_destroy_minutes, 60);
    }

    #[test]
    fn theme_mode_and_default_input_method_default_and_sanitize() {
        let mut s = default_settings();
        assert_eq!(s.core.appearance.theme_mode, "system");
        assert_eq!(s.core.general.default_input_method, "en");

        s.core.appearance.theme_mode = "sepia".into();
        s.core.general.default_input_method = "jp".into();
        assert!(sanitize_and_merge_defaults(&mut s));
        assert_eq!(s.core.appearance.theme_mode, "system");
        assert_eq!(s.core.general.default_input_method, "en");

        s.core.appearance.theme_mode = "light".into();
        s.core.general.default_input_method = "zh".into();
        assert!(!sanitize_and_merge_defaults(&mut s));
        assert_eq!(s.core.appearance.theme_mode, "light");
        assert_eq!(s.core.general.default_input_method, "zh");

        s.core.general.default_input_method = "off".into();
        assert!(!sanitize_and_merge_defaults(&mut s));
        assert_eq!(s.core.general.default_input_method, "off");
    }

    #[test]
    fn recognizes_dynamic_bluetooth_device_command_ids() {
        assert!(is_dynamic_command_id("mod-bluetooth.dev_0434c34ee2d2"));
        assert!(!is_dynamic_command_id("mod-bluetooth.dev_"));
        assert_eq!(
            command_label("mod-bluetooth.dev_0434c34ee2d2"),
            "蓝牙设备快速切换"
        );
        let s = default_settings();
        assert_eq!(
            s.modules["mod-bluetooth"].config["defaultDeviceAddress"],
            json!("")
        );
    }
}
