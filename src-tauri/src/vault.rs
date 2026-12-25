use crate::logger;
use crate::scanner;
use crate::settings;
use crate::util::{atomic_write_bytes, atomic_write_str, format_utc_stamp, strip_utf8_bom, to_wide_null, CREATE_NO_WINDOW};
use crate::SettingsState;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::System::Threading::WaitForSingleObject;
use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

const POLL_INTERVAL_MS: u64 = 1200;
const VAULT_ENGINE_VERSION: &str = "alight-vault-engine-v6";
const VAULT_TASK_NAME: &str = "AlightVaultAgent";
const LEGACY_VAULT_TASK_NAME: &str = "KiteVaultAgent";
const VAULT_AGENT_PS1: &str = include_str!("../resources/vault/vault-agent.ps1");
const SETUP_BOOTSTRAP_PS1: &str = include_str!("../resources/vault/setup-bootstrap.ps1");
static JOB_SEQ: AtomicU32 = AtomicU32::new(0x1000);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultJobResult {
    pub id: String,
    pub status: String,
    pub message: String,
    #[serde(default)]
    pub data: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultProbeResult {
    pub vault_root: String,
    pub phase: String, // "uninitialized" | "engine-missing" | "ready"
    pub engine_script_exists: bool,
    pub bootstrap_vbs_exists: bool,
    pub bootstrap_fatal: Option<String>,
    pub configured: bool,
    pub orphan_config: bool,
    pub repair_needed: bool,
    pub container_exists: bool,
    pub attached: bool,
    pub letter: Option<String>,
    pub readable: bool,
    pub unlocked: bool,
    pub locked: bool,
    pub file_used_mb: Option<f64>,
    pub volume_used_gb: Option<f64>,
    pub volume_free_gb: Option<f64>,
    pub size_limit_gb: Option<f64>,
    pub label: Option<String>,
    pub vhd_path: Option<String>,
    pub engine_task_ok: bool,
    pub pending_job: bool,
    pub autolock_deadline: Option<String>,
    pub autolock_minutes: Option<u64>,
    pub autolock_failed_at: Option<String>,
    pub autolock_failed_reason: Option<String>,
    pub recovery_key_files: Vec<String>,
    pub bek_path: Option<String>,
    pub bek_exists: bool,
    pub backup_count: usize,
    pub backup_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultRemovableDrive {
    pub letter: String,
    pub label: String,
    pub size_gb: f64,
    pub free_gb: f64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EngineManifest {
    version: String,
    root_path: String,
}

struct PendingGuard(PathBuf);
impl Drop for PendingGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

pub fn action_timeout_secs(action: &str) -> Option<u64> {
    let secs = match action {
        "setup" => 240,
        "backup" => 600,
        "recovery-rotate" => 60,
        "unlock" => 60,
        "unlock-recovery" => 60,
        "lock" => 60,
        "status" => 30,
        "change-password" => 150,
        "resize" => 180,
        "add" => 600,
        "remove" => 600,
        "recovery-export" => 40,
        "recovery-usb" => 40,
        "protectors" => 40,
        "diagnose" => 90,
        "uninstall" => 120,
        _ => return None,
    };
    Some(secs)
}

pub fn generate_job_id() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let (compact, _) = format_utc_stamp(secs);
    let seq = (JOB_SEQ.fetch_add(1, Ordering::Relaxed) & 0xFFFF) as u16;
    format!("{compact}-{seq:04X}")
}

fn now_iso_utc() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format_utc_stamp(secs).1
}

fn encode_ps1_utf8_bom(content: &str) -> Vec<u8> {
    let clean = strip_utf8_bom(content);
    let mut out = Vec::with_capacity(3 + clean.len());
    out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    out.extend_from_slice(clean.as_bytes());
    out
}

fn encode_vbs_bytes(content: &str) -> Vec<u8> {
    if content.is_ascii() {
        return content.as_bytes().to_vec();
    }
    let mut out = Vec::with_capacity(2 + content.len() * 2);
    out.extend_from_slice(&[0xFF, 0xFE]); // UTF-16LE BOM for wscript.exe Unicode paths
    for unit in content.encode_utf16() {
        out.extend_from_slice(&unit.to_le_bytes());
    }
    out
}

fn build_run_agent_vbs(agent_ps1_path: &Path) -> String {
    let escaped = agent_ps1_path.to_string_lossy().replace('"', "\"\"");
    format!(
        "Set sh = CreateObject(\"WScript.Shell\")\r\n\
         cmd = \"powershell.exe -NoProfile -ExecutionPolicy Bypass -File \" & Chr(34) & \"{escaped}\" & Chr(34)\r\n\
         If WScript.Arguments.Count > 0 Then cmd = cmd & \" -Action \" & WScript.Arguments(0)\r\n\
         sh.Run cmd, 0, False\r\n"
    )
}

fn build_run_bootstrap_vbs(bootstrap_ps1_path: &Path) -> String {
    let escaped = bootstrap_ps1_path.to_string_lossy().replace('"', "\"\"");
    format!(
        "Set sh = CreateObject(\"WScript.Shell\")\r\n\
         cmd = \"powershell.exe -NoProfile -ExecutionPolicy Bypass -File \" & Chr(34) & \"{escaped}\" & Chr(34)\r\n\
         sh.Run cmd, 0, True\r\n"
    )
}

pub fn vault_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(settings::config_dir(app)?.join("vault"))
}

