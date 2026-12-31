use crate::bridges::{self, TailremotePeer};
use crate::logger;
use crate::tailremote_hook;
use crate::tailremote_pill::{self, LoadingVisualState, PillVisualState};
use crate::util::atomic_write_str;
use crate::window::{self, ImeSnapshot, SavedViewerBounds};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::ffi::c_void;
use std::fs;
use std::mem::size_of;
use std::net::{TcpStream, ToSocketAddrs};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::window::Color;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::UI::WindowsAndMessaging::{
    GetAncestor, GetCursorPos, GetForegroundWindow, GetWindowRect, IsIconic, SetForegroundWindow,
    GA_ROOT,
};

const DEFAULT_VIEWER_W: f64 = 1280.0;
const DEFAULT_VIEWER_H: f64 = 800.0;
const MIN_VIEWER_W: f64 = 480.0;
const MIN_VIEWER_H: f64 = 320.0;

const OFFLINE_WIN_W: f64 = 520.0;
const OFFLINE_WIN_H: f64 = 340.0;

const PILL_FS_HOTZONE_H: f64 = 10.0;
const PILL_HIDE_DELAY_MS: u64 = 260;
const PILL_DRAG_SUPPRESS_MS: u64 = 180;

const MAX_RECENT_PEERS: usize = 20;
const WAKE_POLL_INTERVAL_SECS: u64 = 2;
const WAKE_TIMEOUT_SECS: u64 = 60;
const IME_RESTORE_DEBOUNCE_MS: u64 = 120;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SavedRecentPeer {
    pub device_id: String,
    pub name: String,
    #[serde(default)]
    pub meta: String,
    pub url: String,
    pub last_connected_at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineInfoPayload {
    pub device_id: String,
    pub name: String,
    pub meta: String,
    pub url: String,
    pub host: String,
    pub port: u16,
    pub error: String,
    pub waking: bool,
    pub is_dark: bool,
}

#[derive(Debug, Clone)]
struct ViewerEntry {
    label: String,
    hwnd: isize,
    name: String,
    meta: String,
    url: String,
    host: String,
    port: u16,
    captured: bool,
    stats_hud: bool,
    muted: bool,
    fullscreen: bool,
    always_on_top: bool,
    loading: bool,
    initial_loaded: bool,
    last_bounds: Option<SavedViewerBounds>,
}

#[derive(Debug, Clone)]
struct OfflineEntry {
    label: String,
    name: String,
    meta: String,
    url: String,
    host: String,
    port: u16,
    error: String,
    wake_cancel: Option<Arc<AtomicBool>>,
}

#[derive(Debug, Default)]
struct ViewerImeGuardState {
    active_devices: HashSet<String>,
    snapshot: Option<ImeSnapshot>,
    enforced_english: bool,
    restore_gen: u64,
}

#[derive(Debug, PartialEq, Eq)]
enum ImeTransition {
    None,
    SwitchToEnglish,
    ScheduleRestore { gen: u64, want_zh: bool },
}

impl ViewerImeGuardState {
    fn on_enter_captured(
        &mut self,
        device_id: &str,
        snapshot: Option<ImeSnapshot>,
    ) -> ImeTransition {
        let was_empty = self.active_devices.is_empty();
        if !self.active_devices.insert(device_id.to_string()) {
            // Idempotent: repeated Focus(true) for the same window must not leak state.
            return ImeTransition::None;
        }
        self.restore_gen = self.restore_gen.wrapping_add(1);
        if was_empty && !self.enforced_english {
            self.snapshot = snapshot;
            self.enforced_english = true;
            return ImeTransition::SwitchToEnglish;
        }
        ImeTransition::None
    }

    fn on_leave_captured(&mut self, device_id: &str) -> ImeTransition {
        if !self.active_devices.remove(device_id) {
            return ImeTransition::None;
        }
        if self.active_devices.is_empty() && self.enforced_english {
            self.restore_gen = self.restore_gen.wrapping_add(1);
            let want_zh = self.snapshot.map(|s| s.was_chinese).unwrap_or(false);
            return ImeTransition::ScheduleRestore {
                gen: self.restore_gen,
                want_zh,
            };
        }
        ImeTransition::None
    }

    fn commit_restore(&mut self, expected_gen: u64) -> Option<bool> {
        if self.active_devices.is_empty()
            && self.restore_gen == expected_gen
            && self.enforced_english
        {
            let want_zh = self.snapshot.map(|s| s.was_chinese).unwrap_or(false);
            self.snapshot = None;
            self.enforced_english = false;
            return Some(want_zh);
        }
        None
    }
}

pub struct TailremoteViewerState {
    viewers: Mutex<HashMap<String, ViewerEntry>>,
    offline_windows: Mutex<HashMap<String, OfflineEntry>>,
    creating_devices: Mutex<HashSet<String>>,
    ime_guard: Mutex<ViewerImeGuardState>,
    pill_watcher_running: AtomicBool,
    pill_suppress_until: Mutex<Option<Instant>>,
    wake_seq: AtomicU64,
}

impl Default for TailremoteViewerState {
    fn default() -> Self {
        Self {
            viewers: Mutex::new(HashMap::new()),
            offline_windows: Mutex::new(HashMap::new()),
            creating_devices: Mutex::new(HashSet::new()),
            ime_guard: Mutex::new(ViewerImeGuardState::default()),
            pill_watcher_running: AtomicBool::new(false),
            pill_suppress_until: Mutex::new(None),
            wake_seq: AtomicU64::new(0),
        }
    }
}

fn unix_now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn recent_peers_path(app: &AppHandle) -> Option<PathBuf> {
    crate::settings::config_dir(app)
        .ok()
        .map(|d| d.join("tailremote-peers.json"))
}

pub fn load_recent_peers(app: &AppHandle) -> Vec<SavedRecentPeer> {
    let Some(path) = recent_peers_path(app) else {
        return Vec::new();
    };
    let Ok(raw) = fs::read_to_string(&path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<SavedRecentPeer>>(crate::util::strip_utf8_bom(&raw))
        .unwrap_or_default()
}

fn save_recent_peers(app: &AppHandle, peers: &[SavedRecentPeer]) {
    let Some(path) = recent_peers_path(app) else {
        return;
    };
    if let Ok(json) = serde_json::to_string_pretty(peers) {
        if let Err(e) = atomic_write_str(&path, &format!("{json}\n")) {
            logger::warn(
                "tailremote-viewer",
                &format!("failed to save recent peers: {e}"),
            );
        }
    }
}

fn upsert_recent_peer_list(
    list: &mut Vec<SavedRecentPeer>,
    name: &str,
    meta: &str,
    url: &str,
    now_secs: u64,
) {
    let trimmed_url = url.trim();
    if trimmed_url.is_empty() {
        return;
    }
    let clean_name = if name.trim().is_empty() {
        trimmed_url
    } else {
        name.trim()
    };
    let device_id = normalize_device_id(clean_name, trimmed_url);
    if let Some(existing) = list
        .iter_mut()
        .find(|p| p.device_id == device_id || p.url.eq_ignore_ascii_case(trimmed_url))
    {
        existing.device_id = device_id;
        existing.name = clean_name.to_string();
        if !meta.trim().is_empty() {
            existing.meta = meta.trim().to_string();
        }
        existing.url = trimmed_url.to_string();
        existing.last_connected_at = now_secs;
    } else {
        list.push(SavedRecentPeer {
            device_id,
            name: clean_name.to_string(),
            meta: meta.trim().to_string(),
            url: trimmed_url.to_string(),
            last_connected_at: now_secs,
        });
    }
    list.sort_by(|a, b| b.last_connected_at.cmp(&a.last_connected_at));
    if list.len() > MAX_RECENT_PEERS {
        list.truncate(MAX_RECENT_PEERS);
    }
}

pub fn record_recent_peer(app: &AppHandle, name: &str, meta: &str, url: &str) {
    let mut list = load_recent_peers(app);
    let before = list.clone();
    upsert_recent_peer_list(&mut list, name, meta, url, unix_now_secs());
    if list != before {
        save_recent_peers(app, &list);
    }
}

pub fn list_offline_recent_peers(
    app: &AppHandle,
    online_peers: &[TailremotePeer],
) -> Vec<TailremotePeer> {
    let recent = load_recent_peers(app);
    let online_ids: HashSet<String> = online_peers
        .iter()
        .map(|p| normalize_device_id(&p.name, &p.url))
        .collect();
    let online_urls: HashSet<String> = online_peers
        .iter()
        .map(|p| p.url.trim().to_ascii_lowercase())
        .collect();
    recent
        .into_iter()
        .filter(|r| {
            !online_ids.contains(&r.device_id)
                && !online_urls.contains(&r.url.trim().to_ascii_lowercase())
        })
        .map(|r| TailremotePeer {
            name: r.name,
            meta: if r.meta.is_empty() {
                "历史设备 · 可唤醒".into()
            } else {
                r.meta
            },
            url: r.url,
        })
        .collect()
}

pub fn normalize_device_id(name: &str, url: &str) -> String {
    let seed = if let Ok(parsed) = Url::parse(url.trim()) {
        parsed
            .host_str()
            .unwrap_or(name)
            .split('.')
            .next()
            .unwrap_or(name)
            .to_string()
    } else {
        name.to_string()
    };

    let mut slug: String = seed
        .to_ascii_lowercase()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    while slug.contains("--") {
        slug = slug.replace("--", "-");
    }
    let slug = slug.trim_matches('-');
    let slug = if slug.is_empty() { "device" } else { slug };
    let slug_short: String = slug.chars().take(28).collect();

    // FNV-1a 32-bit hash of normalized URL keeps IDs stable and collision-free across ports/hosts.
    let mut hash: u32 = 0x811c_9dc5;
    for b in url.trim().to_ascii_lowercase().bytes() {
        hash ^= b as u32;
        hash = hash.wrapping_mul(0x0100_0193);
    }
    format!("{slug_short}-{:06x}", hash & 0x00FF_FFFF)
}

pub fn validate_viewer_url(raw: &str) -> Result<(Url, String, String, u16), String> {
    let parsed = Url::parse(raw.trim()).map_err(|_| "远控地址格式无效。".to_string())?;
    let scheme = parsed.scheme();
    if scheme != "https" && scheme != "http" {
        return Err("仅支持打开 http 或 https 远控地址。".into());
    }
    let host = parsed
        .host_str()
        .filter(|h| !h.is_empty())
        .ok_or_else(|| "远控地址缺少主机名。".to_string())?
        .to_string();
    let port = parsed
        .port()
        .unwrap_or_else(|| if scheme == "https" { 443 } else { 80 });
    let origin = parsed.origin().ascii_serialization();
    Ok((parsed, origin, host, port))
}

fn format_origin_from_uri(uri: &str) -> Option<String> {
    let parsed = Url::parse(uri.trim()).ok()?;
    let scheme = parsed.scheme();
    if scheme != "https" && scheme != "http" {
        return None;
    }
    Some(parsed.origin().ascii_serialization())
}

pub fn probe_remote_tcp(host: &str, port: u16, timeout_ms: u64) -> bool {
    let target = (host, port);
    let Ok(addrs) = target.to_socket_addrs() else {
        return false;
    };
    let timeout = Duration::from_millis(timeout_ms);
    for addr in addrs {
        if TcpStream::connect_timeout(&addr, timeout).is_ok() {
            return true;
        }
    }
    false
}

pub fn has_open_viewers(app: &AppHandle) -> bool {
    let Some(state) = app.try_state::<TailremoteViewerState>() else {
        return false;
    };
    let v_count = state.viewers.lock().map(|g| g.len()).unwrap_or(0);
    let o_count = state
        .offline_windows
        .lock()
        .map(|g| g.len())
        .unwrap_or(0);
    v_count > 0 || o_count > 0
}

fn visible_window_rect(hwnd: HWND) -> Option<(i32, i32, i32, i32)> {
    let mut rect = RECT::default();
    let dwm_ok = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            &mut rect as *mut _ as *mut c_void,
            size_of::<RECT>() as u32,
        )
        .is_ok()
    };
    if dwm_ok && rect.right > rect.left && rect.bottom > rect.top {
        return Some((rect.left, rect.top, rect.right, rect.bottom));
    }
    if unsafe { GetWindowRect(hwnd, &mut rect).is_ok() }
        && rect.right > rect.left
        && rect.bottom > rect.top
    {
        return Some((rect.left, rect.top, rect.right, rect.bottom));
    }
    None
}

