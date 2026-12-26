use crate::logger;
use crate::util::{strip_utf8_bom, to_wide_null as to_wide, CREATE_NO_WINDOW};
use crate::SettingsState;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpStream, ToSocketAddrs};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
use windows::Win32::Networking::WinInet::{
    InternetSetOptionW, INTERNET_OPTION_REFRESH, INTERNET_OPTION_SETTINGS_CHANGED,
};
use windows::Win32::Storage::FileSystem::{FindClose, FindFirstFileW, FindNextFileW, WIN32_FIND_DATAW};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Registry::{
    RegCloseKey, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
    KEY_READ, KEY_SET_VALUE, REG_DWORD, REG_SZ, REG_VALUE_TYPE,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_FORMAT, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

const VALID_RULE_TYPES: &[&str] = &[
    "DOMAIN-SUFFIX",
    "DOMAIN",
    "DOMAIN-KEYWORD",
    "IP-CIDR",
    "PROCESS-NAME",
    "PROCESS-PATH",
];

const INTERNET_SETTINGS_SUBKEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Internet Settings";
const HTTP_TIMEOUT_MS: u64 = 3500;
const PIPE_TIMEOUT_MS: u64 = 4500;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClashRuleEntry {
    pub rule_type: String,
    pub target: String,
    pub proxy: String,
    pub section: String, // "web" | "process"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClashReloadResult {
    pub ok: bool,
    pub mode: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClashStatePayload {
    pub override_path: String,
    pub work_config_path: String,
    pub override_exists: bool,
    pub override_has_anchors: bool,
    pub work_config_exists: bool,
    pub pipe_name: Option<String>,
    pub core_running: bool,
    pub core_version: Option<String>,
    pub dns_guard_ok: bool,
    pub rules: Vec<ClashRuleEntry>,
    pub proxy_groups: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClashOverrideOptions {
    pub region_groups: bool,
    pub filter_high_ratio: bool,
    pub ratio_limit: f64,
    pub service_groups: bool,
    pub ad_block: bool,
    pub dns_guard: bool,
    pub sniffer: bool,
    #[serde(default)]
    pub overwrite_existing: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClashInitOverrideResult {
    pub ok: bool,
    pub override_path: String,
    pub registered: bool,
    pub reloaded: bool,
    pub needs_restart: bool,
    pub preserved_rule_count: usize,
    pub message: String,
    pub state: ClashStatePayload,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClashMutationResult {
    pub ok: bool,
    pub rule: ClashRuleEntry,
    pub work_yaml_synced: bool,
    pub reloaded: bool,
    pub needs_manual_restart: bool,
    pub message: String,
    pub state: ClashStatePayload,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClashDetectedClient {
    pub kind: String,
    pub name: String,
    pub installed: bool,
    pub running: bool,
    pub exe_path: Option<String>,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClashRuntimeStatus {
    pub client_kind: String,
    pub client_name: String,
    pub client_running: bool,
    pub client_exe_path: Option<String>,
    pub core_running: bool,
    pub core_version: Option<String>,
    pub controller_channel: String, // "pipe" | "http" | "none"
    pub sys_proxy_enabled: bool,
    pub sys_proxy_server: Option<String>,
    pub tun_enabled: bool,
    pub tun_stack: Option<String>,
    pub mixed_port: Option<u16>,
    pub proxy_mode: String,
    pub proxy_active: bool,
    pub rules_supported: bool,
    pub detected_clients: Vec<ClashDetectedClient>,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClashToggleResult {
    pub ok: bool,
    pub message: String,
    pub status: ClashRuntimeStatus,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TogglePlan {
    pub enable_sys_proxy: bool,
    pub enable_tun: bool,
}

#[derive(Debug, Clone)]
enum ControllerEndpoint {
    Pipe(String),
    Http {
        base_url: String,
        secret: Option<String>,
    },
}

impl ControllerEndpoint {
    fn channel_name(&self) -> &'static str {
        match self {
            ControllerEndpoint::Pipe(_) => "pipe",
            ControllerEndpoint::Http { .. } => "http",
        }
    }
}

#[derive(Debug, Clone)]
struct ModuleClashConfig {
    client_type: String,
    toggle_strategy: String,
    last_takeover_sys_proxy: bool,
    last_takeover_tun: bool,
    controller_url: String,
    controller_secret: String,
    client_exe_path: String,
    override_path: String,
}

fn decode_utf16_nul(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

fn appdata_dir() -> PathBuf {
    std::env::var("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
}

fn localappdata_dir() -> PathBuf {
    std::env::var("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
}

fn clash_config_from_app(app: &AppHandle) -> Value {
    app.try_state::<SettingsState>()
        .and_then(|s| {
            s.settings.read().ok().map(|g| {
                g.modules
                    .get("mod-clash-rules")
                    .map(|m| m.config.clone())
                    .unwrap_or_else(|| json!({}))
            })
        })
        .unwrap_or_else(|| json!({}))
}

fn parse_module_clash_config(cfg: &Value) -> ModuleClashConfig {
    let str_field = |key: &str, default: &str| -> String {
        cfg.get(key)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(default)
            .to_string()
    };
    ModuleClashConfig {
        client_type: str_field("clientType", "auto").to_ascii_lowercase(),
        toggle_strategy: str_field("toggleStrategy", "remember").to_ascii_lowercase(),
        last_takeover_sys_proxy: cfg
            .get("lastTakeoverSysProxy")
            .and_then(|v| v.as_bool())
            .unwrap_or(true),
        last_takeover_tun: cfg
            .get("lastTakeoverTun")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        controller_url: str_field("controllerUrl", ""),
        controller_secret: cfg
            .get("controllerSecret")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string(),
        client_exe_path: str_field("clientExePath", ""),
        override_path: str_field("overridePath", ""),
    }
}

fn persist_last_takeover(app: &AppHandle, sys_proxy: bool, tun: bool) {
    let snapshot = app.try_state::<SettingsState>().and_then(|s| {
        s.settings.write().ok().map(|mut g| {
            let entry = g
                .modules
                .entry("mod-clash-rules".to_string())
                .or_insert_with(|| crate::settings::ModuleSettingsEntry {
                    enabled: true,
                    config: json!({}),
                });
            if !entry.config.is_object() {
                entry.config = json!({});
            }
            if let Some(obj) = entry.config.as_object_mut() {
                obj.insert("lastTakeoverSysProxy".to_string(), json!(sys_proxy));
                obj.insert("lastTakeoverTun".to_string(), json!(tun));
            }
            g.clone()
        })
    });
    if let Some(snap) = snapshot {
        if let Err(e) = crate::settings::save_settings(app, &snap) {
            logger::warn("clash", &format!("保存 Clash 记忆接管状态失败：{e}"));
        }
    }
}

#[allow(dead_code)]
pub fn compute_takeover_plan(
    strategy: &str,
    last_sys_proxy: bool,
    last_tun: bool,
) -> TogglePlan {
    match strategy.trim().to_ascii_lowercase().as_str() {
        "sysproxy" => TogglePlan {
            enable_sys_proxy: true,
            enable_tun: false,
        },
        "tun" => TogglePlan {
            enable_sys_proxy: false,
            enable_tun: true,
        },
        "both" => TogglePlan {
            enable_sys_proxy: true,
            enable_tun: true,
        },
        _ => {
            if !last_sys_proxy && !last_tun {
                TogglePlan {
                    enable_sys_proxy: true,
                    enable_tun: false,
                }
            } else {
                TogglePlan {
                    enable_sys_proxy: last_sys_proxy,
                    enable_tun: last_tun,
                }
            }
        }
    }
}

fn has_rule_anchor(content: &str) -> bool {
    content.contains("@alight-rules-") || content.contains("@kite-rules-")
}

fn parse_active_js_override_id(override_yaml: &str) -> Option<String> {
    let mut cur_id: Option<String> = None;
    let mut cur_global = false;
    let mut cur_ext = String::new();
    let mut first_js_id: Option<String> = None;

    let flush = |id: &Option<String>, global: bool, ext: &str, first: &mut Option<String>| -> Option<String> {
        let id_val = id.as_ref().filter(|s| !s.is_empty())?;
        if ext.eq_ignore_ascii_case("js") {
            if first.is_none() {
                *first = Some(id_val.clone());
            }
            if global {
                return Some(id_val.clone());
            }
        }
        None
    };

    for raw_line in override_yaml.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let is_new_item = raw_line.trim_start().starts_with("- ");
        let kv_line = if is_new_item {
            if let Some(found) = flush(&cur_id, cur_global, &cur_ext, &mut first_js_id) {
                return Some(found);
            }
            cur_id = None;
            cur_global = false;
            cur_ext.clear();
            trimmed.trim_start_matches("- ").trim()
        } else {
            trimmed
        };

        if let Some((k, v)) = kv_line.split_once(':') {
            let key = k.trim();
            let val = v.trim().trim_matches(['"', '\'']);
            match key {
                "id" => cur_id = Some(val.to_string()),
                "global" => cur_global = val.eq_ignore_ascii_case("true"),
                "ext" => cur_ext = val.to_string(),
                _ => {}
            }
        }
    }

    if let Some(found) = flush(&cur_id, cur_global, &cur_ext, &mut first_js_id) {
        return Some(found);
    }
    first_js_id
}

/// Parse Clash Verge Rev `profiles.yaml` to extract candidate global/script filenames or UIDs.
pub fn parse_verge_profiles_yaml(profiles_yaml: &str) -> Vec<String> {
    let mut chain_ids: Vec<String> = Vec::new();
    let mut script_files: Vec<String> = Vec::new();
    let mut uid_to_file: HashMap<String, String> = HashMap::new();

    let mut in_chain = false;
    let mut in_items = false;
    let mut cur_uid = String::new();
    let mut cur_type = String::new();
    let mut cur_file = String::new();

    let flush_item = |uid: &mut String,
                      ptype: &mut String,
                      file: &mut String,
                      uid_map: &mut HashMap<String, String>,
                      scripts: &mut Vec<String>| {
        if !uid.is_empty() && !file.is_empty() {
            uid_map.insert(uid.clone(), file.clone());
        }
        if ptype.eq_ignore_ascii_case("script")
            || file.to_ascii_lowercase().ends_with(".js")
        {
            if !file.is_empty() && !scripts.contains(file) {
                scripts.push(file.clone());
            } else if !uid.is_empty() {
                let fallback = format!("{uid}.js");
                if !scripts.contains(&fallback) {
                    scripts.push(fallback);
                }
            }
        }
        uid.clear();
        ptype.clear();
        file.clear();
    };

    for raw in profiles_yaml.lines() {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let indent = raw.len() - raw.trim_start().len();
        if indent == 0 && !trimmed.starts_with('-') {
            if in_items {
                flush_item(
                    &mut cur_uid,
                    &mut cur_type,
                    &mut cur_file,
                    &mut uid_to_file,
                    &mut script_files,
                );
            }
            in_chain = false;
            in_items = false;

            if trimmed.starts_with("chain:") {
                let rest = trimmed.trim_start_matches("chain:").trim();
                if rest.starts_with('[') && rest.ends_with(']') {
                    for part in rest[1..rest.len() - 1].split(',') {
                        let id = part.trim().trim_matches(['"', '\'']);
                        if !id.is_empty() {
                            chain_ids.push(id.to_string());
                        }
                    }
                } else if rest.is_empty() {
                    in_chain = true;
                }
                continue;
            }
            if trimmed.starts_with("items:") {
                in_items = true;
                continue;
            }
            if let Some((k, v)) = trimmed.split_once(':') {
                let key = k.trim();
                let val = v.trim().trim_matches(['"', '\'']);
                if matches!(key, "global_script" | "global-script") && !val.is_empty() {
                    chain_ids.push(val.to_string());
                }
            }
            continue;
        }

        if in_chain {
            if let Some(item) = trimmed.strip_prefix("- ") {
                let id = item.trim().trim_matches(['"', '\'']);
                if !id.is_empty() {
                    chain_ids.push(id.to_string());
                }
            }
            continue;
        }

        if in_items {
            let is_new = raw.trim_start().starts_with("- ");
            let kv_line = if is_new {
                flush_item(
                    &mut cur_uid,
                    &mut cur_type,
                    &mut cur_file,
                    &mut uid_to_file,
                    &mut script_files,
                );
                trimmed.trim_start_matches("- ").trim()
            } else {
                trimmed
            };
            if let Some((k, v)) = kv_line.split_once(':') {
                let key = k.trim();
                let val = v.trim().trim_matches(['"', '\'']);
                match key {
                    "uid" | "id" => cur_uid = val.to_string(),
                    "type" => cur_type = val.to_string(),
                    "file" => cur_file = val.to_string(),
                    _ => {}
                }
            }
        }
    }

    if in_items {
        flush_item(
            &mut cur_uid,
            &mut cur_type,
            &mut cur_file,
            &mut uid_to_file,
            &mut script_files,
        );
    }

    let mut ordered = Vec::new();
    for id in chain_ids {
        if let Some(mapped) = uid_to_file.get(&id) {
            if mapped.to_ascii_lowercase().ends_with(".js") && !ordered.contains(mapped) {
                ordered.push(mapped.clone());
            }
        } else if !id.is_empty() {
            let candidate = if id.to_ascii_lowercase().ends_with(".js") {
                id
            } else {
                format!("{id}.js")
            };
            if !ordered.contains(&candidate) {
                ordered.push(candidate);
            }
        }
    }
    for s in script_files {
        if !ordered.contains(&s) {
            ordered.push(s);
        }
    }
    if !ordered.iter().any(|s| s.eq_ignore_ascii_case("Script.js")) {
        ordered.push("Script.js".to_string());
    }
    ordered
}

fn scan_best_js_in_dir(dir: &Path, preferred_name: Option<&str>) -> Option<PathBuf> {
    let rd = fs::read_dir(dir).ok()?;
    let mut candidates: Vec<(bool, bool, std::time::SystemTime, PathBuf)> = Vec::new();
    for entry in rd.flatten() {
        let p = entry.path();
        if p.is_file()
            && p.extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("js"))
        {
            let has_marker = fs::read_to_string(&p)
                .map(|s| has_rule_anchor(&s))
                .unwrap_or(false);
            let is_preferred = preferred_name.is_some_and(|pref| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.eq_ignore_ascii_case(pref))
            });
            let modified = entry
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
            candidates.push((has_marker, is_preferred, modified, p));
        }
    }
    candidates.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| b.2.cmp(&a.2))
    });
    candidates.into_iter().next().map(|(_, _, _, p)| p)
}

fn resolve_clash_paths_for_client(client_kind: &str, configured_override: &str) -> (PathBuf, PathBuf) {
    let custom = configured_override.trim();
    if client_kind == "clash-verge-rev" {
        let base = appdata_dir().join("io.github.clash-verge-rev.clash-verge-rev");
        let verge_work = base.join("clash-verge.yaml");
        let config_work = base.join("config.yaml");
        let work_config_path = if verge_work.is_file() {
            verge_work
        } else if config_work.is_file() {
            config_work
        } else {
            verge_work
        };

        if !custom.is_empty() {
            let p = PathBuf::from(custom);
            if p.exists() {
                return (p, work_config_path);
            }
        }

        let profiles_dir = base.join("profiles");
        if let Ok(yaml) = fs::read_to_string(base.join("profiles.yaml")) {
            let candidates = parse_verge_profiles_yaml(strip_utf8_bom(&yaml));
            // Prefer an existing script that already contains our rule anchors
            for rel in &candidates {
                let p = profiles_dir.join(rel);
                if p.is_file() {
                    if let Ok(content) = fs::read_to_string(&p) {
                        if has_rule_anchor(&content) {
                            return (p, work_config_path);
                        }
                    }
                }
            }
            for rel in &candidates {
                let p = profiles_dir.join(rel);
                if p.is_file() {
                    return (p, work_config_path);
                }
            }
        }

        let script_js = profiles_dir.join("Script.js");
        if script_js.is_file() {
            return (script_js, work_config_path);
        }
        if let Some(best) = scan_best_js_in_dir(&profiles_dir, Some("Script.js")) {
            return (best, work_config_path);
        }
        let fallback = if !custom.is_empty() {
            PathBuf::from(custom)
        } else {
            profiles_dir.join("Script.js")
        };
        return (fallback, work_config_path);
    }

    // Default: Clash Party (`mihomo-party`)
    let base = appdata_dir().join("mihomo-party");
    let work_config_path = base.join("work").join("config.yaml");

    if !custom.is_empty() {
        let p = PathBuf::from(custom);
        if p.exists() {
            return (p, work_config_path);
        }
    }

    let override_dir = base.join("override");
    if let Ok(yaml) = fs::read_to_string(base.join("override.yaml")) {
        if let Some(id) = parse_active_js_override_id(strip_utf8_bom(&yaml)) {
            let candidate = override_dir.join(format!("{id}.js"));
            if candidate.is_file() {
                return (candidate, work_config_path);
            }
        }
    }

    if let Some(best) = scan_best_js_in_dir(&override_dir, None) {
        return (best, work_config_path);
    }

    let fallback = if !custom.is_empty() {
        PathBuf::from(custom)
    } else {
        override_dir.join("override.js")
    };
    (fallback, work_config_path)
}

#[allow(dead_code)]
pub fn resolve_clash_paths(configured_override: &str) -> (PathBuf, PathBuf) {
    resolve_clash_paths_for_client("clash-party", configured_override)
}

fn find_pipe_matching<F>(mut pred: F) -> Option<String>
where
    F: FnMut(&str) -> bool,
{
    let pattern = to_wide(r"\\.\pipe\*");
    let mut data = WIN32_FIND_DATAW::default();
    let handle = unsafe { FindFirstFileW(PCWSTR(pattern.as_ptr()), &mut data) }.ok()?;
    if handle == INVALID_HANDLE_VALUE {
        return None;
    }

    let mut found: Option<String> = None;
    loop {
        let name = decode_utf16_nul(&data.cFileName);
        let lower = name.to_ascii_lowercase();
        if pred(&lower) {
            found = Some(format!(r"\\.\pipe\{name}"));
            break;
        }
        let ok = unsafe { FindNextFileW(handle, &mut data) }.is_ok();
        if !ok {
            break;
        }
    }
    unsafe {
        let _ = FindClose(handle);
    }
    found
}

fn find_pipe_for_client(client_kind: &str) -> Option<String> {
    match client_kind {
        "clash-verge-rev" => {
            find_pipe_matching(|lower| lower == "verge-mihomo" || lower.starts_with(r"verge-mihomo\"))
        }
        "clash-party" => find_pipe_matching(|lower| {
            lower.starts_with(r"mihomoparty\mihomo-")
                || (lower.starts_with("mihomo-") && !lower.contains("verge"))
        }),
        _ => None,
    }
}

fn find_mihomo_pipe() -> Option<String> {
    find_pipe_for_client("clash-party").or_else(|| find_pipe_for_client("clash-verge-rev"))
}

fn decode_chunked_body_bytes(raw: &[u8]) -> String {
    let mut out = Vec::new();
    let mut rest = raw;
    loop {
        let Some(pos) = rest.windows(2).position(|w| w == b"\r\n") else {
            break;
        };
        let len_line = String::from_utf8_lossy(&rest[..pos]);
        let len_hex = len_line.split(';').next().unwrap_or("").trim();
        let Ok(size) = usize::from_str_radix(len_hex, 16) else {
            break;
        };
        let after = &rest[pos + 2..];
        if size == 0 || after.len() < size {
            break;
        }
        out.extend_from_slice(&after[..size]);
        let mut next = &after[size..];
        if next.starts_with(b"\r\n") {
            next = &next[2..];
        }
        rest = next;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn parse_http_response_bytes(raw: &[u8], uri: &str) -> Result<(u16, String), String> {
    if raw.is_empty() && uri == "/restart" {
        return Ok((204, String::new()));
    }
    if raw.is_empty() {
        return Err("控制器返回了空响应。".into());
    }
    let Some(split_pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") else {
        return Err("控制器响应格式不完整（缺少 HTTP 响应头结束符）。".into());
    };
    let (header_bytes, body_bytes) = (&raw[..split_pos], &raw[split_pos + 4..]);
    let headers = String::from_utf8_lossy(header_bytes);
    let status_line = headers.lines().next().unwrap_or("");
    let status_code = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(0);
    if status_code == 0 {
        return Err(format!("无法解析控制器 HTTP 状态行：{status_line}"));
    }

    let decoded_body = if headers.to_ascii_lowercase().contains("transfer-encoding: chunked") {
        decode_chunked_body_bytes(body_bytes)
    } else {
        String::from_utf8_lossy(body_bytes).to_string()
    };

    Ok((status_code, decoded_body))
}

fn pipe_http_request(
    pipe_path: &str,
    method: &str,
    uri: &str,
    json_body: Option<&str>,
) -> Result<(u16, String), String> {
    let pipe_owned = pipe_path.to_string();
    let method_owned = method.to_string();
    let uri_owned = uri.to_string();
    let body_owned = json_body.map(|s| s.to_string());

    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let res = pipe_http_request_inner(
            &pipe_owned,
            &method_owned,
            &uri_owned,
            body_owned.as_deref(),
        );
        let _ = tx.send(res);
    });

    match rx.recv_timeout(Duration::from_millis(PIPE_TIMEOUT_MS)) {
        Ok(res) => res,
        Err(mpsc::RecvTimeoutError::Timeout) => Err("Mihomo 管道请求超时（>4.5s）".into()),
        Err(mpsc::RecvTimeoutError::Disconnected) => Err("Mihomo 管道请求线程异常退出".into()),
    }
}

fn pipe_http_request_inner(
    pipe_path: &str,
    method: &str,
    uri: &str,
    json_body: Option<&str>,
) -> Result<(u16, String), String> {
    let mut pipe = OpenOptions::new()
        .read(true)
        .write(true)
        .open(pipe_path)
        .map_err(|e| format!("连接 Mihomo 管道失败：{e}"))?;

    let body_bytes = json_body.unwrap_or("").as_bytes();
    let req = if json_body.is_some() {
        format!(
            "{method} {uri} HTTP/1.0\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body_bytes.len()
        )
    } else {
        format!("{method} {uri} HTTP/1.0\r\nHost: localhost\r\nConnection: close\r\n\r\n")
    };

    pipe.write_all(req.as_bytes())
        .map_err(|e| format!("发送请求头失败：{e}"))?;
    if !body_bytes.is_empty() {
        pipe.write_all(body_bytes)
            .map_err(|e| format!("发送请求体失败：{e}"))?;
    }
    let _ = pipe.flush();

    let mut raw = Vec::new();
    match pipe.read_to_end(&mut raw) {
        Ok(_) => {}
        Err(e)
            if e.kind() == std::io::ErrorKind::BrokenPipe
                || e.kind() == std::io::ErrorKind::UnexpectedEof
                || e.raw_os_error() == Some(109) =>
        {
            if raw.is_empty() && uri == "/restart" {
                return Ok((204, String::new()));
            }
            if raw.is_empty() {
                return Err(format!("读取管道响应失败：{e}"));
            }
        }
        Err(e) => return Err(format!("读取管道响应失败：{e}")),
    }

    parse_http_response_bytes(&raw, uri)
}

/// Validate and parse a local `http://` controller URL into `(host, port, base_path)`.
pub fn parse_http_controller_url(raw: &str) -> Result<(String, u16, String), String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("控制器地址不能为空。".into());
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("控制器地址包含非法空白或控制字符。".into());
    }
    if trimmed.to_ascii_lowercase().starts_with("https://") {
        return Err("External Controller 仅支持 http:// 本地地址，不支持 https://。".into());
    }
    let Some(rest) = trimmed
        .strip_prefix("http://")
        .or_else(|| trimmed.strip_prefix("HTTP://"))
    else {
        return Err("控制器地址必须以 http:// 开头（仅支持本地地址）。".into());
    };

    let (authority, base_path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], rest[idx..].trim_end_matches('/').to_string()),
        None => (rest, String::new()),
    };
    if authority.is_empty() {
        return Err("控制器地址缺少主机名与端口。".into());
    }

    let (raw_host, port) = if authority.starts_with('[') {
        let end_bracket = authority
            .find(']')
            .ok_or_else(|| "IPv6 控制器地址格式无效。".to_string())?;
        let host_inner = &authority[1..end_bracket];
        let after = &authority[end_bracket + 1..];
        let port = if after.is_empty() {
            9090
        } else if let Some(port_str) = after.strip_prefix(':') {
            port_str
                .parse::<u16>()
                .map_err(|_| "控制器端口无效。".to_string())?
        } else {
            return Err("控制器地址格式无效。".into());
        };
        (host_inner.to_string(), port)
    } else if let Some((h, p)) = authority.rsplit_once(':') {
        let port = p
            .parse::<u16>()
            .map_err(|_| "控制器端口无效。".to_string())?;
        (h.to_string(), port)
    } else {
        (authority.to_string(), 80)
    };

    let lower_host = raw_host.to_ascii_lowercase();
    let normalized_host = match lower_host.as_str() {
        "127.0.0.1" | "localhost" => lower_host,
        "::1" => "::1".to_string(),
        "0.0.0.0" | "::" => "127.0.0.1".to_string(),
        _ => {
            return Err(format!(
                "External Controller 仅支持本地回环地址（127.0.0.1 / localhost / ::1），已拒绝：{raw_host}"
            ));
        }
    };

    Ok((normalized_host, port, base_path))
}

fn tcp_http_request(
    base_url: &str,
    secret: Option<&str>,
    method: &str,
    uri: &str,
    json_body: Option<&str>,
) -> Result<(u16, String), String> {
    let (host, port, base_path) = parse_http_controller_url(base_url)?;
    let timeout = Duration::from_millis(HTTP_TIMEOUT_MS);

    let addrs: Vec<_> = (host.as_str(), port)
        .to_socket_addrs()
        .map_err(|e| format!("解析本地控制器地址失败：{e}"))?
        .collect();
    if addrs.is_empty() {
        return Err("未能解析控制器本地地址。".into());
    }

    let mut stream_opt: Option<TcpStream> = None;
    let mut last_err = None;
    for addr in addrs {
        match TcpStream::connect_timeout(&addr, timeout) {
            Ok(s) => {
                stream_opt = Some(s);
                break;
            }
            Err(e) => last_err = Some(e),
        }
    }
    let mut stream = stream_opt.ok_or_else(|| {
        format!(
            "连接 Clash 控制器失败：{}",
            last_err
                .map(|e| e.to_string())
                .unwrap_or_else(|| "无法建立连接".into())
        )
    })?;

    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));

    let full_uri = if base_path.is_empty() {
        uri.to_string()
    } else {
        format!("{base_path}{uri}")
    };
    let host_header = if host.contains(':') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    };

    let mut req = format!("{method} {full_uri} HTTP/1.1\r\nHost: {host_header}\r\nConnection: close\r\n");
    if let Some(sec) = secret.map(str::trim).filter(|s| !s.is_empty()) {
        if sec.chars().any(|c| c.is_control()) {
            return Err("控制器密钥包含非法控制字符。".into());
        }
        req.push_str(&format!("Authorization: Bearer {sec}\r\n"));
    }
    let body_bytes = json_body.unwrap_or("").as_bytes();
    if json_body.is_some() {
        req.push_str(&format!(
            "Content-Type: application/json\r\nContent-Length: {}\r\n",
            body_bytes.len()
        ));
    }
    req.push_str("\r\n");

    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("发送 HTTP 请求头失败：{e}"))?;
    if !body_bytes.is_empty() {
        stream
            .write_all(body_bytes)
            .map_err(|e| format!("发送 HTTP 请求体失败：{e}"))?;
    }
    let _ = stream.flush();

    let mut raw = Vec::new();
    match stream.read_to_end(&mut raw) {
        Ok(_) => {}
        Err(e)
            if e.kind() == std::io::ErrorKind::ConnectionReset
                || e.kind() == std::io::ErrorKind::ConnectionAborted
                || e.kind() == std::io::ErrorKind::UnexpectedEof =>
        {
            if raw.is_empty() && uri == "/restart" {
                return Ok((204, String::new()));
            }
            if raw.is_empty() {
                return Err(format!("读取 HTTP 响应失败：{e}"));
            }
        }
        Err(e) => return Err(format!("读取 HTTP 响应失败：{e}")),
    }

    parse_http_response_bytes(&raw, uri)
}