/// Ensures Alight's self-contained vault runtime files exist inside `root`.
/// Never modifies user data (`vault.json` or `settings.json`).
pub fn ensure_vault_runtime_in_dir(root: &Path) -> Result<PathBuf, String> {
    fs::create_dir_all(root.join(".job"))
        .map_err(|e| format!("创建保险库 .job 目录失败：{e}"))?;
    fs::create_dir_all(root.join("logs"))
        .map_err(|e| format!("创建保险库 logs 目录失败：{e}"))?;

    let agent_path = root.join("vault-agent.ps1");
    let bootstrap_path = root.join("setup-bootstrap.ps1");
    let run_agent_vbs = root.join("run-agent.vbs");
    let run_bootstrap_vbs = root.join("run-bootstrap-elevated.vbs");
    let manifest_path = root.join(".engine-manifest.json");

    let root_str = root.to_string_lossy().to_string();
    let manifest_matches = fs::read_to_string(&manifest_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<EngineManifest>(strip_utf8_bom(&raw)).ok())
        .is_some_and(|m| m.version == VAULT_ENGINE_VERSION && m.root_path == root_str);

    let all_present = agent_path.is_file()
        && bootstrap_path.is_file()
        && run_agent_vbs.is_file()
        && run_bootstrap_vbs.is_file();

    if manifest_matches && all_present {
        return Ok(root.to_path_buf());
    }

    atomic_write_bytes(&agent_path, &encode_ps1_utf8_bom(VAULT_AGENT_PS1))?;
    atomic_write_bytes(&bootstrap_path, &encode_ps1_utf8_bom(SETUP_BOOTSTRAP_PS1))?;
    atomic_write_bytes(
        &run_agent_vbs,
        &encode_vbs_bytes(&build_run_agent_vbs(&agent_path)),
    )?;
    atomic_write_bytes(
        &run_bootstrap_vbs,
        &encode_vbs_bytes(&build_run_bootstrap_vbs(&bootstrap_path)),
    )?;

    let manifest = EngineManifest {
        version: VAULT_ENGINE_VERSION.to_string(),
        root_path: root_str,
    };
    let manifest_json = serde_json::to_string_pretty(&manifest)
        .map_err(|e| format!("序列化引擎清单失败：{e}"))?;
    atomic_write_str(&manifest_path, &manifest_json)?;

    Ok(root.to_path_buf())
}

pub fn ensure_vault_runtime(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = vault_dir(app)?;
    ensure_vault_runtime_in_dir(&dir)
}

fn vault_config_from_app(app: &AppHandle) -> Value {
    app.try_state::<SettingsState>()
        .and_then(|s| {
            s.settings.read().ok().map(|g| {
                g.modules
                    .get("mod-private-vault")
                    .map(|m| m.config.clone())
                    .unwrap_or_else(|| json!({}))
            })
        })
        .unwrap_or_else(|| json!({}))
}

fn read_vault_json(root: &Path) -> Option<Value> {
    let raw = fs::read_to_string(root.join("vault.json")).ok()?;
    serde_json::from_str(strip_utf8_bom(&raw)).ok()
}

fn primary_container(vault_json: Option<&Value>) -> (Option<String>, Option<String>, Option<String>, Option<f64>) {
    let Some(vj) = vault_json else {
        return (None, None, None, None);
    };
    let size_gb = vj.get("sizeGB").and_then(|v| v.as_f64());
    let first = vj
        .get("containers")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first());
    let Some(c) = first else {
        return (None, None, None, size_gb);
    };
    let vhd = c
        .get("vhd")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let letter = c
        .get("letter")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let label = c
        .get("label")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    (vhd, letter, label, size_gb)
}

pub fn build_engine_settings_json(mod_cfg: &Value, default_backup_dir: &str) -> Value {
    let backup_enabled = mod_cfg
        .get("backupEnabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let unit = match mod_cfg
        .get("backupIntervalUnit")
        .and_then(|v| v.as_str())
        .unwrap_or("days")
    {
        "hours" => "hours",
        _ => "days",
    };
    let fallback_val = if unit == "days" { 7 } else { 24 };
    let val = mod_cfg
        .get("backupIntervalValue")
        .and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
        })
        .unwrap_or(fallback_val)
        .max(1);
    let interval_hours = if unit == "days" { val.saturating_mul(24) } else { val };
    let keep = mod_cfg
        .get("backupKeep")
        .and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
        })
        .unwrap_or(3)
        .clamp(1, 50);
    let configured_dir = mod_cfg
        .get("backupDir")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().trim_end_matches(['\\', '/']).to_string())
        .unwrap_or_default();
    let backup_dir = if !configured_dir.is_empty() {
        configured_dir
    } else {
        default_backup_dir.trim().trim_end_matches(['\\', '/']).to_string()
    };

    let auto_lock_force_on_idle = mod_cfg
        .get("autoLockForceOnIdle")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);

    json!({
        "backupEnabled": backup_enabled,
        "backupIntervalHours": interval_hours,
        "backupIntervalUnit": unit,
        "backupIntervalValue": val,
        "backupKeep": keep,
        "backupDir": backup_dir,
        "autoLockForceOnIdle": auto_lock_force_on_idle,
    })
}

fn is_recovery_key_filename(name: &str) -> bool {
    if name == "恢复密钥.txt" {
        return true;
    }
    let Some(rest) = name.strip_prefix("恢复密钥-") else {
        return false;
    };
    let Some(ts) = rest.strip_suffix(".txt") else {
        return false;
    };
    let bytes = ts.as_bytes();
    bytes.len() == 15
        && bytes[8] == b'-'
        && bytes[..8].iter().all(|b| b.is_ascii_digit())
        && bytes[9..].iter().all(|b| b.is_ascii_digit())
}

fn run_cmd_stdout_bytes(program: &str, args: &[&str]) -> Option<Vec<u8>> {
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .ok()?;
    let stdout_pipe = child.stdout.take();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut out) = stdout_pipe {
            let _ = out.read_to_end(&mut buf);
        }
        let _ = tx.send(buf);
    });
    let deadline = Instant::now() + Duration::from_secs(5);
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                thread::sleep(Duration::from_millis(20));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    };
    if !status.success() {
        return None;
    }
    rx.recv_timeout(Duration::from_millis(200)).ok()
}

fn run_cmd_stdout(program: &str, args: &[&str]) -> Option<String> {
    let bytes = run_cmd_stdout_bytes(program, args)?;
    Some(String::from_utf8_lossy(&bytes).to_string())
}