fn build_pill_visual(app: &AppHandle, device_id: &str, entry: &ViewerEntry) -> PillVisualState {
    PillVisualState {
        device_id: device_id.to_string(),
        captured: entry.captured,
        stats_hud: entry.stats_hud,
        muted: entry.muted,
        fullscreen: entry.fullscreen,
        always_on_top: entry.always_on_top,
        is_dark: window::current_effective_is_dark(app),
    }
}

fn build_loading_visual(
    app: &AppHandle,
    device_id: &str,
    entry: &ViewerEntry,
) -> LoadingVisualState {
    LoadingVisualState {
        device_id: device_id.to_string(),
        name: entry.name.clone(),
        host: entry.host.clone(),
        is_dark: window::current_effective_is_dark(app),
    }
}

fn refresh_loading_now(app: &AppHandle, device_id: &str) {
    let Some(entry) = app
        .try_state::<TailremoteViewerState>()
        .and_then(|s| s.viewers.lock().ok().and_then(|g| g.get(device_id).cloned()))
    else {
        tailremote_pill::hide_loading(Some(device_id));
        return;
    };
    if !entry.loading || entry.hwnd == 0 {
        tailremote_pill::hide_loading(Some(device_id));
        return;
    }
    let hwnd = HWND(entry.hwnd as *mut c_void);
    if unsafe { IsIconic(hwnd).as_bool() } || !window::is_hwnd_foreground(hwnd) {
        tailremote_pill::hide_loading(Some(device_id));
        return;
    }
    let Some(vr) = visible_window_rect(hwnd) else {
        tailremote_pill::hide_loading(Some(device_id));
        return;
    };
    let scale = app
        .get_webview_window(&entry.label)
        .and_then(|w| w.scale_factor().ok())
        .unwrap_or(1.0);
    if let Some((x, y, w, h)) = tailremote_pill::compute_loading_rect(vr, scale) {
        tailremote_pill::show_loading(build_loading_visual(app, device_id, &entry), x, y, w, h, scale);
    } else {
        tailremote_pill::hide_loading(Some(device_id));
    }
}

fn refresh_pill_now(app: &AppHandle, device_id: &str) {
    let Some(entry) = app
        .try_state::<TailremoteViewerState>()
        .and_then(|s| s.viewers.lock().ok().and_then(|g| g.get(device_id).cloned()))
    else {
        return;
    };
    if entry.hwnd == 0 {
        return;
    }
    let hwnd = HWND(entry.hwnd as *mut c_void);
    if unsafe { IsIconic(hwnd).as_bool() } {
        tailremote_pill::hide();
        return;
    }
    if !window::is_hwnd_foreground(hwnd) {
        return;
    }
    let Some(vr) = visible_window_rect(hwnd) else {
        return;
    };
    let scale = app
        .get_webview_window(&entry.label)
        .and_then(|w| w.scale_factor().ok())
        .unwrap_or(1.0);
    if let Some((x, y, w, h)) = tailremote_pill::compute_pill_rect(vr, scale, entry.fullscreen) {
        tailremote_pill::show_or_update(
            app,
            build_pill_visual(app, device_id, &entry),
            x,
            y,
            w,
            h,
            scale,
        );
    } else {
        tailremote_pill::hide();
    }
}

fn suppress_pill_during_move(app: &AppHandle) {
    if let Some(st) = app.try_state::<TailremoteViewerState>() {
        if let Ok(mut until) = st.pill_suppress_until.lock() {
            *until = Some(Instant::now() + Duration::from_millis(PILL_DRAG_SUPPRESS_MS));
        }
    }
    tailremote_pill::hide();
}

pub fn sync_theme(app: &AppHandle, is_dark: bool) {
    let Some(st) = app.try_state::<TailremoteViewerState>() else {
        return;
    };
    let viewers: Vec<(String, isize, String, bool, bool)> = st
        .viewers
        .lock()
        .map(|g| {
            g.iter()
                .map(|(k, v)| (k.clone(), v.hwnd, v.label.clone(), v.loading, v.stats_hud))
                .collect()
        })
        .unwrap_or_default();
    let offline_labels: Vec<String> = st
        .offline_windows
        .lock()
        .map(|g| g.values().map(|v| v.label.clone()).collect())
        .unwrap_or_default();

    for (dev_id, hwnd_raw, label, loading, stats_hud) in viewers {
        if hwnd_raw != 0 {
            window::apply_dwm_chrome_flags(HWND(hwnd_raw as *mut c_void), is_dark);
            refresh_pill_now(app, &dev_id);
            if loading {
                refresh_loading_now(app, &dev_id);
            }
        }
        if stats_hud {
            if let Some(win) = app.get_webview_window(&label) {
                let _ = win.eval(&tailremote_hook::build_set_stats_hud_js(true, is_dark));
            }
        }
    }
    let off_bg = if is_dark {
        Color(21, 24, 32, 255)
    } else {
        Color(243, 245, 249, 255)
    };
    for label in offline_labels {
        if let Some(win) = app.get_webview_window(&label) {
            let _ = win.set_background_color(Some(off_bg));
            if let Ok(raw) = win.hwnd() {
                window::apply_dwm_chrome_flags(HWND(raw.0 as *mut c_void), is_dark);
            }
        }
    }
}