fn controller_request(
    endpoint: &ControllerEndpoint,
    method: &str,
    uri: &str,
    json_body: Option<&str>,
) -> Result<(u16, String), String> {
    match endpoint {
        ControllerEndpoint::Pipe(pipe) => pipe_http_request(pipe, method, uri, json_body),
        ControllerEndpoint::Http { base_url, secret } => {
            tcp_http_request(base_url, secret.as_deref(), method, uri, json_body)
        }
    }
}

fn strip_yaml_inline_comment(val: &str) -> String {
    let trimmed = val.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if (trimmed.starts_with('"') && trimmed.len() >= 2)
        || (trimmed.starts_with('\'') && trimmed.len() >= 2)
    {
        let quote = trimmed.chars().next().unwrap_or('"');
        if let Some(end_idx) = trimmed[1..].find(quote) {
            return trimmed[1..1 + end_idx].trim().to_string();
        }
    }
    let without_comment = match trimmed.find(" #") {
        Some(idx) => &trimmed[..idx],
        None => trimmed,
    };
    without_comment.trim().trim_matches(['"', '\'']).to_string()
}

fn normalize_external_controller_value(raw: &str) -> Option<String> {
    let val = strip_yaml_inline_comment(raw);
    if val.is_empty() {
        return None;
    }
    let lower = val.to_ascii_lowercase();
    let candidate = if lower.starts_with("http://") || lower.starts_with("https://") {
        val
    } else if let Some(port) = val.strip_prefix(':') {
        format!("http://127.0.0.1:{port}")
    } else if let Some(rest) = val.strip_prefix("0.0.0.0:") {
        format!("http://127.0.0.1:{rest}")
    } else if let Some(rest) = val.strip_prefix("[::]:") {
        format!("http://127.0.0.1:{rest}")
    } else {
        format!("http://{val}")
    };

    let (host, port, base_path) = parse_http_controller_url(&candidate).ok()?;
    let host_fmt = if host.contains(':') {
        format!("[{host}]")
    } else {
        host
    };
    Some(format!("http://{host_fmt}:{port}{base_path}"))
}

/// Extract `(external-controller URL, secret)` from a Clash YAML config text.
pub fn parse_external_controller_from_yaml(yaml: &str) -> (Option<String>, Option<String>) {
    let mut controller: Option<String> = None;
    let mut secret: Option<String> = None;

    for raw in strip_utf8_bom(yaml).lines() {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let Some((k, v)) = trimmed.split_once(':') else {
            continue;
        };
        let key = k.trim().trim_matches(['"', '\'']);
        if key == "external-controller" && controller.is_none() {
            controller = normalize_external_controller_value(v);
        } else if key == "secret" && secret.is_none() {
            let s = strip_yaml_inline_comment(v);
            if !s.is_empty() {
                secret = Some(s);
            }
        }
    }

    (controller, secret)
}