fn decode_schtasks_xml(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    if bytes.len() >= 4 && bytes[1] == 0 && bytes[3] == 0 {
        let units: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    strip_utf8_bom(&String::from_utf8_lossy(bytes)).to_string()
}

fn check_vault_agent_task(root: &Path) -> bool {
    let expected = root.join("run-agent.vbs").to_string_lossy().to_lowercase();
    for tn in [VAULT_TASK_NAME, LEGACY_VAULT_TASK_NAME] {
        if let Some(bytes) = run_cmd_stdout_bytes("schtasks", &["/query", "/tn", tn, "/xml"]) {
            let xml = decode_schtasks_xml(&bytes);
            if xml
                .to_lowercase()
                .replace('/', "\\")
                .contains(&expected.replace('/', "\\"))
            {
                return true;
            }
        }
    }
    false
}

const VHDX_METADATA_REGION_GUID_LE: [u8; 16] = [
    0x06, 0xA2, 0x7C, 0x8B, 0x90, 0x47, 0x9A, 0x4B, 0xB8, 0xFE, 0x57, 0x5F, 0x05, 0x0F, 0x88, 0x6E,
];
const VHDX_VIRTUAL_DISK_SIZE_GUID_LE: [u8; 16] = [
    0x24, 0x42, 0xA5, 0x2F, 0x1B, 0xCD, 0x76, 0x48, 0xB2, 0x11, 0x5D, 0xBE, 0xD8, 0x3B, 0xF4, 0xB8,
];

fn round_gb(bytes: u64) -> f64 {
    let gb = (bytes as f64) / (1024.0 * 1024.0 * 1024.0);
    let rounded_1 = (gb * 10.0).round() / 10.0;
    if (rounded_1 - rounded_1.round()).abs() < 0.05 {
        rounded_1.round()
    } else {
        rounded_1
    }
}

/// Pure-Rust VHDX header parser: reads Virtual Disk Size without mounting or PowerShell.
pub fn read_vhdx_virtual_size_gb(path: &Path) -> Option<f64> {
    let mut f = fs::File::open(path).ok()?;
    let mut sig = [0u8; 8];
    f.read_exact(&mut sig).ok()?;
    if &sig != b"vhdxfile" {
        return None;
    }

    let mut meta_offset: Option<u64> = None;
    for region_off in [0x30000_u64, 0x40000_u64] {
        if f.seek(SeekFrom::Start(region_off)).is_err() {
            continue;
        }
        let mut header = [0u8; 16];
        if f.read_exact(&mut header).is_err() {
            continue;
        }
        if &header[0..4] != b"regi" {
            continue;
        }
        let entry_count = u32::from_le_bytes(header[8..12].try_into().ok()?) as usize;
        let max_entries = entry_count.min(2047);
        for _ in 0..max_entries {
            let mut entry = [0u8; 32];
            if f.read_exact(&mut entry).is_err() {
                break;
            }
            if entry[0..16] == VHDX_METADATA_REGION_GUID_LE {
                let off = u64::from_le_bytes(entry[16..24].try_into().ok()?);
                if off > 0 {
                    meta_offset = Some(off);
                    break;
                }
            }
        }
        if meta_offset.is_some() {
            break;
        }
    }

    let meta_off = meta_offset?;
    f.seek(SeekFrom::Start(meta_off)).ok()?;
    let mut meta_hdr = [0u8; 32];
    f.read_exact(&mut meta_hdr).ok()?;
    if &meta_hdr[0..8] != b"metadata" {
        return None;
    }
    let item_count = u16::from_le_bytes(meta_hdr[10..12].try_into().ok()?) as usize;
    let max_items = item_count.min(2047);
    let mut size_item_rel_off: Option<u64> = None;
    for _ in 0..max_items {
        let mut item = [0u8; 32];
        if f.read_exact(&mut item).is_err() {
            break;
        }
        if item[0..16] == VHDX_VIRTUAL_DISK_SIZE_GUID_LE {
            let rel_off = u32::from_le_bytes(item[16..20].try_into().ok()?) as u64;
            let len = u32::from_le_bytes(item[20..24].try_into().ok()?);
            if len >= 8 && rel_off >= 32 {
                size_item_rel_off = Some(rel_off);
                break;
            }
        }
    }

    let rel_off = size_item_rel_off?;
    f.seek(SeekFrom::Start(meta_off.checked_add(rel_off)?)).ok()?;
    let mut size_bytes = [0u8; 8];
    f.read_exact(&mut size_bytes).ok()?;
    let virtual_bytes = u64::from_le_bytes(size_bytes);
    if virtual_bytes == 0 {
        return None;
    }
    Some(round_gb(virtual_bytes))
}

fn run_ps_container_probe(
    vhd_path: &str,
) -> (bool, Option<String>, bool, Option<f64>, Option<f64>, Option<f64>, Option<f64>) {
    let escaped = vhd_path.replace('\'', "''");
    let script = format!(
        "$ErrorActionPreference='SilentlyContinue'\n\
         [Console]::OutputEncoding=[System.Text.Encoding]::UTF8\n\
         $v='{escaped}'\n\
         $o=[ordered]@{{}}\n\
         $img=Get-DiskImage -ImagePath $v\n\
         $o.attached=[bool]$img.Attached\n\
         $o.imgTotal=$null; try {{ if ($img.Size -gt 0) {{ $o.imgTotal=[math]::Round($img.Size/1GB,2) }} }} catch {{}}\n\
         $o.letter=$null; $o.readable=$false; $o.used=$null; $o.free=$null; $o.total=$null\n\
         if ($o.attached) {{\n\
           $s=$null; try {{ $s=$img.Size }} catch {{}}\n\
           $d=Get-Disk | Where-Object {{ $_.BusType -eq 'File Backed Virtual' -and (-not $s -or $_.Size -eq $s) }} | Select-Object -First 1\n\
           if ($d) {{ $pl=$d | Get-Partition | Where-Object DriveLetter | Select-Object -First 1; if ($pl) {{ $o.letter=($pl.DriveLetter.ToString()+':') }} }}\n\
           if ($o.letter) {{ try {{ $null=Get-ChildItem -LiteralPath ($o.letter+'\\') -Force -ErrorAction Stop; $o.readable=$true }} catch {{}} }}\n\
         }}\n\
         if ($o.readable) {{ try {{ $vol=Get-Volume -DriveLetter ($o.letter.Substring(0,1)); $o.used=[math]::Round(($vol.Size-$vol.SizeRemaining)/1GB,2); $o.free=[math]::Round($vol.SizeRemaining/1GB,2); $o.total=[math]::Round($vol.Size/1GB,2) }} catch {{}} }}\n\
         ConvertTo-Json -InputObject $o -Compress"
    );

    let Some(out) = run_cmd_stdout(
        "powershell",
        &["-NoProfile", "-NonInteractive", "-Command", &script],
    ) else {
        return (false, None, false, None, None, None, None);
    };
    let line = strip_utf8_bom(out.trim());
    let Ok(val) = serde_json::from_str::<Value>(line) else {
        return (false, None, false, None, None, None, None);
    };
    let attached = val.get("attached").and_then(|v| v.as_bool()).unwrap_or(false);
    let letter = val
        .get("letter")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty());
    let readable = val.get("readable").and_then(|v| v.as_bool()).unwrap_or(false);
    let used = val.get("used").and_then(|v| v.as_f64());
    let free = val.get("free").and_then(|v| v.as_f64());
    let total = val.get("total").and_then(|v| v.as_f64());
    let img_total = val.get("imgTotal").and_then(|v| v.as_f64());
    (attached, letter, readable, used, free, total, img_total)
}