fn handle_ime_enter_captured(
    app: &AppHandle,
    device_id: &str,
    snapshot_hwnd: isize,
    target_hwnd: isize,
) {
    let Some(state) = app.try_state::<TailremoteViewerState>() else {
        return;
    };
    let snap_src = if snapshot_hwnd != 0 {
        HWND(snapshot_hwnd as *mut c_void)
    } else {
        HWND(target_hwnd as *mut c_void)
    };
    let snapshot = window::snapshot_ime_for_hwnd(snap_src);
    let transition = state
        .ime_guard
        .lock()
        .map(|mut g| g.on_enter_captured(device_id, snapshot))
        .unwrap_or(ImeTransition::None);
    if transition == ImeTransition::SwitchToEnglish {
        let app_check = app.clone();
        std::thread::Builder::new()
            .name("alight-tr-ime-en".into())
            .spawn(move || {
                let target = HWND(target_hwnd as *mut c_void);
                window::enforce_ime_for_hwnd(target, false, || {
                    app_check
                        .try_state::<TailremoteViewerState>()
                        .and_then(|s| s.ime_guard.lock().ok().map(|g| !g.active_devices.is_empty()))
                        .unwrap_or(false)
                });
            })
            .ok();
    }
}

fn handle_ime_leave_captured(app: &AppHandle, device_id: &str) {
    let Some(state) = app.try_state::<TailremoteViewerState>() else {
        return;
    };
    let transition = state
        .ime_guard
        .lock()
        .map(|mut g| g.on_leave_captured(device_id))
        .unwrap_or(ImeTransition::None);
    if let ImeTransition::ScheduleRestore { gen, want_zh } = transition {
        let app_check = app.clone();
        std::thread::Builder::new()
            .name("alight-tr-ime-restore".into())
            .spawn(move || {
                std::thread::sleep(Duration::from_millis(IME_RESTORE_DEBOUNCE_MS));
                let should_restore = app_check
                    .try_state::<TailremoteViewerState>()
                    .and_then(|s| s.ime_guard.lock().ok().and_then(|mut g| g.commit_restore(gen)));
                if let Some(target_zh) = should_restore {
                    if target_zh == want_zh && !window::is_main_visible(&app_check) {
                        let fg = unsafe { GetForegroundWindow() };
                        if !fg.0.is_null() {
                            let root_fg = unsafe { GetAncestor(fg, GA_ROOT) };
                            let restore_target = if !root_fg.0.is_null() { root_fg } else { fg };
                            window::enforce_ime_for_hwnd(restore_target, target_zh, || true);
                        }
                    }
                }
            })
            .ok();
    }
}

fn find_viewer_by_hwnd(app: &AppHandle, hwnd: isize) -> Option<(String, ViewerEntry)> {
    let state = app.try_state::<TailremoteViewerState>()?;
    let guard = state.viewers.lock().ok()?;
    guard
        .iter()
        .find(|(_, e)| e.hwnd == hwnd)
        .map(|(k, v)| (k.clone(), v.clone()))
}

pub fn dispatch_script_to_hwnd(app: &AppHandle, hwnd: isize, script: String) {
    let Some((_, entry)) = find_viewer_by_hwnd(app, hwnd) else {
        return;
    };
    let Some(win) = app.get_webview_window(&entry.label) else {
        return;
    };
    let _ = win.eval(&script);
}

fn sync_viewer_kb_paused(app: &AppHandle, label: &str, paused: bool) {
    if let Some(win) = app.get_webview_window(label) {
        let _ = win.eval(tailremote_hook::build_set_kb_paused_js(paused));
    }
}

fn release_modifiers_for_label(app: &AppHandle, label: &str) {
    if let Some(win) = app.get_webview_window(label) {
        let _ = win.eval(tailremote_hook::build_release_modifiers_js());
    }
}

pub fn on_escape_key_triggered(app: &AppHandle, hwnd: isize) {
    let Some((device_id, entry)) = find_viewer_by_hwnd(app, hwnd) else {
        return;
    };
    if let Some(state) = app.try_state::<TailremoteViewerState>() {
        if let Ok(mut guard) = state.viewers.lock() {
            if let Some(item) = guard.get_mut(&device_id) {
                if !item.captured {
                    return;
                }
                item.captured = false;
            }
        }
    }
    tailremote_hook::set_capture_enabled(hwnd, false);
    release_modifiers_for_label(app, &entry.label);
    sync_viewer_kb_paused(app, &entry.label, true);
    handle_ime_leave_captured(app, &device_id);
    refresh_pill_now(app, &device_id);
    crate::hud::show(
        app,
        &format!("已切回本地模式（再{}可恢复捕获）", tailremote_hook::escape_key_hint()),
        crate::hud::HudKind::Info,
    );
}

pub fn on_recapture_key_triggered(app: &AppHandle, hwnd: isize) {
    let Some((device_id, entry)) = find_viewer_by_hwnd(app, hwnd) else {
        return;
    };
    if let Some(state) = app.try_state::<TailremoteViewerState>() {
        if let Ok(mut guard) = state.viewers.lock() {
            if let Some(item) = guard.get_mut(&device_id) {
                if item.captured {
                    return;
                }
                item.captured = true;
            }
        }
    }
    tailremote_hook::set_capture_enabled(hwnd, true);
    sync_viewer_kb_paused(app, &entry.label, false);
    handle_ime_enter_captured(app, &device_id, hwnd, hwnd);
    refresh_pill_now(app, &device_id);
    crate::hud::show(
        app,
        &format!("已恢复远控键盘捕获（{}）", entry.name),
        crate::hud::HudKind::Info,
    );
}

fn focus_hwnd_window(app: &AppHandle, label: &str) {
    if let Some(win) = app.get_webview_window(label) {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        if let Ok(raw) = win.hwnd() {
            unsafe {
                let _ = SetForegroundWindow(HWND(raw.0 as *mut c_void));
            }
        }
    }
}

fn snapshot_bounds_from_window(
    win: &WebviewWindow,
    fullscreen: bool,
    always_on_top: bool,
) -> Option<SavedViewerBounds> {
    if win.is_minimized().unwrap_or(false) {
        return None;
    }
    let pos = win.outer_position().ok()?;
    let size = win.inner_size().ok()?;
    if pos.x <= -10000 || pos.y <= -10000 || size.width < 200 || size.height < 200 {
        return None;
    }
    let m_key = win
        .current_monitor()
        .ok()
        .flatten()
        .map(|m| window::monitor_key(&m))
        .unwrap_or_default();
    Some(SavedViewerBounds {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        fullscreen,
        always_on_top,
        monitor_key: m_key,
    })
}

fn restore_viewer_bounds(app: &AppHandle, win: &WebviewWindow, device_id: &str) -> (bool, bool) {
    let saved = window::get_viewer_bounds(app, device_id);
    if let Some(b) = saved {
        let matched_monitor = win
            .available_monitors()
            .ok()
            .and_then(|list| list.into_iter().find(|m| window::monitor_key(m) == b.monitor_key));

        if let Some(monitor) = matched_monitor {
            let scale = monitor.scale_factor().clamp(0.75, 4.0);
            let work = monitor.work_area();
            let min_w = (MIN_VIEWER_W * scale).round() as i32;
            let min_h = (MIN_VIEWER_H * scale).round() as i32;
            let w = (b.width as i32).clamp(min_w, (work.size.width as i32).max(min_w));
            let h = (b.height as i32).clamp(min_h, (work.size.height as i32).max(min_h));
            let (cx, cy) = window::clamp_point_to_work_area(
                b.x,
                b.y,
                w,
                h,
                work.position.x,
                work.position.y,
                work.size.width as i32,
                work.size.height as i32,
            );
            let _ = win.set_size(PhysicalSize::new(w as u32, h as u32));
            let _ = win.set_position(PhysicalPosition::new(cx, cy));
        } else {
            let _ = win.center();
        }
        if b.always_on_top {
            let _ = win.set_always_on_top(true);
        }
        if b.fullscreen {
            let _ = win.set_fullscreen(true);
        }
        return (b.fullscreen, b.always_on_top);
    }
    let _ = win.center();
    (false, false)
}

