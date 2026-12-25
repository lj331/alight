use crate::logger;
use crate::scanner;
use crate::settings;
use crate::util::{strip_utf8_bom, to_wide_null, CREATE_NO_WINDOW};
use crate::SettingsState;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use windows::core::PCWSTR;
use windows::Win32::Globalization::{MultiByteToWideChar, CP_ACP, MULTI_BYTE_TO_WIDE_CHAR_FLAGS};
use windows::Win32::System::Shutdown::LockWorkStation;
use windows::Win32::UI::Input::KeyboardAndMouse::{keybd_event, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP};
use windows::Win32::UI::Shell::{
    SHEmptyRecycleBinW, ShellExecuteW, SHERB_NOCONFIRMATION, SHERB_NOPROGRESSUI, SHERB_NOSOUND,
};
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

struct ActiveShellProcess {
    pid: u32,
    cancelled: Arc<AtomicBool>,
}

#[derive(Default)]
pub struct ShellStreamState {
    active: Mutex<HashMap<String, ActiveShellProcess>>,
}

struct ActiveSearchChild {
    id: u64,
    pid: u32,
    cancelled: Arc<AtomicBool>,
}

#[derive(Default)]
pub struct Tools3000SearchState {
    next_id: AtomicU64,
    file_seq: AtomicU64,
    content_seq: AtomicU64,
    file_child: Mutex<Option<ActiveSearchChild>>,
    content_child: Mutex<Option<ActiveSearchChild>>,
}

impl Tools3000SearchState {
    fn seq_ref(&self, is_content: bool) -> &AtomicU64 {
        if is_content {
            &self.content_seq
        } else {
            &self.file_seq
        }
    }
}

pub fn cancel_tools3000_searches(app: &AppHandle) {
    let Some(state) = app.try_state::<Tools3000SearchState>() else {
        return;
    };
    state.file_seq.fetch_add(1, Ordering::SeqCst);
    state.content_seq.fetch_add(1, Ordering::SeqCst);
    let prev_file = state.file_child.lock().ok().and_then(|mut g| g.take());
    let prev_content = state.content_child.lock().ok().and_then(|mut g| g.take());
    for entry in [prev_file, prev_content].into_iter().flatten() {
        entry.cancelled.store(true, Ordering::SeqCst);
        kill_process_tree_async(entry.pid);
    }
}

pub fn is_tools3000_service_not_ready(stdout: &str, stderr: &str) -> bool {
    let raw = if !stdout.trim().is_empty() {
        stdout.trim()
    } else {
        stderr.trim()
    };
    if let Ok(val) = serde_json::from_str::<Value>(raw) {
        let code = val
            .get("errorCode")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        return matches!(code.as_str(), "service_unavailable" | "service_not_running");
    }
    false
}

pub fn format_tools3000_cli_error(stdout: &str, stderr: &str) -> String {
    let raw = if !stdout.trim().is_empty() {
        stdout.trim()
    } else {
        stderr.trim()
    };
    if let Ok(val) = serde_json::from_str::<Value>(raw) {
        let code = val
            .get("errorCode")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        let err_msg = val
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        return match code.as_str() {
            "external_api_disabled" => {
                "请在 Tools3000 设置 → 搜索中开启外部命令行搜索接口".into()
            }
            "service_unavailable" | "service_not_running" => {
                "Tools3000 搜索服务暂未就绪，请稍后再试".into()
            }
            "index_not_ready" | "indexing" => {
                "Tools3000 本地索引仍在建立中，请稍后再试".into()
            }
            _ if !err_msg.is_empty() => err_msg.to_string(),
            _ => "Tools3000 返回未知错误".into(),
        };
    }
    if !stderr.trim().is_empty() {
        return stderr.trim().to_string();
    }
    if !stdout.trim().is_empty() {
        return stdout.trim().to_string();
    }
    "Tools3000 未返回有效结果".into()
}

fn run_tools3000_cancellable(
    app: &AppHandle,
    is_content: bool,
    exe: &Path,
    args: &[&str],
    timeout: Duration,
) -> Result<ScriptRunResult, String> {
    let state = app.try_state::<Tools3000SearchState>();
    let req_id = state
        .as_ref()
        .map(|s| s.next_id.fetch_add(1, Ordering::SeqCst) + 1)
        .unwrap_or(0);
    let cancelled = Arc::new(AtomicBool::new(false));

    let mut cmd = Command::new(exe);
    cmd.args(args)
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 Tools3000 命令行失败：{e}"))?;
    let pid = child.id();

    if let Some(ref st) = state {
        let slot = if is_content {
            &st.content_child
        } else {
            &st.file_child
        };
        let prev = if let Ok(mut guard) = slot.lock() {
            guard.replace(ActiveSearchChild {
                id: req_id,
                pid,
                cancelled: Arc::clone(&cancelled),
            })
        } else {
            None
        };
        if let Some(old) = prev {
            old.cancelled.store(true, Ordering::SeqCst);
            kill_process_tree_async(old.pid);
        }
    }

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let (out_tx, out_rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut out) = stdout_pipe {
            let _ = out.read_to_end(&mut buf);
        }
        let _ = out_tx.send(buf);
    });

    let (err_tx, err_rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut err) = stderr_pipe {
            let _ = err.read_to_end(&mut buf);
        }
        let _ = err_tx.send(buf);
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        if cancelled.load(Ordering::SeqCst) {
            kill_process_tree(pid);
            let _ = child.wait();
            break Err("__cancelled__".to_string());
        }
        match child.try_wait() {
            Ok(Some(st)) => break Ok(st),
            Ok(None) => {
                if Instant::now() >= deadline {
                    kill_process_tree(pid);
                    let _ = child.wait();
                    break Err(format!("命令执行超时（>{}ms）", timeout.as_millis()));
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            Err(e) => {
                kill_process_tree(pid);
                let _ = child.wait();
                break Err(format!("等待进程退出失败：{e}"));
            }
        }
    };

    if let Some(ref st) = state {
        let slot = if is_content {
            &st.content_child
        } else {
            &st.file_child
        };
        if let Ok(mut guard) = slot.lock() {
            if guard.as_ref().is_some_and(|cur| cur.id == req_id) {
                *guard = None;
            }
        }
    }

    let out_bytes = out_rx
        .recv_timeout(Duration::from_millis(300))
        .unwrap_or_default();
    let err_bytes = err_rx
        .recv_timeout(Duration::from_millis(300))
        .unwrap_or_default();
    let stdout = decode_console_bytes(&out_bytes);
    let stderr = decode_console_bytes(&err_bytes);

    match status {
        Ok(st) => Ok(ScriptRunResult {
            ok: st.success(),
            exit_code: st.code(),
            stdout,
            stderr,
        }),
        Err(msg) => Err(msg),
    }
}

pub fn has_active_shell_streams(app: &AppHandle) -> bool {
    app.try_state::<ShellStreamState>()
        .and_then(|s| s.active.lock().ok().map(|m| !m.is_empty()))
        .unwrap_or(false)
}