fn read_bootstrap_fatal(root: &Path) -> Option<String> {
    let raw = fs::read_to_string(root.join("logs").join("bootstrap-result.txt")).ok()?;
    for line in strip_utf8_bom(&raw).lines() {
        if line.to_ascii_uppercase().contains("FATAL") {
            return Some(line.trim().to_string());
        }
    }
    None
}

fn read_autolock_state(
    root: &Path,
) -> (Option<String>, Option<u64>, Option<String>, Option<String>) {
    let Ok(raw) = fs::read_to_string(root.join("logs").join("autolock-state.json")) else {
        return (None, None, None, None);
    };
    let Ok(val) = serde_json::from_str::<Value>(strip_utf8_bom(&raw)) else {
        return (None, None, None, None);
    };
    let deadline = val
        .get("deadline")
        .or_else(|| val.get("autoLockAt"))
        .or_else(|| val.get("lockAt"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty());
    let minutes = val
        .get("minutes")
        .or_else(|| val.get("autoLockMinutes"))
        .and_then(|v| v.as_u64());
    let failed_at = val
        .get("failedAt")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty());
    let failed_reason = val
        .get("reason")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty());
    (deadline, minutes, failed_at, failed_reason)
}

fn read_bek_state(root: &Path) -> (Option<String>, bool) {
    let Ok(raw) = fs::read_to_string(root.join("logs").join("usbbek-state.json")) else {
        return (None, false);
    };
    let Ok(val) = serde_json::from_str::<Value>(strip_utf8_bom(&raw)) else {
        return (None, false);
    };
    let bek_path = val
        .get("bekPath")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let exists = bek_path
        .as_deref()
        .is_some_and(|p| Path::new(p).exists());
    (bek_path, exists)
}

fn scan_recovery_key_filenames(root: &Path, vhd_path: Option<&str>) -> Vec<String> {
    let mut dirs = vec![root.to_path_buf()];
    if let Some(vhd) = vhd_path {
        if let Some(parent) = Path::new(vhd).parent() {
            if !parent.as_os_str().is_empty() {
                dirs.insert(0, parent.to_path_buf());
            }
        }
    }
    let mut found = BTreeSet::new();
    for dir in dirs {
        let Ok(rd) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                // Only collect path metadata — NEVER read key file contents.
                if is_recovery_key_filename(name) {
                    found.insert(p.to_string_lossy().to_string());
                }
            }
        }
    }
    found.into_iter().collect()
}

fn count_backup_files(vhd_path: Option<&str>, backup_dir: &str) -> usize {
    let Some(vhd) = vhd_path else {
        return 0;
    };
    let vhd_p = Path::new(vhd);
    let base = vhd_p
        .file_stem()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if base.is_empty() {
        return 0;
    }
    let prefix = format!("{base}-backup");

    let mut dirs = BTreeSet::new();
    if let Some(parent) = vhd_p.parent() {
        dirs.insert(parent.to_path_buf());
    }
    if !backup_dir.trim().is_empty() {
        dirs.insert(PathBuf::from(backup_dir.trim()));
    }

    let mut seen = BTreeSet::new();
    for dir in dirs {
        let Ok(rd) = fs::read_dir(dir) else {
            continue;
        };
        for entry in rd.flatten() {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let lower = name.to_ascii_lowercase();
            if lower.starts_with(&prefix) && lower.ends_with(".vhdx") {
                seen.insert(p.to_string_lossy().to_lowercase());
            }
        }
    }
    seen.len()
}