fn ensure_pill_watcher_started(app: &AppHandle) {
    let Some(state) = app.try_state::<TailremoteViewerState>() else {
        return;
    };
    if state
        .pill_watcher_running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }

    let handle = app.clone();
    std::thread::Builder::new()
        .name("alight-tr-pill-watch".into())
        .spawn(move || {
            let mut leave_since: Option<Instant> = None;
            loop {
                std::thread::sleep(Duration::from_millis(80));
                let Some(st) = handle.try_state::<TailremoteViewerState>() else {
                    break;
                };
                let viewers_snapshot: Vec<(String, ViewerEntry)> = st
                    .viewers
                    .lock()
                    .map(|g| g.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
                    .unwrap_or_default();
                if viewers_snapshot.is_empty() {
                    tailremote_pill::hide();
                    break;
                }

                let suppressed = st
                    .pill_suppress_until
                    .lock()
                    .ok()
                    .and_then(|u| *u)
                    .is_some_and(|until| Instant::now() < until);
                if suppressed {
                    tailremote_pill::hide();
                    tailremote_pill::hide_loading(None);
                    continue;
                }

                let mut pt = POINT::default();
                let has_cursor = unsafe { GetCursorPos(&mut pt).is_ok() };

                let fg_viewer = viewers_snapshot.iter().find(|(_, e)| {
                    e.hwnd != 0
                        && !unsafe { IsIconic(HWND(e.hwnd as *mut c_void)).as_bool() }
                        && window::is_hwnd_foreground(HWND(e.hwnd as *mut c_void))
                });

                let pill_rect = tailremote_pill::get_window_rect();
                let in_pill_area = has_cursor
                    && pill_rect.is_some_and(|r| {
                        pt.x >= r.left - 10
                            && pt.x <= r.right + 10
                            && pt.y >= r.top - 8
                            && pt.y <= r.bottom + 10
                    });

                if let Some((dev_id, entry)) = fg_viewer {
                    let hwnd = HWND(entry.hwnd as *mut c_void);
                    let Some(vr) = visible_window_rect(hwnd) else {
                        tailremote_pill::hide();
                        tailremote_pill::hide_loading(None);
                        continue;
                    };
                    let scale = handle
                        .get_webview_window(&entry.label)
                        .and_then(|w| w.scale_factor().ok())
                        .unwrap_or(1.0);
                    if entry.loading {
                        if let Some((lx, ly, lw, lh)) = tailremote_pill::compute_loading_rect(vr, scale)
                        {
                            tailremote_pill::show_loading(
                                build_loading_visual(&handle, dev_id, entry),
                                lx,
                                ly,
                                lw,
                                lh,
                                scale,
                            );
                        } else {
                            tailremote_pill::hide_loading(Some(dev_id));
                        }
                    } else {
                        tailremote_pill::hide_loading(Some(dev_id));
                    }
                    let Some((px, py, pw, ph)) =
                        tailremote_pill::compute_pill_rect(vr, scale, entry.fullscreen)
                    else {
                        tailremote_pill::hide();
                        continue;
                    };

                    if !entry.fullscreen {
                        // Windowed mode: cleanly docked inside native titlebar right side, never blocks drag.
                        leave_since = None;
                        tailremote_pill::show_or_update(
                            &handle,
                            build_pill_visual(&handle, dev_id, entry),
                            px,
                            py,
                            pw,
                            ph,
                            scale,
                        );
                    } else {
                        // Fullscreen mode: auto-hide top-right corner control bar.
                        let hot_h = (PILL_FS_HOTZONE_H * scale).round() as i32;
                        let in_hotzone = has_cursor
                            && pt.x >= vr.0
                            && pt.x <= vr.2
                            && pt.y >= vr.1 - 2
                            && pt.y <= vr.1 + hot_h;
                        if in_hotzone || in_pill_area {
                            leave_since = None;
                            tailremote_pill::show_or_update(
                                &handle,
                                build_pill_visual(&handle, dev_id, entry),
                                px,
                                py,
                                pw,
                                ph,
                                scale,
                            );
                        } else if pill_rect.is_some() {
                            let since = leave_since.get_or_insert_with(Instant::now);
                            if since.elapsed() >= Duration::from_millis(PILL_HIDE_DELAY_MS) {
                                tailremote_pill::hide();
                                leave_since = None;
                            }
                        }
                    }
                } else if in_pill_area {
                    tailremote_pill::hide_loading(None);
                    leave_since = None;
                } else {
                    tailremote_pill::hide_loading(None);
                    if pill_rect.is_some() {
                        let since = leave_since.get_or_insert_with(Instant::now);
                        if since.elapsed() >= Duration::from_millis(PILL_HIDE_DELAY_MS) {
                            tailremote_pill::hide();
                            leave_since = None;
                        }
                    }
                }
            }

            if let Some(st) = handle.try_state::<TailremoteViewerState>() {
                st.pill_watcher_running.store(false, Ordering::SeqCst);
            }
        })
        .ok();
}

fn configure_viewer_webview2(
    app: &AppHandle,
    win: &WebviewWindow,
    device_id: &str,
    expected_origin: &str,
) {
    let app_for_fs = app.clone();
    let app_for_nav = app.clone();
    let app_for_pf = app.clone();
    let device_for_fs = device_id.to_string();
    let device_for_nav = device_id.to_string();
    let device_for_pf = device_id.to_string();
    let origin_owned = expected_origin.to_ascii_lowercase();
    let win_for_fs = win.clone();
    let win_for_nav = win.clone();

    let _ = win.with_webview(move |wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2Settings3, COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ,
            COREWEBVIEW2_PERMISSION_STATE_ALLOW, COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED,
        };
        use webview2_com::{
            ContainsFullScreenElementChangedEventHandler, NavigationCompletedEventHandler,
            PermissionRequestedEventHandler, ProcessFailedEventHandler,
        };
        use windows_core::{Interface, PWSTR};

        let Ok(core) = wv.controller().CoreWebView2() else {
            return;
        };

        if let Ok(settings) = core.Settings() {
            let _ = settings.SetAreDefaultContextMenusEnabled(false);
            if let Ok(settings3) = settings.cast::<ICoreWebView2Settings3>() {
                let _ = settings3.SetAreBrowserAcceleratorKeysEnabled(false);
            }
        }

        // Init scripts are registered on WebviewWindowBuilder prior to initial navigation.

        // Silently allow clipboard read only for the configured host origin.
        let allowed_origin = origin_owned.clone();
        let mut perm_token = 0i64;
        let perm_handler = PermissionRequestedEventHandler::create(Box::new(move |_wv, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut kind = Default::default();
            if args.PermissionKind(&mut kind).is_err() {
                return Ok(());
            }
            if kind != COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ {
                return Ok(());
            }
            let mut uri_ptr = PWSTR::null();
            if args.Uri(&mut uri_ptr).is_ok() && !uri_ptr.is_null() {
                let uri_str = uri_ptr.to_string().unwrap_or_default();
                CoTaskMemFree(Some(uri_ptr.0 as *const c_void));
                if let Some(req_origin) = format_origin_from_uri(&uri_str) {
                    if req_origin.to_ascii_lowercase() == allowed_origin {
                        let _ = args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW);
                    }
                }
            }
            Ok(())
        }));
        let _ = core.add_PermissionRequested(&perm_handler, &mut perm_token);

        // Sync HTML fullscreen requests with native window fullscreen.
        let mut fs_token = 0i64;
        let fs_handler =
            ContainsFullScreenElementChangedEventHandler::create(Box::new(move |wv_opt, _| {
                let Some(core_wv) = wv_opt else {
                    return Ok(());
                };
                let mut is_fs = windows_core::BOOL(0);
                if core_wv.ContainsFullScreenElement(&mut is_fs).is_ok() {
                    let fs_bool = is_fs.as_bool();
                    let _ = win_for_fs.set_fullscreen(fs_bool);
                    if let Some(st) = app_for_fs.try_state::<TailremoteViewerState>() {
                        if let Ok(mut g) = st.viewers.lock() {
                            if let Some(entry) = g.get_mut(&device_for_fs) {
                                entry.fullscreen = fs_bool;
                            }
                        }
                    }
                    refresh_pill_now(&app_for_fs, &device_for_fs);
                }
                Ok(())
            }));
        let _ = core.add_ContainsFullScreenElementChanged(&fs_handler, &mut fs_token);

        // Hide native loading overlay after initial paint settle, or switch to offline wake UI on failure.
        let mut nav_token = 0i64;
        let nav_handler =
            NavigationCompletedEventHandler::create(Box::new(move |_core_opt, args| {
                let Some(args) = args else {
                    return Ok(());
                };

                let mut is_ok = windows_core::BOOL(0);
                if args.IsSuccess(&mut is_ok).is_err() {
                    return Ok(());
                }
                if is_ok.as_bool() {
                    logger::info(
                        "tailremote-viewer",
                        &format!("navigation completed ok for {device_for_nav}"),
                    );
                    let (captured_now, stats_now) = app_for_nav
                        .try_state::<TailremoteViewerState>()
                        .and_then(|st| {
                            st.viewers.lock().ok().and_then(|mut g| {
                                let entry = g.get_mut(&device_for_nav)?;
                                entry.initial_loaded = true;
                                Some((entry.captured, entry.stats_hud))
                            })
                        })
                        .unwrap_or((true, false));
                    let _ = win_for_nav
                        .eval(tailremote_hook::build_set_kb_paused_js(!captured_now));
                    if stats_now {
                        let is_dark = window::current_effective_is_dark(&app_for_nav);
                        let _ = win_for_nav
                            .eval(&tailremote_hook::build_set_stats_hud_js(true, is_dark));
                    }
                    let app_hide = app_for_nav.clone();
                    let dev_hide = device_for_nav.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_millis(280));
                        if let Some(st) = app_hide.try_state::<TailremoteViewerState>() {
                            if let Ok(mut g) = st.viewers.lock() {
                                if let Some(entry) = g.get_mut(&dev_hide) {
                                    entry.loading = false;
                                }
                            }
                        }
                        tailremote_pill::hide_loading(Some(&dev_hide));
                    });
                    return Ok(());
                }
                let mut err_status = Default::default();
                let _ = args.WebErrorStatus(&mut err_status);
                logger::warn(
                    "tailremote-viewer",
                    &format!(
                        "navigation failed for {device_for_nav}: status={:?}",
                        err_status.0
                    ),
                );
                if err_status == COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED {
                    return Ok(());
                }
                if let Some(st) = app_for_nav.try_state::<TailremoteViewerState>() {
                    if let Ok(mut g) = st.viewers.lock() {
                        if let Some(entry) = g.get_mut(&device_for_nav) {
                            entry.loading = false;
                        }
                    }
                }
                tailremote_pill::hide_loading(Some(&device_for_nav));
                let app_switch = app_for_nav.clone();
                let dev_switch = device_for_nav.clone();
                let err_msg = format!("无法连接目标主机（状态码 {:?}）", err_status.0);
                std::thread::spawn(move || {
                    let Some(entry) = app_switch
                        .try_state::<TailremoteViewerState>()
                        .and_then(|s| {
                            s.viewers
                                .lock()
                                .ok()
                                .and_then(|g| g.get(&dev_switch).cloned())
                        })
                    else {
                        return;
                    };
                    if entry.initial_loaded {
                        return;
                    }
                    let _ = open_offline_window(
                        &app_switch,
                        &dev_switch,
                        &entry.name,
                        &entry.meta,
                        &entry.url,
                        &entry.host,
                        entry.port,
                        &err_msg,
                    );
                    close_and_destroy_viewer(&app_switch, &dev_switch);
                });
                Ok(())
            }));
        let _ = core.add_NavigationCompleted(&nav_handler, &mut nav_token);

        let mut pf_token = 0i64;
        let pf_handler = ProcessFailedEventHandler::create(Box::new(move |_core_opt, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut kind = Default::default();
            let _ = args.ProcessFailedKind(&mut kind);
            logger::warn(
                "tailremote-viewer",
                &format!(
                    "webview process failed for {device_for_pf}: kind={:?}",
                    kind.0
                ),
            );
            let stalled_entry = app_for_pf
                .try_state::<TailremoteViewerState>()
                .and_then(|st| {
                    st.viewers.lock().ok().and_then(|mut g| {
                        let entry = g.get_mut(&device_for_pf)?;
                        if !entry.initial_loaded && entry.loading {
                            entry.loading = false;
                            Some(entry.clone())
                        } else {
                            None
                        }
                    })
                });
            if let Some(entry) = stalled_entry {
                tailremote_pill::hide_loading(Some(&device_for_pf));
                let app_switch = app_for_pf.clone();
                let dev_switch = device_for_pf.clone();
                let err_msg = format!("远控渲染进程异常中断（状态码 {:?}），请重试连接", kind.0);
                std::thread::spawn(move || {
                    let _ = open_offline_window(
                        &app_switch,
                        &dev_switch,
                        &entry.name,
                        &entry.meta,
                        &entry.url,
                        &entry.host,
                        entry.port,
                        &err_msg,
                    );
                    close_and_destroy_viewer(&app_switch, &dev_switch);
                });
            }
            Ok(())
        }));
        let _ = core.add_ProcessFailed(&pf_handler, &mut pf_token);
    });
}