fn kill_process_tree(pid: u32) {
    let _ = Command::new("taskkill.exe")
        .args(["/F", "/T", "/PID", &pid.to_string()])
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

fn kill_process_tree_async(pid: u32) {
    std::thread::spawn(move || {
        kill_process_tree(pid);
    });
}

fn decode_acp_to_utf8(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    unsafe {
        let len = MultiByteToWideChar(
            CP_ACP,
            MULTI_BYTE_TO_WIDE_CHAR_FLAGS(0),
            bytes,
            None,
        );
        if len <= 0 {
            return String::from_utf8_lossy(bytes).to_string();
        }
        let mut wide = vec![0u16; len as usize];
        let written = MultiByteToWideChar(
            CP_ACP,
            MULTI_BYTE_TO_WIDE_CHAR_FLAGS(0),
            bytes,
            Some(&mut wide),
        );
        if written <= 0 {
            return String::from_utf8_lossy(bytes).to_string();
        }
        String::from_utf16_lossy(&wide[..written as usize])
    }
}

fn decode_stream_chunk(pending: &mut Vec<u8>, incoming: &[u8], flush_all: bool) -> String {
    pending.extend_from_slice(incoming);
    if pending.is_empty() {
        return String::new();
    }

    match std::str::from_utf8(pending) {
        Ok(valid) => {
            let s = valid.to_string();
            pending.clear();
            s
        }
        Err(err) => {
            let valid_up_to = err.valid_up_to();
            if err.error_len().is_none() && !flush_all {
                // Incomplete multi-byte UTF-8 sequence at chunk boundary; keep tail for next read
                let prefix = std::str::from_utf8(&pending[..valid_up_to])
                    .unwrap_or("")
                    .to_string();
                let tail = pending[valid_up_to..].to_vec();
                *pending = tail;
                prefix
            } else {
                // Mixed or legacy CP936/ACP bytes (e.g. Windows CLI tools on Chinese locale)
                let decoded = if valid_up_to > 0 {
                    let mut s = std::str::from_utf8(&pending[..valid_up_to])
                        .unwrap_or("")
                        .to_string();
                    s.push_str(&decode_acp_to_utf8(&pending[valid_up_to..]));
                    s
                } else {
                    decode_acp_to_utf8(pending)
                };
                pending.clear();
                decoded
            }
        }
    }
}

fn spawn_stream_reader<R: Read + Send + 'static>(
    app: AppHandle,
    run_id: String,
    stream_name: &'static str,
    mut reader: R,
) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut buf = [0u8; 1024];
        let mut pending = Vec::new();
        let mut stripped_bom = false;
        loop {
            match reader.read(&mut buf) {
                Ok(0) => {
                    let tail = decode_stream_chunk(&mut pending, &[], true);
                    if !tail.is_empty() {
                        let out = if !stripped_bom {
                            tail.trim_start_matches('\u{feff}').to_string()
                        } else {
                            tail
                        };
                        if !out.is_empty() {
                            let _ = app.emit(
                                "launcher://shell-output",
                                json!({
                                    "runId": run_id,
                                    "stream": stream_name,
                                    "chunk": out
                                }),
                            );
                        }
                    }
                    break;
                }
                Ok(n) => {
                    let chunk = decode_stream_chunk(&mut pending, &buf[..n], false);
                    if !chunk.is_empty() {
                        let out = if !stripped_bom {
                            stripped_bom = true;
                            chunk.trim_start_matches('\u{feff}').to_string()
                        } else {
                            chunk
                        };
                        if !out.is_empty() {
                            let _ = app.emit(
                                "launcher://shell-output",
                                json!({
                                    "runId": run_id,
                                    "stream": stream_name,
                                    "chunk": out
                                }),
                            );
                        }
                    }
                }
                Err(_) => break,
            }
        }
    })
}

fn decode_console_bytes(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    let decoded = match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => decode_acp_to_utf8(bytes),
    };
    strip_utf8_bom(&decoded).to_string()
}

fn spawn_stream_process(
    app: AppHandle,
    clean_run_id: String,
    mut cmd: Command,
    timeout: Duration,
    state: &ShellStreamState,
) -> Result<(), String> {
    cmd.creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动命令行进程失败：{e}"))?;

    let pid = child.id();
    let cancelled = Arc::new(AtomicBool::new(false));
    let prev = if let Ok(mut map) = state.active.lock() {
        map.insert(
            clean_run_id.clone(),
            ActiveShellProcess {
                pid,
                cancelled: Arc::clone(&cancelled),
            },
        )
    } else {
        None
    };
    if let Some(old) = prev {
        old.cancelled.store(true, Ordering::SeqCst);
        kill_process_tree_async(old.pid);
    }

    let stdout_handle = child
        .stdout
        .take()
        .map(|out| spawn_stream_reader(app.clone(), clean_run_id.clone(), "stdout", out));
    let stderr_handle = child
        .stderr
        .take()
        .map(|err| spawn_stream_reader(app.clone(), clean_run_id.clone(), "stderr", err));

    let started = Instant::now();
    let monitor_app = app.clone();
    let monitor_id = clean_run_id.clone();

    std::thread::spawn(move || {
        let mut timed_out = false;
        let mut exit_code: Option<i32> = None;
        let mut ok = false;

        loop {
            if cancelled.load(Ordering::SeqCst) {
                kill_process_tree(pid);
                let _ = child.wait();
                break;
            }
            match child.try_wait() {
                Ok(Some(st)) => {
                    ok = st.success();
                    exit_code = st.code();
                    break;
                }
                Ok(None) => {
                    if started.elapsed() >= timeout {
                        timed_out = true;
                        kill_process_tree(pid);
                        let _ = child.wait();
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(25));
                }
                Err(_) => {
                    kill_process_tree(pid);
                    let _ = child.wait();
                    break;
                }
            }
        }

        if let Some(h) = stdout_handle {
            let _ = h.join();
        }
        if let Some(h) = stderr_handle {
            let _ = h.join();
        }

        if let Some(st) = monitor_app.try_state::<ShellStreamState>() {
            if let Ok(mut map) = st.active.lock() {
                if map
                    .get(&monitor_id)
                    .is_some_and(|cur| Arc::ptr_eq(&cur.cancelled, &cancelled))
                {
                    map.remove(&monitor_id);
                }
            }
        }

        let is_cancelled = cancelled.load(Ordering::SeqCst);
        let duration_ms = started.elapsed().as_millis() as u64;
        let _ = monitor_app.emit(
            "launcher://shell-exit",
            json!({
                "runId": monitor_id,
                "ok": ok && !is_cancelled && !timed_out,
                "exitCode": exit_code,
                "cancelled": is_cancelled,
                "timedOut": timed_out,
                "durationMs": duration_ms
            }),
        );
    });

    Ok(())
}

pub fn start_shell_stream(
    app: AppHandle,
    run_id: String,
    command: String,
    shell: String,
    working_dir: Option<String>,
    state: &ShellStreamState,
) -> Result<(), String> {
    let trimmed_cmd = command.trim();
    if trimmed_cmd.is_empty() {
        return Err("命令不能为空。".into());
    }
    let clean_run_id = run_id.trim().to_string();
    if clean_run_id.is_empty() {
        return Err("运行 ID 不能为空。".into());
    }

    let norm_shell = match shell.trim().to_ascii_lowercase().as_str() {
        "cmd" => "cmd",
        "wt" => "wt",
        _ => "powershell",
    };

    let valid_dir = working_dir.and_then(|d| {
        let t = d.trim();
        if t.is_empty() {
            None
        } else {
            let p = PathBuf::from(t);
            if p.is_dir() {
                Some(p)
            } else {
                None
            }
        }
    });

    let mut cmd = if norm_shell == "cmd" {
        let mut c = Command::new("cmd.exe");
        let raw = format!("/C chcp 65001 >nul & {trimmed_cmd}");
        c.raw_arg(raw);
        c
    } else {
        let ps_script = format!(
            "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; {trimmed_cmd}"
        );
        let encoded = encode_powershell_utf16le(&ps_script);
        let mut c = Command::new("powershell.exe");
        c.args(["-NoProfile", "-NonInteractive", "-EncodedCommand", &encoded]);
        c
    };

    if let Some(ref dir) = valid_dir {
        cmd.current_dir(dir);
    }

    spawn_stream_process(app, clean_run_id, cmd, Duration::from_secs(120), state)
}