pub fn vault_probe(app: &AppHandle) -> VaultProbeResult {
    let mod_cfg = vault_config_from_app(app);
    let root = ensure_vault_runtime(app).unwrap_or_else(|e| {
        logger::warn("vault", &format!("ensure_vault_runtime failed in probe: {e}"));
        vault_dir(app).unwrap_or_else(|_| PathBuf::from("."))
    });

    let engine_script_exists = root.join("vault-agent.ps1").is_file();
    let bootstrap_vbs_exists = root.join("run-bootstrap-elevated.vbs").is_file();
    let bootstrap_fatal = read_bootstrap_fatal(&root);
    let engine_task_ok = check_vault_agent_task(&root);
    let pending_job = root.join(".job").join("pending.json").exists();

    let vj = read_vault_json(&root);
    let (vhd_path, cfg_letter, label, cfg_size_limit_gb) = primary_container(vj.as_ref());
    let configured = vhd_path.is_some();
    let container_exists = vhd_path
        .as_deref()
        .is_some_and(|p| Path::new(p).is_file());
    let orphan_config = configured && !container_exists;
    let repair_needed = container_exists && !engine_task_ok;

    let (attached, live_letter, readable, volume_used_gb, volume_free_gb, vol_total_gb, img_total_gb) =
        if container_exists {
            run_ps_container_probe(vhd_path.as_deref().unwrap_or(""))
        } else {
            (false, None, false, None, None, None, None)
        };

    let vhdx_header_gb = vhd_path
        .as_deref()
        .filter(|_| container_exists)
        .and_then(|p| read_vhdx_virtual_size_gb(Path::new(p)));

    let actual_size_gb = vhdx_header_gb
        .or(img_total_gb)
        .or(vol_total_gb)
        .map(|v| {
            let r = (v * 10.0).round() / 10.0;
            if (r - r.round()).abs() < 0.05 { r.round() } else { r }
        });

    if let (Some(actual), Some(mut next_vj)) = (actual_size_gb, vj.clone()) {
        let should_sync = !pending_job
            && cfg_size_limit_gb
                .map(|cur| (cur - actual).abs() > 1.0)
                .unwrap_or(true);
        if should_sync {
            if let Some(obj) = next_vj.as_object_mut() {
                obj.insert("sizeGB".to_string(), json!(actual));
                if let Ok(serialized) = serde_json::to_string_pretty(&next_vj) {
                    let _ = atomic_write_str(&root.join("vault.json"), &format!("{serialized}\n"));
                }
            }
        }
    }

    let size_limit_gb = actual_size_gb.or(cfg_size_limit_gb);

    let unlocked = readable;
    let locked = !readable;
    let file_used_mb = vhd_path
        .as_deref()
        .and_then(|p| fs::metadata(p).ok())
        .map(|m| ((m.len() as f64) / (1024.0 * 1024.0) * 10.0).round() / 10.0);

    let phase = if !container_exists {
        if engine_task_ok {
            "uninitialized"
        } else {
            "engine-missing"
        }
    } else if engine_task_ok {
        "ready"
    } else {
        "engine-missing"
    };

    let (autolock_deadline, autolock_minutes, autolock_failed_at, autolock_failed_reason) =
        read_autolock_state(&root);
    let (bek_path, bek_exists) = read_bek_state(&root);
    let recovery_key_files = scan_recovery_key_filenames(&root, vhd_path.as_deref());

    let default_backup_dir = vhd_path
        .as_deref()
        .and_then(|p| Path::new(p).parent())
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let configured_backup_dir = mod_cfg
        .get("backupDir")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let backup_dir = if !configured_backup_dir.is_empty() {
        configured_backup_dir
    } else {
        default_backup_dir
    };
    let backup_count = count_backup_files(vhd_path.as_deref(), &backup_dir);

    VaultProbeResult {
        vault_root: root.to_string_lossy().to_string(),
        phase: phase.to_string(),
        engine_script_exists,
        bootstrap_vbs_exists,
        bootstrap_fatal,
        configured,
        orphan_config,
        repair_needed,
        container_exists,
        attached,
        letter: live_letter.or(cfg_letter),
        readable,
        unlocked,
        locked,
        file_used_mb,
        volume_used_gb,
        volume_free_gb,
        size_limit_gb,
        label,
        vhd_path,
        engine_task_ok,
        pending_job,
        autolock_deadline,
        autolock_minutes,
        autolock_failed_at,
        autolock_failed_reason,
        recovery_key_files,
        bek_path,
        bek_exists,
        backup_count,
        backup_dir,
    }
}

pub fn validate_attach_existing_input(
    vhd_path: &str,
    letter: &str,
    label: &str,
    size_gb: f64,
) -> Result<(String, String, String, f64), String> {
    let trimmed = vhd_path.trim().trim_matches(['"', '\'']).replace('/', "\\");
    if trimmed.len() < 4
        || !trimmed.as_bytes()[0].is_ascii_alphabetic()
        || trimmed.as_bytes()[1] != b':'
        || trimmed.as_bytes()[2] != b'\\'
    {
        return Err("容器路径必须是绝对路径，例如 D:\\Private.vhdx。".into());
    }
    if !trimmed.bytes().all(|b| (0x20..=0x7E).contains(&b)) {
        return Err("容器路径仅支持纯英文 ASCII 字符（BitLocker / diskpart 限制）。".into());
    }
    if !trimmed.to_ascii_lowercase().ends_with(".vhdx") {
        return Err("容器文件必须为 .vhdx 格式。".into());
    }
    if !Path::new(&trimmed).is_file() {
        return Err(format!("未找到容器文件：{trimmed}"));
    }

    let clean_letter = letter.trim().trim_end_matches([':', '\\', '/']).to_ascii_uppercase();
    if clean_letter.len() != 1
        || !matches!(clean_letter.as_bytes()[0], b'D'..=b'Z')
    {
        return Err("挂载盘符请填写 D–Z 中的单个英文字母。".into());
    }

    if !size_gb.is_finite() || size_gb < 1.0 {
        return Err("容器容量上限必须大于或等于 1 GB。".into());
    }

    let clean_label = if label.trim().is_empty() {
        "私密空间".to_string()
    } else {
        label.trim().to_string()
    };

    Ok((trimmed, clean_letter, clean_label, size_gb))
}

pub fn vault_attach_existing(
    app: &AppHandle,
    vhd_path: &str,
    letter: &str,
    label: &str,
    size_gb: f64,
) -> Result<VaultProbeResult, String> {
    let (clean_vhd, clean_letter, clean_label, passed_size) =
        validate_attach_existing_input(vhd_path, letter, label, size_gb)?;
    let clean_size = read_vhdx_virtual_size_gb(Path::new(&clean_vhd)).unwrap_or(passed_size);
    let root = ensure_vault_runtime(app)?;
    let cfg = json!({
        "containers": [
            {
                "vhd": clean_vhd,
                "letter": clean_letter,
                "label": clean_label
            }
        ],
        "autoLock": false,
        "autoLockMinutes": 30,
        "sizeGB": clean_size
    });
    let serialized = serde_json::to_string_pretty(&cfg)
        .map_err(|e| format!("序列化容器配置失败：{e}"))?;
    atomic_write_str(&root.join("vault.json"), &format!("{serialized}\n"))?;
    logger::info("vault", "attached existing vhdx container to internal vault.json");
    Ok(vault_probe(app))
}

pub fn vault_sync_engine_settings(app: &AppHandle) -> Result<(), String> {
    let mod_cfg = vault_config_from_app(app);
    let root = ensure_vault_runtime(app)?;
    let vj = read_vault_json(&root);
    let (vhd_path, _, _, _) = primary_container(vj.as_ref());
    let default_backup_dir = vhd_path
        .as_deref()
        .and_then(|p| Path::new(p).parent())
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let payload = build_engine_settings_json(&mod_cfg, &default_backup_dir);
    let content = serde_json::to_string_pretty(&payload)
        .map_err(|e| format!("序列化引擎设置失败：{e}"))?;
    atomic_write_str(&root.join("settings.json"), &content)
        .map_err(|e| format!("写入保险库 settings.json 失败：{e}"))?;
    Ok(())
}