fn parse_port_from_yaml(yaml: &str) -> Option<u16> {
    let mut mixed: Option<u16> = None;
    let mut port: Option<u16> = None;
    for raw in strip_utf8_bom(yaml).lines() {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let Some((k, v)) = trimmed.split_once(':') else {
            continue;
        };
        let key = k.trim().trim_matches(['"', '\'']);
        let val_str = strip_yaml_inline_comment(v);
        if key == "mixed-port" && mixed.is_none() {
            if let Ok(p) = val_str.parse::<u16>() {
                if p > 0 {
                    mixed = Some(p);
                }
            }
        } else if key == "port" && port.is_none() {
            if let Ok(p) = val_str.parse::<u16>() {
                if p > 0 {
                    port = Some(p);
                }
            }
        }
    }
    mixed.or(port)
}

fn query_process_exe_path(pid: u32) -> Option<String> {
    if pid == 0 {
        return None;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = vec![0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_FORMAT(0),
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
        .is_ok();
        let _ = CloseHandle(handle);
        if ok && len > 0 {
            Some(String::from_utf16_lossy(&buf[..len as usize]))
        } else {
            None
        }
    }
}

fn snapshot_running_processes() -> HashMap<String, Option<String>> {
    let mut map: HashMap<String, Option<String>> = HashMap::new();
    let snap = match unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) } {
        Ok(h) if h != INVALID_HANDLE_VALUE => h,
        _ => return map,
    };
    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    if unsafe { Process32FirstW(snap, &mut entry) }.is_ok() {
        loop {
            let exe = decode_utf16_nul(&entry.szExeFile);
            let lower = exe.to_ascii_lowercase();
            if lower.ends_with(".exe") {
                let entry_slot = map.entry(lower).or_insert(None);
                if entry_slot.is_none() {
                    *entry_slot = query_process_exe_path(entry.th32ProcessID);
                }
            }
            if unsafe { Process32NextW(snap, &mut entry) }.is_err() {
                break;
            }
        }
    }
    unsafe {
        let _ = CloseHandle(snap);
    }
    map
}

struct ClientMeta {
    kind: &'static str,
    name: &'static str,
    rules_supported: bool,
    appdata_subdir: &'static str,
    process_names: &'static [&'static str],
    candidate_exe_paths: &'static [&'static str],
}

const KNOWN_CLIENTS: &[ClientMeta] = &[
    ClientMeta {
        kind: "clash-party",
        name: "Clash Party",
        rules_supported: true,
        appdata_subdir: "mihomo-party",
        process_names: &["mihomo party.exe", "clash party.exe"],
        candidate_exe_paths: &[
            r"%LOCALAPPDATA%\Programs\mihomo-party\Mihomo Party.exe",
            r"%LOCALAPPDATA%\Programs\mihomo-party\Clash Party.exe",
            r"%LOCALAPPDATA%\Programs\clash-party\Clash Party.exe",
            r"C:\Program Files\Mihomo Party\Mihomo Party.exe",
            r"C:\Program Files\Clash Party\Clash Party.exe",
        ],
    },
    ClientMeta {
        kind: "clash-verge-rev",
        name: "Clash Verge Rev",
        rules_supported: true,
        appdata_subdir: "io.github.clash-verge-rev.clash-verge-rev",
        process_names: &["clash-verge.exe"],
        candidate_exe_paths: &[
            r"%LOCALAPPDATA%\Programs\Clash Verge\clash-verge.exe",
            r"%LOCALAPPDATA%\Clash Verge\clash-verge.exe",
            r"C:\Program Files\Clash Verge\clash-verge.exe",
        ],
    },
    ClientMeta {
        kind: "clash-nyanpasu",
        name: "Clash Nyanpasu",
        rules_supported: false,
        appdata_subdir: "clash-nyanpasu",
        process_names: &["clash-nyanpasu.exe", "clash nyanpasu.exe"],
        candidate_exe_paths: &[
            r"%LOCALAPPDATA%\Programs\Clash Nyanpasu\Clash Nyanpasu.exe",
            r"%LOCALAPPDATA%\Programs\clash-nyanpasu\clash-nyanpasu.exe",
            r"C:\Program Files\Clash Nyanpasu\Clash Nyanpasu.exe",
        ],
    },
    ClientMeta {
        kind: "flclash",
        name: "FlClash",
        rules_supported: false,
        appdata_subdir: r"com.follow\flclash",
        process_names: &["flclash.exe"],
        candidate_exe_paths: &[
            r"%LOCALAPPDATA%\Programs\FlClash\FlClash.exe",
            r"%LOCALAPPDATA%\FlClash\FlClash.exe",
            r"C:\Program Files\FlClash\FlClash.exe",
        ],
    },
];

fn expand_localappdata_template(tpl: &str) -> PathBuf {
    if let Some(rest) = tpl.strip_prefix(r"%LOCALAPPDATA%\") {
        localappdata_dir().join(rest)
    } else {
        PathBuf::from(tpl)
    }
}

fn find_client_meta(kind: &str) -> Option<&'static ClientMeta> {
    KNOWN_CLIENTS.iter().find(|m| m.kind == kind)
}

fn detect_all_clients(running_procs: &HashMap<String, Option<String>>) -> Vec<ClashDetectedClient> {
    let appdata = appdata_dir();
    KNOWN_CLIENTS
        .iter()
        .map(|meta| {
            let data_dir_exists = appdata.join(meta.appdata_subdir).is_dir();
            let mut running = false;
            let mut exe_path: Option<String> = None;

            for pname in meta.process_names {
                if let Some(path_opt) = running_procs.get(*pname) {
                    running = true;
                    if exe_path.is_none() {
                        exe_path = path_opt.clone();
                    }
                }
            }
            if exe_path.is_none() {
                for tpl in meta.candidate_exe_paths {
                    let p = expand_localappdata_template(tpl);
                    if p.is_file() {
                        exe_path = Some(p.to_string_lossy().to_string());
                        break;
                    }
                }
            }

            let installed = data_dir_exists || exe_path.is_some();
            ClashDetectedClient {
                kind: meta.kind.to_string(),
                name: meta.name.to_string(),
                installed,
                running,
                exe_path,
            }
        })
        .collect()
}

fn select_active_client(
    cfg: &ModuleClashConfig,
    detected: &[ClashDetectedClient],
) -> (String, String, bool, Option<String>, bool) {
    let explicit_kind = match cfg.client_type.as_str() {
        "clash-party" | "clash-verge-rev" | "clash-nyanpasu" | "flclash" | "generic" => {
            Some(cfg.client_type.as_str())
        }
        _ => None,
    };

    let chosen_kind = if let Some(k) = explicit_kind {
        k.to_string()
    } else if let Some(running) = detected.iter().find(|c| c.running) {
        running.kind.clone()
    } else if find_pipe_for_client("clash-party").is_some() {
        "clash-party".to_string()
    } else if find_pipe_for_client("clash-verge-rev").is_some() {
        "clash-verge-rev".to_string()
    } else if let Some(installed) = detected.iter().find(|c| c.installed) {
        installed.kind.clone()
    } else if !cfg.controller_url.is_empty() {
        "generic".to_string()
    } else {
        "clash-party".to_string()
    };

    if chosen_kind == "generic" {
        let exe = if !cfg.client_exe_path.is_empty() {
            Some(cfg.client_exe_path.clone())
        } else {
            None
        };
        return (
            "generic".to_string(),
            "通用 Clash 内核".to_string(),
            false,
            exe,
            false,
        );
    }

    let meta = find_client_meta(&chosen_kind).unwrap_or(&KNOWN_CLIENTS[0]);
    let det = detected.iter().find(|c| c.kind == meta.kind);
    let running = det.map(|c| c.running).unwrap_or(false);
    let exe_path = if !cfg.client_exe_path.is_empty() {
        Some(cfg.client_exe_path.clone())
    } else {
        det.and_then(|c| c.exe_path.clone())
    };
    (
        meta.kind.to_string(),
        meta.name.to_string(),
        running,
        exe_path,
        meta.rules_supported,
    )
}

fn read_yaml_controller_candidates(client_kind: &str) -> Vec<(String, Option<String>, Option<u16>)> {
    let appdata = appdata_dir();
    let files: Vec<PathBuf> = match client_kind {
        "clash-party" => vec![appdata.join("mihomo-party").join("work").join("config.yaml")],
        "clash-verge-rev" => {
            let base = appdata.join("io.github.clash-verge-rev.clash-verge-rev");
            vec![
                base.join("clash-verge.yaml"),
                base.join("verge.yaml"),
                base.join("config.yaml"),
            ]
        }
        "clash-nyanpasu" => {
            let base = appdata.join("clash-nyanpasu");
            vec![
                base.join("config.yaml"),
                base.join("clash-guard-overrides.yaml"),
                base.join("nyanpasu-config.yaml"),
            ]
        }
        "flclash" => {
            let base = appdata.join("com.follow").join("flclash");
            vec![base.join("config.yaml")]
        }
        _ => Vec::new(),
    };

    let mut out = Vec::new();
    for path in files {
        if let Ok(yaml) = fs::read_to_string(&path) {
            let (ctrl, sec) = parse_external_controller_from_yaml(&yaml);
            let port = parse_port_from_yaml(&yaml);
            if let Some(url) = ctrl {
                out.push((url, sec, port));
            } else if port.is_some() {
                out.push((String::new(), sec, port));
            }
        }
    }
    out
}

fn resolve_controller_endpoints(
    client_kind: &str,
    cfg: &ModuleClashConfig,
) -> (Vec<ControllerEndpoint>, Option<u16>) {
    let mut endpoints = Vec::new();
    let mut fallback_port: Option<u16> = None;

    // Level-1 clients: prefer native named pipe
    if matches!(client_kind, "clash-party" | "clash-verge-rev") {
        if let Some(pipe) = find_pipe_for_client(client_kind) {
            endpoints.push(ControllerEndpoint::Pipe(pipe));
        }
    }

    // Explicit controllerUrl configured by user
    if !cfg.controller_url.is_empty() && parse_http_controller_url(&cfg.controller_url).is_ok() {
        endpoints.push(ControllerEndpoint::Http {
            base_url: cfg.controller_url.trim_end_matches('/').to_string(),
            secret: (!cfg.controller_secret.is_empty()).then(|| cfg.controller_secret.clone()),
        });
    }

    // Client YAML-discovered external-controller + port
    for (url, yaml_secret, port) in read_yaml_controller_candidates(client_kind) {
        if fallback_port.is_none() {
            fallback_port = port;
        }
        if !url.is_empty() {
            let secret = if !cfg.controller_secret.is_empty() {
                Some(cfg.controller_secret.clone())
            } else {
                yaml_secret
            };
            endpoints.push(ControllerEndpoint::Http {
                base_url: url,
                secret,
            });
        }
    }

    // FlClash fallback: 127.0.0.1:9090
    if client_kind == "flclash" {
        let has_default = endpoints.iter().any(|e| match e {
            ControllerEndpoint::Http { base_url, .. } => base_url == "http://127.0.0.1:9090",
            _ => false,
        });
        if !has_default {
            endpoints.push(ControllerEndpoint::Http {
                base_url: "http://127.0.0.1:9090".to_string(),
                secret: (!cfg.controller_secret.is_empty()).then(|| cfg.controller_secret.clone()),
            });
        }
    }

    (endpoints, fallback_port)
}

#[derive(Debug, Default)]
struct CoreConfigsSnapshot {
    tun_enabled: bool,
    tun_stack: Option<String>,
    mixed_port: Option<u16>,
    proxy_mode: String,
}

fn query_core_version_and_configs(
    endpoints: &[ControllerEndpoint],
) -> Option<(ControllerEndpoint, Option<String>, CoreConfigsSnapshot)> {
    for ep in endpoints {
        let Ok((code, body)) = controller_request(ep, "GET", "/version", None) else {
            continue;
        };
        if code != 200 {
            continue;
        }
        let core_version = serde_json::from_str::<Value>(&body)
            .ok()
            .and_then(|v| v.get("version").and_then(|s| s.as_str()).map(|s| s.to_string()));

        let mut cfg_snap = CoreConfigsSnapshot {
            proxy_mode: "rule".to_string(),
            ..Default::default()
        };
        if let Ok((200, cfg_body)) = controller_request(ep, "GET", "/configs", None) {
            if let Ok(v) = serde_json::from_str::<Value>(&cfg_body) {
                if let Some(tun) = v.get("tun") {
                    cfg_snap.tun_enabled =
                        tun.get("enable").and_then(|b| b.as_bool()).unwrap_or(false);
                    cfg_snap.tun_stack = tun
                        .get("stack")
                        .and_then(|s| s.as_str())
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty());
                }
                let mixed = v
                    .get("mixed-port")
                    .and_then(|p| p.as_u64())
                    .and_then(|p| u16::try_from(p).ok())
                    .filter(|&p| p > 0);
                let http_port = v
                    .get("port")
                    .and_then(|p| p.as_u64())
                    .and_then(|p| u16::try_from(p).ok())
                    .filter(|&p| p > 0);
                cfg_snap.mixed_port = mixed.or(http_port);

                if let Some(m) = v.get("mode").and_then(|s| s.as_str()) {
                    let m_clean = m.trim().to_ascii_lowercase();
                    if !m_clean.is_empty() {
                        cfg_snap.proxy_mode = m_clean;
                    }
                }
            }
        }
        return Some((ep.clone(), core_version, cfg_snap));
    }
    None
}

fn read_sys_proxy() -> (bool, Option<String>) {
    let subkey_w = to_wide(INTERNET_SETTINGS_SUBKEY);
    let enable_w = to_wide("ProxyEnable");
    let server_w = to_wide("ProxyServer");

    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey_w.as_ptr()),
            0,
            KEY_READ,
            &mut hkey,
        )
        .is_err()
        {
            return (false, None);
        }

        let mut enable_val: u32 = 0;
        let mut enable_len: u32 = std::mem::size_of::<u32>() as u32;
        let mut val_type = REG_VALUE_TYPE(0);
        let enabled = RegQueryValueExW(
            hkey,
            PCWSTR(enable_w.as_ptr()),
            None,
            Some(&mut val_type),
            Some(&mut enable_val as *mut u32 as *mut u8),
            Some(&mut enable_len),
        )
        .is_ok()
            && enable_val != 0;

        let mut server_opt: Option<String> = None;
        let mut str_bytes: u32 = 0;
        let mut str_type = REG_VALUE_TYPE(0);
        if RegQueryValueExW(
            hkey,
            PCWSTR(server_w.as_ptr()),
            None,
            Some(&mut str_type),
            None,
            Some(&mut str_bytes),
        )
        .is_ok()
            && str_bytes >= 2
        {
            let mut buf = vec![0u16; (str_bytes as usize).div_ceil(2)];
            if RegQueryValueExW(
                hkey,
                PCWSTR(server_w.as_ptr()),
                None,
                Some(&mut str_type),
                Some(buf.as_mut_ptr() as *mut u8),
                Some(&mut str_bytes),
            )
            .is_ok()
            {
                let s = decode_utf16_nul(&buf).trim().to_string();
                if !s.is_empty() {
                    server_opt = Some(s);
                }
            }
        }

        let _ = RegCloseKey(hkey);
        (enabled, server_opt)
    }
}