pub fn start_script_stream(
    app: AppHandle,
    run_id: String,
    path: String,
    arg: Option<String>,
    state: &ShellStreamState,
) -> Result<(), String> {
    let clean_run_id = run_id.trim().to_string();
    if clean_run_id.is_empty() {
        return Err("运行 ID 不能为空。".into());
    }
    let script_path = PathBuf::from(path.trim());
    if !script_path.is_file() {
        return Err("未找到目标脚本文件。".into());
    }
    let ext = script_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(ext.as_str(), "ps1" | "bat" | "cmd" | "py") {
        return Err("仅支持执行 .ps1、.bat、.cmd、.py 脚本文件。".into());
    }
    let extra_arg = arg.map(|a| a.trim().to_string()).filter(|a| !a.is_empty());
    let path_str = script_path.to_string_lossy().to_string();

    let mut cmd = match ext.as_str() {
        "ps1" => {
            let mut c = Command::new("powershell.exe");
            c.args([
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                &path_str,
            ]);
            if let Some(a) = &extra_arg {
                c.arg(a);
            }
            c
        }
        "bat" | "cmd" => {
            let safe_arg = match extra_arg.as_deref() {
                Some(a) => Some(sanitize_cmd_arg(a)?),
                None => None,
            };
            let raw = build_cmd_script_raw_arg(&path_str, safe_arg.as_deref(), "/C", true);
            let mut c = Command::new("cmd.exe");
            c.raw_arg(raw);
            c
        }
        "py" => {
            let mut c = Command::new("python");
            c.env("PYTHONUTF8", "1").env("PYTHONIOENCODING", "utf-8");
            c.arg(&path_str);
            if let Some(a) = &extra_arg {
                c.arg(a);
            }
            c
        }
        _ => unreachable!(),
    };

    if let Some(parent) = script_path.parent().filter(|p| p.is_dir()) {
        cmd.current_dir(parent);
    }
    spawn_stream_process(app, clean_run_id, cmd, Duration::from_secs(120), state)
}

pub fn kill_all_shell_streams(app: &AppHandle) {
    let targets: Vec<(u32, Arc<AtomicBool>)> = app
        .try_state::<ShellStreamState>()
        .and_then(|state| {
            state.active.lock().ok().map(|mut map| {
                let items = map
                    .values()
                    .map(|p| (p.pid, Arc::clone(&p.cancelled)))
                    .collect();
                map.clear();
                items
            })
        })
        .unwrap_or_default();
    for (pid, cancelled) in targets {
        cancelled.store(true, Ordering::SeqCst);
        kill_process_tree(pid);
    }
}