pub fn vault_submit_job(app: &AppHandle, action: &str, params: Value) -> Result<VaultJobResult, String> {
    let action = action.trim();
    let Some(timeout_secs) = action_timeout_secs(action) else {
        return Err(format!("不支持的保险库动作：{action}"));
    };

    let root = ensure_vault_runtime(app)?;
    if action == "lock" {
        let _ = vault_sync_engine_settings(app);
    }
    let job_dir = root.join(".job");
    fs::create_dir_all(&job_dir).map_err(|e| format!("创建 .job 目录失败：{e}"))?;

    let pending_path = job_dir.join("pending.json");
    if let Ok(meta) = fs::metadata(&pending_path) {
        let is_stale = meta
            .modified()
            .ok()
            .and_then(|m| SystemTime::now().duration_since(m).ok())
            .is_some_and(|age| age > Duration::from_secs(600));
        if is_stale {
            let _ = fs::remove_file(&pending_path);
        }
    }

    let id = generate_job_id();
    let pending_body = json!({
        "id": id,
        "action": action,
        "createdAt": now_iso_utc(),
        "params": params,
    });
    let serialized = serde_json::to_string(&pending_body)
        .map_err(|e| format!("序列化任务载荷失败：{e}"))?;
    let mut file = match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&pending_path)
    {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            return Ok(VaultJobResult {
                id: "busy".into(),
                status: "BUSY".into(),
                message: "已有正在执行的保险库任务，请稍候重试".into(),
                data: json!({}),
            });
        }
        Err(e) => return Err(format!("写入 pending.json 失败：{e}")),
    };

    // Double-sided cleanup guard: always delete pending.json on exit so passwords never linger.
    let _pending_guard = PendingGuard(pending_path.clone());
    file.write_all(serialized.as_bytes())
        .map_err(|e| format!("写入 pending.json 失败：{e}"))?;
    file.sync_all()
        .map_err(|e| format!("同步 pending.json 失败：{e}"))?;
    drop(file);
    // Keep main window visible while privileged agent / Explorer / BitLocker briefly shifts focus.
    let _blur_guard = crate::window::BlurSuppressGuard::enter(app.clone());

    let trigger_ok = Command::new("schtasks")
        .args(["/run", "/tn", VAULT_TASK_NAME])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .status()
        .map(|s| s.success())
        .unwrap_or(false);

    if !trigger_ok {
        logger::warn("vault", &format!("action={action} status=ENGINE_MISSING"));
        return Ok(VaultJobResult {
            id,
            status: "ENGINE_MISSING".into(),
            message: format!("无法触发 {VAULT_TASK_NAME} 计划任务（引擎未注册），请先完成环境引导。"),
            data: json!({}),
        });
    }

    let result_path = job_dir.join(format!("result-{id}.json"));
    let deadline = Instant::now() + Duration::from_secs(timeout_secs);
    while Instant::now() < deadline {
        thread::sleep(Duration::from_millis(POLL_INTERVAL_MS));
        let Ok(meta) = fs::metadata(&result_path) else {
            continue;
        };
        if meta.len() == 0 {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&result_path) else {
            continue;
        };
        let Ok(parsed) = serde_json::from_str::<VaultJobResult>(strip_utf8_bom(&raw)) else {
            // Engine may still be flushing result file; retry on next tick.
            continue;
        };
        let _ = fs::remove_file(&result_path);
        // Never log params or data — only action name and status code.
        logger::info("vault", &format!("action={action} status={}", parsed.status));
        return Ok(parsed);
    }

    logger::warn("vault", &format!("action={action} status=TIMEOUT"));
    Ok(VaultJobResult {
        id,
        status: "TIMEOUT".into(),
        message: format!("任务超时（{timeout_secs} 秒无响应），请运行「诊断」查看引擎日志。"),
        data: json!({}),
    })
}

pub fn vault_list_removable_drives() -> Vec<VaultRemovableDrive> {
    let script = "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8\n\
        $items=@(Get-Volume | Where-Object { $_.DriveType -eq 'Removable' -and $_.DriveLetter } | ForEach-Object {\n\
          [ordered]@{ letter=($_.DriveLetter.ToString()+':'); label=([string]$_.FileSystemLabel); sizeGB=[math]::Round($_.Size/1GB,2); freeGB=[math]::Round($_.SizeRemaining/1GB,2) }\n\
        })\n\
        ConvertTo-Json -InputObject $items -Compress";
    let Some(out) = run_cmd_stdout(
        "powershell",
        &["-NoProfile", "-NonInteractive", "-Command", script],
    ) else {
        return Vec::new();
    };
    let trimmed = strip_utf8_bom(out.trim());
    if trimmed.is_empty() || trimmed == "null" {
        return Vec::new();
    }
    if let Ok(list) = serde_json::from_str::<Vec<VaultRemovableDrive>>(trimmed) {
        return list;
    }
    if let Ok(single) = serde_json::from_str::<VaultRemovableDrive>(trimmed) {
        return vec![single];
    }
    Vec::new()
}

pub fn vault_trigger_bootstrap(app: &AppHandle) -> Result<(), String> {
    let root = ensure_vault_runtime(app)?;
    let vbs = root.join("run-bootstrap-elevated.vbs");
    if !vbs.is_file() {
        return Err(format!("未找到引导脚本：{}", vbs.display()));
    }
    let verb = to_wide_null("runas");
    let exe = to_wide_null("wscript.exe");
    let params = to_wide_null(&format!("\"{}\"", vbs.to_string_lossy()));

    let blur_guard = crate::window::BlurSuppressGuard::enter(app.clone());
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS,
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(exe.as_ptr()),
        lpParameters: PCWSTR(params.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };

    let launch_res = unsafe { ShellExecuteExW(&mut info) };
    if launch_res.is_err() {
        drop(blur_guard);
        crate::window::refocus_main_if_visible(app);
        let _ = app.emit("launcher://vault-bootstrap-done", ());
        return Err("未获得管理员权限或已取消授权。".into());
    }

    let proc_raw = info.hProcess.0 as isize;
    let app_handle = app.clone();
    thread::spawn(move || {
        let _guard = blur_guard;
        if proc_raw != 0 {
            let handle = HANDLE(proc_raw as *mut std::ffi::c_void);
            unsafe {
                let _ = WaitForSingleObject(handle, 90_000);
                let _ = CloseHandle(handle);
            }
        }
        crate::window::refocus_main_if_visible(&app_handle);
        let _ = app_handle.emit("launcher://vault-bootstrap-done", ());
    });
    Ok(())
}