fn set_viewer_muted(app: &AppHandle, label: &str, muted: bool) {
    let Some(win) = app.get_webview_window(label) else {
        return;
    };
    let _ = win.with_webview(move |wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_8;
        use windows_core::Interface;
        if let Ok(core) = wv.controller().CoreWebView2() {
            if let Ok(core8) = core.cast::<ICoreWebView2_8>() {
                let _ = core8.SetIsMuted(muted);
            }
        }
    });
}

fn cleanup_after_viewer_removed(app: &AppHandle, device_id: &str, removed_hwnd: isize) {
    tailremote_pill::hide_loading(Some(device_id));
    tailremote_hook::clear_active_viewer_if_matches(removed_hwnd);
    handle_ime_leave_captured(app, device_id);
    let remaining_viewers = app
        .try_state::<TailremoteViewerState>()
        .and_then(|s| s.viewers.lock().ok().map(|g| g.len()))
        .unwrap_or(0);
    if remaining_viewers == 0 {
        tailremote_hook::stop_if_unused();
        tailremote_pill::destroy();
    }
    if !has_open_viewers(app) {
        window::schedule_viewer_memory_trim(app);
    }
}

pub fn close_and_destroy_viewer(app: &AppHandle, device_id: &str) {
    let removed = app.try_state::<TailremoteViewerState>().and_then(|s| {
        s.viewers
            .lock()
            .ok()
            .and_then(|mut g| g.remove(device_id))
    });
    let Some(entry) = removed else {
        return;
    };
    if let Some(bounds) = entry.last_bounds.clone() {
        window::save_viewer_bounds(app, device_id, bounds);
    }
    release_modifiers_for_label(app, &entry.label);
    if let Some(win) = app.get_webview_window(&entry.label) {
        logger::info(
            "tailremote-viewer",
            &format!("destroying viewer window {}", entry.label),
        );
        let _ = win.destroy();
    }
    cleanup_after_viewer_removed(app, device_id, entry.hwnd);
}