pub fn cancel_shell_stream(run_id: &str, state: &ShellStreamState) -> Result<(), String> {
    let target = state
        .active
        .lock()
        .ok()
        .and_then(|map| map.get(run_id.trim()).map(|p| (p.pid, Arc::clone(&p.cancelled))));
    if let Some((pid, cancelled)) = target {
        cancelled.store(true, Ordering::SeqCst);
        kill_process_tree(pid);
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeStatus {
    pub found: bool,
    pub path: String,
    pub detail: String,
    pub icon_data_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgesStatus {
    pub arke: BridgeStatus,
    pub tools3000: BridgeStatus,
    pub argus: BridgeStatus,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptCommandEntry {
    pub id: String,
    pub title: String,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alias: Option<String>,
    pub mode: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub ext: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptRunResult {
    pub ok: bool,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

fn run_with_timeout(
    exe: &Path,
    args: &[&str],
    stdin_data: Option<&[u8]>,
    timeout: Duration,
) -> Result<ScriptRunResult, String> {
    run_with_timeout_in_dir(exe, args, None, stdin_data, None, timeout)
}

fn run_with_timeout_in_dir(
    exe: &Path,
    args: &[&str],
    raw_arg: Option<&str>,
    stdin_data: Option<&[u8]>,
    working_dir: Option<&Path>,
    timeout: Duration,
) -> Result<ScriptRunResult, String> {
    run_with_timeout_in_dir_env(exe, args, raw_arg, stdin_data, working_dir, &[], timeout)
}

fn run_with_timeout_in_dir_env(
    exe: &Path,
    args: &[&str],
    raw_arg: Option<&str>,
    stdin_data: Option<&[u8]>,
    working_dir: Option<&Path>,
    envs: &[(&str, &str)],
    timeout: Duration,
) -> Result<ScriptRunResult, String> {
    let mut cmd = Command::new(exe);
    if let Some(raw) = raw_arg {
        cmd.raw_arg(raw);
    } else {
        cmd.args(args);
    }
    if let Some(dir) = working_dir {
        cmd.current_dir(dir);
    }
    for (k, v) in envs {
        cmd.env(k, v);
    }
    cmd.creation_flags(CREATE_NO_WINDOW)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if stdin_data.is_some() {
        cmd.stdin(Stdio::piped());
    } else {
        cmd.stdin(Stdio::null());
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动外部命令失败（{}）：{e}", exe.display()))?;

    if let Some(bytes) = stdin_data {
        if let Some(mut stdin) = child.stdin.take() {
            let payload = bytes.to_vec();
            std::thread::spawn(move || {
                let _ = stdin.write_all(&payload);
                let _ = stdin.flush();
            });
        }
    }

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let (out_tx, out_rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut out) = stdout_pipe {
            let _ = out.read_to_end(&mut buf);
        }
        let _ = out_tx.send(buf);
    });

    let (err_tx, err_rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut err) = stderr_pipe {
            let _ = err.read_to_end(&mut buf);
        }
        let _ = err_tx.send(buf);
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break Ok(st),
            Ok(None) => {
                if Instant::now() >= deadline {
                    kill_process_tree(child.id());
                    let _ = child.wait();
                    break Err(format!("命令执行超时（>{}ms）", timeout.as_millis()));
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            Err(e) => {
                kill_process_tree(child.id());
                let _ = child.wait();
                break Err(format!("等待进程退出失败：{e}"));
            }
        }
    };

    let out_bytes = out_rx
        .recv_timeout(Duration::from_millis(300))
        .unwrap_or_default();
    let err_bytes = err_rx
        .recv_timeout(Duration::from_millis(300))
        .unwrap_or_default();
    let stdout = decode_console_bytes(&out_bytes);
    let stderr = decode_console_bytes(&err_bytes);

    match status {
        Ok(st) => Ok(ScriptRunResult {
            ok: st.success(),
            exit_code: st.code(),
            stdout,
            stderr,
        }),
        Err(msg) => Err(msg),
    }
}

fn read_binary_override(app: &AppHandle, module_id: &str) -> Option<String> {
    let state = app.try_state::<SettingsState>()?;
    let settings = state.settings.read().ok()?;
    let val = settings
        .modules
        .get(module_id)?
        .config
        .get("binaryPath")?
        .as_str()?
        .trim();
    if val.is_empty() {
        None
    } else {
        Some(val.to_string())
    }
}

fn resolve_binary_path(app: &AppHandle, module_id: &str, candidates: &[PathBuf]) -> Option<PathBuf> {
    if let Some(ov) = read_binary_override(app, module_id) {
        let p = PathBuf::from(&ov);
        if p.is_file() {
            return Some(p);
        }
    }
    candidates.iter().find(|p| p.is_file()).cloned()
}

fn arke_candidates() -> Vec<PathBuf> {
    let mut list = vec![PathBuf::from(r"C:\Program Files\Arke\arke.exe")];
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let base = PathBuf::from(local);
        list.push(base.join("Programs").join("Arke").join("arke.exe"));
        list.push(base.join("Arke").join("arke.exe"));
    }
    list
}

fn tools3000_candidates() -> Vec<PathBuf> {
    let mut list = vec![PathBuf::from(r"C:\Program Files\Tools3000\tools3000-cli.exe")];
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let base = PathBuf::from(local);
        list.push(base.join("Tools3000").join("tools3000-cli.exe"));
        list.push(base.join("Programs").join("Tools3000").join("tools3000-cli.exe"));
    }
    list
}

fn argus_candidates() -> Vec<PathBuf> {
    let mut list = vec![PathBuf::from(r"C:\Program Files\Argus\argus.exe")];
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let base = PathBuf::from(local);
        list.push(base.join("Programs").join("Argus").join("argus.exe"));
        list.push(base.join("Argus").join("argus.exe"));
    }
    list
}

fn status_for(
    app: &AppHandle,
    module_id: &str,
    candidates: Vec<PathBuf>,
    label: &str,
    prefer_sibling_exe: Option<&str>,
) -> BridgeStatus {
    let icon_for = |resolved: &Path| -> Option<String> {
        if let Some(sib_name) = prefer_sibling_exe {
            if let Some(sib) = resolved.parent().map(|d| d.join(sib_name)).filter(|p| p.is_file()) {
                if let Some(url) = scanner::extract_exe_icon_data_url(&sib) {
                    return Some(url);
                }
            }
        }
        scanner::extract_exe_icon_data_url(resolved)
    };

    if let Some(ov) = read_binary_override(app, module_id) {
        let p = PathBuf::from(&ov);
        if p.is_file() {
            let icon_data_url = icon_for(&p);
            return BridgeStatus {
                found: true,
                path: p.to_string_lossy().to_string(),
                detail: "使用自定义路径".into(),
                icon_data_url,
            };
        }
        return BridgeStatus {
            found: false,
            path: ov,
            detail: format!("自定义 {label} 路径不存在"),
            icon_data_url: None,
        };
    }
    if let Some(found) = candidates.into_iter().find(|p| p.is_file()) {
        let icon_data_url = icon_for(&found);
        return BridgeStatus {
            found: true,
            path: found.to_string_lossy().to_string(),
            detail: "已自动检测到安装目录".into(),
            icon_data_url,
        };
    }
    BridgeStatus {
        found: false,
        path: String::new(),
        detail: format!("未检测到 {label}，可在下方手动指定路径"),
        icon_data_url: None,
    }
}

pub fn detect_bridges_status(app: &AppHandle) -> BridgesStatus {
    BridgesStatus {
        arke: status_for(app, "bridge-arke", arke_candidates(), "arke.exe", None),
        tools3000: status_for(
            app,
            "bridge-tools3000",
            tools3000_candidates(),
            "tools3000-cli.exe",
            Some("Tools3000.exe"),
        ),
        argus: status_for(app, "bridge-argus", argus_candidates(), "argus.exe", None),
    }
}

pub fn open_arke_ui(app: &AppHandle) -> Result<(), String> {
    let exe = resolve_binary_path(app, "bridge-arke", &arke_candidates())
        .ok_or_else(|| "未检测到 Arke，请在设置中配置路径。".to_string())?;
    scanner::launch_lnk_path(&exe.to_string_lossy())
}

fn arke_api_with_exe(exe: &Path, request: &Value) -> Result<Value, String> {
    let payload = format!("{}\n", serde_json::to_string(request).map_err(|e| format!("序列化 Arke 请求失败：{e}"))?);
    let res = run_with_timeout(
        exe,
        &["--api", "-"],
        Some(payload.as_bytes()),
        Duration::from_millis(2500),
    )?;
    let trimmed = res.stdout.trim();
    if trimmed.is_empty() {
        return Err(if res.stderr.trim().is_empty() {
            "Arke 未返回响应内容。".into()
        } else {
            format!("Arke 执行失败：{}", res.stderr.trim())
        });
    }
    serde_json::from_str::<Value>(trimmed).map_err(|e| {
        format!(
            "解析 Arke JSON 响应失败：{e}（{}）",
            trimmed.chars().take(120).collect::<String>()
        )
    })
}

pub fn arke_api(app: &AppHandle, request: Value) -> Result<Value, String> {
    let exe = resolve_binary_path(app, "bridge-arke", &arke_candidates())
        .ok_or_else(|| "未检测到 Arke，请在设置中配置路径或安装 Arke。".to_string())?;
    arke_api_with_exe(&exe, &request)
}

fn should_open_folder_with_arke(app: &AppHandle) -> bool {
    let Some(state) = app.try_state::<SettingsState>() else {
        return true;
    };
    let Ok(settings) = state.settings.read() else {
        return true;
    };
    let mod_enabled = settings
        .modules
        .get("bridge-arke")
        .map(|m| m.enabled)
        .unwrap_or(true);
    if !mod_enabled {
        return false;
    }
    settings
        .modules
        .get("mod-app-launcher")
        .and_then(|m| m.config.get("openFolderWithArke"))
        .and_then(|v| v.as_bool())
        .unwrap_or(true)
}

pub fn open_in_arke_or_explorer(
    app: &AppHandle,
    path: String,
    select_file: bool,
) -> Result<(), String> {
    let input_path = PathBuf::from(path.trim());
    let resolved = if input_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("lnk"))
        .unwrap_or(false)
    {
        scanner::resolve_lnk_target(&input_path).unwrap_or(input_path)
    } else {
        input_path
    };

    if should_open_folder_with_arke(app) {
        if let Some(arke_exe) = resolve_binary_path(app, "bridge-arke", &arke_candidates()) {
            let arke_req = if select_file && !resolved.is_dir() {
                if let (Some(parent), Some(name)) = (resolved.parent(), resolved.file_name()) {
                    Some(json!({
                        "v": 1,
                        "cmd": "open",
                        "path": parent.to_string_lossy(),
                        "select": [name.to_string_lossy()]
                    }))
                } else {
                    None
                }
            } else {
                let dir = if resolved.is_dir() {
                    resolved.as_path()
                } else {
                    resolved.parent().unwrap_or(resolved.as_path())
                };
                Some(json!({
                    "v": 1,
                    "cmd": "open",
                    "path": dir.to_string_lossy()
                }))
            };

            if let Some(req) = arke_req {
                match arke_api_with_exe(&arke_exe, &req) {
                    Ok(_) => return Ok(()),
                    Err(e) => {
                        logger::warn("bridge", &format!("Arke open failed, falling back to explorer: {e}"));
                    }
                }
            }
        }
    }

    if select_file && resolved.exists() && !resolved.is_dir() {
        Command::new("explorer.exe")
            .arg(format!("/select,{}", resolved.display()))
            .spawn()
            .map_err(|e| format!("打开资源管理器失败：{e}"))?;
        return Ok(());
    }

    let dir = if resolved.is_dir() {
        resolved.as_path()
    } else {
        resolved.parent().unwrap_or(resolved.as_path())
    };
    scanner::open_path_in_explorer(dir)
}

pub fn tools3000_todo(app: &AppHandle, args: Vec<String>) -> Result<Value, String> {
    let exe = resolve_binary_path(app, "bridge-tools3000", &tools3000_candidates())
        .ok_or_else(|| "未检测到 Tools3000 CLI，请在设置中配置路径。".to_string())?;
    let mut full_args: Vec<String> = vec!["todo".into(), "--json".into()];
    full_args.extend(args);
    let refs: Vec<&str> = full_args.iter().map(|s| s.as_str()).collect();
    let res = run_with_timeout(&exe, &refs, None, Duration::from_millis(2500))?;
    if !res.ok {
        let detail = if !res.stderr.trim().is_empty() {
            res.stderr.trim().to_string()
        } else if !res.stdout.trim().is_empty() {
            res.stdout.trim().to_string()
        } else {
            format!("退出码 {:?}", res.exit_code)
        };
        return Err(format!("Tools3000 待办执行失败：{detail}"));
    }
    let trimmed = res.stdout.trim();
    if trimmed.is_empty() {
        return Ok(json!({ "ok": true }));
    }
    serde_json::from_str::<Value>(trimmed).map_err(|e| format!("解析 Tools3000 响应失败：{e}"))
}

pub fn tools3000_status(app: &AppHandle) -> Result<Value, String> {
    let exe = resolve_binary_path(app, "bridge-tools3000", &tools3000_candidates())
        .ok_or_else(|| "未检测到 Tools3000 CLI，请在设置中配置路径。".to_string())?;
    let args = ["status", "--no-start", "--json"];
    let res = run_with_timeout(&exe, &args, None, Duration::from_millis(2000))?;
    let trimmed = res.stdout.trim();
    if trimmed.is_empty() {
        return Err(if !res.stderr.trim().is_empty() {
            format!("Tools3000 状态查询失败：{}", res.stderr.trim())
        } else {
            "Tools3000 状态查询未返回内容".into()
        });
    }
    serde_json::from_str::<Value>(trimmed).map_err(|e| format!("解析 Tools3000 状态失败：{e}"))
}

fn run_tools3000_search_with_autostart(
    app: &AppHandle,
    is_content: bool,
    exe: &Path,
    args: &[&str],
    timeout: Duration,
) -> Result<Value, String> {
    let my_seq = app
        .try_state::<Tools3000SearchState>()
        .map(|st| st.seq_ref(is_content).fetch_add(1, Ordering::SeqCst) + 1);
    let is_superseded = || -> bool {
        let Some(expected) = my_seq else {
            return false;
        };
        app.try_state::<Tools3000SearchState>()
            .map(|st| st.seq_ref(is_content).load(Ordering::SeqCst) != expected)
            .unwrap_or(false)
    };

    let run_once = || -> Result<(ScriptRunResult, Option<Value>), String> {
        if is_superseded() {
            return Err("__cancelled__".into());
        }
        let res = run_tools3000_cancellable(app, is_content, exe, args, timeout)?;
        let trimmed = res.stdout.trim();
        let parsed = if trimmed.is_empty() {
            None
        } else {
            serde_json::from_str::<Value>(trimmed).ok()
        };
        Ok((res, parsed))
    };

    let (res, parsed) = run_once()?;
    let failed = !res.ok
        || parsed
            .as_ref()
            .and_then(|v| v.get("success"))
            .and_then(|v| v.as_bool())
            == Some(false);

    if failed && is_tools3000_service_not_ready(&res.stdout, &res.stderr) {
        if is_superseded() {
            return Err("__cancelled__".into());
        }
        // Wake Tools3000 on-demand search service, cancellable if user keeps typing or hides window
        match run_tools3000_cancellable(
            app,
            is_content,
            exe,
            &["status", "--start", "--json"],
            Duration::from_millis(5000),
        ) {
            Ok(_) => {}
            Err(e) if e == "__cancelled__" => return Err(e),
            Err(e) => {
                logger::warn("bridge", &format!("tools3000 auto-start failed: {e}"));
            }
        }

        // Wait up to 600ms in small slices so we respond immediately if user cancels
        for _ in 0..20 {
            if is_superseded() {
                return Err("__cancelled__".into());
            }
            let slot_cancelled = app
                .try_state::<Tools3000SearchState>()
                .and_then(|st| {
                    let slot = if is_content {
                        &st.content_child
                    } else {
                        &st.file_child
                    };
                    slot.lock()
                        .ok()
                        .map(|g| g.as_ref().is_some_and(|c| c.cancelled.load(Ordering::SeqCst)))
                })
                .unwrap_or(false);
            if slot_cancelled {
                return Err("__cancelled__".into());
            }
            std::thread::sleep(Duration::from_millis(30));
        }

        if is_superseded() {
            return Err("__cancelled__".into());
        }
        let (retry_res, retry_parsed) = run_once()?;
        let retry_failed = !retry_res.ok
            || retry_parsed
                .as_ref()
                .and_then(|v| v.get("success"))
                .and_then(|v| v.as_bool())
                == Some(false);
        if retry_failed {
            if is_tools3000_service_not_ready(&retry_res.stdout, &retry_res.stderr) {
                return Err("Tools3000 搜索服务正在启动中，请按 Enter 重试".into());
            }
            return Err(format_tools3000_cli_error(
                &retry_res.stdout,
                &retry_res.stderr,
            ));
        }
        let trimmed = retry_res.stdout.trim();
        if trimmed.is_empty() {
            return Ok(json!({ "results": [] }));
        }
        return retry_parsed
            .ok_or_else(|| "解析 Tools3000 搜索结果失败".into());
    }

    if !res.ok {
        return Err(format_tools3000_cli_error(&res.stdout, &res.stderr));
    }
    let trimmed = res.stdout.trim();
    if trimmed.is_empty() {
        return Ok(json!({ "results": [] }));
    }
    let val = parsed.ok_or_else(|| "解析 Tools3000 搜索结果失败".to_string())?;
    if val.get("success").and_then(|v| v.as_bool()) == Some(false) {
        return Err(format_tools3000_cli_error(trimmed, &res.stderr));
    }
    Ok(val)
}

pub fn tools3000_file_search(
    app: &AppHandle,
    query: String,
    limit: Option<u32>,
    both: Option<bool>,
) -> Result<Value, String> {
    let exe = resolve_binary_path(app, "bridge-tools3000", &tools3000_candidates())
        .ok_or_else(|| "未检测到 Tools3000 CLI，请在设置中配置路径。".to_string())?;
    let lim = limit.unwrap_or(25).clamp(1, 50).to_string();
    let q = query.trim().to_string();
    let mut args = vec!["search", &q, "--limit", &lim];
    if both == Some(true) {
        args.push("--both");
    }
    args.push("--json");
    run_tools3000_search_with_autostart(app, false, &exe, &args, Duration::from_millis(6000))
}

pub fn tools3000_content_search(
    app: &AppHandle,
    query: String,
    limit: Option<u32>,
) -> Result<Value, String> {
    let exe = resolve_binary_path(app, "bridge-tools3000", &tools3000_candidates())
        .ok_or_else(|| "未检测到 Tools3000 CLI，请在设置中配置路径。".to_string())?;
    let lim = limit.unwrap_or(10).clamp(1, 50).to_string();
    let args = [
        "content",
        query.trim(),
        "--limit",
        &lim,
        "--max-snippet-chars",
        "160",
        "--json",
    ];
    run_tools3000_search_with_autostart(app, true, &exe, &args, Duration::from_millis(15000))
}

pub fn argus_mcp_call(
    app: &AppHandle,
    tool_name: String,
    arguments: Value,
) -> Result<Value, String> {
    let exe = resolve_binary_path(app, "bridge-argus", &argus_candidates())
        .ok_or_else(|| "未检测到 Argus，请在设置中配置路径。".to_string())?;

    let mut child = Command::new(&exe)
        .arg("--mcp")
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("启动 Argus MCP 桥接失败：{e}"))?;

    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "无法打开 Argus MCP 标准输入。".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法打开 Argus MCP 标准输出。".to_string())?;
    let stderr = child.stderr.take();

    let (err_tx, err_rx) = mpsc::channel::<String>();
    std::thread::spawn(move || {
        let mut buf = String::new();
        if let Some(mut s) = stderr {
            let _ = s.read_to_string(&mut buf);
        }
        let _ = err_tx.send(buf);
    });

    let (line_tx, line_rx) = mpsc::channel::<Option<String>>();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            match line {
                Ok(l) => {
                    if line_tx.send(Some(l)).is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        let _ = line_tx.send(None);
    });

    let init_req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": { "name": "alight", "version": env!("CARGO_PKG_VERSION") }
        }
    });
    let init_notif = json!({
        "jsonrpc": "2.0",
        "method": "notifications/initialized"
    });
    let call_req = json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/call",
        "params": {
            "name": tool_name,
            "arguments": arguments
        }
    });

    let write_res = (|| -> std::io::Result<()> {
        writeln!(stdin, "{}", init_req)?;
        writeln!(stdin, "{}", init_notif)?;
        writeln!(stdin, "{}", call_req)?;
        stdin.flush()?;
        Ok(())
    })();

    if let Err(e) = write_res {
        let _ = child.kill();
        let _ = child.wait();
        return Err(format!("写入 Argus MCP 请求失败：{e}"));
    }

    let deadline = Instant::now() + Duration::from_millis(2500);
    let mut target_response: Option<Value> = None;

    loop {
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        let remaining = deadline.saturating_duration_since(now);
        match line_rx.recv_timeout(remaining) {
            Ok(Some(line)) => {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                    if val.get("id").and_then(|v| v.as_i64()) == Some(2) {
                        target_response = Some(val);
                        break;
                    }
                }
            }
            Ok(None) | Err(_) => break,
        }
    }

    drop(stdin);
    let _ = child.kill();
    let _ = child.wait();

    let Some(resp) = target_response else {
        let err_out = err_rx.recv_timeout(Duration::from_millis(80)).unwrap_or_default();
        let lower = err_out.to_ascii_lowercase();
        if lower.contains("disabled") || lower.contains("ai") || lower.contains("connect") || lower.contains("refused") {
            return Err("Argus 未运行或未开启 AI/MCP 访问，请先启动 Argus 并在设置中开启 MCP 访问。".into());
        }
        return Err("连接 Argus 超时或未响应，请确认 Argus 已启动且已开启 AI/MCP 访问。".into());
    };

    if let Some(err_obj) = resp.get("error") {
        let msg = err_obj
            .get("message")
            .and_then(|m| m.as_str())
            .unwrap_or("未知 MCP 错误");
        let lower = msg.to_ascii_lowercase();
        if lower.contains("disabled") || lower.contains("not running") || lower.contains("connect") {
            return Err(format!(
                "Argus 未运行或未开启 AI/MCP 访问：{msg}"
            ));
        }
        return Err(format!("Argus MCP 调用失败：{msg}"));
    }

    let result = resp.get("result").cloned().unwrap_or(Value::Null);
    if result.get("isError").and_then(|v| v.as_bool()) == Some(true) {
        let text = result
            .get("content")
            .and_then(|c| c.as_array())
            .and_then(|arr| arr.first())
            .and_then(|item| item.get("text"))
            .and_then(|t| t.as_str())
            .unwrap_or("Argus 工具返回错误");
        return Err(format!("Argus 返回错误：{text}"));
    }

    if let Some(text) = result
        .get("content")
        .and_then(|c| c.as_array())
        .and_then(|arr| arr.first())
        .and_then(|item| item.get("text"))
        .and_then(|t| t.as_str())
    {
        if let Ok(parsed) = serde_json::from_str::<Value>(text) {
            return Ok(parsed);
        }
    }

    Ok(result)
}