pub fn vault_open_logs_dir(app: &AppHandle) -> Result<(), String> {
    let root = ensure_vault_runtime(app)?;
    let dir = root.join("logs");
    if !dir.is_dir() {
        fs::create_dir_all(&dir).map_err(|e| format!("创建日志目录失败：{e}"))?;
    }
    scanner::open_path_in_explorer(&dir)
}

pub fn vault_open_drive(letter: &str) -> Result<(), String> {
    let trimmed = letter.trim().trim_end_matches([':', '\\', '/']);
    let Some(ch) = trimmed.chars().next() else {
        return Err("盘符无效。".into());
    };
    if trimmed.len() != 1 || !ch.is_ascii_alphabetic() {
        return Err("盘符必须是单个英文字母。".into());
    }
    let path = PathBuf::from(format!("{}:\\", ch.to_ascii_uppercase()));
    if !path.exists() {
        return Err(format!("盘符 {} 当前不可访问。", path.display()));
    }
    scanner::open_path_in_explorer(&path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_vault_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("kite_vault_test_{tag}_{nanos}"));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn timeout_table_covers_all_16_actions_and_rejects_unknown() {
        let cases = [
            ("setup", 240),
            ("backup", 600),
            ("recovery-rotate", 60),
            ("unlock", 60),
            ("unlock-recovery", 60),
            ("lock", 60),
            ("status", 30),
            ("change-password", 150),
            ("resize", 180),
            ("add", 600),
            ("remove", 600),
            ("recovery-export", 40),
            ("recovery-usb", 40),
            ("protectors", 40),
            ("diagnose", 90),
            ("uninstall", 120),
        ];
        for (action, expected) in cases {
            assert_eq!(action_timeout_secs(action), Some(expected));
        }
        assert_eq!(action_timeout_secs("format-disk"), None);
        assert_eq!(action_timeout_secs(""), None);
    }

    #[test]
    fn generate_job_id_has_expected_format_and_uniqueness() {
        let a = generate_job_id();
        let b = generate_job_id();
        assert_ne!(a, b);
        assert_eq!(a.len(), 20);
        let parts: Vec<&str> = a.split('-').collect();
        assert_eq!(parts.len(), 3);
        assert_eq!(parts[0].len(), 8);
        assert_eq!(parts[1].len(), 6);
        assert_eq!(parts[2].len(), 4);
        assert!(parts[2].chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn strip_utf8_bom_only_removes_leading_bom() {
        assert_eq!(strip_utf8_bom("\u{feff}{\"ok\":true}"), "{\"ok\":true}");
        assert_eq!(strip_utf8_bom("{\"ok\":true}"), "{\"ok\":true}");
    }

    #[test]
    fn build_engine_settings_converts_days_and_hours() {
        let days_cfg = json!({
            "backupEnabled": true,
            "backupIntervalUnit": "days",
            "backupIntervalValue": 3,
            "backupKeep": 5,
            "backupDir": ""
        });
        let out_days = build_engine_settings_json(&days_cfg, r"D:\VaultTest");
        assert_eq!(out_days["backupEnabled"], true);
        assert_eq!(out_days["backupIntervalHours"], 72);
        assert_eq!(out_days["backupIntervalUnit"], "days");
        assert_eq!(out_days["backupIntervalValue"], 3);
        assert_eq!(out_days["backupKeep"], 5);
        assert_eq!(out_days["backupDir"], r"D:\VaultTest");
        assert_eq!(out_days["autoLockForceOnIdle"], true);

        let hours_cfg = json!({
            "backupEnabled": false,
            "backupIntervalUnit": "hours",
            "backupIntervalValue": 12,
            "backupKeep": 2,
            "backupDir": r"D:\VaultBak\",
            "autoLockForceOnIdle": false
        });
        let out_hours = build_engine_settings_json(&hours_cfg, r"D:\VaultTest");
        assert_eq!(out_hours["backupIntervalHours"], 12);
        assert_eq!(out_hours["backupDir"], r"D:\VaultBak");
        assert_eq!(out_hours["autoLockForceOnIdle"], false);
    }

    #[test]
    fn read_autolock_state_parses_deadline_and_failure_fields() {
        let dir = temp_vault_dir("autolock_state");
        let logs = dir.join("logs");
        fs::create_dir_all(&logs).unwrap();
        let state = json!({
            "autoLockAt": "2026-12-24T10:41:48+08:00",
            "minutes": 15,
            "failedAt": "2026-12-24T10:41:52+08:00",
            "reason": "后台索引服务正在读取私密盘"
        });
        fs::write(logs.join("autolock-state.json"), state.to_string()).unwrap();

        let (deadline, minutes, failed_at, failed_reason) = read_autolock_state(&dir);
        assert_eq!(deadline.as_deref(), Some("2026-12-24T10:41:48+08:00"));
        assert_eq!(minutes, Some(15));
        assert_eq!(failed_at.as_deref(), Some("2026-12-24T10:41:52+08:00"));
        assert_eq!(failed_reason.as_deref(), Some("后台索引服务正在读取私密盘"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn recovery_key_filename_matcher_accepts_valid_and_rejects_other() {
        assert!(is_recovery_key_filename("恢复密钥.txt"));
        assert!(is_recovery_key_filename("恢复密钥-20261223-233000.txt"));
        assert!(!is_recovery_key_filename("恢复密钥-notes.txt"));
        assert!(!is_recovery_key_filename("secret.txt"));
    }

    #[test]
    fn ensure_vault_runtime_materializes_self_heals_and_preserves_vault_json() {
        let dir = temp_vault_dir("runtime");
        let existing_cfg = r#"{"containers":[{"vhd":"D:\\Test.vhdx","letter":"V","label":"Test"}],"sizeGB":10}"#;
        fs::write(dir.join("vault.json"), existing_cfg).unwrap();

        ensure_vault_runtime_in_dir(&dir).unwrap();
        assert!(dir.join("vault-agent.ps1").is_file());
        assert!(dir.join("setup-bootstrap.ps1").is_file());
        assert!(dir.join("run-agent.vbs").is_file());
        assert!(dir.join("run-bootstrap-elevated.vbs").is_file());
        assert!(dir.join(".engine-manifest.json").is_file());
        assert!(dir.join(".job").is_dir());
        assert!(dir.join("logs").is_dir());

        let agent_bytes = fs::read(dir.join("vault-agent.ps1")).unwrap();
        assert!(agent_bytes.starts_with(&[0xEF, 0xBB, 0xBF]));

        // Self-heal when an engine script is removed
        fs::remove_file(dir.join("run-agent.vbs")).unwrap();
        ensure_vault_runtime_in_dir(&dir).unwrap();
        assert!(dir.join("run-agent.vbs").is_file());

        // User container config is never overwritten
        assert_eq!(fs::read_to_string(dir.join("vault.json")).unwrap(), existing_cfg);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn validate_attach_existing_input_checks_path_letter_and_size() {
        let dir = temp_vault_dir("attach");
        let vhd = dir.join("Sample.vhdx");
        fs::write(&vhd, b"placeholder").unwrap();
        let vhd_str = vhd.to_string_lossy().to_string();

        let (p, l, lbl, sz) =
            validate_attach_existing_input(&vhd_str, "v:", "", 50.0).unwrap();
        assert_eq!(p, vhd_str);
        assert_eq!(l, "V");
        assert_eq!(lbl, "私密空间");
        assert_eq!(sz, 50.0);

        assert!(validate_attach_existing_input(&vhd_str, "C:", "Test", 10.0).is_err());
        assert!(validate_attach_existing_input(&vhd_str, "V", "Test", 0.5).is_err());
        assert!(validate_attach_existing_input(r"D:\not-exist.vhdx", "V", "Test", 10.0).is_err());
        assert!(validate_attach_existing_input("relative.vhdx", "V", "Test", 10.0).is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn encode_vbs_bytes_uses_utf16le_bom_for_unicode_paths() {
        let ascii = encode_vbs_bytes("Set sh = CreateObject(\"WScript.Shell\")");
        assert!(!ascii.starts_with(&[0xFF, 0xFE]));

        let unicode = encode_vbs_bytes("C:\\用户\\vault-agent.ps1");
        assert!(unicode.starts_with(&[0xFF, 0xFE]));
    }

    #[test]
    fn read_vhdx_virtual_size_gb_parses_synthetic_200gb_and_rejects_invalid() {
        let dir = temp_vault_dir("vhdx_size");
        let bad = dir.join("bad.vhdx");
        fs::write(&bad, b"not-a-vhdx-file").unwrap();
        assert_eq!(read_vhdx_virtual_size_gb(&bad), None);

        let good = dir.join("good.vhdx");
        let mut buf = vec![0u8; 0x51000];
        buf[0..8].copy_from_slice(b"vhdxfile");
        // Region table at 0x30000
        let rt = 0x30000usize;
        buf[rt..rt + 4].copy_from_slice(b"regi");
        buf[rt + 8..rt + 12].copy_from_slice(&1u32.to_le_bytes());
        let re = rt + 16;
        buf[re..re + 16].copy_from_slice(&VHDX_METADATA_REGION_GUID_LE);
        buf[re + 16..re + 24].copy_from_slice(&0x50000u64.to_le_bytes());
        // Metadata table at 0x50000
        let mt = 0x50000usize;
        buf[mt..mt + 8].copy_from_slice(b"metadata");
        buf[mt + 10..mt + 12].copy_from_slice(&1u16.to_le_bytes());
        let me = mt + 32;
        buf[me..me + 16].copy_from_slice(&VHDX_VIRTUAL_DISK_SIZE_GUID_LE);
        buf[me + 16..me + 20].copy_from_slice(&0x100u32.to_le_bytes());
        buf[me + 20..me + 24].copy_from_slice(&8u32.to_le_bytes());
        let two_hundred_gb: u64 = 200 * 1024 * 1024 * 1024;
        buf[mt + 0x100..mt + 0x108].copy_from_slice(&two_hundred_gb.to_le_bytes());

        fs::write(&good, &buf).unwrap();
        assert_eq!(read_vhdx_virtual_size_gb(&good), Some(200.0));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ensure_vault_runtime_upgrades_from_v2_manifest_and_embeds_force_lock_logic() {
        let dir = temp_vault_dir("upgrade_v2");
        fs::create_dir_all(dir.join(".job")).unwrap();
        fs::create_dir_all(dir.join("logs")).unwrap();
        fs::write(dir.join("vault-agent.ps1"), b"old-agent").unwrap();
        fs::write(dir.join("setup-bootstrap.ps1"), b"old-bootstrap").unwrap();
        fs::write(dir.join("run-agent.vbs"), b"old-run-agent").unwrap();
        fs::write(dir.join("run-bootstrap-elevated.vbs"), b"old-run-bootstrap").unwrap();
        let old_manifest = json!({
            "version": "kite-vault-engine-v2",
            "rootPath": dir.to_string_lossy().to_string(),
        });
        fs::write(dir.join(".engine-manifest.json"), old_manifest.to_string()).unwrap();

        ensure_vault_runtime_in_dir(&dir).unwrap();

        let manifest_raw = fs::read_to_string(dir.join(".engine-manifest.json")).unwrap();
        let manifest: EngineManifest =
            serde_json::from_str(strip_utf8_bom(&manifest_raw)).unwrap();
        assert_eq!(manifest.version, VAULT_ENGINE_VERSION);

        let agent_raw = fs::read_to_string(dir.join("vault-agent.ps1")).unwrap();
        assert!(agent_raw.contains(
            "$shouldForce = $force -or ($autoLockForceOnIdle -and @($occ.activeProcesses).Count -eq 0)"
        ));
        assert!(VAULT_AGENT_PS1.contains(
            "$shouldForce = $force -or ($autoLockForceOnIdle -and @($occ.activeProcesses).Count -eq 0)"
        ));

        let _ = fs::remove_dir_all(&dir);
    }
}