fn write_sys_proxy(enable: bool, server: Option<&str>) -> Result<(), String> {
    let subkey_w = to_wide(INTERNET_SETTINGS_SUBKEY);
    let enable_w = to_wide("ProxyEnable");
    let server_w = to_wide("ProxyServer");

    unsafe {
        let mut hkey = HKEY::default();
        let open_res = RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey_w.as_ptr()),
            0,
            KEY_READ | KEY_SET_VALUE,
            &mut hkey,
        );
        if open_res.is_err() {
            return Err(format!("打开系统代理注册表失败：{open_res:?}"));
        }

        if enable {
            if let Some(srv) = server.map(str::trim).filter(|s| !s.is_empty()) {
                let srv_w = to_wide(srv);
                let srv_bytes =
                    std::slice::from_raw_parts(srv_w.as_ptr() as *const u8, srv_w.len() * 2);
                let srv_res = RegSetValueExW(
                    hkey,
                    PCWSTR(server_w.as_ptr()),
                    0,
                    REG_SZ,
                    Some(srv_bytes),
                );
                if srv_res.is_err() {
                    let _ = RegCloseKey(hkey);
                    return Err(format!("写入 ProxyServer 失败：{srv_res:?}"));
                }
            }
        }

        let val: u32 = if enable { 1 } else { 0 };
        let val_bytes = val.to_le_bytes();
        let res = RegSetValueExW(
            hkey,
            PCWSTR(enable_w.as_ptr()),
            0,
            REG_DWORD,
            Some(&val_bytes),
        );
        if res.is_err() {
            let _ = RegCloseKey(hkey);
            return Err(format!("写入 ProxyEnable 失败：{res:?}"));
        }
        // Note: ProxyOverride is deliberately left untouched to preserve user exclusions.
        let _ = RegCloseKey(hkey);

        let _ = InternetSetOptionW(None, INTERNET_OPTION_SETTINGS_CHANGED, None, 0);
        let _ = InternetSetOptionW(None, INTERNET_OPTION_REFRESH, None, 0);
    }
    Ok(())
}

fn format_tun_error_message(code: u16, body: &str) -> String {
    let lower = body.to_ascii_lowercase();
    if code == 401 || code == 403 {
        return "开启 TUN 模式被拒绝（权限不足或控制器鉴权失败）：请在 Clash 客户端中启用「服务模式（Service Mode）」或以管理员身份运行客户端。".into();
    }
    if lower.contains("permission")
        || lower.contains("access is denied")
        || lower.contains("administrator")
        || lower.contains("privilege")
        || lower.contains("service")
    {
        return format!(
            "开启 TUN 模式权限不足：请在 Clash 客户端中启用「服务模式（Service Mode）」或以管理员身份运行客户端。（{body}）"
        );
    }
    format!("切换 TUN 模式失败（HTTP {code}）：{body}")
}

fn resolve_sysproxy_server_string(
    status: &ClashRuntimeStatus,
    fallback_port: Option<u16>,
) -> Result<String, String> {
    if let Some(port) = status.mixed_port.or(fallback_port) {
        return Ok(format!("127.0.0.1:{port}"));
    }
    if let Some(ref existing) = status.sys_proxy_server {
        let trimmed = existing.trim();
        if !trimmed.is_empty() {
            return Ok(trimmed.to_string());
        }
    }
    Err("未能获取 Clash 混合端口（mixed-port），请先启动客户端内核或在配置文件中设置端口。".into())
}

fn launch_client_exe(exe_path: &str) -> Result<(), String> {
    let p = Path::new(exe_path);
    if !p.is_file() {
        return Err(format!("未找到 Clash 客户端可执行文件：{exe_path}"));
    }
    let wide_path = to_wide(exe_path);
    let wide_open = to_wide("open");
    let wide_dir = p
        .parent()
        .map(|d| to_wide(&d.to_string_lossy()))
        .unwrap_or_default();
    let dir_ptr = if wide_dir.is_empty() {
        PCWSTR::null()
    } else {
        PCWSTR(wide_dir.as_ptr())
    };
    let ret = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(wide_open.as_ptr()),
            PCWSTR(wide_path.as_ptr()),
            PCWSTR::null(),
            dir_ptr,
            SW_SHOWNORMAL,
        )
    };
    if (ret.0 as isize) <= 32 {
        return Err(format!("启动 Clash 客户端失败（错误码 {}）。", ret.0 as isize));
    }
    Ok(())
}

fn build_runtime_status(cfg: &ModuleClashConfig) -> (ClashRuntimeStatus, Option<ControllerEndpoint>, Option<u16>) {
    let running_procs = snapshot_running_processes();
    let detected_clients = detect_all_clients(&running_procs);
    let (client_kind, client_name, client_running, client_exe_path, rules_supported) =
        select_active_client(cfg, &detected_clients);

    let (endpoints, fallback_port) = resolve_controller_endpoints(&client_kind, cfg);
    let live_info = query_core_version_and_configs(&endpoints);

    let (active_ep, core_running, core_version, controller_channel, cfg_snap) =
        if let Some((ep, ver, snap)) = live_info {
            let ch = ep.channel_name().to_string();
            (Some(ep), true, ver, ch, snap)
        } else {
            (
                None,
                false,
                None,
                "none".to_string(),
                CoreConfigsSnapshot {
                    proxy_mode: "rule".to_string(),
                    ..Default::default()
                },
            )
        };

    let (sys_proxy_enabled, sys_proxy_server) = read_sys_proxy();
    let proxy_active = sys_proxy_enabled || cfg_snap.tun_enabled;
    let mixed_port = cfg_snap.mixed_port.or(fallback_port);

    let status = ClashRuntimeStatus {
        client_kind,
        client_name,
        client_running,
        client_exe_path,
        core_running,
        core_version,
        controller_channel,
        sys_proxy_enabled,
        sys_proxy_server,
        tun_enabled: cfg_snap.tun_enabled,
        tun_stack: cfg_snap.tun_stack,
        mixed_port,
        proxy_mode: cfg_snap.proxy_mode,
        proxy_active,
        rules_supported,
        detected_clients,
    };
    (status, active_ep, fallback_port)
}

#[allow(dead_code)]
pub fn clash_get_runtime_status(app: &AppHandle) -> ClashRuntimeStatus {
    let raw_cfg = clash_config_from_app(app);
    let cfg = parse_module_clash_config(&raw_cfg);
    build_runtime_status(&cfg).0
}