pub fn open_argus_ui(app: &AppHandle) -> Result<(), String> {
    let exe = resolve_binary_path(app, "bridge-argus", &argus_candidates())
        .ok_or_else(|| "未检测到 Argus，请在设置中配置路径。".to_string())?;
    Command::new(&exe)
        .spawn()
        .map_err(|e| format!("打开 Argus 主界面失败：{e}"))?;
    Ok(())
}

pub fn run_system_action(app: &AppHandle, action_id: &str) -> Result<String, String> {
    match action_id {
        "lock" => {
            unsafe {
                LockWorkStation().map_err(|e| format!("锁定电脑失败：{e}"))?;
            }
            Ok("已锁定电脑".into())
        }
        "sleep" => {
            Command::new("rundll32.exe")
                .args(["powrprof.dll,SetSuspendState", "0,1,0"])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| format!("触发系统睡眠失败：{e}"))?;
            Ok("正在进入睡眠".into())
        }
        "trash" => {
            unsafe {
                // Note: SHEmptyRecycleBinW returns E_UNEXPECTED when bin is already empty
                let _ = SHEmptyRecycleBinW(
                    None,
                    None,
                    SHERB_NOCONFIRMATION | SHERB_NOPROGRESSUI | SHERB_NOSOUND,
                );
            }
            Ok("已清空回收站".into())
        }
        "mute" => {
            unsafe {
                const VK_VOLUME_MUTE: u8 = 0xAD;
                keybd_event(VK_VOLUME_MUTE, 0, KEYBD_EVENT_FLAGS(0), 0);
                keybd_event(VK_VOLUME_MUTE, 0, KEYEVENTF_KEYUP, 0);
            }
            Ok("已切换系统静音".into())
        }
        "logs" => {
            let dir = logger::log_dir().ok_or_else(|| "日志目录尚未初始化。".to_string())?;
            scanner::open_path_in_explorer(&dir)?;
            Ok("已打开日志目录".into())
        }
        "config" => {
            let dir = settings::config_dir(app)?;
            scanner::open_path_in_explorer(&dir)?;
            Ok("已打开配置目录".into())
        }
        other => Err(format!("未知系统动作：{other}")),
    }
}

