use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Manager};
use windows::Win32::System::SystemInformation::GetLocalTime;

const MAX_LOG_BYTES: u64 = 2 * 1024 * 1024; // 2 MB rotation

static LOG_FILE: OnceLock<Mutex<PathBuf>> = OnceLock::new();
static LOG_DIR: OnceLock<PathBuf> = OnceLock::new();

fn timestamp_now() -> String {
    unsafe {
        let st = GetLocalTime();
        format!(
            "{:04}-{:02}-{:02} {:02}:{:02}:{:02}.{:03}",
            st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond, st.wMilliseconds
        )
    }
}

pub fn init(app: &AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_log_dir()
        .or_else(|_| app.path().app_data_dir().map(|p| p.join("logs")))
        .unwrap_or_else(|_| std::env::temp_dir().join("alight-logs"));
    let _ = fs::create_dir_all(&dir);
    let path = dir.join("alight.log");
    let _ = LOG_DIR.set(dir);
    let _ = LOG_FILE.set(Mutex::new(path.clone()));
    install_panic_hook();
    log(
        "INFO",
        "app",
        &format!(
            "=== Alight v{} started (log: {}) ===",
            env!("CARGO_PKG_VERSION"),
            path.display()
        ),
    );
    path
}

pub fn log_dir() -> Option<PathBuf> {
    LOG_DIR.get().cloned()
}

pub fn log(level: &str, target: &str, msg: &str) {
    let line = format!("[{}] [{}] [{}] {}\n", timestamp_now(), level, target, msg);
    let Some(cell) = LOG_FILE.get() else {
        return;
    };
    let Ok(path) = cell.lock() else {
        return;
    };
    let mut need_bom = !path.exists();
    if let Ok(meta) = fs::metadata(&*path) {
        if meta.len() > MAX_LOG_BYTES {
            let old = path.with_extension("log.old");
            let _ = fs::remove_file(&old);
            let _ = fs::rename(&*path, old);
            need_bom = true;
        } else if meta.len() == 0 {
            need_bom = true;
        }
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&*path) {
        if need_bom {
            let _ = file.write_all(&[0xEF, 0xBB, 0xBF]);
        }
        let _ = file.write_all(line.as_bytes());
    }
}

pub fn info(target: &str, msg: &str) {
    log("INFO", target, msg);
}

pub fn warn(target: &str, msg: &str) {
    log("WARN", target, msg);
}

pub fn error(target: &str, msg: &str) {
    log("ERROR", target, msg);
}

pub fn install_panic_hook() {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |panic_info| {
        let location = panic_info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown".into());
        let payload = if let Some(s) = panic_info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = panic_info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "non-string panic payload".into()
        };
        log("PANIC", "rust", &format!("at {location}: {payload}"));
        prev(panic_info);
    }));
}