#[allow(dead_code)]
pub fn clash_toggle_proxy(app: &AppHandle) -> Result<ClashToggleResult, String> {
    let raw_cfg = clash_config_from_app(app);
    let cfg = parse_module_clash_config(&raw_cfg);
    let (mut status, mut active_ep, mut fallback_port) = build_runtime_status(&cfg);

    if status.proxy_active {
        // Turn OFF: persist takeover state if strategy == "remember"
        if cfg.toggle_strategy == "remember" {
            persist_last_takeover(app, status.sys_proxy_enabled, status.tun_enabled);
        }

        let mut errs: Vec<String> = Vec::new();
        if status.sys_proxy_enabled {
            if let Err(e) = write_sys_proxy(false, None) {
                errs.push(e);
            }
        }
        if status.tun_enabled {
            if let Some(ref ep) = active_ep {
                match controller_request(ep, "PATCH", "/configs", Some(r#"{"tun":{"enable":false}}"#)) {
                    Ok((code, body)) if code >= 400 => {
                        errs.push(format!("关闭 TUN 失败（HTTP {code}）：{body}"));
                    }
                    Err(e) => errs.push(format!("关闭 TUN 失败：{e}")),
                    _ => {}
                }
            } else {
                errs.push("未检测到运行中的 Clash 控制器，无法关闭 TUN 模式。".into());
            }
        }

        let (next_status, _, _) = build_runtime_status(&cfg);
        if !errs.is_empty() && next_status.proxy_active {
            return Err(errs.join("；"));
        }
        let msg = if next_status.proxy_active {
            "部分代理通道仍处于开启状态，请检查客户端权限。".to_string()
        } else {
            "已关闭 Clash 代理接管。".to_string()
        };
        return Ok(ClashToggleResult {
            ok: !next_status.proxy_active,
            message: msg,
            status: next_status,
        });
    }

    // Turn ON
    let plan = compute_takeover_plan(
        &cfg.toggle_strategy,
        cfg.last_takeover_sys_proxy,
        cfg.last_takeover_tun,
    );

    if !status.core_running {
        if let Some(ref exe) = status.client_exe_path {
            if !status.client_running {
                launch_client_exe(exe)?;
            }
            let deadline = Instant::now() + Duration::from_millis(5000);
            while Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(250));
                let (polled, ep_opt, port_opt) = build_runtime_status(&cfg);
                status = polled;
                active_ep = ep_opt;
                fallback_port = port_opt;
                if status.core_running {
                    break;
                }
            }
        }
    }

    if plan.enable_tun && !status.core_running {
        return Err("未检测到运行中的 Clash 内核，无法开启 TUN 模式，请先启动 Clash 客户端。".into());
    }

    let mut messages: Vec<String> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();

    if plan.enable_sys_proxy {
        let srv = resolve_sysproxy_server_string(&status, fallback_port)?;
        write_sys_proxy(true, Some(&srv))?;
        messages.push(format!("已开启系统代理（{srv}）"));
    }

    if plan.enable_tun {
        let ep = active_ep
            .as_ref()
            .ok_or_else(|| "未检测到 Clash 控制器接口，无法开启 TUN 模式。".to_string())?;
        let (code, body) =
            controller_request(ep, "PATCH", "/configs", Some(r#"{"tun":{"enable":true}}"#))?;
        if code >= 400 {
            let err_msg = format_tun_error_message(code, &body);
            if !plan.enable_sys_proxy {
                return Err(err_msg);
            }
            warnings.push(err_msg);
        } else {
            messages.push("已请求开启 TUN 模式".into());
        }
    }

    let (next_status, _, _) = build_runtime_status(&cfg);
    if plan.enable_tun && !next_status.tun_enabled && warnings.is_empty() {
        let tun_warn = "TUN 模式未能生效，请在 Clash 客户端中启用「服务模式（Service Mode）」或以管理员身份运行后重试。".to_string();
        if !plan.enable_sys_proxy {
            return Ok(ClashToggleResult {
                ok: false,
                message: tun_warn,
                status: next_status,
            });
        }
        warnings.push(tun_warn);
    }

    let ok = (!plan.enable_sys_proxy || next_status.sys_proxy_enabled)
        && (!plan.enable_tun || next_status.tun_enabled);
    let mut full_msg = messages.join("，");
    if !warnings.is_empty() {
        if !full_msg.is_empty() {
            full_msg.push_str("；");
        }
        full_msg.push_str(&warnings.join("；"));
    }
    if full_msg.is_empty() {
        full_msg = "操作已完成。".into();
    }

    Ok(ClashToggleResult {
        ok,
        message: full_msg,
        status: next_status,
    })
}

#[allow(dead_code)]
pub fn clash_set_sysproxy(app: &AppHandle, enable: bool) -> Result<ClashToggleResult, String> {
    let raw_cfg = clash_config_from_app(app);
    let cfg = parse_module_clash_config(&raw_cfg);
    let (status, _, fallback_port) = build_runtime_status(&cfg);

    if enable {
        let srv = resolve_sysproxy_server_string(&status, fallback_port)?;
        write_sys_proxy(true, Some(&srv))?;
    } else {
        write_sys_proxy(false, None)?;
    }

    let (next_status, _, _) = build_runtime_status(&cfg);
    let ok = next_status.sys_proxy_enabled == enable;
    let message = if enable {
        format!(
            "已开启系统代理（{}）。",
            next_status.sys_proxy_server.as_deref().unwrap_or("127.0.0.1")
        )
    } else {
        "已关闭系统代理。".into()
    };
    Ok(ClashToggleResult {
        ok,
        message,
        status: next_status,
    })
}

#[allow(dead_code)]
pub fn clash_set_tun(app: &AppHandle, enable: bool) -> Result<ClashToggleResult, String> {
    let raw_cfg = clash_config_from_app(app);
    let cfg = parse_module_clash_config(&raw_cfg);
    let (_, active_ep, _) = build_runtime_status(&cfg);
    let ep = active_ep
        .ok_or_else(|| "未检测到运行中的 Clash 内核控制器，无法切换 TUN 模式。".to_string())?;

    let payload = json!({ "tun": { "enable": enable } }).to_string();
    let (code, body) = controller_request(&ep, "PATCH", "/configs", Some(&payload))?;
    if code >= 400 {
        return Err(if enable {
            format_tun_error_message(code, &body)
        } else {
            format!("关闭 TUN 模式失败（HTTP {code}）：{body}")
        });
    }

    let (next_status, _, _) = build_runtime_status(&cfg);
    if enable && !next_status.tun_enabled {
        return Ok(ClashToggleResult {
            ok: false,
            message: "TUN 模式未能生效，请在 Clash 客户端中启用「服务模式（Service Mode）」或以管理员身份运行后重试。".into(),
            status: next_status,
        });
    }

    Ok(ClashToggleResult {
        ok: next_status.tun_enabled == enable,
        message: if enable {
            "已开启 TUN 模式。".into()
        } else {
            "已关闭 TUN 模式。".into()
        },
        status: next_status,
    })
}

#[allow(dead_code)]
pub fn clash_set_mode(app: &AppHandle, mode: &str) -> Result<ClashToggleResult, String> {
    let norm = mode.trim().to_ascii_lowercase();
    if !matches!(norm.as_str(), "rule" | "global" | "direct") {
        return Err(format!("不支持的代理模式：{mode}（仅支持 rule / global / direct）"));
    }

    let raw_cfg = clash_config_from_app(app);
    let cfg = parse_module_clash_config(&raw_cfg);
    let (_, active_ep, _) = build_runtime_status(&cfg);
    let ep = active_ep
        .ok_or_else(|| "未检测到运行中的 Clash 内核控制器，无法切换代理模式。".to_string())?;

    let payload = json!({ "mode": norm }).to_string();
    let (code, body) = controller_request(&ep, "PATCH", "/configs", Some(&payload))?;
    if code >= 400 {
        return Err(format!("切换代理模式失败（HTTP {code}）：{body}"));
    }

    let (next_status, _, _) = build_runtime_status(&cfg);
    let label = match norm.as_str() {
        "rule" => "规则（Rule）",
        "global" => "全局（Global）",
        "direct" => "直连（Direct）",
        _ => norm.as_str(),
    };
    Ok(ClashToggleResult {
        ok: next_status.proxy_mode == norm,
        message: format!("已切换为{label}模式。"),
        status: next_status,
    })
}

#[allow(dead_code)]
pub fn clash_control_client(app: &AppHandle, action: &str) -> Result<ClashToggleResult, String> {
    let raw_cfg = clash_config_from_app(app);
    let cfg = parse_module_clash_config(&raw_cfg);
    let (status, active_ep, _) = build_runtime_status(&cfg);

    match action.trim().to_ascii_lowercase().as_str() {
        "start" => {
            if status.client_running && status.core_running {
                return Ok(ClashToggleResult {
                    ok: true,
                    message: format!("{} 已在运行中。", status.client_name),
                    status,
                });
            }
            let exe = status
                .client_exe_path
                .clone()
                .ok_or_else(|| format!("未找到 {} 的可执行文件路径，请在设置中手动指定。", status.client_name))?;
            if !status.client_running {
                launch_client_exe(&exe)?;
            }
            let deadline = Instant::now() + Duration::from_millis(5000);
            let mut next = status;
            while Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(250));
                let (polled, _, _) = build_runtime_status(&cfg);
                next = polled;
                if next.core_running {
                    break;
                }
            }
            let ok = next.core_running || next.client_running;
            let message = if next.core_running {
                format!("已启动 {}，内核就绪。", next.client_name)
            } else if next.client_running {
                format!("已拉起 {}，内核仍在初始化中。", next.client_name)
            } else {
                format!("已尝试启动 {}，但未检测到进程存活。", next.client_name)
            };
            Ok(ClashToggleResult {
                ok,
                message,
                status: next,
            })
        }
        "stop" => {
            if status.sys_proxy_enabled {
                let _ = write_sys_proxy(false, None);
            }
            if status.tun_enabled {
                if let Some(ref ep) = active_ep {
                    let _ = controller_request(ep, "PATCH", "/configs", Some(r#"{"tun":{"enable":false}}"#));
                }
            }

            let mut exe_names: Vec<String> = Vec::new();
            if let Some(ref p) = status.client_exe_path {
                if let Some(name) = Path::new(p).file_name().and_then(|n| n.to_str()) {
                    exe_names.push(name.to_string());
                }
            }
            if let Some(meta) = find_client_meta(&status.client_kind) {
                for &pname in meta.process_names {
                    if !exe_names.iter().any(|x| x.eq_ignore_ascii_case(pname)) {
                        exe_names.push(pname.to_string());
                    }
                }
            }

            for exe_name in &exe_names {
                let _ = Command::new("taskkill.exe")
                    .args(["/IM", exe_name, "/T"])
                    .creation_flags(CREATE_NO_WINDOW)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }
            std::thread::sleep(Duration::from_millis(450));

            let (mid_status, _, _) = build_runtime_status(&cfg);
            if mid_status.client_running {
                for exe_name in &exe_names {
                    let _ = Command::new("taskkill.exe")
                        .args(["/F", "/IM", exe_name, "/T"])
                        .creation_flags(CREATE_NO_WINDOW)
                        .stdin(Stdio::null())
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .status();
                }
                std::thread::sleep(Duration::from_millis(350));
            }

            let (next_status, _, _) = build_runtime_status(&cfg);
            Ok(ClashToggleResult {
                ok: !next_status.client_running,
                message: if next_status.client_running {
                    format!("{} 仍在运行（可能需要管理员权限才能结束）。", next_status.client_name)
                } else {
                    format!("已温和关闭系统代理/TUN 并退出 {}。", next_status.client_name)
                },
                status: next_status,
            })
        }
        other => Err(format!("不支持的客户端控制动作：{other}（仅支持 start / stop）")),
    }
}

pub fn normalize_clash_target(raw_input: &str, preferred_type: Option<&str>) -> Result<(String, String), String> {
    let mut s = raw_input.trim().trim_matches(['"', '\'']).to_string();
    if s.is_empty() {
        return Err("规则目标不能为空。".into());
    }

    let pref = preferred_type
        .map(|t| t.trim().to_ascii_uppercase())
        .filter(|t| VALID_RULE_TYPES.contains(&t.as_str()));

    let lower = s.to_ascii_lowercase();
    if lower.ends_with(".exe") || pref.as_deref() == Some("PROCESS-NAME") || pref.as_deref() == Some("PROCESS-PATH") {
        let rtype = if s.contains('\\') || s.contains('/') || pref.as_deref() == Some("PROCESS-PATH") {
            "PROCESS-PATH"
        } else {
            "PROCESS-NAME"
        };
        return Ok((rtype.to_string(), s));
    }

    if let Some((ip_part, mask_part)) = s.split_once('/') {
        if ip_part.parse::<Ipv4Addr>().is_ok()
            && mask_part.parse::<u8>().is_ok_and(|m| m <= 32)
        {
            return Ok(("IP-CIDR".to_string(), s));
        }
    }
    if s.parse::<Ipv4Addr>().is_ok() {
        return Ok(("IP-CIDR".to_string(), format!("{s}/32")));
    }

    if let Some(after) = s.split("://").nth(1) {
        if s.contains("://") {
            s = after.to_string();
        }
    }
    if let Some(idx) = s.find(['/', '?', '#']) {
        s = s[..idx].to_string();
    }
    if let Some(at_idx) = s.rfind('@') {
        s = s[at_idx + 1..].to_string();
    }
    if !s.starts_with('[') {
        if let Some((host, port)) = s.rsplit_once(':') {
            if port.chars().all(|c| c.is_ascii_digit()) && !host.is_empty() {
                s = host.to_string();
            }
        }
    }
    s = s.trim().trim_end_matches('.').to_string();
    if s.is_empty() {
        return Err("无法从输入中提取有效的域名、IP 或进程名。".into());
    }

    if s.parse::<Ipv4Addr>().is_ok() {
        return Ok(("IP-CIDR".to_string(), format!("{s}/32")));
    }

    let rtype = pref.unwrap_or_else(|| "DOMAIN-SUFFIX".to_string());
    Ok((rtype, s.to_ascii_lowercase()))
}

fn validate_rule_fields(rule_type: &str, target: &str, proxy: &str) -> Result<(), String> {
    if !VALID_RULE_TYPES.contains(&rule_type) {
        return Err(format!("不支持的规则类型：{rule_type}"));
    }
    for (label, val) in [("目标", target), ("出口策略组", proxy)] {
        if val.trim().is_empty() {
            return Err(format!("{label}不能为空。"));
        }
        if val.contains(['\'', '"', ',', '\r', '\n']) {
            return Err(format!("{label}包含非法字符（引号、逗号或换行）。"));
        }
    }
    Ok(())
}

fn parse_js_rule_line(line: &str) -> Option<(String, String, String)> {
    let trimmed = line.trim();
    if trimmed.starts_with("//") || !trimmed.starts_with('[') {
        return None;
    }
    let end = trimmed.find(']')?;
    let inner = &trimmed[1..end];
    let mut parts = Vec::new();
    let mut chars = inner.chars().peekable();
    while let Some(&ch) = chars.peek() {
        if ch == '\'' || ch == '"' {
            let quote = ch;
            chars.next();
            let mut val = String::new();
            let mut escaped = false;
            for c in chars.by_ref() {
                if escaped {
                    val.push(c);
                    escaped = false;
                } else if c == '\\' {
                    escaped = true;
                } else if c == quote {
                    break;
                } else {
                    val.push(c);
                }
            }
            parts.push(val);
        } else {
            chars.next();
        }
    }
    if parts.len() == 3 && VALID_RULE_TYPES.contains(&parts[0].as_str()) {
        Some((parts[0].clone(), parts[1].clone(), parts[2].clone()))
    } else {
        None
    }
}

fn escape_js_single(s: &str) -> String {
    s.replace('\\', "\\\\").replace('\'', "\\'")
}

fn check_dns_guard(js: &str) -> bool {
    let compact = js.replace(' ', "");
    let has_redir = compact.contains("redir-host");
    let has_ipv6_off = compact.contains("ipv6=false") || compact.contains("ipv6:false");
    has_redir && has_ipv6_off
}

pub fn parse_custom_rules(js_content: &str) -> (bool, Vec<ClashRuleEntry>) {
    let dns_guard_ok = check_dns_guard(js_content);
    let mut rules = Vec::new();
    let mut in_array = false;
    let mut cur_section = "web";

    for line in js_content.lines() {
        let trimmed = line.trim();
        if !in_array {
            if trimmed.contains("CUSTOM_RULES") && trimmed.contains('[') {
                in_array = true;
            }
            continue;
        }
        if trimmed.contains("@alight-rules-process-start")
            || trimmed.contains("@kite-rules-process-start")
            || trimmed.contains("B 区")
        {
            cur_section = "process";
        } else if trimmed.contains("@alight-rules-web-start")
            || trimmed.contains("@kite-rules-web-start")
            || trimmed.contains("A 区")
        {
            cur_section = "web";
        }
        if trimmed.starts_with("];") || trimmed == "]" {
            break;
        }
        if let Some((rule_type, target, proxy)) = parse_js_rule_line(trimmed) {
            let section = if rule_type.starts_with("PROCESS-") {
                "process"
            } else {
                cur_section
            };
            rules.push(ClashRuleEntry {
                rule_type,
                target,
                proxy,
                section: section.to_string(),
            });
        }
    }

    (dns_guard_ok, rules)
}

pub fn upsert_custom_rule_in_js(
    js_content: &str,
    rule_type: &str,
    target: &str,
    proxy: &str,
) -> Result<(String, bool), String> {
    validate_rule_fields(rule_type, target, proxy)?;
    let eol = if js_content.contains("\r\n") { "\r\n" } else { "\n" };
    let new_line = format!(
        "  ['{}', '{}', '{}'],",
        rule_type,
        escape_js_single(target),
        escape_js_single(proxy)
    );

    let mut lines: Vec<String> = js_content.lines().map(|l| l.to_string()).collect();
    let mut in_array = false;
    let mut array_end_idx: Option<usize> = None;
    let mut web_end_idx: Option<usize> = None;
    let mut proc_end_idx: Option<usize> = None;

    for (i, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        if !in_array {
            if trimmed.contains("CUSTOM_RULES") && trimmed.contains('[') {
                in_array = true;
            }
            continue;
        }
        if trimmed.contains("@alight-rules-web-end") || trimmed.contains("@kite-rules-web-end") {
            web_end_idx = Some(i);
        }
        if trimmed.contains("@alight-rules-process-end")
            || trimmed.contains("@kite-rules-process-end")
        {
            proc_end_idx = Some(i);
        }
        if trimmed.starts_with("];") || trimmed == "]" {
            array_end_idx = Some(i);
            break;
        }
        if let Some((rt, tg, _)) = parse_js_rule_line(trimmed) {
            if rt.eq_ignore_ascii_case(rule_type) && tg.eq_ignore_ascii_case(target) {
                lines[i] = new_line;
                let mut out = lines.join(eol);
                if js_content.ends_with('\n') {
                    out.push_str(eol);
                }
                return Ok((out, true));
            }
        }
    }

    let insert_idx = if rule_type.starts_with("PROCESS-") {
        proc_end_idx.or(array_end_idx)
    } else {
        web_end_idx.or(array_end_idx)
    }
    .ok_or_else(|| "覆写脚本中未找到 CUSTOM_RULES 数组边界。".to_string())?;

    lines.insert(insert_idx, new_line);
    let mut out = lines.join(eol);
    if js_content.ends_with('\n') {
        out.push_str(eol);
    }
    Ok((out, false))
}

pub fn remove_custom_rule_in_js(
    js_content: &str,
    rule_type: &str,
    target: &str,
) -> Result<(String, bool), String> {
    let eol = if js_content.contains("\r\n") { "\r\n" } else { "\n" };
    let mut lines: Vec<String> = js_content.lines().map(|l| l.to_string()).collect();
    let mut in_array = false;
    let mut removed = false;

    let mut i = 0;
    while i < lines.len() {
        let trimmed = lines[i].trim().to_string();
        if !in_array {
            if trimmed.contains("CUSTOM_RULES") && trimmed.contains('[') {
                in_array = true;
            }
            i += 1;
            continue;
        }
        if trimmed.starts_with("];") || trimmed == "]" {
            break;
        }
        if let Some((rt, tg, _)) = parse_js_rule_line(&trimmed) {
            if rt.eq_ignore_ascii_case(rule_type) && tg.eq_ignore_ascii_case(target) {
                lines.remove(i);
                removed = true;
                continue;
            }
        }
        i += 1;
    }

    let mut out = lines.join(eol);
    if js_content.ends_with('\n') {
        out.push_str(eol);
    }
    Ok((out, removed))
}

fn parse_yaml_proxy_groups(yaml: &str) -> Vec<String> {
    let mut groups = Vec::new();
    let mut in_pg = false;
    for raw in yaml.lines() {
        let trimmed = raw.trim();
        if !in_pg {
            if raw.starts_with("proxy-groups:") {
                in_pg = true;
            }
            continue;
        }
        if !raw.is_empty() && !raw.starts_with(' ') && !raw.starts_with('-') && !raw.starts_with('#') {
            break;
        }
        if let Some(rest) = trimmed.strip_prefix("- name:") {
            let name = rest.trim().trim_matches(['"', '\'']).to_string();
            if !name.is_empty() && !groups.contains(&name) {
                groups.push(name);
            }
        }
    }
    groups
}

fn parse_yaml_proxy_names(yaml: &str) -> Vec<String> {
    let mut names = Vec::new();
    let mut in_proxies = false;
    for raw in yaml.lines() {
        let trimmed = raw.trim();
        if !in_proxies {
            if raw.starts_with("proxies:") {
                in_proxies = true;
            }
            continue;
        }
        if !raw.is_empty() && !raw.starts_with(' ') && !raw.starts_with('-') && !raw.starts_with('#') {
            break;
        }
        if let Some(rest) = trimmed.strip_prefix("- name:") {
            let name = rest.trim().trim_matches(['"', '\'']).to_string();
            if !name.is_empty() {
                names.push(name);
            }
        } else {
            let inline = trimmed
                .strip_prefix("- ")
                .map(str::trim)
                .unwrap_or(trimmed);
            if inline.starts_with('{') && inline.contains("name:") {
                if let Some(idx) = inline.find("name:") {
                    let after = inline[idx + 5..].trim();
                    let val = after
                        .split([',', '}'])
                        .next()
                        .unwrap_or("")
                        .trim()
                        .trim_matches(['"', '\'']);
                    if !val.is_empty() {
                        names.push(val.to_string());
                    }
                }
            }
        }
    }
    names
}

pub fn yaml_has_outbound(yaml: &str, proxy: &str) -> bool {
    if matches!(proxy, "DIRECT" | "REJECT" | "GLOBAL" | "REJECT-DROP" | "PASS") {
        return true;
    }
    if parse_yaml_proxy_groups(yaml).iter().any(|g| g == proxy) {
        return true;
    }
    parse_yaml_proxy_names(yaml).iter().any(|n| n == proxy)
}

pub fn sync_rule_in_work_yaml(
    yaml: &str,
    remove: bool,
    rule_type: &str,
    target: &str,
    proxy: &str,
) -> (String, bool) {
    let eol = if yaml.contains("\r\n") { "\r\n" } else { "\n" };
    let mut lines: Vec<String> = yaml.lines().map(|l| l.to_string()).collect();
    let Some(rules_idx) = lines.iter().position(|l| l.starts_with("rules:")) else {
        return (yaml.to_string(), false);
    };

    let prefix_match = format!("{},{}", rule_type.to_ascii_uppercase(), target.to_ascii_lowercase());
    let new_line = format!("  - {rule_type},{target},{proxy}");
    let mut changed = false;

    let mut i = rules_idx + 1;
    let mut found_existing = false;
    while i < lines.len() {
        let raw = &lines[i];
        if !raw.is_empty() && !raw.starts_with(' ') && !raw.starts_with('-') && !raw.starts_with('#') {
            break;
        }
        let trimmed = raw.trim();
        if let Some(body) = trimmed.strip_prefix("- ") {
            let clean = body.trim().trim_matches(['"', '\'']);
            let mut parts = clean.splitn(3, ',');
            if let (Some(rt), Some(tg)) = (parts.next(), parts.next()) {
                let key = format!("{},{}", rt.trim().to_ascii_uppercase(), tg.trim().to_ascii_lowercase());
                if key == prefix_match {
                    found_existing = true;
                    if remove {
                        lines.remove(i);
                        changed = true;
                        continue;
                    } else {
                        if lines[i] != new_line {
                            lines[i] = new_line.clone();
                            changed = true;
                        }
                        break;
                    }
                }
            }
        }
        i += 1;
    }

    if !remove && !found_existing {
        let is_empty_inline_rules = lines[rules_idx]
            .trim()
            .strip_prefix("rules:")
            .map(|rest| rest.split('#').next().unwrap_or("").trim() == "[]")
            .unwrap_or(false);
        if is_empty_inline_rules {
            lines[rules_idx] = "rules:".to_string();
        }
        lines.insert(rules_idx + 1, new_line);
        changed = true;
    }

    let mut out = lines.join(eol);
    if yaml.ends_with('\n') {
        out.push_str(eol);
    }
    (out, changed)
}

fn query_live_core_via_endpoints(endpoints: &[ControllerEndpoint]) -> (Option<String>, Vec<String>) {
    for ep in endpoints {
        let Ok((code, ver_body)) = controller_request(ep, "GET", "/version", None) else {
            continue;
        };
        if code != 200 {
            continue;
        }
        let version = serde_json::from_str::<Value>(&ver_body)
            .ok()
            .and_then(|v| v.get("version").and_then(|s| s.as_str()).map(|s| s.to_string()));

        let mut groups = Vec::new();
        if let Ok((200, body)) = controller_request(ep, "GET", "/proxies", None) {
            if let Ok(val) = serde_json::from_str::<Value>(&body) {
                if let Some(proxies_obj) = val.get("proxies").and_then(|v| v.as_object()) {
                    for (name, info) in proxies_obj {
                        let ptype = info.get("type").and_then(|t| t.as_str()).unwrap_or("");
                        if matches!(ptype, "Selector" | "URLTest" | "Fallback" | "LoadBalance") {
                            groups.push(name.clone());
                        }
                    }
                }
            }
        }
        groups.sort();
        return (version, groups);
    }
    (None, Vec::new())
}

fn active_client_and_paths(cfg: &ModuleClashConfig) -> (String, PathBuf, PathBuf, Option<String>) {
    let running_procs = snapshot_running_processes();
    let detected = detect_all_clients(&running_procs);
    let (client_kind, _, _, _, _) = select_active_client(cfg, &detected);
    let (override_path, work_config_path) =
        resolve_clash_paths_for_client(&client_kind, &cfg.override_path);
    let pipe_name = find_pipe_for_client(&client_kind).or_else(find_mihomo_pipe);
    (client_kind, override_path, work_config_path, pipe_name)
}

pub fn clash_get_state(app: &AppHandle) -> ClashStatePayload {
    let raw_cfg = clash_config_from_app(app);
    let cfg = parse_module_clash_config(&raw_cfg);
    let (client_kind, override_path, work_config_path, pipe_name) = active_client_and_paths(&cfg);

    let override_exists = override_path.is_file();
    let work_config_exists = work_config_path.is_file();

    let (override_has_anchors, dns_guard_ok, rules) = if override_exists {
        let js = fs::read_to_string(&override_path).unwrap_or_default();
        let clean = strip_utf8_bom(&js);
        let has_anchors = has_rule_anchor(clean);
        let (dns_ok, parsed) = parse_custom_rules(clean);
        (has_anchors, dns_ok, parsed)
    } else {
        (false, false, Vec::new())
    };

    let (endpoints, _) = resolve_controller_endpoints(&client_kind, &cfg);
    let (core_version, mut live_groups) = query_live_core_via_endpoints(&endpoints);
    let core_running = core_version.is_some();

    if live_groups.is_empty() && work_config_exists {
        if let Ok(yaml) = fs::read_to_string(&work_config_path) {
            live_groups = parse_yaml_proxy_groups(strip_utf8_bom(&yaml));
        }
    }
    for builtin in ["DIRECT", "REJECT"] {
        if !live_groups.iter().any(|g| g == builtin) {
            live_groups.push(builtin.to_string());
        }
    }

    ClashStatePayload {
        override_path: override_path.to_string_lossy().to_string(),
        work_config_path: work_config_path.to_string_lossy().to_string(),
        override_exists,
        override_has_anchors,
        work_config_exists,
        pipe_name,
        core_running,
        core_version,
        dns_guard_ok,
        rules,
        proxy_groups: live_groups,
    }
}

/// Generate a self-contained Mihomo / Clash JavaScript override script
/// combining Alight custom rule anchors with optional region grouping,
/// ratio filtering, service routing, ad blocking, DNS guard, and sniffer.
pub fn generate_clash_override_js(
    opts: &ClashOverrideOptions,
    preserved_rules: &[ClashRuleEntry],
) -> String {
    let safe_ratio = if opts.ratio_limit.is_finite() && opts.ratio_limit >= 1.0 && opts.ratio_limit <= 100.0 {
        opts.ratio_limit
    } else {
        5.0
    };
    let ratio_str = if (safe_ratio.fract()).abs() < f64::EPSILON {
        format!("{}", safe_ratio as i64)
    } else {
        format!("{safe_ratio:.1}")
    };

    let mut web_lines = Vec::new();
    let mut proc_lines = Vec::new();
    for rule in preserved_rules {
        let entry = format!(
            "  ['{}', '{}', '{}'],",
            escape_js_single(&rule.rule_type),
            escape_js_single(&rule.target),
            escape_js_single(&rule.proxy)
        );
        if rule.rule_type.starts_with("PROCESS-") || rule.section == "process" {
            proc_lines.push(entry);
        } else {
            web_lines.push(entry);
        }
    }

    let web_block = if web_lines.is_empty() {
        "  // 在此添加网站或 IP 分流规则（推荐在 Alight 中自动管理）".to_string()
    } else {
        web_lines.join("\n")
    };
    let proc_block = if proc_lines.is_empty() {
        "  // 在此添加程序进程分流规则（TUN 模式下生效）".to_string()
    } else {
        proc_lines.join("\n")
    };

    let mut out = String::new();
    out.push_str(
        "// Alight 分流扩展脚本\n\
// 由 Alight 根据所选功能自动生成；请保留 @alight-rules-* 标记行以便快速增删规则。\n\n\
const CUSTOM_RULES = [\n\
  // @alight-rules-web-start\n",
    );
    out.push_str(&web_block);
    out.push_str(
        "\n  // @alight-rules-web-end\n\n\
  // @alight-rules-process-start\n",
    );
    out.push_str(&proc_block);
    out.push_str("\n  // @alight-rules-process-end\n];\n\n");

    if opts.region_groups {
        out.push_str(&format!(
            "const ENABLE_RATIO_FILTER = {};\n\
const RATIO_LIMIT = {};\n\
const RATIO_REGEX = /(?:^|[\\s_\\-|(\\[【])(\\d+(?:\\.\\d+)?)\\s*(?:x|✕|✖|⨉|倍)(?:率)?(?:$|[\\s_\\-|)\\]】])|(?:倍率|[xX✕✖⨉])\\s*(\\d+(?:\\.\\d+)?)/i;\n\
const URL_TEST_CONFIG = {{\n\
  type: 'url-test',\n\
  url: 'https://www.gstatic.com/generate_204',\n\
  interval: 300,\n\
  tolerance: 50,\n\
}};\n\
const REGION_GROUPS = [\n\
  ['香港', /香港|🇭🇰|\\bHK\\b|Hong\\s*Kong|HongKong/i],\n\
  ['台湾', /台湾|台北|高雄|🇹🇼|\\bTW\\b|Taiwan|Taipei/i],\n\
  ['日本', /日本|东京|大阪|🇯🇵|\\bJP\\b|Japan|Tokyo|Osaka/i],\n\
  ['新加坡', /新加坡|狮城|🇸🇬|\\bSG\\b|Singapore/i],\n\
  ['韩国', /韩国|首尔|🇰🇷|\\bKR\\b|Korea|Seoul/i],\n\
  ['美国', /美国|洛杉矶|硅谷|西雅图|圣何塞|纽约|🇺🇸|\\bUS\\b|USA|United\\s*States|America/i],\n\
  ['英国', /英国|伦敦|🇬🇧|\\bUK\\b|\\bGB\\b|Britain|London|United\\s*Kingdom/i],\n\
  ['德国', /德国|法兰克福|🇩🇪|\\bDE\\b|Germany|Frankfurt/i],\n\
  ['法国', /法国|巴黎|🇫🇷|\\bFR\\b|France|Paris/i],\n\
  ['荷兰', /荷兰|阿姆斯特丹|🇳🇱|\\bNL\\b|Netherlands|Amsterdam/i],\n\
  ['加拿大', /加拿大|多伦多|温哥华|🇨🇦|\\bCA\\b|Canada|Toronto|Vancouver/i],\n\
  ['澳大利亚', /澳大利亚|澳洲|悉尼|🇦🇺|\\bAU\\b|Australia|Sydney/i],\n\
  ['马来西亚', /马来西亚|大马|吉隆坡|🇲🇾|\\bMY\\b|Malaysia/i],\n\
  ['土耳其', /土耳其|伊斯坦布尔|🇹🇷|\\bTR\\b|Turkey|Istanbul/i],\n\
  ['印度', /印度|孟买|🇮🇳|\\bIN\\b|India|Mumbai/i],\n\
];\n\n\
function extractNodeRatio(name) {{\n\
  const m = String(name || '').match(RATIO_REGEX);\n\
  if (!m) return 1;\n\
  const val = parseFloat(m[1] || m[2] || '1');\n\
  return Number.isFinite(val) && val > 0 ? val : 1;\n\
}}\n\n",
            if opts.filter_high_ratio { "true" } else { "false" },
            ratio_str
        ));
    }

    out.push_str("function main(config) {\n");
    out.push_str("  if (!config || typeof config !== 'object') return config;\n");

    if opts.dns_guard {
        out.push_str(
            "\n  // 1. DNS 兼容保护（真实域名解析 + 关闭 IPv6）\n\
  if (!config.dns || typeof config.dns !== 'object') config.dns = {};\n\
  config.dns.enable = true;\n\
  config.dns['enhanced-mode'] = 'redir-host';\n\
  config.dns.ipv6 = false;\n\
  if (!Array.isArray(config.dns['default-nameserver']) || !config.dns['default-nameserver'].length) {\n\
    config.dns['default-nameserver'] = ['223.5.5.5', '119.29.29.29'];\n\
  }\n\
  if (!Array.isArray(config.dns.nameserver) || !config.dns.nameserver.length) {\n\
    config.dns.nameserver = ['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query'];\n\
  }\n",
        );
    }

    if opts.sniffer {
        out.push_str(
            "\n  // 2. 域名嗅探增强（提升 TUN 模式下按域名分流准确度）\n\
  if (!config.sniffer || typeof config.sniffer !== 'object') {\n\
    config.sniffer = {\n\
      enable: true,\n\
      'force-dns-mapping': true,\n\
      'parse-pure-ip': true,\n\
      'override-destination': false,\n\
      sniff: {\n\
        HTTP: { ports: [80, '8080-8880'], 'override-destination': true },\n\
        TLS: { ports: [443, 8443] },\n\
        QUIC: { ports: [443, 8443] },\n\
      },\n\
      'skip-domain': ['Mijia Cloud', '+.push.apple.com', '+.local'],\n\
    };\n\
  } else {\n\
    config.sniffer.enable = true;\n\
  }\n",
        );
    }

    if opts.region_groups {
        out.push_str(
            "\n  // 3. 智能地区分组与自动测速组\n\
  const proxyNames = (config.proxies || []).map((p) => p && p.name).filter(Boolean);\n\
  if (!Array.isArray(config['proxy-groups'])) config['proxy-groups'] = [];\n\
  const existingGroupNames = new Set(config['proxy-groups'].map((g) => g && g.name).filter(Boolean));\n\
  const createdRegionNames = [];\n\
  for (const [gname, matcher] of REGION_GROUPS) {\n\
    const matched = proxyNames.filter((n) => matcher.test(n));\n\
    if (!matched.length) continue;\n\
    const lowRatio = ENABLE_RATIO_FILTER ? matched.filter((n) => extractNodeRatio(n) <= RATIO_LIMIT) : matched;\n\
    const members = lowRatio.length ? lowRatio : matched;\n\
    const autoName = `${gname}-自动`;\n\
    if (!existingGroupNames.has(autoName)) {\n\
      config['proxy-groups'].push({ name: autoName, ...URL_TEST_CONFIG, proxies: members });\n\
      existingGroupNames.add(autoName);\n\
    }\n\
    if (!existingGroupNames.has(gname)) {\n\
      config['proxy-groups'].push({ name: gname, type: 'select', proxies: [autoName, ...members] });\n\
      existingGroupNames.add(gname);\n\
    }\n\
    createdRegionNames.push(gname);\n\
  }\n",
        );
    } else {
        out.push_str(
            "\n  if (!Array.isArray(config['proxy-groups'])) config['proxy-groups'] = [];\n\
  const existingGroupNames = new Set(config['proxy-groups'].map((g) => g && g.name).filter(Boolean));\n\
  const createdRegionNames = [];\n",
        );
    }

    if opts.service_groups || opts.ad_block {
        out.push_str(
            "  const primaryOutbound = config['proxy-groups'].find((g) => g && g.type === 'select' && !createdRegionNames.includes(g.name));\n\
  const fallbackCandidates = [...(primaryOutbound ? [primaryOutbound.name] : []), ...createdRegionNames, 'DIRECT'];\n\
  const uniqueFallbacks = [...new Set(fallbackCandidates)];\n",
        );
    }

    let mut extra_rules: Vec<&str> = Vec::new();
    if opts.ad_block {
        out.push_str(
            "\n  // 4. 广告拦截策略组\n\
  if (!existingGroupNames.has('广告拦截')) {\n\
    config['proxy-groups'].push({ name: '广告拦截', type: 'select', proxies: ['REJECT', 'DIRECT'] });\n\
    existingGroupNames.add('广告拦截');\n\
  }\n",
        );
        extra_rules.push("'GEOSITE,category-ads-all,广告拦截'");
    }

    if opts.service_groups {
        out.push_str(
            "\n  // 5. 常用服务智能分流策略组\n\
  for (const svcName of ['AI 服务', '流媒体', '海外常用', '游戏平台']) {\n\
    if (!existingGroupNames.has(svcName)) {\n\
      config['proxy-groups'].push({ name: svcName, type: 'select', proxies: uniqueFallbacks });\n\
      existingGroupNames.add(svcName);\n\
    }\n\
  }\n",
        );
        extra_rules.extend([
            "'GEOSITE,openai,AI 服务'",
            "'GEOSITE,anthropic,AI 服务'",
            "'GEOSITE,category-ai-!cn,AI 服务'",
            "'GEOSITE,youtube,流媒体'",
            "'GEOSITE,netflix,流媒体'",
            "'GEOSITE,disney,流媒体'",
            "'GEOSITE,spotify,流媒体'",
            "'GEOSITE,google,海外常用'",
            "'GEOSITE,github,海外常用'",
            "'GEOSITE,telegram,海外常用'",
            "'GEOSITE,category-games,游戏平台'",
        ]);
    }

    if !extra_rules.is_empty() {
        out.push_str(&format!(
            "\n  const presetRules = [\n    {},\n  ];\n",
            extra_rules.join(",\n    ")
        ));
    }

    out.push_str(
        "\n  // 必选核心：将自定义规则置于所有规则最前（优先级最高）\n\
  if (!Array.isArray(config.rules)) config.rules = [];\n\
  const customRuleStrings = CUSTOM_RULES\n\
    .map(([type, host, proxy]) => `${type},${host},${proxy}`)\n\
    .filter((rule) => !config.rules.includes(rule));\n",
    );

    if !extra_rules.is_empty() {
        out.push_str(
            "  const extraRuleStrings = presetRules.filter((rule) => !config.rules.includes(rule));\n\
  config.rules.unshift(...customRuleStrings, ...extraRuleStrings);\n",
        );
    } else {
        out.push_str("  config.rules.unshift(...customRuleStrings);\n");
    }

    out.push_str("\n  return config;\n}\n");
    out
}

/// Safely register or enable a local JS override item inside Clash Party's `override.yaml`
/// while preserving any existing top-level blocks such as `+dns:`.
pub fn register_override_in_clash_party_yaml(
    override_yaml_path: &Path,
    id: &str,
    name: &str,
) -> Result<bool, String> {
    let ts_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);

    if !override_yaml_path.is_file() {
        if let Some(parent) = override_yaml_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败：{e}"))?;
        }
        let content = format!(
            "items:\n  - id: {id}\n    name: {name}\n    type: local\n    ext: js\n    global: true\n    updated: {ts_ms}\n"
        );
        crate::util::atomic_write_str(override_yaml_path, &content)
            .map_err(|e| format!("写入扩展配置索引失败：{e}"))?;
        return Ok(true);
    }

    let raw = fs::read_to_string(override_yaml_path)
        .map_err(|e| format!("读取扩展配置索引失败：{e}"))?;
    let clean = strip_utf8_bom(&raw);
    let eol = if clean.contains("\r\n") { "\r\n" } else { "\n" };

    // Backup existing override.yaml before modifying
    let _ = fs::copy(override_yaml_path, override_yaml_path.with_extension("yaml.bak"));

    let mut lines: Vec<String> = clean.lines().map(|l| l.to_string()).collect();

    // If item id already exists, just make sure global: true
    let target_marker = format!("id: {id}");
    if let Some(id_idx) = lines.iter().position(|l| l.trim() == target_marker || l.trim() == format!("- {target_marker}")) {
        let mut changed = false;
        let mut i = id_idx + 1;
        let mut found_global = false;
        while i < lines.len() {
            let trimmed = lines[i].trim();
            if trimmed.starts_with("- ") || (!lines[i].is_empty() && !lines[i].starts_with(' ')) {
                break;
            }
            if trimmed.starts_with("global:") {
                found_global = true;
                if !trimmed.ends_with("true") {
                    lines[i] = "    global: true".to_string();
                    changed = true;
                }
            } else if trimmed.starts_with("updated:") {
                lines[i] = format!("    updated: {ts_ms}");
                changed = true;
            }
            i += 1;
        }
        if !found_global {
            lines.insert(id_idx + 1, "    global: true".to_string());
            changed = true;
        }
        if changed {
            let mut out = lines.join(eol);
            out.push_str(eol);
            crate::util::atomic_write_str(override_yaml_path, &out)
                .map_err(|e| format!("更新扩展配置索引失败：{e}"))?;
        }
        return Ok(changed);
    }

    let entry = format!(
        "  - id: {id}{eol}    name: {name}{eol}    type: local{eol}    ext: js{eol}    global: true{eol}    updated: {ts_ms}"
    );
    if let Some(items_idx) = lines.iter().position(|l| l.trim_start().starts_with("items:")) {
        let rest = lines[items_idx].trim().strip_prefix("items:").unwrap_or("").trim();
        if rest == "[]" {
            lines[items_idx] = "items:".to_string();
        }
        lines.insert(items_idx + 1, entry);
    } else {
        if !lines.is_empty() && !lines.last().is_some_and(|l| l.is_empty()) {
            lines.push(String::new());
        }
        lines.push("items:".to_string());
        lines.push(entry);
    }

    let mut out = lines.join(eol);
    out.push_str(eol);
    crate::util::atomic_write_str(override_yaml_path, &out)
        .map_err(|e| format!("更新扩展配置索引失败：{e}"))?;
    Ok(true)
}