fn parse_script_metadata(path: &Path) -> ScriptCommandEntry {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("未命名脚本")
        .to_string();

    let mut title = stem.clone();
    let mut alias: Option<String> = None;
    let mut mode = "output".to_string();
    let mut description: Option<String> = None;

    if let Ok(bytes) = fs::read(path) {
        let raw = String::from_utf8_lossy(&bytes);
        for line in raw.trim_start_matches('\u{feff}').lines().take(20) {
            let trimmed = line.trim();
            let comment_body = if let Some(rest) = trimmed.strip_prefix('#') {
                rest.trim()
            } else if let Some(rest) = trimmed.strip_prefix("::") {
                rest.trim()
            } else if trimmed.len() >= 3 && trimmed[..3].eq_ignore_ascii_case("rem") {
                let after = &trimmed[3..];
                if after.is_empty() || after.starts_with(char::is_whitespace) {
                    after.trim()
                } else {
                    continue;
                }
            } else {
                continue;
            };

            if let Some(val) = comment_body.strip_prefix("@title") {
                let v = val.trim().trim_start_matches(':').trim();
                if !v.is_empty() {
                    title = v.to_string();
                }
            } else if let Some(val) = comment_body.strip_prefix("@alias") {
                let v = val.trim().trim_start_matches(':').trim();
                if !v.is_empty() {
                    alias = Some(v.to_string());
                }
            } else if let Some(val) = comment_body.strip_prefix("@mode") {
                let v = val.trim().trim_start_matches(':').trim().to_ascii_lowercase();
                if matches!(v.as_str(), "silent" | "output" | "terminal") {
                    mode = v;
                }
            } else if let Some(val) = comment_body.strip_prefix("@description") {
                let v = val.trim().trim_start_matches(':').trim();
                if !v.is_empty() {
                    description = Some(v.to_string());
                }
            }
        }
    }

    let path_str = path.to_string_lossy().to_string();
    ScriptCommandEntry {
        id: format!("script:{}", path_str.to_lowercase()),
        title,
        path: path_str,
        alias,
        mode,
        description,
        ext,
    }
}