pub fn open_viewer(
    app: &AppHandle,
    name: &str,
    url: &str,
    meta: &str,
    prefer_offline_check: bool,
) -> Result<(), String> {
    let (parsed_url, origin, host, port) = validate_viewer_url(url)?;
    let clean_name = if name.trim().is_empty() {
        host.as_str()
    } else {
        name.trim()
    };
    let device_id = normalize_device_id(clean_name, url);

    // Record recent peer asynchronously so disk I/O never slows down window open.
    {
        let app_rec = app.clone();
        let name_rec = clean_name.to_string();
        let meta_rec = meta.to_string();
        let url_rec = url.to_string();
        std::thread::spawn(move || {
            record_recent_peer(&app_rec, &name_rec, &meta_rec, &url_rec);
        });
    }

    let viewer_label = format!("tailremote-viewer-{device_id}");
    let offline_label = format!("tailremote-offline-{device_id}");

    // Reuse existing viewer window for the same device instead of duplicating.
    if app.get_webview_window(&viewer_label).is_some() {
        focus_hwnd_window(app, &viewer_label);
        return Ok(());
    }
    if app.get_webview_window(&offline_label).is_some() {
        focus_hwnd_window(app, &offline_label);
        return Ok(());
    }

    // Fast reachability check for cached offline peers so we jump straight to Wake UI.
    if prefer_offline_check && !probe_remote_tcp(&host, port, 650) {
        return open_offline_window(
            app,
            &device_id,
            clean_name,
            meta,
            url.trim(),
            &host,
            port,
            "目标主机当前离线或未开启 TailRemote 服务",
        );
    }

    let Some(state) = app.try_state::<TailremoteViewerState>() else {
        return Err("远控窗口管理器未初始化。".into());
    };
    {
        let mut creating = state
            .creating_devices
            .lock()
            .map_err(|_| "远控窗口状态锁异常。".to_string())?;
        if !creating.insert(device_id.clone()) {
            return Ok(());
        }
    }

    // Warm DNS cache in parallel with WebView2 creation.
    {
        let host_warm = host.clone();
        std::thread::spawn(move || {
            let _ = (host_warm.as_str(), port).to_socket_addrs();
        });
    }

    // Snapshot previous foreground window before our viewer takes focus.
    let prior_fg_hwnd = unsafe { GetForegroundWindow().0 as isize };

    let result = (|| -> Result<(), String> {
        let is_dark = window::current_effective_is_dark(app);
        let bg = if is_dark {
            Color(15, 18, 25, 255)
        } else {
            Color(243, 245, 249, 255)
        };

        let win = WebviewWindowBuilder::new(
            app,
            &viewer_label,
            WebviewUrl::External(parsed_url.clone()),
        )
        .title(format!("{clean_name} · Alight 远控"))
        .inner_size(DEFAULT_VIEWER_W, DEFAULT_VIEWER_H)
        .min_inner_size(MIN_VIEWER_W, MIN_VIEWER_H)
        .resizable(true)
        .decorations(true)
        .skip_taskbar(false)
        .visible(false)
        .background_color(bg)
        .initialization_script(tailremote_hook::build_kb_gate_init_js())
        .initialization_script(tailremote_hook::build_rtc_stats_init_js())
        .build()
        .map_err(|e| format!("创建远控窗口失败：{e}"))?;

        logger::info(
            "tailremote-viewer",
            &format!("opening viewer {viewer_label} -> {parsed_url}"),
        );

        if let Ok(raw_hwnd) = win.hwnd() {
            window::apply_dwm_chrome_flags(HWND(raw_hwnd.0 as *mut c_void), is_dark);
        }

        let (initial_fs, initial_pip) = restore_viewer_bounds(app, &win, &device_id);
        let hwnd_raw = win.hwnd().map(|h| h.0 as isize).unwrap_or(0);
        let initial_bounds = snapshot_bounds_from_window(&win, initial_fs, initial_pip);

        if let Ok(mut g) = state.viewers.lock() {
            g.insert(
                device_id.clone(),
                ViewerEntry {
                    label: viewer_label.clone(),
                    hwnd: hwnd_raw,
                    name: clean_name.to_string(),
                    meta: meta.trim().to_string(),
                    url: url.trim().to_string(),
                    host: host.clone(),
                    port,
                    captured: true,
                    stats_hud: false,
                    muted: false,
                    fullscreen: initial_fs,
                    always_on_top: initial_pip,
                    loading: true,
                    initial_loaded: false,
                    last_bounds: initial_bounds,
                },
            );
        }

        configure_viewer_webview2(app, &win, &device_id, &origin);
        ensure_pill_watcher_started(app);
        tailremote_hook::ensure_started(app);

        let app_ev = app.clone();
        let dev_ev = device_id.clone();
        let win_ev = win.clone();
        win.on_window_event(move |event| match event {
            WindowEvent::Focused(true) => {
                let entry_opt = app_ev
                    .try_state::<TailremoteViewerState>()
                    .and_then(|s| s.viewers.lock().ok().and_then(|g| g.get(&dev_ev).cloned()));
                if let Some(entry) = entry_opt {
                    if entry.hwnd != 0 {
                        tailremote_hook::set_active_viewer(Some(entry.hwnd), entry.captured);
                    }
                    sync_viewer_kb_paused(&app_ev, &entry.label, !entry.captured);
                    if entry.captured && entry.hwnd != 0 {
                        handle_ime_enter_captured(&app_ev, &dev_ev, entry.hwnd, entry.hwnd);
                    }
                    refresh_pill_now(&app_ev, &dev_ev);
                }
            }
            WindowEvent::Focused(false) => {
                tailremote_pill::hide_loading(Some(&dev_ev));
                let entry_opt = app_ev
                    .try_state::<TailremoteViewerState>()
                    .and_then(|s| s.viewers.lock().ok().and_then(|g| g.get(&dev_ev).cloned()));
                if let Some(entry) = entry_opt {
                    tailremote_hook::clear_active_viewer_if_matches(entry.hwnd);
                    release_modifiers_for_label(&app_ev, &entry.label);
                    if entry.captured {
                        handle_ime_leave_captured(&app_ev, &dev_ev);
                    }
                }
            }
            WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                suppress_pill_during_move(&app_ev);
                let minimized = win_ev.is_minimized().unwrap_or(false);
                if minimized {
                    tailremote_pill::hide_loading(Some(&dev_ev));
                    if let Some(entry) = app_ev
                        .try_state::<TailremoteViewerState>()
                        .and_then(|s| s.viewers.lock().ok().and_then(|g| g.get(&dev_ev).cloned()))
                    {
                        tailremote_hook::clear_active_viewer_if_matches(entry.hwnd);
                        release_modifiers_for_label(&app_ev, &entry.label);
                        handle_ime_leave_captured(&app_ev, &dev_ev);
                    }
                    return;
                }
                let fs = win_ev.is_fullscreen().unwrap_or(false);
                let pip = win_ev.is_always_on_top().unwrap_or(false);
                let bounds_opt = if !fs {
                    snapshot_bounds_from_window(&win_ev, fs, pip)
                } else {
                    None
                };
                if let Some(st) = app_ev.try_state::<TailremoteViewerState>() {
                    if let Ok(mut g) = st.viewers.lock() {
                        if let Some(entry) = g.get_mut(&dev_ev) {
                            entry.fullscreen = fs;
                            entry.always_on_top = pip;
                            if let Some(b) = bounds_opt.clone() {
                                entry.last_bounds = Some(b);
                            } else if let Some(ref mut prev) = entry.last_bounds {
                                prev.fullscreen = fs;
                                prev.always_on_top = pip;
                            }
                            if let Some(save_b) = entry.last_bounds.clone() {
                                window::save_viewer_bounds(&app_ev, &dev_ev, save_b);
                            }
                        }
                    }
                }
            }
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let app_close = app_ev.clone();
                let dev_close = dev_ev.clone();
                std::thread::spawn(move || {
                    close_and_destroy_viewer(&app_close, &dev_close);
                });
            }
            WindowEvent::Destroyed => {
                let removed_hwnd = app_ev
                    .try_state::<TailremoteViewerState>()
                    .and_then(|s| s.viewers.lock().ok().and_then(|mut g| g.remove(&dev_ev)))
                    .map(|e| e.hwnd);
                if let Some(h) = removed_hwnd {
                    cleanup_after_viewer_removed(&app_ev, &dev_ev, h);
                }
            }
            _ => {}
        });

        let _ = win.show();
        let _ = win.set_focus();
        if hwnd_raw != 0 {
            unsafe {
                let _ = SetForegroundWindow(HWND(hwnd_raw as *mut c_void));
            }
            tailremote_hook::set_active_viewer(Some(hwnd_raw), true);
            let snap_hwnd = if prior_fg_hwnd != 0 && prior_fg_hwnd != hwnd_raw {
                prior_fg_hwnd
            } else {
                hwnd_raw
            };
            handle_ime_enter_captured(app, &device_id, snap_hwnd, hwnd_raw);
            refresh_pill_now(app, &device_id);
            refresh_loading_now(app, &device_id);
        }

        // Initial navigation timeout: if the page never finishes loading within 20s,
        // switch cleanly to the offline retry/wake UI instead of leaving a dead blank screen.
        let app_cap = app.clone();
        let dev_cap = device_id.clone();
        let expected_hwnd = hwnd_raw;
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(20));
            let timed_out_entry = app_cap
                .try_state::<TailremoteViewerState>()
                .and_then(|st| {
                    st.viewers.lock().ok().and_then(|mut g| {
                        let entry = g.get_mut(&dev_cap)?;
                        if entry.hwnd == expected_hwnd && !entry.initial_loaded && entry.loading {
                            entry.loading = false;
                            Some(entry.clone())
                        } else {
                            None
                        }
                    })
                });
            if let Some(entry) = timed_out_entry {
                tailremote_pill::hide_loading(Some(&dev_cap));
                logger::warn(
                    "tailremote-viewer",
                    &format!(
                        "initial navigation timed out after 20s for {dev_cap} ({})",
                        entry.url
                    ),
                );
                let _ = open_offline_window(
                    &app_cap,
                    &dev_cap,
                    &entry.name,
                    &entry.meta,
                    &entry.url,
                    &entry.host,
                    entry.port,
                    "连接超时（目标主机响应过慢或当前经中继转发），请重试连接",
                );
                close_and_destroy_viewer(&app_cap, &dev_cap);
            }
        });

        Ok(())
    })();

    if let Ok(mut creating) = state.creating_devices.lock() {
        creating.remove(&device_id);
    }
    result
}