pub fn clash_init_override(
    app: &AppHandle,
    options: ClashOverrideOptions,
) -> Result<ClashInitOverrideResult, String> {
    let raw_cfg = clash_config_from_app(app);
    let cfg = parse_module_clash_config(&raw_cfg);
    let running_procs = snapshot_running_processes();
    let detected = detect_all_clients(&running_procs);
    let (client_kind, client_name, _, _, rules_supported) = select_active_client(&cfg, &detected);

    if !rules_supported {
        return Err(format!(
            "当前客户端（{client_name}）暂不支持自动初始化分流扩展脚本。"
        ));
    }

    let (current_override, _) = resolve_clash_paths_for_client(&client_kind, &cfg.override_path);
    let appdata = appdata_dir();

    // Determine target path: reuse existing anchored override if present,
    // otherwise create a dedicated Alight override file for Clash Party or Script.js for Verge Rev.
    let target_path = if current_override.is_file() {
        let existing_js = fs::read_to_string(&current_override).unwrap_or_default();
        if has_rule_anchor(strip_utf8_bom(&existing_js)) {
            current_override.clone()
        } else if !options.overwrite_existing {
            return Err(format!(
                "CONFIRM_OVERWRITE:检测到已有扩展脚本（{}），未包含 Alight 规则标记。确认覆盖吗？（原文件会自动备份为 .js.bak）",
                current_override.display()
            ));
        } else {
            current_override.clone()
        }
    } else if client_kind == "clash-party" {
        appdata.join("mihomo-party").join("override").join("alight-override.js")
    } else {
        appdata
            .join("io.github.clash-verge-rev.clash-verge-rev")
            .join("profiles")
            .join("Script.js")
    };

    let mut preserved_rules = Vec::new();
    if target_path.is_file() {
        if let Ok(existing) = fs::read_to_string(&target_path) {
            let clean = strip_utf8_bom(&existing);
            if has_rule_anchor(clean) {
                let (_, rules) = parse_custom_rules(clean);
                preserved_rules = rules;
            }
        }
        let bak_path = target_path.with_extension("js.bak");
        let _ = fs::copy(&target_path, &bak_path);
    }

    if let Some(parent) = target_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建脚本目录失败：{e}"))?;
    }

    let script_content = generate_clash_override_js(&options, &preserved_rules);
    crate::util::atomic_write_str(&target_path, &script_content)
        .map_err(|e| format!("写入分流扩展脚本失败：{e}"))?;

    let mut registered = false;
    if client_kind == "clash-party" {
        let stem = target_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("alight-override");
        let override_yaml = appdata.join("mihomo-party").join("override.yaml");
        if register_override_in_clash_party_yaml(&override_yaml, stem, "Alight 分流扩展")? {
            registered = true;
        }
    }

    let mut reloaded = false;
    let needs_restart = true;
    if let Ok(r) = clash_reload_core(app, "reload") {
        reloaded = r.ok;
    }

    let preserved_rule_count = preserved_rules.len();
    let message = if preserved_rule_count > 0 {
        format!(
            "已重新生成分流扩展脚本并保留 {preserved_rule_count} 条已有规则；请在 {client_name} 中点一次「重启内核」或重新加载订阅让新分组生效。"
        )
    } else if client_kind == "clash-party" {
        format!(
            "已生成并全局启用 Alight 分流扩展脚本！请在 {client_name} 中点一次「重启内核」让新脚本生效。"
        )
    } else {
        format!(
            "已生成 Alight 分流扩展脚本！请在 {client_name} 的全局扩展脚本中确认启用并重新加载配置。"
        )
    };

    let state = clash_get_state(app);
    Ok(ClashInitOverrideResult {
        ok: true,
        override_path: target_path.to_string_lossy().to_string(),
        registered,
        reloaded,
        needs_restart,
        preserved_rule_count,
        message,
        state,
    })
}