pub fn scan_script_commands(app: &AppHandle) -> Vec<ScriptCommandEntry> {
    let mut dirs = Vec::new();
    if let Ok(default_dir) = settings::scripts_dir(app) {
        dirs.push(default_dir);
    }
    if let Some(state) = app.try_state::<SettingsState>() {
        if let Ok(s) = state.settings.read() {
            if let Some(arr) = s
                .modules
                .get("mod-script-commands")
                .and_then(|m| m.config.get("scriptDirs"))
                .and_then(|v| v.as_array())
            {
                for item in arr {
                    if let Some(dir_str) = item.as_str() {
                        let trimmed = dir_str.trim();
                        if !trimmed.is_empty() {
                            dirs.push(PathBuf::from(trimmed));
                        }
                    }
                }
            }
        }
    }

    let mut seen = HashSet::new();
    let mut scripts = Vec::new();

    for dir in dirs {
        if !dir.is_dir() {
            continue;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
                .unwrap_or_default();
            if !matches!(ext.as_str(), "ps1" | "bat" | "cmd" | "py") {
                continue;
            }
            let key = p.to_string_lossy().to_ascii_lowercase();
            if !seen.insert(key) {
                continue;
            }
            scripts.push(parse_script_metadata(&p));
        }
    }

    scripts.sort_by(|a, b| a.title.to_lowercase().cmp(&b.title.to_lowercase()));
    scripts
}

fn sanitize_cmd_arg(arg: &str) -> Result<String, String> {
    let trimmed = arg.trim();
    if trimmed.contains(['\r', '\n']) {
        return Err("脚本参数不能包含换行符。".into());
    }
    if trimmed.chars().any(|c| matches!(c, '&' | '|' | '<' | '>' | '^' | '%')) {
        return Err("为防止命令注入，.bat/.cmd 脚本参数不能包含 & | < > ^ % 等 shell 元字符。".into());
    }
    Ok(trimmed.to_string())
}

fn build_cmd_script_raw_arg(
    path_str: &str,
    extra_arg: Option<&str>,
    switch: &str,
    utf8_prefix: bool,
) -> String {
    let inner = match extra_arg.map(str::trim).filter(|a| !a.is_empty()) {
        Some(a) => format!("\"{path_str}\" {a}"),
        None => format!("\"{path_str}\""),
    };
    if utf8_prefix {
        format!("{switch} \"chcp 65001 >nul & {inner}\"")
    } else {
        format!("{switch} \"{inner}\"")
    }
}

pub fn run_script_command(
    path: String,
    arg: Option<String>,
    mode: Option<String>,
) -> Result<ScriptRunResult, String> {
    let script_path = PathBuf::from(path.trim());
    if !script_path.is_file() {
        return Err("未找到目标脚本文件。".into());
    }
    let ext = script_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(ext.as_str(), "ps1" | "bat" | "cmd" | "py") {
        return Err("仅支持执行 .ps1、.bat、.cmd、.py 脚本文件。".into());
    }

    let effective_mode = mode
        .map(|m| m.trim().to_ascii_lowercase())
        .filter(|m| matches!(m.as_str(), "silent" | "output" | "terminal"))
        .unwrap_or_else(|| parse_script_metadata(&script_path).mode);

    let extra_arg = arg.map(|a| a.trim().to_string()).filter(|a| !a.is_empty());
    let path_str = script_path.to_string_lossy().to_string();

    if effective_mode == "terminal" {
        match ext.as_str() {
            "ps1" => {
                let mut cmd = Command::new("powershell.exe");
                cmd.args([
                    "-NoExit",
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                    &path_str,
                ]);
                if let Some(a) = &extra_arg {
                    cmd.arg(a);
                }
                cmd.spawn().map_err(|e| format!("启动终端窗口失败：{e}"))?;
            }
            "bat" | "cmd" => {
                let safe_arg = match extra_arg.as_deref() {
                    Some(a) => Some(sanitize_cmd_arg(a)?),
                    None => None,
                };
                let raw = build_cmd_script_raw_arg(&path_str, safe_arg.as_deref(), "/K", false);
                let mut cmd = Command::new("cmd.exe");
                cmd.raw_arg(raw);
                cmd.spawn().map_err(|e| format!("启动命令提示符失败：{e}"))?;
            }
            "py" => {
                let mut cmd = Command::new("cmd.exe");
                cmd.args(["/K", "python", &path_str]);
                if let Some(a) = &extra_arg {
                    let safe_arg = sanitize_cmd_arg(a)?;
                    cmd.arg(safe_arg);
                }
                cmd.spawn().map_err(|e| format!("启动 Python 终端失败：{e}"))?;
            }
            _ => unreachable!(),
        }
        return Ok(ScriptRunResult {
            ok: true,
            exit_code: Some(0),
            stdout: "已在终端窗口中启动脚本".into(),
            stderr: String::new(),
        });
    }

    let timeout = Duration::from_secs(15);
    match ext.as_str() {
        "ps1" => {
            let mut args = vec![
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                &path_str,
            ];
            if let Some(a) = extra_arg.as_deref() {
                args.push(a);
            }
            run_with_timeout(Path::new("powershell.exe"), &args, None, timeout)
        }
        "bat" | "cmd" => {
            let safe_arg = match extra_arg.as_deref() {
                Some(a) => Some(sanitize_cmd_arg(a)?),
                None => None,
            };
            let raw = build_cmd_script_raw_arg(&path_str, safe_arg.as_deref(), "/C", true);
            run_with_timeout_in_dir(Path::new("cmd.exe"), &[], Some(&raw), None, None, timeout)
        }
        "py" => {
            let mut args = vec![path_str.as_str()];
            if let Some(a) = extra_arg.as_deref() {
                args.push(a);
            }
            run_with_timeout_in_dir_env(
                Path::new("python"),
                &args,
                None,
                None,
                None,
                &[("PYTHONUTF8", "1"), ("PYTHONIOENCODING", "utf-8")],
                timeout,
            )
        }
        _ => unreachable!(),
    }
}

pub(crate) fn encode_powershell_utf16le(script: &str) -> String {
    let bytes: Vec<u8> = script
        .encode_utf16()
        .flat_map(|unit| unit.to_le_bytes())
        .collect();
    BASE64.encode(&bytes)
}

fn detect_wt_exe() -> Option<PathBuf> {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let candidate = PathBuf::from(local)
            .join("Microsoft")
            .join("WindowsApps")
            .join("wt.exe");
        if fs::symlink_metadata(&candidate).is_ok() {
            return Some(candidate);
        }
    }
    let output = Command::new("where.exe")
        .arg("wt")
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let first = String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())?
        .to_string();
    let p = PathBuf::from(first);
    if fs::symlink_metadata(&p).is_ok() {
        Some(p)
    } else {
        None
    }
}