#[allow(clippy::too_many_arguments)]
pub fn open_offline_window(
    app: &AppHandle,
    device_id: &str,
    name: &str,
    meta: &str,
    url: &str,
    host: &str,
    port: u16,
    error: &str,
) -> Result<(), String> {
    let label = format!("tailremote-offline-{device_id}");
    if app.get_webview_window(&label).is_some() {
        focus_hwnd_window(app, &label);
        return Ok(());
    }

    if let Some(state) = app.try_state::<TailremoteViewerState>() {
        if let Ok(mut g) = state.offline_windows.lock() {
            g.insert(
                device_id.to_string(),
                OfflineEntry {
                    label: label.clone(),
                    name: name.to_string(),
                    meta: meta.to_string(),
                    url: url.to_string(),
                    host: host.to_string(),
                    port,
                    error: error.to_string(),
                    wake_cancel: None,
                },
            );
        }
    }

    let page_url = format!("tailremote-offline.html?deviceId={device_id}");
    let is_dark = window::current_effective_is_dark(app);
    let bg = if is_dark {
        Color(21, 24, 32, 255)
    } else {
        Color(243, 245, 249, 255)
    };

    let win = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(page_url.into()))
        .title(format!("{name} · 等待唤醒"))
        .inner_size(OFFLINE_WIN_W, OFFLINE_WIN_H)
        .min_inner_size(440.0, 290.0)
        .resizable(false)
        .decorations(true)
        .skip_taskbar(false)
        .visible(true)
        .center()
        .background_color(bg)
        .on_navigation(|nav_url| {
            nav_url.scheme() == "tauri"
                || nav_url.host_str() == Some("tauri.localhost")
                || nav_url.host_str() == Some("localhost")
        })
        .build()
        .map_err(|e| format!("创建离线引导窗口失败：{e}"))?;

    if let Ok(raw) = win.hwnd() {
        window::apply_dwm_chrome_flags(HWND(raw.0 as *mut c_void), is_dark);
    }
    window::apply_webview_low_memory(&win);

    let app_ev = app.clone();
    let dev_ev = device_id.to_string();
    win.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            let app_close = app_ev.clone();
            let dev_close = dev_ev.clone();
            std::thread::spawn(move || {
                close_offline_window(&app_close, &dev_close);
            });
        }
        WindowEvent::Destroyed => {
            if let Some(st) = app_ev.try_state::<TailremoteViewerState>() {
                if let Ok(mut g) = st.offline_windows.lock() {
                    if let Some(entry) = g.remove(&dev_ev) {
                        if let Some(cancel) = entry.wake_cancel {
                            cancel.store(true, Ordering::SeqCst);
                        }
                    }
                }
            }
            if !has_open_viewers(&app_ev) {
                window::schedule_viewer_memory_trim(&app_ev);
            }
        }
        _ => {}
    });

    let _ = win.set_focus();
    Ok(())
}

pub fn close_offline_window(app: &AppHandle, device_id: &str) {
    let removed = app.try_state::<TailremoteViewerState>().and_then(|s| {
        s.offline_windows
            .lock()
            .ok()
            .and_then(|mut g| g.remove(device_id))
    });
    if let Some(entry) = removed {
        if let Some(cancel) = entry.wake_cancel {
            cancel.store(true, Ordering::SeqCst);
        }
        if let Some(win) = app.get_webview_window(&entry.label) {
            let _ = win.destroy();
        }
    }
    if !has_open_viewers(app) {
        window::schedule_viewer_memory_trim(app);
    }
}

pub fn get_offline_info(app: &AppHandle, device_id: &str) -> Option<OfflineInfoPayload> {
    let st = app.try_state::<TailremoteViewerState>()?;
    let guard = st.offline_windows.lock().ok()?;
    let entry = guard.get(device_id)?;
    Some(OfflineInfoPayload {
        device_id: device_id.to_string(),
        name: entry.name.clone(),
        meta: entry.meta.clone(),
        url: entry.url.clone(),
        host: entry.host.clone(),
        port: entry.port,
        error: entry.error.clone(),
        waking: entry
            .wake_cancel
            .as_ref()
            .is_some_and(|c| !c.load(Ordering::SeqCst)),
        is_dark: window::current_effective_is_dark(app),
    })
}

pub fn execute_viewer_command(app: &AppHandle, device_id: &str, action: &str) -> Result<(), String> {
    let Some(entry) = app
        .try_state::<TailremoteViewerState>()
        .and_then(|s| s.viewers.lock().ok().and_then(|g| g.get(device_id).cloned()))
    else {
        return Err("未找到对应的远控窗口。".into());
    };

    match action {
        "toggle_capture" => {
            let next_captured = !entry.captured;
            if let Some(st) = app.try_state::<TailremoteViewerState>() {
                if let Ok(mut g) = st.viewers.lock() {
                    if let Some(item) = g.get_mut(device_id) {
                        item.captured = next_captured;
                    }
                }
            }
            if next_captured {
                focus_hwnd_window(app, &entry.label);
                tailremote_hook::set_active_viewer(Some(entry.hwnd), true);
                tailremote_hook::set_capture_enabled(entry.hwnd, true);
                sync_viewer_kb_paused(app, &entry.label, false);
                handle_ime_enter_captured(app, device_id, entry.hwnd, entry.hwnd);
            } else {
                tailremote_hook::set_capture_enabled(entry.hwnd, false);
                release_modifiers_for_label(app, &entry.label);
                sync_viewer_kb_paused(app, &entry.label, true);
                handle_ime_leave_captured(app, device_id);
                focus_hwnd_window(app, &entry.label);
            }
            refresh_pill_now(app, device_id);
        }
        "send_sas" => {
            focus_hwnd_window(app, &entry.label);
            if let Some(win) = app.get_webview_window(&entry.label) {
                let _ = win.eval(tailremote_hook::build_send_sas_js());
            }
            crate::hud::show(app, "已发送 Ctrl+Alt+Del", crate::hud::HudKind::Info);
        }
        "toggle_fullscreen" => {
            let next_fs = !entry.fullscreen;
            if let Some(win) = app.get_webview_window(&entry.label) {
                let _ = win.set_fullscreen(next_fs);
            }
            if let Some(st) = app.try_state::<TailremoteViewerState>() {
                if let Ok(mut g) = st.viewers.lock() {
                    if let Some(item) = g.get_mut(device_id) {
                        item.fullscreen = next_fs;
                        if let Some(ref mut b) = item.last_bounds {
                            b.fullscreen = next_fs;
                            window::save_viewer_bounds(app, device_id, b.clone());
                        }
                    }
                }
            }
            refresh_pill_now(app, device_id);
            focus_hwnd_window(app, &entry.label);
        }
        "toggle_stats" => {
            let next_stats = !entry.stats_hud;
            if let Some(st) = app.try_state::<TailremoteViewerState>() {
                if let Ok(mut g) = st.viewers.lock() {
                    if let Some(item) = g.get_mut(device_id) {
                        item.stats_hud = next_stats;
                    }
                }
            }
            if let Some(win) = app.get_webview_window(&entry.label) {
                let is_dark = window::current_effective_is_dark(app);
                if let Err(e) =
                    win.eval(&tailremote_hook::build_set_stats_hud_js(next_stats, is_dark))
                {
                    logger::warn(
                        "tailremote-viewer",
                        &format!("toggle_stats eval failed: {e}"),
                    );
                }
            }
            refresh_pill_now(app, device_id);
            focus_hwnd_window(app, &entry.label);
        }
        "toggle_mute" => {
            let next_muted = !entry.muted;
            set_viewer_muted(app, &entry.label, next_muted);
            if let Some(st) = app.try_state::<TailremoteViewerState>() {
                if let Ok(mut g) = st.viewers.lock() {
                    if let Some(item) = g.get_mut(device_id) {
                        item.muted = next_muted;
                    }
                }
            }
            refresh_pill_now(app, device_id);
            focus_hwnd_window(app, &entry.label);
        }
        "toggle_pip" => {
            let next_pip = !entry.always_on_top;
            if let Some(win) = app.get_webview_window(&entry.label) {
                let _ = win.set_always_on_top(next_pip);
            }
            if let Some(st) = app.try_state::<TailremoteViewerState>() {
                if let Ok(mut g) = st.viewers.lock() {
                    if let Some(item) = g.get_mut(device_id) {
                        item.always_on_top = next_pip;
                        if let Some(ref mut b) = item.last_bounds {
                            b.always_on_top = next_pip;
                            window::save_viewer_bounds(app, device_id, b.clone());
                        }
                    }
                }
            }
            refresh_pill_now(app, device_id);
            focus_hwnd_window(app, &entry.label);
        }
        "disconnect" => {
            close_and_destroy_viewer(app, device_id);
        }
        _ => return Err("不支持的远控控制动作。".into()),
    }

    Ok(())
}