pub fn clash_reload_core(app: &AppHandle, mode: &str) -> Result<ClashReloadResult, String> {
    let raw_cfg = clash_config_from_app(app);
    let cfg = parse_module_clash_config(&raw_cfg);
    let (client_kind, _, work_config_path, _) = active_client_and_paths(&cfg);
    let (endpoints, _) = resolve_controller_endpoints(&client_kind, &cfg);

    let Some((ep, _, _)) = query_core_version_and_configs(&endpoints) else {
        return Ok(ClashReloadResult {
            ok: false,
            mode: mode.to_string(),
            message: "未检测到运行中的 Clash 内核控制器，请先启动客户端。".into(),
        });
    };

    if mode == "restart" {
        let (code, body) = controller_request(&ep, "POST", "/restart", Some("{}"))?;
        let ok = code == 200 || code == 204;
        logger::info("clash", &format!("POST /restart -> HTTP {code}"));
        return Ok(ClashReloadResult {
            ok,
            mode: "restart".into(),
            message: if ok {
                "已通知 Mihomo 内核重启。".into()
            } else {
                format!("重启内核失败（HTTP {code}）：{body}")
            },
        });
    }

    let payload = if work_config_path.is_file() {
        json!({ "path": work_config_path.to_string_lossy().to_string() }).to_string()
    } else {
        "{}".to_string()
    };
    let (code, body) = controller_request(&ep, "PUT", "/configs?force=true", Some(&payload))?;
    let ok = code == 200 || code == 204;
    logger::info("clash", &format!("PUT /configs?force=true -> HTTP {code}"));
    Ok(ClashReloadResult {
        ok,
        mode: "reload".into(),
        message: if ok {
            "内核配置已热重载生效。".into()
        } else {
            format!("热重载失败（HTTP {code}）：{body}")
        },
    })
}

pub fn clash_add_rule(
    app: &AppHandle,
    rule_type: Option<String>,
    raw_target: String,
    proxy: String,
    auto_reload: bool,
) -> Result<ClashMutationResult, String> {
    let (norm_type, norm_target) = normalize_clash_target(&raw_target, rule_type.as_deref())?;
    let clean_proxy = proxy.trim().to_string();
    validate_rule_fields(&norm_type, &norm_target, &clean_proxy)?;

    let raw_cfg = clash_config_from_app(app);
    let cfg = parse_module_clash_config(&raw_cfg);
    let (_, override_path, work_config_path, _) = active_client_and_paths(&cfg);
    if !override_path.is_file() {
        return Err(format!("未找到 Clash 覆写脚本：{}", override_path.display()));
    }

    let js = fs::read_to_string(&override_path)
        .map_err(|e| format!("读取覆写脚本失败：{e}"))?;
    let (updated_js, replaced) =
        upsert_custom_rule_in_js(strip_utf8_bom(&js), &norm_type, &norm_target, &clean_proxy)?;

    let bak_path = override_path.with_extension("js.bak");
    let _ = fs::copy(&override_path, &bak_path);
    fs::write(&override_path, updated_js).map_err(|e| format!("写入覆写脚本失败：{e}"))?;

    let mut work_yaml_synced = false;
    let mut needs_manual_restart = false;
    let mut reloaded = false;
    let mut msg = if replaced {
        format!("已更新规则 {norm_type},{norm_target},{clean_proxy}")
    } else {
        format!("已写入规则 {norm_type},{norm_target},{clean_proxy}")
    };

    if work_config_path.is_file() {
        if let Ok(yaml) = fs::read_to_string(&work_config_path) {
            let yaml = strip_utf8_bom(&yaml);
            if yaml_has_outbound(yaml, &clean_proxy) {
                let (next_yaml, changed) =
                    sync_rule_in_work_yaml(yaml, false, &norm_type, &norm_target, &clean_proxy);
                if !changed || crate::util::atomic_write_str(&work_config_path, &next_yaml).is_ok() {
                    work_yaml_synced = true;
                }
            } else {
                needs_manual_restart = true;
                msg.push_str(&format!(
                    "（出口「{clean_proxy}」尚未编入运行配置，请在 Clash 客户端点一次「重启内核」以生成增强组）"
                ));
            }
        }
    }

    if auto_reload && work_yaml_synced {
        match clash_reload_core(app, "reload") {
            Ok(r) if r.ok => {
                reloaded = true;
                msg.push_str(" · 内核已热重载生效");
            }
            Ok(r) => {
                needs_manual_restart = true;
                msg.push_str(&format!(" · {}", r.message));
            }
            Err(e) => {
                needs_manual_restart = true;
                msg.push_str(&format!(" · 自动重载失败：{e}"));
            }
        }
    }

    let state = clash_get_state(app);
    Ok(ClashMutationResult {
        ok: true,
        rule: ClashRuleEntry {
            rule_type: norm_type.clone(),
            target: norm_target,
            proxy: clean_proxy,
            section: if norm_type.starts_with("PROCESS-") {
                "process".into()
            } else {
                "web".into()
            },
        },
        work_yaml_synced,
        reloaded,
        needs_manual_restart,
        message: msg,
        state,
    })
}

pub fn clash_remove_rule(
    app: &AppHandle,
    rule_type: String,
    target: String,
    auto_reload: bool,
) -> Result<ClashMutationResult, String> {
    let raw_cfg = clash_config_from_app(app);
    let cfg = parse_module_clash_config(&raw_cfg);
    let (_, override_path, work_config_path, _) = active_client_and_paths(&cfg);
    if !override_path.is_file() {
        return Err(format!("未找到 Clash 覆写脚本：{}", override_path.display()));
    }

    let js = fs::read_to_string(&override_path)
        .map_err(|e| format!("读取覆写脚本失败：{e}"))?;
    let (updated_js, removed) = remove_custom_rule_in_js(strip_utf8_bom(&js), &rule_type, &target)?;
    if removed {
        let bak_path = override_path.with_extension("js.bak");
        let _ = fs::copy(&override_path, &bak_path);
        fs::write(&override_path, updated_js).map_err(|e| format!("写入覆写脚本失败：{e}"))?;
    }

    let mut work_yaml_synced = false;
    if work_config_path.is_file() {
        if let Ok(yaml) = fs::read_to_string(&work_config_path) {
            let (next_yaml, changed) =
                sync_rule_in_work_yaml(strip_utf8_bom(&yaml), true, &rule_type, &target, "");
            if !changed || crate::util::atomic_write_str(&work_config_path, &next_yaml).is_ok() {
                work_yaml_synced = true;
            }
        }
    }

    let mut reloaded = false;
    let mut needs_manual_restart = false;
    let mut msg = if removed {
        format!("已移除规则 {rule_type},{target}")
    } else {
        "未找到匹配的规则。".into()
    };

    if auto_reload && (removed || work_yaml_synced) {
        match clash_reload_core(app, "reload") {
            Ok(r) if r.ok => {
                reloaded = true;
                msg.push_str(" · 内核已热重载生效");
            }
            Ok(r) => {
                needs_manual_restart = true;
                msg.push_str(&format!(" · {}", r.message));
            }
            Err(e) => {
                needs_manual_restart = true;
                msg.push_str(&format!(" · 自动重载失败：{e}"));
            }
        }
    }

    let state = clash_get_state(app);
    Ok(ClashMutationResult {
        ok: true,
        rule: ClashRuleEntry {
            rule_type: rule_type.clone(),
            target,
            proxy: String::new(),
            section: if rule_type.starts_with("PROCESS-") {
                "process".into()
            } else {
                "web".into()
            },
        },
        work_yaml_synced,
        reloaded,
        needs_manual_restart,
        message: msg,
        state,
    })
}

pub fn clash_list_processes() -> Vec<String> {
    let ignore = [
        "system",
        "registry",
        "smss.exe",
        "csrss.exe",
        "wininit.exe",
        "services.exe",
        "lsass.exe",
        "svchost.exe",
        "fontdrvhost.exe",
        "dwm.exe",
        "conhost.exe",
        "sihost.exe",
        "runtimebroker.exe",
        "searchhost.exe",
        "ctfmon.exe",
    ];
    let mut names = BTreeSet::new();
    let snap = match unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) } {
        Ok(h) if h != INVALID_HANDLE_VALUE => h,
        _ => return Vec::new(),
    };
    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    if unsafe { Process32FirstW(snap, &mut entry) }.is_ok() {
        loop {
            let exe = decode_utf16_nul(&entry.szExeFile);
            let lower = exe.to_ascii_lowercase();
            if lower.ends_with(".exe") && !ignore.contains(&lower.as_str()) {
                names.insert(exe);
            }
            if unsafe { Process32NextW(snap, &mut entry) }.is_err() {
                break;
            }
        }
    }
    unsafe {
        let _ = CloseHandle(snap);
    }
    names.into_iter().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_JS: &str = r#"// test override