pub fn run_shell_command(
    command: String,
    shell: String,
    mode: String,
    working_dir: Option<String>,
) -> Result<ScriptRunResult, String> {
    let trimmed_cmd = command.trim();
    if trimmed_cmd.is_empty() {
        return Err("命令不能为空。".into());
    }

    let norm_shell = match shell.trim().to_ascii_lowercase().as_str() {
        "cmd" => "cmd",
        "wt" => "wt",
        _ => "powershell",
    };
    let norm_mode = match mode.trim().to_ascii_lowercase().as_str() {
        "terminal" => "terminal",
        "admin" => "admin",
        _ => "output",
    };

    let valid_dir = working_dir.and_then(|d| {
        let t = d.trim();
        if t.is_empty() {
            None
        } else {
            let p = PathBuf::from(t);
            if p.is_dir() {
                Some(p)
            } else {
                None
            }
        }
    });

    match norm_mode {
        "output" => {
            let timeout = Duration::from_secs(15);
            if norm_shell == "cmd" {
                let raw = format!("/C chcp 65001 >nul & {trimmed_cmd}");
                run_with_timeout_in_dir(
                    Path::new("cmd.exe"),
                    &[],
                    Some(&raw),
                    None,
                    valid_dir.as_deref(),
                    timeout,
                )
            } else {
                let ps_script = format!(
                    "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; {trimmed_cmd}"
                );
                let encoded = encode_powershell_utf16le(&ps_script);
                run_with_timeout_in_dir(
                    Path::new("powershell.exe"),
                    &["-NoProfile", "-NonInteractive", "-EncodedCommand", &encoded],
                    None,
                    None,
                    valid_dir.as_deref(),
                    timeout,
                )
            }
        }
        "terminal" => {
            if norm_shell == "cmd" {
                let mut cmd = Command::new("cmd.exe");
                cmd.raw_arg(format!("/K {trimmed_cmd}"));
                if let Some(ref d) = valid_dir {
                    cmd.current_dir(d);
                }
                cmd.spawn().map_err(|e| format!("启动 CMD 终端失败：{e}"))?;
            } else if norm_shell == "wt" {
                if let Some(wt_exe) = detect_wt_exe() {
                    let dir_target = valid_dir
                        .clone()
                        .or_else(|| {
                            std::env::var("USERPROFILE")
                                .ok()
                                .map(PathBuf::from)
                                .filter(|p| p.is_dir())
                        })
                        .unwrap_or_else(|| PathBuf::from(r"C:\"));
                    let encoded = encode_powershell_utf16le(trimmed_cmd);
                    Command::new(&wt_exe)
                        .arg("new-tab")
                        .arg("-d")
                        .arg(&dir_target)
                        .arg("powershell.exe")
                        .arg("-NoExit")
                        .arg("-EncodedCommand")
                        .arg(&encoded)
                        .spawn()
                        .map_err(|e| format!("启动 Windows Terminal 失败：{e}"))?;
                } else {
                    let encoded = encode_powershell_utf16le(trimmed_cmd);
                    let mut cmd = Command::new("powershell.exe");
                    cmd.args(["-NoExit", "-EncodedCommand", &encoded]);
                    if let Some(ref d) = valid_dir {
                        cmd.current_dir(d);
                    }
                    cmd.spawn()
                        .map_err(|e| format!("启动 PowerShell 终端失败：{e}"))?;
                }
            } else {
                let encoded = encode_powershell_utf16le(trimmed_cmd);
                let mut cmd = Command::new("powershell.exe");
                cmd.args(["-NoExit", "-EncodedCommand", &encoded]);
                if let Some(ref d) = valid_dir {
                    cmd.current_dir(d);
                }
                cmd.spawn()
                    .map_err(|e| format!("启动 PowerShell 终端失败：{e}"))?;
            }

            Ok(ScriptRunResult {
                ok: true,
                exit_code: Some(0),
                stdout: String::new(),
                stderr: String::new(),
            })
        }
        "admin" => {
            let (exe, params) = if norm_shell == "cmd" {
                ("cmd.exe", format!("/K {trimmed_cmd}"))
            } else {
                let encoded = encode_powershell_utf16le(trimmed_cmd);
                (
                    "powershell.exe",
                    format!("-NoExit -EncodedCommand {encoded}"),
                )
            };

            let wide_verb = to_wide_null("runas");
            let wide_file = to_wide_null(exe);
            let wide_params = to_wide_null(&params);
            let wide_dir = valid_dir
                .as_ref()
                .map(|d| to_wide_null(&d.to_string_lossy()));
            let dir_ptr = wide_dir
                .as_ref()
                .map(|w| PCWSTR(w.as_ptr()))
                .unwrap_or(PCWSTR::null());

            let ret = unsafe {
                ShellExecuteW(
                    None,
                    PCWSTR(wide_verb.as_ptr()),
                    PCWSTR(wide_file.as_ptr()),
                    PCWSTR(wide_params.as_ptr()),
                    dir_ptr,
                    SW_SHOWNORMAL,
                )
            };
            if (ret.0 as isize) <= 32 {
                return Err(format!(
                    "以管理员身份启动终端失败（错误码 {}）。",
                    ret.0 as isize
                ));
            }

            Ok(ScriptRunResult {
                ok: true,
                exit_code: Some(0),
                stdout: String::new(),
                stderr: String::new(),
            })
        }
        _ => unreachable!(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_powershell_utf16le_correctly() {
        let b64 = encode_powershell_utf16le("Write-Output '你好'");
        let bytes = BASE64.decode(b64).unwrap();
        let units: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        assert_eq!(String::from_utf16(&units).unwrap(), "Write-Output '你好'");
    }

    #[test]
    fn stream_decoder_preserves_split_utf8_sequences() {
        let text = "中文实时流式输出";
        let raw = text.as_bytes();
        let mut pending = Vec::new();
        let part1 = decode_stream_chunk(&mut pending, &raw[..5], false);
        let part2 = decode_stream_chunk(&mut pending, &raw[5..], true);
        assert_eq!(format!("{part1}{part2}"), text);
    }

    #[test]
    fn cmd_script_raw_arg_preserves_spaces_and_utf8_prefix() {
        assert_eq!(
            build_cmd_script_raw_arg(r"C:\My Scripts\hello world.bat", None, "/K", false),
            r#"/K ""C:\My Scripts\hello world.bat"""#
        );
        assert_eq!(
            build_cmd_script_raw_arg(
                r"C:\My Scripts\hello world.cmd",
                Some(r#""arg 1" arg2"#),
                "/C",
                true
            ),
            r#"/C "chcp 65001 >nul & "C:\My Scripts\hello world.cmd" "arg 1" arg2""#
        );
    }

    #[test]
    fn run_script_command_bat_with_spaces_and_utf8_output() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("alight bat test {nanos}"));
        fs::create_dir_all(&dir).unwrap();
        let script = dir.join("echo test.bat");
        fs::write(&script, "@echo off\r\necho arg=%~1\r\necho 中文输出正常\r\n").unwrap();

        let res = run_script_command(
            script.to_string_lossy().to_string(),
            Some("\"hello world\"".into()),
            Some("output".into()),
        )
        .unwrap();

        let _ = fs::remove_dir_all(&dir);
        assert!(res.ok, "stderr: {}", res.stderr);
        assert!(res.stdout.contains("arg=hello world"), "stdout: {}", res.stdout);
        assert!(res.stdout.contains("中文输出正常"), "stdout: {}", res.stdout);
    }

    #[test]
    fn sanitize_cmd_arg_blocks_shell_metacharacters() {
        assert_eq!(sanitize_cmd_arg("hello world").unwrap(), "hello world");
        assert!(sanitize_cmd_arg("a & calc.exe").is_err());
        assert!(sanitize_cmd_arg("a | whoami").is_err());
        assert!(sanitize_cmd_arg("a > out.txt").is_err());
        assert!(sanitize_cmd_arg("a\r\nb").is_err());
    }

    #[test]
    fn format_tools3000_cli_error_translates_known_codes() {
        let disabled = r#"{"success":false,"errorCode":"external_api_disabled","error":"External CLI disabled"}"#;
        assert!(format_tools3000_cli_error(disabled, "").contains("外部命令行搜索接口"));

        let not_ready = r#"{"success":false,"errorCode":"index_not_ready","error":"busy"}"#;
        assert!(format_tools3000_cli_error(not_ready, "").contains("仍在建立中"));

        let custom = r#"{"success":false,"errorCode":"other","error":"自定义原因"}"#;
        assert_eq!(format_tools3000_cli_error(custom, ""), "自定义原因");

        assert_eq!(format_tools3000_cli_error("", "连接失败"), "连接失败");
    }
}