pub fn start_wake_and_connect(app: &AppHandle, device_id: &str) -> Result<(), String> {
    let st = app
        .try_state::<TailremoteViewerState>()
        .ok_or_else(|| "远控状态未初始化。".to_string())?;
    let (entry, cancel, seq) = {
        let mut g = st
            .offline_windows
            .lock()
            .map_err(|_| "离线窗口状态异常。".to_string())?;
        let item = g
            .get_mut(device_id)
            .ok_or_else(|| "未找到对应的离线引导窗口。".to_string())?;
        if let Some(prev) = item.wake_cancel.take() {
            prev.store(true, Ordering::SeqCst);
        }
        let next_cancel = Arc::new(AtomicBool::new(false));
        item.wake_cancel = Some(next_cancel.clone());
        let seq = st.wake_seq.fetch_add(1, Ordering::SeqCst) + 1;
        (item.clone(), next_cancel, seq)
    };

    let app_task = app.clone();
    let dev_task = device_id.to_string();
    let offline_label = entry.label.clone();

    tauri::async_runtime::spawn(async move {
        let emit_progress = |phase: &str, message: &str, elapsed_secs: u64| {
            let _ = app_task.emit_to(
                &offline_label,
                "tailremote://wake-progress",
                json!({
                    "deviceId": dev_task,
                    "phase": phase,
                    "message": message,
                    "elapsedSecs": elapsed_secs,
                    "timeoutSecs": WAKE_TIMEOUT_SECS,
                    "seq": seq,
                }),
            );
        };

        emit_progress("waking", "正在发送远程唤醒指令…", 0);

        let app_wake = app_task.clone();
        let wake_target = entry.name.clone();
        let wake_res = tauri::async_runtime::spawn_blocking(move || {
            bridges::tailremote_action(&app_wake, "wake", Some(wake_target))
        })
        .await;

        if cancel.load(Ordering::SeqCst) {
            emit_progress("cancelled", "已取消等待上线。", 0);
            return;
        }

        let wake_note = match wake_res {
            Ok(Ok(r)) if r.ok => "唤醒指令已发出，正在等待主机上线…".to_string(),
            Ok(Ok(r)) => format!("{}，仍在继续探测端口…", r.message),
            Ok(Err(e)) => format!("唤醒命令未成功（{e}），仍在继续探测端口…"),
            Err(_) => "唤醒调用异常，仍在继续探测端口…".to_string(),
        };
        emit_progress("probing", &wake_note, 0);

        let started = Instant::now();
        while !cancel.load(Ordering::SeqCst) {
            if app_task.get_webview_window(&offline_label).is_none() {
                cancel.store(true, Ordering::SeqCst);
                return;
            }
            let elapsed = started.elapsed().as_secs();
            if elapsed >= WAKE_TIMEOUT_SECS {
                cancel.store(true, Ordering::SeqCst);
                emit_progress("timeout", "等待超时（60 秒），目标主机尚未响应。", elapsed);
                return;
            }

            let host_p = entry.host.clone();
            let port_p = entry.port;
            let reachable = tauri::async_runtime::spawn_blocking(move || {
                probe_remote_tcp(&host_p, port_p, 1500)
            })
            .await
            .unwrap_or(false);

            if cancel.load(Ordering::SeqCst) {
                emit_progress("cancelled", "已取消等待上线。", elapsed);
                return;
            }
            if reachable {
                emit_progress("connected", "目标主机已上线，正在打开远控窗口…", elapsed);
                let app_open = app_task.clone();
                let name_open = entry.name.clone();
                let url_open = entry.url.clone();
                let meta_open = entry.meta.clone();
                let dev_close = dev_task.clone();
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    close_offline_window(&app_open, &dev_close);
                    let _ = open_viewer(&app_open, &name_open, &url_open, &meta_open, false);
                })
                .await;
                return;
            }

            let elapsed_now = started.elapsed().as_secs();
            emit_progress(
                "probing",
                &format!("正在探测 {}:{}（已等待 {} 秒）…", entry.host, entry.port, elapsed_now),
                elapsed_now,
            );
            let _ = tauri::async_runtime::spawn_blocking(|| {
                std::thread::sleep(Duration::from_secs(WAKE_POLL_INTERVAL_SECS));
            })
            .await;
        }
    });

    Ok(())
}

pub fn cancel_wake(app: &AppHandle, device_id: &str) {
    if let Some(st) = app.try_state::<TailremoteViewerState>() {
        if let Ok(mut g) = st.offline_windows.lock() {
            if let Some(entry) = g.get_mut(device_id) {
                if let Some(cancel) = entry.wake_cancel.take() {
                    cancel.store(true, Ordering::SeqCst);
                }
                let _ = app.emit_to(
                    &entry.label,
                    "tailremote://wake-progress",
                    json!({
                        "deviceId": device_id,
                        "phase": "cancelled",
                        "message": "已取消等待上线。",
                        "elapsedSecs": 0,
                        "timeoutSecs": WAKE_TIMEOUT_SECS,
                    }),
                );
            }
        }
    }
}

pub fn retry_offline_connect(app: &AppHandle, device_id: &str) -> Result<(), String> {
    let entry = app.try_state::<TailremoteViewerState>().and_then(|s| {
        s.offline_windows
            .lock()
            .ok()
            .and_then(|g| g.get(device_id).cloned())
    });
    let Some(entry) = entry else {
        return Err("未找到对应的离线引导窗口。".into());
    };
    cancel_wake(app, device_id);
    close_offline_window(app, device_id);
    open_viewer(app, &entry.name, &entry.url, &entry.meta, false)
}

pub fn shutdown_all(app: &AppHandle) {
    let viewer_ids: Vec<String> = app
        .try_state::<TailremoteViewerState>()
        .and_then(|s| s.viewers.lock().ok().map(|g| g.keys().cloned().collect()))
        .unwrap_or_default();
    for id in viewer_ids {
        close_and_destroy_viewer(app, &id);
    }
    let offline_ids: Vec<String> = app
        .try_state::<TailremoteViewerState>()
        .and_then(|s| {
            s.offline_windows
                .lock()
                .ok()
                .map(|g| g.keys().cloned().collect())
        })
        .unwrap_or_default();
    for id in offline_ids {
        close_offline_window(app, &id);
    }
    tailremote_hook::stop_if_unused();
    tailremote_pill::destroy();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_device_id_is_stable_and_safe() {
        let id1 = normalize_device_id("Home PC", "https://homepc.tail9a2f.ts.net:7443");
        let id2 = normalize_device_id("Home PC", "https://homepc.tail9a2f.ts.net:7443");
        assert_eq!(id1, id2);
        assert!(id1
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_'));
        assert!(id1.starts_with("homepc-"));
    }

    #[test]
    fn validate_viewer_url_allows_http_https_and_rejects_unsafe_schemes() {
        let (_, origin, host, port) =
            validate_viewer_url("https://workpc.tail.ts.net:7443/view").expect("valid https");
        assert_eq!(origin, "https://workpc.tail.ts.net:7443");
        assert_eq!(host, "workpc.tail.ts.net");
        assert_eq!(port, 7443);

        let (_, _, _, https_default) =
            validate_viewer_url("https://example.ts.net").expect("default https port");
        assert_eq!(https_default, 443);

        assert!(validate_viewer_url("file:///C:/secret.txt").is_err());
        assert!(validate_viewer_url("javascript:alert(1)").is_err());
        assert!(validate_viewer_url("not-a-url").is_err());
    }

    #[test]
    fn recent_peers_dedup_and_order_newest_first() {
        let mut list = Vec::new();
        upsert_recent_peer_list(&mut list, "DeskPC", "win", "https://desk.ts.net:7443", 100);
        upsert_recent_peer_list(&mut list, "MacMini", "mac", "https://mac.ts.net:7443", 200);
        upsert_recent_peer_list(&mut list, "DeskPC", "windows", "https://desk.ts.net:7443", 300);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].name, "DeskPC");
        assert_eq!(list[0].meta, "windows");
        assert_eq!(list[1].name, "MacMini");
    }

    #[test]
    fn ime_guard_is_idempotent_and_restores_once() {
        let mut guard = ViewerImeGuardState::default();
        let zh_snap = Some(ImeSnapshot {
            was_chinese: true,
            kind: window::ImeProfileKind::ThirdPartyChinese,
        });
        assert_eq!(
            guard.on_enter_captured("dev-a", zh_snap),
            ImeTransition::SwitchToEnglish
        );
        // Repeated focus event for the same device must be a no-op (no leaked refcount).
        assert_eq!(
            guard.on_enter_captured("dev-a", zh_snap),
            ImeTransition::None
        );
        assert_eq!(guard.active_devices.len(), 1);

        // Switching directly from Viewer A to Viewer B must not overwrite snapshot with English.
        let en_snap = Some(ImeSnapshot {
            was_chinese: false,
            kind: window::ImeProfileKind::ThirdPartyChinese,
        });
        assert_eq!(
            guard.on_enter_captured("dev-b", en_snap),
            ImeTransition::None
        );
        // Leaving A while B is active must not restore.
        assert_eq!(guard.on_leave_captured("dev-a"), ImeTransition::None);
        // Duplicate leave for A is also a no-op.
        assert_eq!(guard.on_leave_captured("dev-a"), ImeTransition::None);
        // Leaving B schedules restore back to Chinese.
        let t = guard.on_leave_captured("dev-b");
        match t {
            ImeTransition::ScheduleRestore { gen, want_zh } => {
                assert!(want_zh);
                assert_eq!(guard.commit_restore(gen), Some(true));
            }
            _ => panic!("expected ScheduleRestore"),
        }
        assert!(!guard.enforced_english);
        assert!(guard.active_devices.is_empty());
    }

    #[test]
    fn window_positions_store_is_backward_compatible() {
        let legacy = r#"{"main":{"m1":{"x":10,"y":20}},"settings":{}}"#;
        let parsed: window::WindowPositionsStore =
            serde_json::from_str(legacy).expect("legacy json parses");
        assert!(parsed.tailremote_viewers.is_empty());
    }
}