const CUSTOM_RULES = [
  // @kite-rules-web-start
  ['DOMAIN-SUFFIX', 'ippure.com', 'LJ-美国'],
  // @kite-rules-web-end

  // @kite-rules-process-start
  ['PROCESS-NAME', 'Telegram.exe', 'BosLife'],
  // @kite-rules-process-end
];
function main(config) {
  config.dns['enhanced-mode'] = 'redir-host';
  config.dns.ipv6 = false;
  return config;
}
"#;

    const SAMPLE_ALIGHT_JS: &str = r#"// alight override
const CUSTOM_RULES = [
  // @alight-rules-web-start
  ['DOMAIN-SUFFIX', 'claude.ai', 'AI-节点'],
  // @alight-rules-web-end

  // @alight-rules-process-start
  ['PROCESS-NAME', 'Cursor.exe', 'AI-节点'],
  // @alight-rules-process-end
];
function main(config) {
  config.dns['enhanced-mode'] = 'redir-host';
  config.dns.ipv6 = false;
  return config;
}
"#;

    #[test]
    fn normalize_clash_target_handles_url_domain_ip_and_process() {
        assert_eq!(
            normalize_clash_target("https://Claude.ai/chat?foo=1", None).unwrap(),
            ("DOMAIN-SUFFIX".into(), "claude.ai".into())
        );
        assert_eq!(
            normalize_clash_target("example.com:8443/path", Some("DOMAIN")).unwrap(),
            ("DOMAIN".into(), "example.com".into())
        );
        assert_eq!(
            normalize_clash_target("1.1.1.1", None).unwrap(),
            ("IP-CIDR".into(), "1.1.1.1/32".into())
        );
        assert_eq!(
            normalize_clash_target("10.0.0.0/8", None).unwrap(),
            ("IP-CIDR".into(), "10.0.0.0/8".into())
        );
        assert_eq!(
            normalize_clash_target("Cursor.exe", None).unwrap(),
            ("PROCESS-NAME".into(), "Cursor.exe".into())
        );
        assert_eq!(
            normalize_clash_target(r"C:\Apps\Foo.exe", None).unwrap(),
            ("PROCESS-PATH".into(), r"C:\Apps\Foo.exe".into())
        );
    }

    #[test]
    fn js_rule_parse_upsert_update_remove_preserves_dns_guard() {
        let (dns_ok, parsed) = parse_custom_rules(SAMPLE_JS);
        assert!(dns_ok);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].section, "web");
        assert_eq!(parsed[1].section, "process");

        let (added_web, rep1) =
            upsert_custom_rule_in_js(SAMPLE_JS, "DOMAIN-SUFFIX", "openai.com", "LJ-美国").unwrap();
        assert!(!rep1);
        assert!(added_web.contains("['DOMAIN-SUFFIX', 'openai.com', 'LJ-美国'],"));

        let (added_proc, rep2) =
            upsert_custom_rule_in_js(&added_web, "PROCESS-NAME", "Cursor.exe", "BosLife").unwrap();
        assert!(!rep2);
        assert!(added_proc.contains("['PROCESS-NAME', 'Cursor.exe', 'BosLife'],"));

        let (updated, rep3) =
            upsert_custom_rule_in_js(&added_proc, "DOMAIN-SUFFIX", "openai.com", "DIRECT").unwrap();
        assert!(rep3);
        assert!(updated.contains("['DOMAIN-SUFFIX', 'openai.com', 'DIRECT'],"));
        assert!(!updated.contains("['DOMAIN-SUFFIX', 'openai.com', 'LJ-美国'],"));

        let (after_rm, removed) =
            remove_custom_rule_in_js(&updated, "PROCESS-NAME", "Cursor.exe").unwrap();
        assert!(removed);
        assert!(!after_rm.contains("Cursor.exe"));

        let (dns_still_ok, final_rules) = parse_custom_rules(&after_rm);
        assert!(dns_still_ok);
        assert_eq!(final_rules.len(), 3);
    }

    #[test]
    fn dual_rule_anchors_support_both_alight_and_kite() {
        assert!(has_rule_anchor(SAMPLE_JS));
        assert!(has_rule_anchor(SAMPLE_ALIGHT_JS));

        let (dns_ok, parsed) = parse_custom_rules(SAMPLE_ALIGHT_JS);
        assert!(dns_ok);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].section, "web");
        assert_eq!(parsed[1].section, "process");

        let (with_web, _) =
            upsert_custom_rule_in_js(SAMPLE_ALIGHT_JS, "DOMAIN-SUFFIX", "openai.com", "DIRECT")
                .unwrap();
        let web_idx = with_web.find("openai.com").unwrap();
        let web_end = with_web.find("@alight-rules-web-end").unwrap();
        assert!(web_idx < web_end);

        let (with_proc, _) =
            upsert_custom_rule_in_js(&with_web, "PROCESS-NAME", "Code.exe", "DIRECT").unwrap();
        let proc_idx = with_proc.find("Code.exe").unwrap();
        let proc_start = with_proc.find("@alight-rules-process-start").unwrap();
        let proc_end = with_proc.find("@alight-rules-process-end").unwrap();
        assert!(proc_idx > proc_start && proc_idx < proc_end);

        let (after_rm, removed) =
            remove_custom_rule_in_js(&with_proc, "DOMAIN-SUFFIX", "openai.com").unwrap();
        assert!(removed);
        assert!(!after_rm.contains("openai.com"));
    }

    #[test]
    fn work_yaml_sync_and_outbound_guard() {
        let yaml = "proxies:\n  - name: HK01\nproxy-groups:\n  - name: BosLife\n    type: select\n  - name: LJ-美国\n    type: select\nrules:\n  - MATCH,BosLife\n";
        assert!(yaml_has_outbound(yaml, "BosLife"));
        assert!(yaml_has_outbound(yaml, "DIRECT"));
        assert!(yaml_has_outbound(yaml, "HK01"));
        assert!(!yaml_has_outbound(yaml, "LJ-新加坡"));

        let (y1, ch1) =
            sync_rule_in_work_yaml(yaml, false, "DOMAIN-SUFFIX", "openai.com", "LJ-美国");
        assert!(ch1);
        assert!(y1.contains("rules:\n  - DOMAIN-SUFFIX,openai.com,LJ-美国\n  - MATCH,BosLife"));

        let (y2, ch2) =
            sync_rule_in_work_yaml(&y1, false, "DOMAIN-SUFFIX", "openai.com", "BosLife");
        assert!(ch2);
        assert!(y2.contains("  - DOMAIN-SUFFIX,openai.com,BosLife"));

        let (y3, ch3) = sync_rule_in_work_yaml(&y2, true, "DOMAIN-SUFFIX", "openai.com", "");
        assert!(ch3);
        assert!(!y3.contains("openai.com"));
    }

    #[test]
    fn parses_active_global_js_override_id() {
        let yaml = "items:\n  - id: abc123\n    ext: yaml\n    global: true\n  - id: 1a0c6e7fa87\n    name: LJ\n    ext: js\n    global: true\n";
        assert_eq!(
            parse_active_js_override_id(yaml).as_deref(),
            Some("1a0c6e7fa87")
        );
    }

    #[test]
    fn parse_yaml_proxy_names_supports_inline_list_entries() {
        let yaml = "proxies:\n  - name: HK-01\n  - { name: 'US-02', type: ss, server: 1.2.3.4 }\nproxy-groups:\n  - name: PROXY\n";
        let names = parse_yaml_proxy_names(yaml);
        assert_eq!(names, vec!["HK-01", "US-02"]);
    }

    #[test]
    fn sync_rule_normalizes_empty_inline_rules_array() {
        let yaml = "proxy-groups:\n  - name: BosLife\n    type: select\nrules: []\n";
        let (updated, changed) =
            sync_rule_in_work_yaml(yaml, false, "DOMAIN-SUFFIX", "openai.com", "BosLife");
        assert!(changed);
        assert_eq!(
            updated,
            "proxy-groups:\n  - name: BosLife\n    type: select\nrules:\n  - DOMAIN-SUFFIX,openai.com,BosLife\n"
        );
    }

    #[test]
    fn parse_http_controller_url_validates_local_http_only() {
        assert_eq!(
            parse_http_controller_url("http://127.0.0.1:9090").unwrap(),
            ("127.0.0.1".into(), 9090, String::new())
        );
        assert_eq!(
            parse_http_controller_url("http://localhost:9097/").unwrap(),
            ("localhost".into(), 9097, String::new())
        );
        assert_eq!(
            parse_http_controller_url("http://[::1]:9091").unwrap(),
            ("::1".into(), 9091, String::new())
        );
        assert!(parse_http_controller_url("https://127.0.0.1:9090").is_err());
        assert!(parse_http_controller_url("http://example.com:9090").is_err());
        assert!(parse_http_controller_url("127.0.0.1:9090").is_err());
    }

    #[test]
    fn parse_external_controller_yaml_extracts_endpoint_and_secret() {
        let yaml1 = "# external-controller: 127.0.0.1:8888\nexternal-controller: 127.0.0.1:9090\nsecret: 'my-secret' # inline\nmixed-port: 7890\n";
        let (ctrl1, sec1) = parse_external_controller_from_yaml(yaml1);
        assert_eq!(ctrl1.as_deref(), Some("http://127.0.0.1:9090"));
        assert_eq!(sec1.as_deref(), Some("my-secret"));
        assert_eq!(parse_port_from_yaml(yaml1), Some(7890));

        let yaml2 = "external-controller: ':9095'\nsecret: \"\"\nport: 7891\n";
        let (ctrl2, sec2) = parse_external_controller_from_yaml(yaml2);
        assert_eq!(ctrl2.as_deref(), Some("http://127.0.0.1:9095"));
        assert_eq!(sec2, None);
        assert_eq!(parse_port_from_yaml(yaml2), Some(7891));

        let yaml3 = "external-controller: 0.0.0.0:9092\n";
        let (ctrl3, _) = parse_external_controller_from_yaml(yaml3);
        assert_eq!(ctrl3.as_deref(), Some("http://127.0.0.1:9092"));
    }

    #[test]
    fn parse_verge_profiles_yaml_finds_script_entries() {
        let yaml = r#"
current: s123
chain:
  - sc01
items:
  - uid: s123
    type: remote
    file: s123.yaml
  - uid: sc01
    type: script
    file: custom-script.js
  - uid: sc02
    type: script
    file: Script.js
"#;
        let candidates = parse_verge_profiles_yaml(yaml);
        assert_eq!(candidates, vec!["custom-script.js", "Script.js"]);
    }

    #[test]
    fn compute_takeover_plan_handles_remember_and_explicit_strategies() {
        assert_eq!(
            compute_takeover_plan("remember", true, false),
            TogglePlan {
                enable_sys_proxy: true,
                enable_tun: false,
            }
        );
        assert_eq!(
            compute_takeover_plan("remember", false, true),
            TogglePlan {
                enable_sys_proxy: false,
                enable_tun: true,
            }
        );
        assert_eq!(
            compute_takeover_plan("remember", true, true),
            TogglePlan {
                enable_sys_proxy: true,
                enable_tun: true,
            }
        );
        // Guard: turning on with remember when both were false defaults to sysproxy
        assert_eq!(
            compute_takeover_plan("remember", false, false),
            TogglePlan {
                enable_sys_proxy: true,
                enable_tun: false,
            }
        );
        assert_eq!(
            compute_takeover_plan("sysproxy", false, true),
            TogglePlan {
                enable_sys_proxy: true,
                enable_tun: false,
            }
        );
        assert_eq!(
            compute_takeover_plan("tun", true, false),
            TogglePlan {
                enable_sys_proxy: false,
                enable_tun: true,
            }
        );
        assert_eq!(
            compute_takeover_plan("both", false, false),
            TogglePlan {
                enable_sys_proxy: true,
                enable_tun: true,
            }
        );
    }

    #[test]
    fn generate_clash_override_js_honors_optional_features_and_preserves_rules() {
        let preserved = vec![
            ClashRuleEntry {
                rule_type: "DOMAIN-SUFFIX".into(),
                target: "openai.com".into(),
                proxy: "美国".into(),
                section: "web".into(),
            },
            ClashRuleEntry {
                rule_type: "PROCESS-NAME".into(),
                target: "Code.exe".into(),
                proxy: "DIRECT".into(),
                section: "process".into(),
            },
        ];

        let full_opts = ClashOverrideOptions {
            region_groups: true,
            filter_high_ratio: true,
            ratio_limit: 3.5,
            service_groups: true,
            ad_block: true,
            dns_guard: true,
            sniffer: true,
            overwrite_existing: false,
        };
        let full_js = generate_clash_override_js(&full_opts, &preserved);
        assert!(has_rule_anchor(&full_js));
        assert!(full_js.contains("RATIO_LIMIT = 3.5"));
        assert!(full_js.contains("ENABLE_RATIO_FILTER = true"));
        assert!(full_js.contains("enhanced-mode'] = 'redir-host'"));
        assert!(full_js.contains("config.sniffer"));
        assert!(full_js.contains("广告拦截"));
        assert!(full_js.contains("AI 服务"));
        assert!(!full_js.contains("BosLife"));
        assert!(!full_js.contains("DSH"));
        let (dns_ok, parsed) = parse_custom_rules(&full_js);
        assert!(dns_ok);
        assert_eq!(parsed.len(), 2);

        let minimal_opts = ClashOverrideOptions {
            region_groups: false,
            filter_high_ratio: false,
            ratio_limit: 5.0,
            service_groups: false,
            ad_block: false,
            dns_guard: false,
            sniffer: false,
            overwrite_existing: false,
        };
        let min_js = generate_clash_override_js(&minimal_opts, &[]);
        assert!(has_rule_anchor(&min_js));
        assert!(!min_js.contains("REGION_GROUPS"));
        assert!(!min_js.contains("config.sniffer"));
        assert!(!min_js.contains("广告拦截"));
        assert!(!min_js.contains("AI 服务"));
        assert!(!min_js.contains("redir-host"));
    }

    #[test]
    fn register_override_in_clash_party_yaml_preserves_dns_block() {
        let dir = std::env::temp_dir().join(format!(
            "alight-clash-yaml-test-{}",
            std::process::id()
        ));
        let _ = fs::create_dir_all(&dir);
        let yaml_path = dir.join("override.yaml");
        let initial = "+dns:\n  fake-ip-filter:\n    - +.gov.cn\nitems:\n  - id: existing1\n    name: Old\n    type: local\n    ext: js\n    global: false\n";
        fs::write(&yaml_path, initial).unwrap();

        let changed = register_override_in_clash_party_yaml(
            &yaml_path,
            "alight-override",
            "Alight 分流扩展",
        )
        .unwrap();
        assert!(changed);
        let updated = fs::read_to_string(&yaml_path).unwrap();
        assert!(updated.contains("+dns:"));
        assert!(updated.contains("+.gov.cn"));
        assert!(updated.contains("id: alight-override"));
        assert!(updated.contains("id: existing1"));

        // Re-running keeps it idempotent and doesn't duplicate the entry
        let _ = register_override_in_clash_party_yaml(
            &yaml_path,
            "alight-override",
            "Alight 分流扩展",
        )
        .unwrap();
        let updated2 = fs::read_to_string(&yaml_path).unwrap();
        assert_eq!(updated2.matches("id: alight-override").count(), 1);
        let _ = fs::remove_dir_all(&dir);
    }
}
