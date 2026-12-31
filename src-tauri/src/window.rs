use crate::logger;
use crate::util::atomic_write_str;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::ffi::c_void;
use std::fs;
use std::mem::size_of;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicI8, AtomicU32, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{
    window::Color, AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use windows::core::{GUID, PCSTR, PCWSTR};
use windows::Win32::Foundation::{
    BOOL, HWND, LPARAM, LRESULT, POINT, RPC_E_CHANGED_MODE, S_FALSE, S_OK, WPARAM,
};
use windows::Win32::Graphics::Dwm::{
    DwmEnableBlurBehindWindow, DwmExtendFrameIntoClientArea, DwmFlush, DwmSetWindowAttribute,
    DWMSBT_MAINWINDOW, DWMSBT_NONE, DWMSBT_TABBEDWINDOW, DWMSBT_TRANSIENTWINDOW,
    DWMWA_BORDER_COLOR, DWMWA_CLOAK, DWMWA_SYSTEMBACKDROP_TYPE, DWMWA_TRANSITIONS_FORCEDISABLED,
    DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND, DWM_BB_ENABLE,
    DWM_BLURBEHIND,
};
use windows::Win32::Graphics::Gdi::HRGN;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED,
};
use windows::Win32::System::LibraryLoader::{GetModuleHandleA, GetProcAddress};
use windows::Win32::System::Registry::{
    RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ, REG_VALUE_TYPE,
};
use windows::Win32::UI::Shell::{
    DefSubclassProc, GetWindowSubclass, RemoveWindowSubclass, SetWindowSubclass,
};
use windows::Win32::UI::Controls::MARGINS;
use windows::Win32::UI::Input::Ime::ImmGetDefaultIMEWnd;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    EnableWindow, GetAsyncKeyState, GetKeyboardLayout, SendInput, INPUT, INPUT_0,
    INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VK_CONTROL, VK_LSHIFT, VK_LWIN, VK_MENU,
    VK_RWIN, VK_SHIFT,
};
use windows::Win32::UI::TextServices::{
    CLSID_TF_InputProcessorProfiles, GUID_TFCAT_TIP_KEYBOARD, ITfInputProcessorProfileMgr,
    TF_INPUTPROCESSORPROFILE,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumChildWindows, GetAncestor, GetClassNameW, GetCursorPos, GetForegroundWindow,
    GetGUIThreadInfo, GetWindowLongW, GetWindowThreadProcessId, SendMessageTimeoutW,
    SetForegroundWindow, SetWindowLongPtrW, SetWindowLongW, SetWindowPos, GA_ROOT, GUITHREADINFO,
    GWL_EXSTYLE, GWLP_HWNDPARENT, HWND_BOTTOM, HWND_NOTOPMOST, HWND_TOP, HWND_TOPMOST,
    SMTO_ABORTIFHUNG, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WA_INACTIVE,
    WM_ACTIVATE, WM_NCDESTROY, WS_EX_NOACTIVATE, WS_EX_TRANSPARENT,
};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub struct SavedPoint {
    pub x: i32,
    pub y: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SavedViewerBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub fullscreen: bool,
    #[serde(default)]
    pub always_on_top: bool,
    #[serde(default)]
    pub monitor_key: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct WindowPositionsStore {
    #[serde(default)]
    pub main: HashMap<String, SavedPoint>,
    #[serde(default)]
    pub settings: HashMap<String, SavedPoint>,
    #[serde(default)]
    pub tailremote_viewers: HashMap<String, SavedViewerBounds>,
}

pub struct WindowState {
    pub theme_mode: Mutex<String>,
    pub default_input_method: Mutex<String>,
    pub material: Mutex<String>,
    pub multi_monitor_mode: Mutex<String>,
    pub hide_on_blur: AtomicBool,
    pub idle_memory_mode: Mutex<String>,
    pub idle_destroy_minutes: AtomicU32,
    pub extended_frame: AtomicBool,
    pub visible: AtomicBool,
    pub last_shown: Mutex<Option<Instant>>,
    pub prev_foreground: Mutex<Option<isize>>,
    pub tray_visible: AtomicBool,
    pub tray_pending_show: AtomicBool,
    pub tray_last_shown: Mutex<Option<Instant>>,
    pub tray_anchor: Mutex<(i32, i32)>,
    pub tray_hide_gen: AtomicU64,
    pub main_hide_gen: AtomicU64,
    pub main_show_gen: AtomicU64,
    pub main_user_typed: AtomicBool,
    pub main_pending_show: AtomicBool,
    pub pending_prefill: Mutex<Option<String>>,
    pub pending_command_id: Mutex<Option<String>>,
    pub positions: Mutex<WindowPositionsStore>,
    pub positions_save_gen: AtomicU64,
    pub main_programmatic_move_until: Mutex<Option<Instant>>,
    pub settings_programmatic_move_until: Mutex<Option<Instant>>,
    pub blur_suppress_count: AtomicU32,
    pub frontend_blur_suppress: AtomicBool,
    pub appearance_preview_active: AtomicBool,
    pub preview_dock_side: AtomicI8,
    pub contrast_guard: AtomicBool,
    pub backdrop_luma_grid: Mutex<Option<crate::backdrop_luma::MonitorLumaGrid>>,
    pub backdrop_luma_gen: AtomicU64,
    pub backdrop_luma_last_emit: Mutex<Option<Instant>>,
    pub backdrop_luma_last: Mutex<Option<crate::backdrop_luma::BackdropLumaPayload>>,
    pub main_uncloaked_gen: AtomicU64,
    pub main_ready: AtomicBool,
    pub main_paint_sync_started: Mutex<Option<Instant>>,
}

static LOGGED_FIRST_LUMA_SAMPLE: AtomicBool = AtomicBool::new(false);
static LOGGED_PAINT_SYNC_COUNT: AtomicU32 = AtomicU32::new(0);

fn should_sample_backdrop_luma(app: &AppHandle) -> bool {
    let Some(state) = app.try_state::<WindowState>() else {
        return false;
    };
    if !state.contrast_guard.load(Ordering::SeqCst) {
        return false;
    }
    if !current_effective_is_dark(app) {
        return false;
    }
    let mat = state
        .material
        .lock()
        .ok()
        .map(|g| g.clone())
        .unwrap_or_default();
    mat == "acrylic" || mat == "blur"
}

fn emit_backdrop_luma(app: &AppHandle, payload: crate::backdrop_luma::BackdropLumaPayload) {
    if let Some(state) = app.try_state::<WindowState>() {
        if let Ok(mut guard) = state.backdrop_luma_last_emit.lock() {
            *guard = Some(Instant::now());
        }
        if let Ok(mut guard) = state.backdrop_luma_last.lock() {
            *guard = Some(payload);
        }
    }
    let _ = app.emit("launcher://backdrop-luma", payload);
}

fn finish_main_uncloak_on_main(
    app: &AppHandle,
    show_gen: u64,
    flush_dwm: bool,
    from_fallback: bool,
) {
    let should_uncloak = app
        .try_state::<WindowState>()
        .map(|s| {
            s.visible.load(Ordering::SeqCst)
                && s.main_show_gen.load(Ordering::SeqCst) == show_gen
                && s.main_uncloaked_gen.swap(show_gen, Ordering::SeqCst) != show_gen
        })
        .unwrap_or(false);
    if !should_uncloak {
        return;
    }

    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let is_preview = app
        .try_state::<WindowState>()
        .map(|s| s.appearance_preview_active.load(Ordering::SeqCst))
        .unwrap_or(false);
    if is_preview {
        return;
    }

    let paint_sync_elapsed_ms = if flush_dwm {
        app.try_state::<WindowState>()
            .and_then(|s| s.main_paint_sync_started.lock().ok().and_then(|mut g| g.take()))
            .map(|t| t.elapsed().as_millis())
    } else {
        None
    };

    if let Some(state) = app.try_state::<WindowState>() {
        if let Ok(mut guard) = state.last_shown.lock() {
            *guard = Some(Instant::now());
        }
    }

    let hwnd_opt = win.hwnd().ok().map(|h| HWND(h.0 as *mut c_void));
    if let Some(hwnd) = hwnd_opt {
        set_hidden_interaction(hwnd, false);
        if flush_dwm {
            if let Some(elapsed_ms) = paint_sync_elapsed_ms {
                if from_fallback {
                    logger::warn(
                        "window",
                        &format!(
                            "backdrop paint sync fallback triggered after {elapsed_ms}ms (show_gen={show_gen})"
                        ),
                    );
                } else {
                    let count = LOGGED_PAINT_SYNC_COUNT.fetch_add(1, Ordering::SeqCst);
                    if count < 5 || elapsed_ms >= 80 {
                        logger::info(
                            "window",
                            &format!(
                                "backdrop paint sync completed in {elapsed_ms}ms (show_gen={show_gen})"
                            ),
                        );
                    }
                }
            }
            unsafe {
                let _ = DwmFlush();
                let _ = DwmFlush();
            }
        }
        set_cloaked(hwnd, false);
        unsafe {
            if !SetForegroundWindow(hwnd).as_bool() {
                let _ = win.set_focus();
            }
        }
    } else {
        if flush_dwm {
            if let Some(elapsed_ms) = paint_sync_elapsed_ms {
                if from_fallback {
                    logger::warn(
                        "window",
                        &format!(
                            "backdrop paint sync fallback triggered after {elapsed_ms}ms (show_gen={show_gen})"
                        ),
                    );
                } else {
                    let count = LOGGED_PAINT_SYNC_COUNT.fetch_add(1, Ordering::SeqCst);
                    if count < 5 || elapsed_ms >= 80 {
                        logger::info(
                            "window",
                            &format!(
                                "backdrop paint sync completed in {elapsed_ms}ms (show_gen={show_gen})"
                            ),
                        );
                    }
                }
            }
            unsafe {
                let _ = DwmFlush();
                let _ = DwmFlush();
            }
        }
        let _ = win.show();
        let _ = win.set_focus();
    }

    let _ = app.emit("launcher://shown", ());

    let default_ime = app
        .try_state::<WindowState>()
        .and_then(|s| s.default_input_method.lock().ok().map(|g| g.clone()))
        .unwrap_or_else(|| "en".into());
    if default_ime != "off" {
        let ui_tsf_clsid = query_active_tsf_clsid();
        let ime_app = app.clone();
        std::thread::spawn(move || {
            apply_default_ime_for_show(&ime_app, show_gen, ui_tsf_clsid);
        });
    }
}

fn confirm_main_backdrop_painted_inner(app: &AppHandle, show_gen: u64, from_fallback: bool) {
    let still_waiting = app
        .try_state::<WindowState>()
        .map(|s| {
            s.visible.load(Ordering::SeqCst)
                && s.main_show_gen.load(Ordering::SeqCst) == show_gen
                && s.main_uncloaked_gen.load(Ordering::SeqCst) != show_gen
        })
        .unwrap_or(false);
    if !still_waiting {
        return;
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        finish_main_uncloak_on_main(&handle, show_gen, true, from_fallback);
    });
}

pub fn confirm_main_backdrop_painted(app: &AppHandle, show_gen: u64) {
    confirm_main_backdrop_painted_inner(app, show_gen, false);
}

fn log_backdrop_sample_if_needed(tag: &str, p: &crate::backdrop_luma::BackdropLumaPayload) {
    let is_first = !LOGGED_FIRST_LUMA_SAMPLE.swap(true, Ordering::SeqCst);
    if is_first || p.elapsed_us >= 25000 {
        logger::info(
            "window",
            &format!(
                "backdrop luma ({tag}) elapsed={}us ({:.2}ms) top={:.2} body={:.2} bottom={:.2} overall={:.2}",
                p.elapsed_us,
                p.elapsed_us as f64 / 1000.0,
                p.top,
                p.body,
                p.bottom,
                p.overall
            ),
        );
    }
}

fn schedule_outer_ring_sample(app: &AppHandle, x: i32, y: i32, w: i32, h: i32, delay_ms: u64) {
    let Some(state) = app.try_state::<WindowState>() else {
        return;
    };
    let gen = state.backdrop_luma_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let handle = app.clone();
    std::thread::spawn(move || {
        if delay_ms > 0 {
            std::thread::sleep(Duration::from_millis(delay_ms));
        }
        let still_valid = handle
            .try_state::<WindowState>()
            .map(|s| {
                s.backdrop_luma_gen.load(Ordering::SeqCst) == gen
                    && s.visible.load(Ordering::SeqCst)
            })
            .unwrap_or(false);
        if !still_valid {
            return;
        }
        if !should_sample_backdrop_luma(&handle) {
            emit_backdrop_luma(&handle, crate::backdrop_luma::BackdropLumaPayload::default());
            return;
        }
        let bounds = crate::backdrop_luma::virtual_screen_bounds();
        if let Some(payload) = crate::backdrop_luma::sample_outer_ring_luma(x, y, w, h, bounds) {
            let latest_ok = handle
                .try_state::<WindowState>()
                .map(|s| {
                    s.backdrop_luma_gen.load(Ordering::SeqCst) == gen
                        && s.visible.load(Ordering::SeqCst)
                })
                .unwrap_or(false);
            if latest_ok {
                log_backdrop_sample_if_needed("ring", &payload);
                emit_backdrop_luma(&handle, payload);
            }
        }
    });
}

pub fn refresh_backdrop_luma_if_visible(app: &AppHandle) {
    if !is_main_visible(app) {
        return;
    }
    if !should_sample_backdrop_luma(app) {
        if let Some(state) = app.try_state::<WindowState>() {
            state.backdrop_luma_gen.fetch_add(1, Ordering::SeqCst);
        }
        emit_backdrop_luma(app, crate::backdrop_luma::BackdropLumaPayload::default());
        return;
    }
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) else {
        return;
    };
    let w = size.width as i32;
    let h = size.height as i32;
    let from_grid = app
        .try_state::<WindowState>()
        .and_then(|s| s.backdrop_luma_grid.lock().ok().and_then(|g| g.as_ref().and_then(|grid| grid.query_rect(pos.x, pos.y, w, h))));
    if let Some(payload) = from_grid {
        emit_backdrop_luma(app, payload);
    } else {
        schedule_outer_ring_sample(app, pos.x, pos.y, w, h, 30);
    }
}

const MAIN_WIN_LOGICAL_W: f64 = 680.0;
const MAIN_WIN_LOGICAL_H: f64 = 446.0;
const SETTINGS_WIN_LOGICAL_W: f64 = 820.0;
const SETTINGS_WIN_LOGICAL_H: f64 = 560.0;
const PROGRAMMATIC_MOVE_SUPPRESS_MS: u64 = 180;

fn positions_file_path(app: &AppHandle) -> Option<PathBuf> {
    crate::settings::config_dir(app)
        .ok()
        .map(|d| d.join("window-positions.json"))
}

pub fn load_window_positions(app: &AppHandle) -> WindowPositionsStore {
    let Some(path) = positions_file_path(app) else {
        return WindowPositionsStore::default();
    };
    let Ok(raw) = fs::read_to_string(&path) else {
        return WindowPositionsStore::default();
    };
    serde_json::from_str::<WindowPositionsStore>(crate::util::strip_utf8_bom(&raw))
        .unwrap_or_default()
}

fn schedule_save_positions(app: &AppHandle) {
    let Some(state) = app.try_state::<WindowState>() else {
        return;
    };
    let gen = state.positions_save_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(350));
        let snapshot = {
            let Some(st) = handle.try_state::<WindowState>() else {
                return;
            };
            if st.positions_save_gen.load(Ordering::SeqCst) != gen {
                return;
            }
            st.positions.lock().ok().map(|g| g.clone())
        };
        let (Some(store), Some(path)) = (snapshot, positions_file_path(&handle)) else {
            return;
        };
        if let Ok(json) = serde_json::to_string_pretty(&store) {
            if let Err(e) = atomic_write_str(&path, &format!("{json}\n")) {
                logger::warn("window", &format!("failed to save window positions: {e}"));
            }
        }
    });
}

pub fn format_monitor_key(
    name: &str,
    pos_x: i32,
    pos_y: i32,
    width: u32,
    height: u32,
) -> String {
    format!("{name}|{pos_x},{pos_y},{width}x{height}")
}

pub(crate) fn get_viewer_bounds(app: &AppHandle, device_id: &str) -> Option<SavedViewerBounds> {
    let state = app.try_state::<WindowState>()?;
    let guard = state.positions.lock().ok()?;
    guard.tailremote_viewers.get(device_id).cloned()
}

pub(crate) fn save_viewer_bounds(
    app: &AppHandle,
    device_id: &str,
    bounds: SavedViewerBounds,
) {
    let Some(state) = app.try_state::<WindowState>() else {
        return;
    };
    let changed = if let Ok(mut store) = state.positions.lock() {
        if store.tailremote_viewers.get(device_id) == Some(&bounds) {
            false
        } else {
            store
                .tailremote_viewers
                .insert(device_id.to_string(), bounds);
            true
        }
    } else {
        false
    };
    if changed {
        schedule_save_positions(app);
    }
}

pub(crate) fn monitor_key(monitor: &tauri::Monitor) -> String {
    let name = monitor
        .name()
        .map(|s| s.as_str())
        .unwrap_or("monitor");
    let pos = monitor.position();
    let size = monitor.size();
    format_monitor_key(name, pos.x, pos.y, size.width, size.height)
}

#[allow(clippy::too_many_arguments)]
pub fn clamp_point_to_work_area(
    x: i32,
    y: i32,
    win_w: i32,
    win_h: i32,
    work_x: i32,
    work_y: i32,
    work_w: i32,
    work_h: i32,
) -> (i32, i32) {
    let max_x = (work_x + work_w - win_w).max(work_x);
    let max_y = (work_y + work_h - win_h).max(work_y);
    (x.clamp(work_x, max_x), y.clamp(work_y, max_y))
}

fn is_in_programmatic_move(slot: &Mutex<Option<Instant>>) -> bool {
    slot.lock()
        .ok()
        .and_then(|g| *g)
        .map(|until| Instant::now() < until)
        .unwrap_or(false)
}

fn mark_programmatic_move(slot: &Mutex<Option<Instant>>) {
    if let Ok(mut guard) = slot.lock() {
        *guard = Some(Instant::now() + Duration::from_millis(PROGRAMMATIC_MOVE_SUPPRESS_MS));
    }
}

pub struct BlurSuppressGuard {
    app: AppHandle,
}

impl BlurSuppressGuard {
    pub fn enter(app: AppHandle) -> Self {
        if let Some(state) = app.try_state::<WindowState>() {
            state.blur_suppress_count.fetch_add(1, Ordering::SeqCst);
        }
        Self { app }
    }
}

impl Drop for BlurSuppressGuard {
    fn drop(&mut self) {
        if let Some(state) = self.app.try_state::<WindowState>() {
            let _ = state.blur_suppress_count.try_update(
                Ordering::SeqCst,
                Ordering::SeqCst,
                |cur| Some(cur.saturating_sub(1)),
            );
        }
    }
}

pub fn set_frontend_blur_suppress(app: &AppHandle, suppressed: bool) {
    if let Some(state) = app.try_state::<WindowState>() {
        state
            .frontend_blur_suppress
            .store(suppressed, Ordering::SeqCst);
    }
}

pub fn mark_main_typed(app: &AppHandle) {
    if let Some(state) = app.try_state::<WindowState>() {
        state.main_user_typed.store(true, Ordering::SeqCst);
    }
}

pub fn refocus_main_if_visible(app: &AppHandle) {
    if !is_main_visible(app) {
        return;
    }
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if let Some(state) = app.try_state::<WindowState>() {
        if let Ok(mut guard) = state.last_shown.lock() {
            *guard = Some(Instant::now());
        }
    }
    if let Ok(raw_hwnd) = window.hwnd() {
        let activated = unsafe { SetForegroundWindow(HWND(raw_hwnd.0 as *mut c_void)).as_bool() };
        if !activated {
            let _ = window.set_focus();
        }
    } else {
        let _ = window.set_focus();
    }
}

fn record_window_position(
    app: &AppHandle,
    window: &WebviewWindow,
    pos: PhysicalPosition<i32>,
    is_settings: bool,
) {
    if pos.x <= -10000 || pos.y <= -10000 {
        return;
    }
    let Some(state) = app.try_state::<WindowState>() else {
        return;
    };
    if is_settings {
        if !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
            return;
        }
        if is_in_programmatic_move(&state.settings_programmatic_move_until) {
            return;
        }
    } else {
        if !state.visible.load(Ordering::SeqCst) {
            return;
        }
        if state.appearance_preview_active.load(Ordering::SeqCst) {
            return;
        }
        if is_in_programmatic_move(&state.main_programmatic_move_until) {
            return;
        }
    }

    let size = window.outer_size().ok();
    let (cx, cy) = match size {
        Some(s) => (pos.x + (s.width as i32) / 2, pos.y + (s.height as i32) / 2),
        None => (pos.x, pos.y),
    };
    let Some(monitor) = monitor_at_point(window, cx, cy) else {
        return;
    };
    let key = monitor_key(&monitor);
    let point = SavedPoint { x: pos.x, y: pos.y };
    let changed = if let Ok(mut store) = state.positions.lock() {
        let map = if is_settings {
            &mut store.settings
        } else {
            &mut store.main
        };
        if map.get(&key) == Some(&point) {
            false
        } else {
            map.insert(key, point);
            true
        }
    } else {
        false
    };
    if changed {
        schedule_save_positions(app);
    }
}

pub fn resolve_hud_monitor_rect(app: &AppHandle) -> (i32, i32, i32, i32, f64) {
    if let Some(window) = app.get_webview_window("main") {
        let monitor = if is_main_visible(app) {
            window
                .current_monitor()
                .ok()
                .flatten()
                .or_else(|| monitor_at_cursor(&window))
        } else {
            let mode = app
                .try_state::<WindowState>()
                .and_then(|s| s.multi_monitor_mode.lock().ok().map(|g| g.clone()))
                .unwrap_or_else(|| "cursor".into());
            if mode == "primary" {
                window
                    .primary_monitor()
                    .ok()
                    .flatten()
                    .or_else(|| monitor_at_cursor(&window))
            } else {
                monitor_at_cursor(&window)
            }
        };
        if let Some(m) = monitor {
            let work = m.work_area();
            return (
                work.position.x,
                work.position.y,
                work.size.width as i32,
                work.size.height as i32,
                m.scale_factor(),
            );
        }
    }
    if let Some(m) = app.primary_monitor().ok().flatten() {
        let work = m.work_area();
        return (
            work.position.x,
            work.position.y,
            work.size.width as i32,
            work.size.height as i32,
            m.scale_factor(),
        );
    }
    (0, 0, 1920, 1080, 1.0)
}

const TRAY_MENU_WIDTH: f64 = 232.0;
const TRAY_MENU_HEIGHT: f64 = 352.0;

static MAIN_CREATING: AtomicBool = AtomicBool::new(false);

struct MainCreatingGuard;
impl Drop for MainCreatingGuard {
    fn drop(&mut self) {
        MAIN_CREATING.store(false, Ordering::SeqCst);
    }
}

static TRAY_CREATING: AtomicBool = AtomicBool::new(false);

struct TrayCreatingGuard;
impl Drop for TrayCreatingGuard {
    fn drop(&mut self) {
        TRAY_CREATING.store(false, Ordering::SeqCst);
    }
}

pub fn is_main_visible(app: &AppHandle) -> bool {
    app.try_state::<WindowState>()
        .map(|s| s.visible.load(Ordering::SeqCst))
        .unwrap_or(false)
}

fn set_cloaked(hwnd: HWND, cloaked: bool) {
    unsafe {
        let val: i32 = if cloaked { 1 } else { 0 };
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_CLOAK,
            &val as *const _ as *const c_void,
            size_of::<i32>() as u32,
        );
    }
}

fn set_hidden_interaction(hwnd: HWND, hidden: bool) {
    unsafe {
        let ex = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        if hidden {
            let _ = EnableWindow(hwnd, BOOL(0));
            let _ = SetWindowLongW(
                hwnd,
                GWL_EXSTYLE,
                (ex | WS_EX_TRANSPARENT.0 | WS_EX_NOACTIVATE.0) as i32,
            );
            let _ = SetWindowPos(
                hwnd,
                HWND_BOTTOM,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        } else {
            let _ = SetWindowLongW(
                hwnd,
                GWL_EXSTYLE,
                (ex & !(WS_EX_TRANSPARENT.0 | WS_EX_NOACTIVATE.0)) as i32,
            );
            let _ = EnableWindow(hwnd, BOOL(1));
            let _ = SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }
}

/// Keeps a cloaked HWND completely invisible, disabled, click-through, and non-activating,
/// while lifting it out of HWND_BOTTOM so Chromium's occlusion tracker lets Viz rasterize
/// and commit frames normally.
fn set_cloaked_paint_ready(hwnd: HWND) {
    unsafe {
        let ex = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        let _ = EnableWindow(hwnd, BOOL(0));
        let _ = SetWindowLongW(
            hwnd,
            GWL_EXSTYLE,
            (ex | WS_EX_TRANSPARENT.0 | WS_EX_NOACTIVATE.0) as i32,
        );
        let _ = SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
    }
}

static SETTINGS_CREATING: AtomicBool = AtomicBool::new(false);

struct CreatingGuard;
impl Drop for CreatingGuard {
    fn drop(&mut self) {
        SETTINGS_CREATING.store(false, Ordering::SeqCst);
    }
}

struct CloakGuard(HWND);
impl CloakGuard {
    fn cloak(hwnd: HWND) -> Self {
        unsafe {
            let cloaked: i32 = 1;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_CLOAK,
                &cloaked as *const _ as *const c_void,
                size_of::<i32>() as u32,
            );
        }
        Self(hwnd)
    }
}
impl Drop for CloakGuard {
    fn drop(&mut self) {
        unsafe {
            let cloaked: i32 = 0;
            let _ = DwmSetWindowAttribute(
                self.0,
                DWMWA_CLOAK,
                &cloaked as *const _ as *const c_void,
                size_of::<i32>() as u32,
            );
        }
    }
}

#[repr(C)]
struct AccentPolicy {
    accent_state: u32,
    accent_flags: u32,
    gradient_color: u32,
    animation_id: u32,
}

#[repr(C)]
struct WindowCompositionAttribData {
    attrib: u32,
    pv_data: *mut c_void,
    cb_data: usize,
}

fn apply_swca_policy(hwnd: HWND, accent_state: u32, accent_flags: u32, color: (u8, u8, u8, u8)) -> bool {
    type SetWindowCompositionAttributeFn =
        unsafe extern "system" fn(HWND, *mut WindowCompositionAttribData) -> BOOL;
    unsafe {
        let Ok(module) = GetModuleHandleA(PCSTR(b"user32.dll\0".as_ptr())) else {
            return false;
        };
        let Some(proc_addr) = GetProcAddress(module, PCSTR(b"SetWindowCompositionAttribute\0".as_ptr()))
        else {
            return false;
        };
        let set_attr: SetWindowCompositionAttributeFn = std::mem::transmute(proc_addr);
        let mut policy = AccentPolicy {
            accent_state,
            accent_flags,
            gradient_color: (color.0 as u32)
                | ((color.1 as u32) << 8)
                | ((color.2 as u32) << 16)
                | ((color.3 as u32) << 24),
            animation_id: 0,
        };
        let mut data = WindowCompositionAttribData {
            attrib: 0x13, // WCA_ACCENT_POLICY
            pv_data: &mut policy as *mut _ as *mut c_void,
            cb_data: size_of::<AccentPolicy>(),
        };
        set_attr(hwnd, &mut data).as_bool()
    }
}

fn apply_swca_blur(hwnd: HWND) -> bool {
    apply_swca_policy(hwnd, 3, 2, (0, 0, 0, 0))
}

fn apply_swca_acrylic(hwnd: HWND, color: (u8, u8, u8, u8)) -> bool {
    let alpha = if color.3 == 0 { 1 } else { color.3 };
    apply_swca_policy(hwnd, 4, 0, (color.0, color.1, color.2, alpha))
}

pub fn is_system_dark_theme() -> bool {
    let subkey = crate::util::to_wide_null(
        r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
    );
    let value_name = crate::util::to_wide_null("AppsUseLightTheme");
    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            0,
            KEY_READ,
            &mut hkey,
        )
        .is_err()
        {
            return true;
        }
        let mut data: u32 = 0;
        let mut data_len: u32 = size_of::<u32>() as u32;
        let mut val_type = REG_VALUE_TYPE(0);
        let status = RegQueryValueExW(
            hkey,
            PCWSTR(value_name.as_ptr()),
            None,
            Some(&mut val_type),
            Some(&mut data as *mut u32 as *mut u8),
            Some(&mut data_len),
        );
        let _ = RegCloseKey(hkey);
        if status.is_err() {
            return true;
        }
        data == 0
    }
}

pub fn resolve_is_dark(theme_mode: &str) -> bool {
    match theme_mode.trim() {
        "dark" => true,
        "light" => false,
        _ => is_system_dark_theme(),
    }
}

pub fn current_effective_is_dark(app: &AppHandle) -> bool {
    let mode = app
        .try_state::<WindowState>()
        .and_then(|s| s.theme_mode.lock().ok().map(|g| g.clone()))
        .unwrap_or_else(|| "system".into());
    resolve_is_dark(&mode)
}

pub(crate) fn apply_dwm_chrome_flags(hwnd: HWND, is_dark: bool) {
    unsafe {
        let dark: u32 = if is_dark { 1 } else { 0 };
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            &dark as *const _ as *const c_void,
            size_of::<u32>() as u32,
        );
        let disable: i32 = 1;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_TRANSITIONS_FORCEDISABLED,
            &disable as *const _ as *const c_void,
            size_of::<i32>() as u32,
        );
        let corner = DWMWCP_ROUND.0;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &corner as *const _ as *const c_void,
            size_of::<i32>() as u32,
        );
    }
}

fn prepare_dwm_surface(hwnd: HWND, is_dark: bool) {
    unsafe {
        // Keep tao's WS_CAPTION intact so WM_NCCALCSIZE shadow insets keep DWM frame suppressed.
        // Disable tao's empty-region DwmEnableBlurBehindWindow that suppresses Win11 blur.
        let bb = DWM_BLURBEHIND {
            dwFlags: DWM_BB_ENABLE,
            fEnable: BOOL(0),
            hRgnBlur: HRGN::default(),
            fTransitionOnMaximized: BOOL(0),
        };
        let _ = DwmEnableBlurBehindWindow(hwnd, &bb);
        apply_dwm_chrome_flags(hwnd, is_dark);
    }
}

fn reset_extended_frame_if_needed(app: &AppHandle, hwnd: HWND) {
    let was_extended = app
        .try_state::<WindowState>()
        .map(|s| s.extended_frame.swap(false, Ordering::SeqCst))
        .unwrap_or(false);
    if was_extended {
        unsafe {
            let none = DWMSBT_NONE.0;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_SYSTEMBACKDROP_TYPE,
                &none as *const _ as *const c_void,
                size_of::<i32>() as u32,
            );
            let default_border: u32 = 0xFFFF_FFFF; // DWMWA_COLOR_DEFAULT
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_BORDER_COLOR,
                &default_border as *const _ as *const c_void,
                size_of::<u32>() as u32,
            );
            let margins = MARGINS {
                cxLeftWidth: 0,
                cxRightWidth: 0,
                cyTopHeight: 0,
                cyBottomHeight: 0,
            };
            let _ = DwmExtendFrameIntoClientArea(hwnd, &margins);
        }
    }
}

fn apply_material_on_window(
    app: &AppHandle,
    window: &WebviewWindow,
    material: &str,
    glass_opacity: f64,
    is_dark: bool,
) -> String {
    let Ok(raw_hwnd) = window.hwnd() else {
        return "solid".into();
    };
    let hwnd = HWND(raw_hwnd.0 as *mut c_void);
    prepare_dwm_surface(hwnd, is_dark);

    match material {
        "solid" => {
            reset_extended_frame_if_needed(app, hwnd);
            let _ = apply_swca_policy(hwnd, 0, 0, (0, 0, 0, 0));
            let bg = if is_dark {
                Color(24, 27, 34, 255)
            } else {
                Color(245, 247, 251, 255)
            };
            let _ = window.set_background_color(Some(bg));
            "solid".into()
        }
        "mica" => {
            let _ = apply_swca_policy(hwnd, 0, 0, (0, 0, 0, 0));
            let _ = window.set_background_color(Some(Color(0, 0, 0, 0)));
            unsafe {
                let no_border: u32 = 0xFFFF_FFFE; // DWMWA_COLOR_NONE
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWA_BORDER_COLOR,
                    &no_border as *const _ as *const c_void,
                    size_of::<u32>() as u32,
                );
                let margins = MARGINS {
                    cxLeftWidth: -1,
                    cxRightWidth: -1,
                    cyTopHeight: -1,
                    cyBottomHeight: -1,
                };
                let _ = DwmExtendFrameIntoClientArea(hwnd, &margins);
                if let Some(state) = app.try_state::<WindowState>() {
                    state.extended_frame.store(true, Ordering::SeqCst);
                }
                // Prefer Mica Alt (DWMSBT_TABBEDWINDOW) for richer wallpaper tinting, fallback to DWMSBT_MAINWINDOW
                let mica_alt = DWMSBT_TABBEDWINDOW.0;
                if DwmSetWindowAttribute(
                    hwnd,
                    DWMWA_SYSTEMBACKDROP_TYPE,
                    &mica_alt as *const _ as *const c_void,
                    size_of::<i32>() as u32,
                )
                .is_ok()
                {
                    return "mica".into();
                }
                let mica = DWMSBT_MAINWINDOW.0;
                if DwmSetWindowAttribute(
                    hwnd,
                    DWMWA_SYSTEMBACKDROP_TYPE,
                    &mica as *const _ as *const c_void,
                    size_of::<i32>() as u32,
                )
                .is_ok()
                {
                    return "mica".into();
                }
            }
            reset_extended_frame_if_needed(app, hwnd);
            let tint = if is_dark {
                (12, 16, 26, 210)
            } else {
                (244, 247, 252, 224)
            };
            if apply_swca_acrylic(hwnd, tint) {
                "mica".into()
            } else {
                "solid".into()
            }
        }
        _ => {
            // Primary: low-alpha SWCA Acrylic (never extend frame on primary path)
            reset_extended_frame_if_needed(app, hwnd);
            let _ = window.set_background_color(Some(Color(0, 0, 0, 0)));
            let t = ((glass_opacity.clamp(0.18, 0.68) - 0.18) / 0.50).clamp(0.0, 1.0);
            let tint = if is_dark {
                // 0.20 (crystal) -> ~28 alpha (ultra-sheer); 0.56 (frosted) -> ~134 alpha (dense matte)
                let alpha = (22.0 + t * 148.0).round().clamp(22.0, 170.0) as u8;
                (8, 12, 22, alpha)
            } else {
                // 0.20 (crystal) -> ~78 alpha (airy); 0.56 (frosted) -> ~178 alpha (milky matte)
                let light_alpha = (72.0 + t * 140.0).round().clamp(72.0, 212.0) as u8;
                (246, 248, 252, light_alpha)
            };
            if apply_swca_acrylic(hwnd, tint) {
                return "acrylic".into();
            }
            if apply_swca_blur(hwnd) {
                return "blur".into();
            }
            unsafe {
                let margins = MARGINS {
                    cxLeftWidth: -1,
                    cxRightWidth: -1,
                    cyTopHeight: -1,
                    cyBottomHeight: -1,
                };
                let _ = DwmExtendFrameIntoClientArea(hwnd, &margins);
                if let Some(state) = app.try_state::<WindowState>() {
                    state.extended_frame.store(true, Ordering::SeqCst);
                }
                let acrylic = DWMSBT_TRANSIENTWINDOW.0;
                if DwmSetWindowAttribute(
                    hwnd,
                    DWMWA_SYSTEMBACKDROP_TYPE,
                    &acrylic as *const _ as *const c_void,
                    size_of::<i32>() as u32,
                )
                .is_ok()
                {
                    return "acrylic".into();
                }
            }
            "solid".into()
        }
    }
}

pub fn apply_main_appearance(app: &AppHandle, material: &str, glass_opacity: f64) -> String {
    let Some(window) = app.get_webview_window("main") else {
        return "solid".into();
    };
    let is_dark = current_effective_is_dark(app);
    let applied = apply_material_on_window(app, &window, material, glass_opacity, is_dark);
    if let Some(state) = app.try_state::<WindowState>() {
        if let Ok(mut guard) = state.material.lock() {
            *guard = applied.clone();
        }
    }
    logger::info(
        "window",
        &format!(
            "applied appearance material={applied}, glass_opacity={glass_opacity:.2}, is_dark={is_dark}"
        ),
    );
    applied
}

pub fn apply_theme_to_all_windows(
    app: &AppHandle,
    material: &str,
    glass_opacity: f64,
    theme_mode: &str,
) {
    let normalized_mode = match theme_mode.trim() {
        "dark" => "dark",
        "light" => "light",
        _ => "system",
    };
    if let Some(state) = app.try_state::<WindowState>() {
        if let Ok(mut guard) = state.theme_mode.lock() {
            *guard = normalized_mode.to_string();
        }
    }
    let is_dark = resolve_is_dark(normalized_mode);
    apply_main_appearance(app, material, glass_opacity);
    if let Some(settings_win) = app.get_webview_window("settings") {
        let bg = if is_dark {
            Color(21, 24, 32, 255)
        } else {
            Color(243, 245, 249, 255)
        };
        let _ = settings_win.set_background_color(Some(bg));
        if let Ok(raw_hwnd) = settings_win.hwnd() {
            apply_dwm_chrome_flags(HWND(raw_hwnd.0 as *mut c_void), is_dark);
        }
    }
    if let Some(tray_win) = app.get_webview_window("tray-menu") {
        apply_tray_menu_surface(&tray_win, is_dark);
    }
    crate::tailremote_viewer::sync_theme(app, is_dark);
}

fn find_webview_render_hwnd(main_hwnd: HWND) -> Option<HWND> {
    unsafe extern "system" fn enum_child_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let out_ptr = lparam.0 as *mut Option<HWND>;
        if out_ptr.is_null() {
            return BOOL(0);
        }
        let mut buf = [0u16; 64];
        let len = GetClassNameW(hwnd, &mut buf);
        if len > 0 {
            let cls = String::from_utf16_lossy(&buf[..len as usize]);
            if cls == "Chrome_RenderWidgetHostHWND" {
                *out_ptr = Some(hwnd);
                return BOOL(0);
            }
        }
        BOOL(1)
    }

    unsafe {
        let mut found: Option<HWND> = None;
        let _ = EnumChildWindows(
            main_hwnd,
            Some(enum_child_proc),
            LPARAM(&mut found as *mut Option<HWND> as isize),
        );
        found
    }
}

fn find_webview_focus_hwnd(main_hwnd: HWND) -> HWND {
    if let Some(render_hwnd) = find_webview_render_hwnd(main_hwnd) {
        return render_hwnd;
    }

    unsafe extern "system" fn enum_widget_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let out_ptr = lparam.0 as *mut Option<HWND>;
        if out_ptr.is_null() {
            return BOOL(0);
        }
        let mut buf = [0u16; 64];
        let len = GetClassNameW(hwnd, &mut buf);
        if len > 0 {
            let cls = String::from_utf16_lossy(&buf[..len as usize]);
            if cls == "Chrome_WidgetWin_1" {
                *out_ptr = Some(hwnd);
                return BOOL(0);
            }
        }
        BOOL(1)
    }

    unsafe {
        let mut gui_info = GUITHREADINFO {
            cbSize: size_of::<GUITHREADINFO>() as u32,
            ..Default::default()
        };
        if GetGUIThreadInfo(0, &mut gui_info).is_ok() {
            let f = gui_info.hwndFocus;
            if !f.0.is_null() && f != main_hwnd && GetAncestor(f, GA_ROOT) == main_hwnd {
                return f;
            }
        }
        let mut found: Option<HWND> = None;
        let _ = EnumChildWindows(
            main_hwnd,
            Some(enum_widget_proc),
            LPARAM(&mut found as *mut Option<HWND> as isize),
        );
        found.unwrap_or(main_hwnd)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ImeProfileKind {
    MicrosoftBuiltIn,
    ThirdPartyChinese,
    NonChineseLayout,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ImeProfileInfo {
    kind: ImeProfileKind,
    lang_id: usize,
    label: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ImePassOutcome {
    NoChangeNeeded,
    Switched,
    SwitchedViaConversionOpen1,
    AbortedOrFailed,
}

const IME_CMODE_NATIVE: usize = 0x0001;
const IME_CMODE_SYMBOL: usize = 0x0400;
const WM_IME_CONTROL: u32 = 0x0283;
const IMC_GETCONVERSIONMODE: usize = 0x0001;
const IMC_SETCONVERSIONMODE: usize = 0x0002;
const IMC_GETOPENSTATUS: usize = 0x0005;
const IMC_SETOPENSTATUS: usize = 0x0006;

const CLSID_MS_PINYIN: GUID = GUID::from_u128(0x81D4E9C9_1D3B_41BC_9E6C_4B40BF79E35E);
const CLSID_MS_WUBI: GUID = GUID::from_u128(0x6A498709_E00B_4C45_A018_8F9E4081AE40);
const CLSID_MS_BOPOMOFO: GUID = GUID::from_u128(0xB115690A_EA02_48D5_A231_E3578D2FDF80);
const CLSID_MS_CHANGJIE: GUID = GUID::from_u128(0x531FDEBF_9B4C_4A43_A2AA_960E8FCDC732);
const CLSID_WETYPE: GUID = GUID::from_u128(0xE2F76A22_0B3C_44FA_9894_4169A0A1B75A);
const CLSID_SOGOU: GUID = GUID::from_u128(0xE7EA138E_69F8_11D7_A6EA_00065B844310);
const CLSID_RIME: GUID = GUID::from_u128(0xA3F4CDED_B1E9_41EE_9CA6_7B4D0DE6CB0A);

struct ComUninitGuard;

impl Drop for ComUninitGuard {
    fn drop(&mut self) {
        unsafe {
            CoUninitialize();
        }
    }
}

fn query_active_tsf_clsid() -> Option<GUID> {
    unsafe {
        let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let _com_guard = if hr == S_OK || hr == S_FALSE {
            Some(ComUninitGuard)
        } else if hr == RPC_E_CHANGED_MODE {
            None
        } else {
            return None;
        };

        let mgr: ITfInputProcessorProfileMgr =
            CoCreateInstance(&CLSID_TF_InputProcessorProfiles, None, CLSCTX_INPROC_SERVER).ok()?;
        let mut profile = TF_INPUTPROCESSORPROFILE::default();
        mgr.GetActiveProfile(&GUID_TFCAT_TIP_KEYBOARD, &mut profile)
            .ok()?;
        if profile.clsid == GUID::zeroed() {
            None
        } else {
            Some(profile.clsid)
        }
    }
}

fn classify_ime_profile(hkl_raw: usize, tsf_clsid: Option<GUID>) -> ImeProfileInfo {
    let lang_id = hkl_raw & 0xFFFF;
    let primary_lang = lang_id & 0x03FF;
    if primary_lang != 0x0004 {
        return ImeProfileInfo {
            kind: ImeProfileKind::NonChineseLayout,
            lang_id,
            label: format!("non-zh({lang_id:#x})"),
        };
    }

    if ((hkl_raw >> 16) & 0xF000) == 0xE000 {
        return ImeProfileInfo {
            kind: ImeProfileKind::ThirdPartyChinese,
            lang_id,
            label: format!("imm({hkl_raw:#x})"),
        };
    }

    if let Some(clsid) = tsf_clsid {
        if clsid == CLSID_MS_PINYIN {
            return ImeProfileInfo {
                kind: ImeProfileKind::MicrosoftBuiltIn,
                lang_id,
                label: "ms-pinyin".into(),
            };
        }
        if clsid == CLSID_MS_WUBI {
            return ImeProfileInfo {
                kind: ImeProfileKind::MicrosoftBuiltIn,
                lang_id,
                label: "ms-wubi".into(),
            };
        }
        if clsid == CLSID_MS_BOPOMOFO {
            return ImeProfileInfo {
                kind: ImeProfileKind::MicrosoftBuiltIn,
                lang_id,
                label: "ms-bopomofo".into(),
            };
        }
        if clsid == CLSID_MS_CHANGJIE {
            return ImeProfileInfo {
                kind: ImeProfileKind::MicrosoftBuiltIn,
                lang_id,
                label: "ms-changjie".into(),
            };
        }
        let label = if clsid == CLSID_WETYPE {
            "wetype".into()
        } else if clsid == CLSID_SOGOU {
            "sogou".into()
        } else if clsid == CLSID_RIME {
            "rime".into()
        } else {
            format!("tsf({clsid:?})")
        };
        return ImeProfileInfo {
            kind: ImeProfileKind::ThirdPartyChinese,
            lang_id,
            label,
        };
    }

    ImeProfileInfo {
        kind: ImeProfileKind::ThirdPartyChinese,
        lang_id,
        label: "unknown-zh".into(),
    }
}

fn detect_ime_profile_for_hwnd(target: HWND, ui_tsf_clsid: Option<GUID>) -> ImeProfileInfo {
    let tid = unsafe { GetWindowThreadProcessId(target, None) };
    let hkl = unsafe { GetKeyboardLayout(tid) };
    let clsid = ui_tsf_clsid.or_else(query_active_tsf_clsid);
    classify_ime_profile(hkl.0 as usize, clsid)
}

fn is_ime_english(kind: ImeProfileKind, conv: usize, open: usize) -> bool {
    match kind {
        ImeProfileKind::NonChineseLayout => true,
        ImeProfileKind::MicrosoftBuiltIn => open == 0 || (conv & IME_CMODE_NATIVE) == 0,
        ImeProfileKind::ThirdPartyChinese => open == 0 && (conv & IME_CMODE_NATIVE) == 0,
    }
}

fn is_ime_chinese(kind: ImeProfileKind, conv: usize, open: usize) -> bool {
    match kind {
        ImeProfileKind::NonChineseLayout => false,
        ImeProfileKind::MicrosoftBuiltIn => open != 0 && (conv & IME_CMODE_NATIVE) != 0,
        ImeProfileKind::ThirdPartyChinese => open != 0,
    }
}

fn query_ime_raw(ime_hwnd: HWND) -> (usize, usize) {
    unsafe {
        let mut conv: usize = 0;
        let mut open: usize = 0;
        let _ = SendMessageTimeoutW(
            ime_hwnd,
            WM_IME_CONTROL,
            WPARAM(IMC_GETCONVERSIONMODE),
            LPARAM(0),
            SMTO_ABORTIFHUNG,
            80,
            Some(&mut conv),
        );
        let _ = SendMessageTimeoutW(
            ime_hwnd,
            WM_IME_CONTROL,
            WPARAM(IMC_GETOPENSTATUS),
            LPARAM(0),
            SMTO_ABORTIFHUNG,
            80,
            Some(&mut open),
        );
        (conv, open)
    }
}

fn any_ime_blocking_modifier_down() -> bool {
    unsafe {
        let keys = [VK_SHIFT, VK_MENU, VK_CONTROL, VK_LWIN, VK_RWIN];
        keys.iter()
            .any(|vk| (GetAsyncKeyState(vk.0 as i32) as u16 & 0x8000) != 0)
    }
}

fn send_clean_left_shift_tap() {
    unsafe {
        let down = INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VK_LSHIFT,
                    wScan: 0x2A,
                    dwFlags: Default::default(),
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        let up = INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VK_LSHIFT,
                    wScan: 0x2A,
                    dwFlags: KEYEVENTF_KEYUP,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        let _ = SendInput(&[down, up], size_of::<INPUT>() as i32);
    }
}

fn send_ime_control(ime_hwnd: HWND, cmd: usize, param: isize) {
    if ime_hwnd.0.is_null() {
        return;
    }
    let mut result: usize = 0;
    unsafe {
        let _ = SendMessageTimeoutW(
            ime_hwnd,
            WM_IME_CONTROL,
            WPARAM(cmd),
            LPARAM(param),
            SMTO_ABORTIFHUNG,
            80,
            Some(&mut result),
        );
    }
}

fn send_ime_control_both(ime_hwnd: HWND, main_ime_hwnd: HWND, cmd: usize, param: isize) {
    send_ime_control(ime_hwnd, cmd, param);
    if !main_ime_hwnd.0.is_null() && main_ime_hwnd != ime_hwnd {
        send_ime_control(main_ime_hwnd, cmd, param);
    }
}

fn reset_ime_to_english_on_hwnd(main_hwnd: HWND) {
    let target = find_webview_focus_hwnd(main_hwnd);
    let ime_hwnd = unsafe { ImmGetDefaultIMEWnd(target) };
    let main_ime_hwnd = unsafe { ImmGetDefaultIMEWnd(main_hwnd) };
    if ime_hwnd.0.is_null() && main_ime_hwnd.0.is_null() {
        return;
    }
    let profile = detect_ime_profile_for_hwnd(target, query_active_tsf_clsid());
    if profile.kind == ImeProfileKind::NonChineseLayout {
        return;
    }
    let primary = if !ime_hwnd.0.is_null() {
        ime_hwnd
    } else {
        main_ime_hwnd
    };
    send_ime_control_both(primary, main_ime_hwnd, IMC_SETCONVERSIONMODE, 0);
    if profile.kind == ImeProfileKind::ThirdPartyChinese {
        send_ime_control_both(primary, main_ime_hwnd, IMC_SETOPENSTATUS, 0);
    }
}

fn is_show_still_active_and_untyped(app: &AppHandle, expected_show_gen: u64) -> (bool, bool) {
    let Some(state) = app.try_state::<WindowState>() else {
        return (false, false);
    };
    let active = state.visible.load(Ordering::SeqCst)
        && state.main_show_gen.load(Ordering::SeqCst) == expected_show_gen;
    let typed = state.main_user_typed.load(Ordering::SeqCst);
    (active, typed)
}

pub(crate) fn is_hwnd_foreground(hwnd: HWND) -> bool {
    let fg = unsafe { GetForegroundWindow() };
    fg == hwnd || unsafe { GetAncestor(fg, GA_ROOT) } == hwnd
}

fn is_main_foreground(main_hwnd: HWND) -> bool {
    is_hwnd_foreground(main_hwnd)
}

#[allow(clippy::too_many_arguments)]
fn run_ime_enforcements_pass(
    app: &AppHandle,
    expected_show_gen: u64,
    main_hwnd: HWND,
    ime_hwnd: HWND,
    main_ime_hwnd: HWND,
    profile: &ImeProfileInfo,
    mode: &str,
    want_zh: bool,
    pass: &str,
    force_s1: bool,
) -> ImePassOutcome {
    let (active, typed) = is_show_still_active_and_untyped(app, expected_show_gen);
    if !active || typed || !is_main_foreground(main_hwnd) {
        logger::info(
            "ime",
            &format!(
                "pass={pass} target={mode} ime={} skipped active={active} typed_abort={typed}",
                profile.label
            ),
        );
        return ImePassOutcome::AbortedOrFailed;
    }

    if profile.kind == ImeProfileKind::NonChineseLayout {
        if !want_zh {
            logger::info(
                "ime",
                &format!(
                    "pass={pass} target={mode} ime={} via=non-zh-layout lang={:#x}",
                    profile.label, profile.lang_id
                ),
            );
            return ImePassOutcome::NoChangeNeeded;
        }
        logger::info(
            "ime",
            &format!(
                "pass={pass} target={mode} ime={} non_zh_layout={:#x} typed_abort=false",
                profile.label, profile.lang_id
            ),
        );
        return ImePassOutcome::AbortedOrFailed;
    }

    let (conv_before, open_before) = query_ime_raw(ime_hwnd);
    let already_matched = if want_zh {
        is_ime_chinese(profile.kind, conv_before, open_before)
    } else {
        is_ime_english(profile.kind, conv_before, open_before)
    };
    if !force_s1 && already_matched {
        return ImePassOutcome::NoChangeNeeded;
    }

    let ime_label = &profile.label;

    if !want_zh {
        if profile.kind == ImeProfileKind::MicrosoftBuiltIn {
            // Strategy 1: Microsoft built-in IMEs switch English via conversion mode
            send_ime_control_both(ime_hwnd, main_ime_hwnd, IMC_SETCONVERSIONMODE, 0);
            std::thread::sleep(Duration::from_millis(15));
            let (active, typed) = is_show_still_active_and_untyped(app, expected_show_gen);
            if !active || typed {
                logger::info(
                    "ime",
                    &format!("pass={pass} target={mode} ime={ime_label} before=({conv_before:#x},{open_before}) aborted_after_s1 typed_abort={typed}"),
                );
                return ImePassOutcome::AbortedOrFailed;
            }
            let (conv_s1, open_s1) = query_ime_raw(ime_hwnd);
            if is_ime_english(profile.kind, conv_s1, open_s1) {
                logger::info(
                    "ime",
                    &format!("pass={pass} target={mode} ime={ime_label} via=conversion-mode before=({conv_before:#x},{open_before}) after=({conv_s1:#x},{open_s1}) typed_abort=false"),
                );
                return ImePassOutcome::Switched;
            }

            // Strategy 2: fallback to IMC_SETOPENSTATUS(0) if conversion mode was ignored
            send_ime_control_both(ime_hwnd, main_ime_hwnd, IMC_SETOPENSTATUS, 0);
            std::thread::sleep(Duration::from_millis(15));
            let (active, typed) = is_show_still_active_and_untyped(app, expected_show_gen);
            if !active || typed {
                logger::info(
                    "ime",
                    &format!("pass={pass} target={mode} ime={ime_label} before=({conv_before:#x},{open_before}) aborted_after_s2 typed_abort={typed}"),
                );
                return ImePassOutcome::AbortedOrFailed;
            }
            let (conv_s2, open_s2) = query_ime_raw(ime_hwnd);
            if is_ime_english(profile.kind, conv_s2, open_s2) {
                logger::info(
                    "ime",
                    &format!("pass={pass} target={mode} ime={ime_label} via=open-status before=({conv_before:#x},{open_before}) after=({conv_s2:#x},{open_s2}) typed_abort=false"),
                );
                return ImePassOutcome::Switched;
            }
        } else {
            // Third-party Chinese IME (WeType, Sogou, Baidu, QQ, iFlytek, Rime, PalmInput, Huayu, etc.)
            let had_native_before = (conv_before & IME_CMODE_NATIVE) != 0;
            let mut conv_dropped_native = false;
            let mut cur_conv = conv_before;
            let mut cur_open = open_before;

            if had_native_before || (force_s1 && open_before == 0) {
                send_ime_control_both(ime_hwnd, main_ime_hwnd, IMC_SETCONVERSIONMODE, 0);
                std::thread::sleep(Duration::from_millis(15));
                let (active, typed) = is_show_still_active_and_untyped(app, expected_show_gen);
                if !active || typed {
                    logger::info(
                        "ime",
                        &format!("pass={pass} target={mode} ime={ime_label} before=({conv_before:#x},{open_before}) aborted_after_s1 typed_abort={typed}"),
                    );
                    return ImePassOutcome::AbortedOrFailed;
                }
                let (conv_s1, open_s1) = query_ime_raw(ime_hwnd);
                cur_conv = conv_s1;
                cur_open = open_s1;
                conv_dropped_native = had_native_before && (conv_s1 & IME_CMODE_NATIVE) == 0;
                if is_ime_english(profile.kind, conv_s1, open_s1) {
                    logger::info(
                        "ime",
                        &format!("pass={pass} target={mode} ime={ime_label} via=conversion-mode before=({conv_before:#x},{open_before}) after=({conv_s1:#x},{open_s1}) typed_abort=false"),
                    );
                    return ImePassOutcome::Switched;
                }
            }

            // Strategy 2: always push IMC_SETOPENSTATUS(0) when cur_open != 0 (fixes WeType (0x0, 1))
            if cur_open != 0 {
                send_ime_control_both(ime_hwnd, main_ime_hwnd, IMC_SETOPENSTATUS, 0);
                if (cur_conv & IME_CMODE_NATIVE) != 0 {
                    send_ime_control_both(ime_hwnd, main_ime_hwnd, IMC_SETCONVERSIONMODE, 0);
                }
                std::thread::sleep(Duration::from_millis(20));
                let (active, typed) = is_show_still_active_and_untyped(app, expected_show_gen);
                if !active || typed {
                    logger::info(
                        "ime",
                        &format!("pass={pass} target={mode} ime={ime_label} before=({conv_before:#x},{open_before}) aborted_after_s2 typed_abort={typed}"),
                    );
                    return ImePassOutcome::AbortedOrFailed;
                }
                let (conv_s2, open_s2) = query_ime_raw(ime_hwnd);
                if is_ime_english(profile.kind, conv_s2, open_s2) {
                    logger::info(
                        "ime",
                        &format!("pass={pass} target={mode} ime={ime_label} via=open-status before=({conv_before:#x},{open_before}) after=({conv_s2:#x},{open_s2}) typed_abort=false"),
                    );
                    return ImePassOutcome::Switched;
                }
                if conv_dropped_native {
                    logger::info(
                        "ime",
                        &format!("pass={pass} target={mode} ime={ime_label} via=conversion-mode-open1 before=({conv_before:#x},{open_before}) after=({conv_s2:#x},{open_s2}) typed_abort=false"),
                    );
                    return ImePassOutcome::SwitchedViaConversionOpen1;
                }
            }
        }
    } else {
        // Target = Chinese
        send_ime_control_both(ime_hwnd, main_ime_hwnd, IMC_SETOPENSTATUS, 1);
        send_ime_control_both(
            ime_hwnd,
            main_ime_hwnd,
            IMC_SETCONVERSIONMODE,
            (IME_CMODE_NATIVE | IME_CMODE_SYMBOL) as isize,
        );
        std::thread::sleep(Duration::from_millis(20));
        let (active, typed) = is_show_still_active_and_untyped(app, expected_show_gen);
        if !active || typed {
            logger::info(
                "ime",
                &format!("pass={pass} target={mode} ime={ime_label} before=({conv_before:#x},{open_before}) aborted_after_s1 typed_abort={typed}"),
            );
            return ImePassOutcome::AbortedOrFailed;
        }
        let (conv_s1, open_s1) = query_ime_raw(ime_hwnd);
        if is_ime_chinese(profile.kind, conv_s1, open_s1) {
            logger::info(
                "ime",
                &format!("pass={pass} target={mode} ime={ime_label} via=open-and-conversion before=({conv_before:#x},{open_before}) after=({conv_s1:#x},{open_s1}) typed_abort=false"),
            );
            return ImePassOutcome::Switched;
        }

        // Defer blind Shift toggle on pass 1 when status reports (0, 0) so pass 2 verifies
        // whether it was stale TSF suspend or genuine English.
        if pass == "1" && open_before == 0 && conv_before == 0 {
            logger::info(
                "ime",
                &format!("pass={pass} target={mode} ime={ime_label} defer_shift_to_pass2 before=(0x0,0)"),
            );
            return ImePassOutcome::AbortedOrFailed;
        }
    }

    // Strategy 3: guarded Left-Shift tap fallback when IMM32 writes are ignored
    let deadline = Instant::now() + Duration::from_millis(350);
    while any_ime_blocking_modifier_down() {
        let (active, typed) = is_show_still_active_and_untyped(app, expected_show_gen);
        if !active || typed || Instant::now() >= deadline {
            logger::info(
                "ime",
                &format!("pass={pass} target={mode} ime={ime_label} aborted_wait_mod active={active} typed_abort={typed}"),
            );
            return ImePassOutcome::AbortedOrFailed;
        }
        std::thread::sleep(Duration::from_millis(15));
    }

    let (active, typed) = is_show_still_active_and_untyped(app, expected_show_gen);
    if !active || typed || !is_main_foreground(main_hwnd) {
        logger::info(
            "ime",
            &format!("pass={pass} target={mode} ime={ime_label} aborted_pre_shift active={active} typed_abort={typed}"),
        );
        return ImePassOutcome::AbortedOrFailed;
    }

    let (conv_pre, open_pre) = query_ime_raw(ime_hwnd);
    let pre_matched = if want_zh {
        is_ime_chinese(profile.kind, conv_pre, open_pre)
    } else {
        is_ime_english(profile.kind, conv_pre, open_pre)
    };
    if pre_matched {
        logger::info(
            "ime",
            &format!("pass={pass} target={mode} ime={ime_label} via=settled-before-shift before=({conv_before:#x},{open_before}) after=({conv_pre:#x},{open_pre}) typed_abort=false"),
        );
        return ImePassOutcome::Switched;
    }

    send_clean_left_shift_tap();
    std::thread::sleep(Duration::from_millis(25));
    let (final_conv, final_open) = query_ime_raw(ime_hwnd);
    let matched = if want_zh {
        is_ime_chinese(profile.kind, final_conv, final_open)
    } else {
        is_ime_english(profile.kind, final_conv, final_open)
    };
    logger::info(
        "ime",
        &format!(
            "pass={pass} target={mode} ime={ime_label} via=guarded-shift before=({conv_before:#x},{open_before}) after=({final_conv:#x},{final_open}) matched={matched} typed_abort=false"
        ),
    );
    if matched {
        ImePassOutcome::Switched
    } else {
        ImePassOutcome::AbortedOrFailed
    }
}

pub fn apply_default_ime_for_show(
    app: &AppHandle,
    expected_show_gen: u64,
    ui_tsf_clsid: Option<GUID>,
) {
    let mode = app
        .try_state::<WindowState>()
        .and_then(|s| s.default_input_method.lock().ok().map(|g| g.clone()))
        .unwrap_or_else(|| "en".into());
    if mode == "off" {
        return;
    }
    let Some(main_win) = app.get_webview_window("main") else {
        return;
    };
    let Ok(raw_main) = main_win.hwnd() else {
        return;
    };
    let main_hwnd = HWND(raw_main.0 as *mut c_void);
    let want_zh = mode == "zh";

    // Wait up to 100ms for foreground & Chrome_RenderWidgetHostHWND to settle
    let wait_deadline = Instant::now() + Duration::from_millis(100);
    let mut target_opt: Option<HWND> = None;
    loop {
        let (active, typed) = is_show_still_active_and_untyped(app, expected_show_gen);
        if !active || typed {
            logger::info(
                "ime",
                &format!("target={mode} aborted_initial active={active} typed_abort={typed}"),
            );
            return;
        }
        if is_main_foreground(main_hwnd) {
            if let Some(render_hwnd) = find_webview_render_hwnd(main_hwnd) {
                target_opt = Some(render_hwnd);
                break;
            }
        }
        if Instant::now() >= wait_deadline {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }

    let (active, typed) = is_show_still_active_and_untyped(app, expected_show_gen);
    if !active || typed || !is_main_foreground(main_hwnd) {
        return;
    }

    let target = target_opt.unwrap_or_else(|| find_webview_focus_hwnd(main_hwnd));
    let ime_hwnd = unsafe { ImmGetDefaultIMEWnd(target) };
    let main_ime_hwnd = unsafe { ImmGetDefaultIMEWnd(main_hwnd) };
    if ime_hwnd.0.is_null() {
        return;
    }
    let profile = detect_ime_profile_for_hwnd(target, ui_tsf_clsid);

    // Pass 1: unconditionally push target IME mode (catches stale open=0 after TSF suspend)
    let pass1_outcome = run_ime_enforcements_pass(
        app,
        expected_show_gen,
        main_hwnd,
        ime_hwnd,
        main_ime_hwnd,
        &profile,
        &mode,
        want_zh,
        "1",
        true,
    );

    // Pass 2 (+80ms): catch Chromium/TSF asynchronously restoring the previous mode
    std::thread::sleep(Duration::from_millis(80));
    let (active, typed) = is_show_still_active_and_untyped(app, expected_show_gen);
    if !active || typed || !is_main_foreground(main_hwnd) {
        return;
    }
    let target2 = find_webview_focus_hwnd(main_hwnd);
    let ime_hwnd2 = unsafe { ImmGetDefaultIMEWnd(target2) };
    if ime_hwnd2.0.is_null() {
        return;
    }
    let profile2 = detect_ime_profile_for_hwnd(target2, ui_tsf_clsid);
    let (conv2, open2) = query_ime_raw(ime_hwnd2);
    let need_pass2 = if !want_zh && pass1_outcome == ImePassOutcome::SwitchedViaConversionOpen1 {
        (conv2 & IME_CMODE_NATIVE) != 0
    } else if want_zh {
        !is_ime_chinese(profile2.kind, conv2, open2)
    } else {
        !is_ime_english(profile2.kind, conv2, open2)
    };
    if need_pass2 {
        let _ = run_ime_enforcements_pass(
            app,
            expected_show_gen,
            main_hwnd,
            ime_hwnd2,
            main_ime_hwnd,
            &profile2,
            &mode,
            want_zh,
            "2",
            false,
        );
    }
}

pub fn apply_default_ime(app: &AppHandle) {
    let show_gen = app
        .try_state::<WindowState>()
        .map(|s| s.main_show_gen.load(Ordering::SeqCst))
        .unwrap_or(0);
    apply_default_ime_for_show(app, show_gen, None);
}

fn handle_system_theme_changed(app: &AppHandle) {
    let theme_mode = app
        .try_state::<WindowState>()
        .and_then(|s| s.theme_mode.lock().ok().map(|g| g.clone()))
        .unwrap_or_else(|| "system".into());
    if theme_mode != "system" {
        return;
    }
    let (material, glass_opacity) = app
        .try_state::<crate::SettingsState>()
        .and_then(|s| {
            s.settings
                .read()
                .ok()
                .map(|g| (g.core.appearance.material.clone(), g.core.appearance.glass_opacity))
        })
        .unwrap_or_else(|| ("acrylic".into(), 0.34));
    let is_dark = is_system_dark_theme();
    apply_theme_to_all_windows(app, &material, glass_opacity, "system");
    let _ = app.emit(
        "launcher://system-theme-changed",
        json!({ "isDark": is_dark }),
    );
    refresh_backdrop_luma_if_visible(app);
}

pub(crate) fn apply_webview_low_memory(window: &WebviewWindow) {
    let _ = window.with_webview(|wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        };
        use windows_core::Interface;
        if let Ok(core) = wv.controller().CoreWebView2() {
            if let Ok(core19) = core.cast::<ICoreWebView2_19>() {
                let _ = core19
                    .SetMemoryUsageTargetLevel(COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW);
            }
        }
    });
}

fn set_webview_visible(window: &WebviewWindow, visible: bool) {
    let _ = window.with_webview(move |wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
        use windows_core::Interface;
        let controller = wv.controller();
        let _ = controller.SetIsVisible(visible);
        if visible {
            if let Ok(core) = controller.CoreWebView2() {
                if let Ok(core3) = core.cast::<ICoreWebView2_3>() {
                    let _ = core3.Resume();
                }
            }
        }
    });
}

fn suspend_main_webview_if_idle(app: &AppHandle, expected_gen: u64) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let app_check = app.clone();
    let _ = window.with_webview(move |wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
        use webview2_com::TrySuspendCompletedHandler;
        use windows_core::Interface;

        let still_idle = app_check
            .try_state::<WindowState>()
            .map(|s| {
                s.main_hide_gen.load(Ordering::SeqCst) == expected_gen
                    && !s.visible.load(Ordering::SeqCst)
            })
            .unwrap_or(false);
        if !still_idle {
            return;
        }
        let controller = wv.controller();
        let _ = controller.SetIsVisible(false);
        if let Ok(core) = controller.CoreWebView2() {
            if let Ok(core3) = core.cast::<ICoreWebView2_3>() {
                let handler = TrySuspendCompletedHandler::create(Box::new(|_, _| Ok(())));
                let _ = core3.TrySuspend(&handler);
            }
        }
    });
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ImeSnapshot {
    pub was_chinese: bool,
    pub kind: ImeProfileKind,
}

pub(crate) fn snapshot_ime_for_hwnd(top_hwnd: HWND) -> Option<ImeSnapshot> {
    let target = find_webview_focus_hwnd(top_hwnd);
    let ime_hwnd = unsafe { ImmGetDefaultIMEWnd(target) };
    let fallback_ime = unsafe { ImmGetDefaultIMEWnd(top_hwnd) };
    let query_hwnd = if !ime_hwnd.0.is_null() {
        ime_hwnd
    } else if !fallback_ime.0.is_null() {
        fallback_ime
    } else {
        return None;
    };
    let profile = detect_ime_profile_for_hwnd(target, query_active_tsf_clsid());
    let (conv, open) = query_ime_raw(query_hwnd);
    Some(ImeSnapshot {
        was_chinese: is_ime_chinese(profile.kind, conv, open),
        kind: profile.kind,
    })
}

fn run_generic_ime_pass<F>(
    top_hwnd: HWND,
    ime_hwnd: HWND,
    root_ime_hwnd: HWND,
    profile: &ImeProfileInfo,
    want_zh: bool,
    pass: &str,
    force_s1: bool,
    should_continue: &F,
) -> ImePassOutcome
where
    F: Fn() -> bool,
{
    if !should_continue() || !is_hwnd_foreground(top_hwnd) {
        return ImePassOutcome::AbortedOrFailed;
    }
    if profile.kind == ImeProfileKind::NonChineseLayout {
        return if want_zh {
            ImePassOutcome::AbortedOrFailed
        } else {
            ImePassOutcome::NoChangeNeeded
        };
    }

    let (conv_before, open_before) = query_ime_raw(ime_hwnd);
    let already_matched = if want_zh {
        is_ime_chinese(profile.kind, conv_before, open_before)
    } else {
        is_ime_english(profile.kind, conv_before, open_before)
    };
    if !force_s1 && already_matched {
        return ImePassOutcome::NoChangeNeeded;
    }

    if !want_zh {
        if profile.kind == ImeProfileKind::MicrosoftBuiltIn {
            send_ime_control_both(ime_hwnd, root_ime_hwnd, IMC_SETCONVERSIONMODE, 0);
            std::thread::sleep(Duration::from_millis(15));
            if !should_continue() || !is_hwnd_foreground(top_hwnd) {
                return ImePassOutcome::AbortedOrFailed;
            }
            let (conv_s1, open_s1) = query_ime_raw(ime_hwnd);
            if is_ime_english(profile.kind, conv_s1, open_s1) {
                return ImePassOutcome::Switched;
            }
            send_ime_control_both(ime_hwnd, root_ime_hwnd, IMC_SETOPENSTATUS, 0);
            std::thread::sleep(Duration::from_millis(15));
            if !should_continue() || !is_hwnd_foreground(top_hwnd) {
                return ImePassOutcome::AbortedOrFailed;
            }
            let (conv_s2, open_s2) = query_ime_raw(ime_hwnd);
            if is_ime_english(profile.kind, conv_s2, open_s2) {
                return ImePassOutcome::Switched;
            }
        } else {
            let had_native_before = (conv_before & IME_CMODE_NATIVE) != 0;
            let mut conv_dropped_native = false;
            let mut cur_conv = conv_before;
            let mut cur_open = open_before;

            if had_native_before || (force_s1 && open_before == 0) {
                send_ime_control_both(ime_hwnd, root_ime_hwnd, IMC_SETCONVERSIONMODE, 0);
                std::thread::sleep(Duration::from_millis(15));
                if !should_continue() || !is_hwnd_foreground(top_hwnd) {
                    return ImePassOutcome::AbortedOrFailed;
                }
                let (conv_s1, open_s1) = query_ime_raw(ime_hwnd);
                cur_conv = conv_s1;
                cur_open = open_s1;
                conv_dropped_native = had_native_before && (conv_s1 & IME_CMODE_NATIVE) == 0;
                if is_ime_english(profile.kind, conv_s1, open_s1) {
                    return ImePassOutcome::Switched;
                }
            }
            if cur_open != 0 {
                send_ime_control_both(ime_hwnd, root_ime_hwnd, IMC_SETOPENSTATUS, 0);
                if (cur_conv & IME_CMODE_NATIVE) != 0 {
                    send_ime_control_both(ime_hwnd, root_ime_hwnd, IMC_SETCONVERSIONMODE, 0);
                }
                std::thread::sleep(Duration::from_millis(20));
                if !should_continue() || !is_hwnd_foreground(top_hwnd) {
                    return ImePassOutcome::AbortedOrFailed;
                }
                let (conv_s2, open_s2) = query_ime_raw(ime_hwnd);
                if is_ime_english(profile.kind, conv_s2, open_s2) {
                    return ImePassOutcome::Switched;
                }
                if conv_dropped_native {
                    return ImePassOutcome::SwitchedViaConversionOpen1;
                }
            }
        }
    } else {
        send_ime_control_both(ime_hwnd, root_ime_hwnd, IMC_SETOPENSTATUS, 1);
        send_ime_control_both(
            ime_hwnd,
            root_ime_hwnd,
            IMC_SETCONVERSIONMODE,
            (IME_CMODE_NATIVE | IME_CMODE_SYMBOL) as isize,
        );
        std::thread::sleep(Duration::from_millis(20));
        if !should_continue() || !is_hwnd_foreground(top_hwnd) {
            return ImePassOutcome::AbortedOrFailed;
        }
        let (conv_s1, open_s1) = query_ime_raw(ime_hwnd);
        if is_ime_chinese(profile.kind, conv_s1, open_s1) {
            return ImePassOutcome::Switched;
        }
        if pass == "1" && open_before == 0 && conv_before == 0 {
            return ImePassOutcome::AbortedOrFailed;
        }
    }

    let deadline = Instant::now() + Duration::from_millis(350);
    while any_ime_blocking_modifier_down() {
        if !should_continue() || Instant::now() >= deadline {
            return ImePassOutcome::AbortedOrFailed;
        }
        std::thread::sleep(Duration::from_millis(15));
    }
    if !should_continue() || !is_hwnd_foreground(top_hwnd) {
        return ImePassOutcome::AbortedOrFailed;
    }
    let (conv_pre, open_pre) = query_ime_raw(ime_hwnd);
    let pre_matched = if want_zh {
        is_ime_chinese(profile.kind, conv_pre, open_pre)
    } else {
        is_ime_english(profile.kind, conv_pre, open_pre)
    };
    if pre_matched {
        return ImePassOutcome::Switched;
    }

    send_clean_left_shift_tap();
    std::thread::sleep(Duration::from_millis(25));
    let (final_conv, final_open) = query_ime_raw(ime_hwnd);
    let matched = if want_zh {
        is_ime_chinese(profile.kind, final_conv, final_open)
    } else {
        is_ime_english(profile.kind, final_conv, final_open)
    };
    if matched {
        ImePassOutcome::Switched
    } else {
        ImePassOutcome::AbortedOrFailed
    }
}

pub(crate) fn enforce_ime_for_hwnd<F>(top_hwnd: HWND, want_zh: bool, should_continue: F)
where
    F: Fn() -> bool,
{
    let mut target_opt = find_webview_render_hwnd(top_hwnd);
    if target_opt.is_none() {
        let mut cls_buf = [0u16; 64];
        let cls_len = unsafe { GetClassNameW(top_hwnd, &mut cls_buf) };
        let is_chromium_like = if cls_len > 0 {
            let cls = String::from_utf16_lossy(&cls_buf[..cls_len as usize]);
            cls.contains("Chrome") || cls.contains("WebView") || cls.contains("WRY")
        } else {
            false
        };
        if is_chromium_like {
            let wait_deadline = Instant::now() + Duration::from_millis(80);
            while Instant::now() < wait_deadline {
                if !should_continue() {
                    return;
                }
                if is_hwnd_foreground(top_hwnd) {
                    if let Some(render_hwnd) = find_webview_render_hwnd(top_hwnd) {
                        target_opt = Some(render_hwnd);
                        break;
                    }
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    }
    if !should_continue() || !is_hwnd_foreground(top_hwnd) {
        return;
    }
    let target = target_opt.unwrap_or_else(|| find_webview_focus_hwnd(top_hwnd));
    let ime_hwnd_raw = unsafe { ImmGetDefaultIMEWnd(target) };
    let root_ime_hwnd = unsafe { ImmGetDefaultIMEWnd(top_hwnd) };
    let ime_hwnd = if !ime_hwnd_raw.0.is_null() {
        ime_hwnd_raw
    } else if !root_ime_hwnd.0.is_null() {
        root_ime_hwnd
    } else {
        return;
    };
    let profile = detect_ime_profile_for_hwnd(target, query_active_tsf_clsid());
    let pass1_outcome = run_generic_ime_pass(
        top_hwnd,
        ime_hwnd,
        root_ime_hwnd,
        &profile,
        want_zh,
        "1",
        true,
        &should_continue,
    );

    std::thread::sleep(Duration::from_millis(80));
    if !should_continue() || !is_hwnd_foreground(top_hwnd) {
        return;
    }
    let target2 = find_webview_focus_hwnd(top_hwnd);
    let ime_hwnd2_raw = unsafe { ImmGetDefaultIMEWnd(target2) };
    let ime_hwnd2 = if !ime_hwnd2_raw.0.is_null() {
        ime_hwnd2_raw
    } else if !root_ime_hwnd.0.is_null() {
        root_ime_hwnd
    } else {
        return;
    };
    let profile2 = detect_ime_profile_for_hwnd(target2, query_active_tsf_clsid());
    let (conv2, open2) = query_ime_raw(ime_hwnd2);
    let need_pass2 = if !want_zh && pass1_outcome == ImePassOutcome::SwitchedViaConversionOpen1 {
        (conv2 & IME_CMODE_NATIVE) != 0
    } else if want_zh {
        !is_ime_chinese(profile2.kind, conv2, open2)
    } else {
        !is_ime_english(profile2.kind, conv2, open2)
    };
    if need_pass2 {
        let _ = run_generic_ime_pass(
            top_hwnd,
            ime_hwnd2,
            root_ime_hwnd,
            &profile2,
            want_zh,
            "2",
            false,
            &should_continue,
        );
    }
}

pub(crate) fn schedule_viewer_memory_trim(app: &AppHandle) {
    let handle = app.clone();
    std::thread::spawn(move || {
        for delay_ms in [450u64, 2050u64] {
            std::thread::sleep(Duration::from_millis(delay_ms));
            if !crate::tailremote_viewer::has_open_viewers(&handle) {
                crate::stats::trim_process_tree_working_sets();
            } else {
                break;
            }
        }
    });
}

pub(crate) fn schedule_auxiliary_trim(app: &AppHandle) {
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(2));
        if !is_main_visible(&handle)
            && handle.get_webview_window("settings").is_none()
            && handle.get_webview_window("tray-menu").is_none()
            && !crate::tailremote_viewer::has_open_viewers(&handle)
        {
            crate::stats::trim_process_tree_working_sets();
        }
    });
}

const KITE_MAIN_ACTIVATE_SUBCLASS_ID: usize = 0x4B49_5445;

unsafe extern "system" fn main_activate_subclass_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    uid_subclass: usize,
    dw_ref_data: usize,
) -> LRESULT {
    if msg == WM_NCDESTROY {
        let _ = RemoveWindowSubclass(hwnd, Some(main_activate_subclass_proc), uid_subclass);
        if dw_ref_data != 0 {
            let _ = Box::from_raw(dw_ref_data as *mut AppHandle);
        }
        return DefSubclassProc(hwnd, msg, wparam, lparam);
    }

    let res = DefSubclassProc(hwnd, msg, wparam, lparam);
    if msg == WM_ACTIVATE && (wparam.0 & 0xFFFF) == (WA_INACTIVE as usize) && dw_ref_data != 0 {
        let activating = HWND(lparam.0 as *mut c_void);
        let same_root = !activating.0.is_null()
            && (activating == hwnd || GetAncestor(activating, GA_ROOT) == hwnd);
        if !same_root {
            let app = (*(dw_ref_data as *const AppHandle)).clone();
            let expected_show_gen = app
                .try_state::<WindowState>()
                .map(|s| s.main_show_gen.load(Ordering::SeqCst))
                .unwrap_or(0);
            let hwnd_raw = hwnd.0 as isize;
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(25));
                let still_same_show = app
                    .try_state::<WindowState>()
                    .map(|s| s.main_show_gen.load(Ordering::SeqCst) == expected_show_gen)
                    .unwrap_or(false);
                if !still_same_show {
                    return;
                }
                if is_main_visible(&app)
                    && should_auto_hide_on_blur(&app)
                    && !is_main_foreground(HWND(hwnd_raw as *mut c_void))
                {
                    hide_main_window(&app);
                }
            });
        }
    }
    res
}

fn install_main_activate_subclass(app: &AppHandle, main_win: &WebviewWindow) {
    let app_for_thread = app.clone();
    let win_for_thread = main_win.clone();
    let _ = app.run_on_main_thread(move || {
        let Ok(raw_hwnd) = win_for_thread.hwnd() else {
            return;
        };
        let hwnd = HWND(raw_hwnd.0 as *mut c_void);
        let already_installed = unsafe {
            GetWindowSubclass(
                hwnd,
                Some(main_activate_subclass_proc),
                KITE_MAIN_ACTIVATE_SUBCLASS_ID,
                None,
            )
            .as_bool()
        };
        if already_installed {
            return;
        }
        let boxed = Box::new(app_for_thread);
        let ptr = Box::into_raw(boxed);
        let ok = unsafe {
            SetWindowSubclass(
                hwnd,
                Some(main_activate_subclass_proc),
                KITE_MAIN_ACTIVATE_SUBCLASS_ID,
                ptr as usize,
            )
            .as_bool()
        };
        if !ok {
            unsafe {
                let _ = Box::from_raw(ptr);
            }
        }
    });
}

pub fn attach_main_window_handlers(app: &AppHandle, main_win: &WebviewWindow) {
    install_main_activate_subclass(app, main_win);
    let win_handle = app.clone();
    let moved_win = main_win.clone();
    let blur_win = main_win.clone();
    main_win.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            hide_main_window(&win_handle);
        }
        WindowEvent::Focused(false) => {
            let still_foreground = blur_win
                .hwnd()
                .ok()
                .map(|h| is_main_foreground(HWND(h.0 as *mut c_void)))
                .unwrap_or(false);
            if !still_foreground
                && is_main_visible(&win_handle)
                && should_auto_hide_on_blur(&win_handle)
            {
                hide_main_window(&win_handle);
            }
        }
        WindowEvent::Moved(pos) => {
            let is_preview = win_handle
                .try_state::<WindowState>()
                .map(|s| s.appearance_preview_active.load(Ordering::SeqCst))
                .unwrap_or(false);
            let is_prog = win_handle
                .try_state::<WindowState>()
                .map(|s| is_in_programmatic_move(&s.main_programmatic_move_until))
                .unwrap_or(false);
            if is_preview {
                if !is_prog {
                    sync_preview_window_position(&win_handle, false);
                }
            } else {
                record_window_position(&win_handle, &moved_win, *pos, false);
                if !is_prog
                    && is_main_visible(&win_handle)
                    && should_sample_backdrop_luma(&win_handle)
                {
                    if let Ok(size) = moved_win.outer_size() {
                        schedule_outer_ring_sample(
                            &win_handle,
                            pos.x,
                            pos.y,
                            size.width as i32,
                            size.height as i32,
                            90,
                        );
                    }
                }
            }
        }
        WindowEvent::ThemeChanged(_) => {
            handle_system_theme_changed(&win_handle);
        }
        _ => {}
    });
}

pub fn configure_main_window(
    app: &AppHandle,
    material: &str,
    glass_opacity: f64,
    multi_monitor_mode: &str,
) -> String {
    if let Some(state) = app.try_state::<WindowState>() {
        state.main_ready.store(false, Ordering::SeqCst);
        if let Ok(mut guard) = state.backdrop_luma_last.lock() {
            *guard = None;
        }
    }
    if let Some(window) = app.get_webview_window("main") {
        let is_dark = current_effective_is_dark(app);
        let _ = window.set_background_color(Some(Color(0, 0, 0, 0)));
        position_main_window_with_mode(app, &window, multi_monitor_mode);
        let hwnd_opt = window.hwnd().ok().map(|h| HWND(h.0 as *mut c_void));
        if let Some(hwnd) = hwnd_opt {
            set_cloaked(hwnd, true);
        }
        let _ = window.show();
        if let Some(hwnd) = hwnd_opt {
            set_cloaked_paint_ready(hwnd);
        }
        let applied = apply_material_on_window(app, &window, material, glass_opacity, is_dark);
        apply_webview_low_memory(&window);
        // Keep WebView2 visible while cloaked so Chromium commits frame 0 off-screen;
        // on_main_window_ready pauses it and trims cold startup working set.
        let fallback_handle = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(1800));
            on_main_window_ready(&fallback_handle);
        });
        logger::info(
            "window",
            &format!("main window pre-warmed (cloaked) with material={applied}"),
        );
        return applied;
    }
    logger::warn("window", "main window missing during configure_main_window");
    "solid".into()
}

pub(crate) fn monitor_at_cursor(window: &WebviewWindow) -> Option<tauri::Monitor> {
    let mut pt = POINT::default();
    let has_cursor = unsafe { GetCursorPos(&mut pt).is_ok() };
    if has_cursor {
        if let Ok(monitors) = window.available_monitors() {
            for m in monitors {
                let pos = m.position();
                let size = m.size();
                if pt.x >= pos.x
                    && pt.x < pos.x + size.width as i32
                    && pt.y >= pos.y
                    && pt.y < pos.y + size.height as i32
                {
                    return Some(m);
                }
            }
        }
    }
    window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())
}

fn apply_window_position_for_monitor(
    app: &AppHandle,
    window: &WebviewWindow,
    monitor: tauri::Monitor,
    logical_w: f64,
    logical_h: f64,
    y_ratio: f64,
    is_settings: bool,
) {
    let work = monitor.work_area();
    let scale = monitor.scale_factor();
    let outer = window.outer_size().ok();
    let phys_w = outer
        .map(|s| s.width as i32)
        .filter(|&w| w > 100)
        .unwrap_or_else(|| (logical_w * scale).round() as i32);
    let phys_h = outer
        .map(|s| s.height as i32)
        .filter(|&h| h > 100)
        .unwrap_or_else(|| (logical_h * scale).round() as i32);

    let key = monitor_key(&monitor);
    let saved = app.try_state::<WindowState>().and_then(|st| {
        st.positions.lock().ok().and_then(|store| {
            if is_settings {
                store.settings.get(&key).copied()
            } else {
                store.main.get(&key).copied()
            }
        })
    });

    let (x, y) = if let Some(pt) = saved {
        clamp_point_to_work_area(
            pt.x,
            pt.y,
            phys_w,
            phys_h,
            work.position.x,
            work.position.y,
            work.size.width as i32,
            work.size.height as i32,
        )
    } else {
        let def_x = work.position.x + (work.size.width as i32 - phys_w) / 2;
        let def_y = (work.position.y + ((work.size.height as i32 - phys_h) as f64 * y_ratio) as i32)
            .max(work.position.y + 24);
        clamp_point_to_work_area(
            def_x,
            def_y,
            phys_w,
            phys_h,
            work.position.x,
            work.position.y,
            work.size.width as i32,
            work.size.height as i32,
        )
    };

    let needs_move = window
        .outer_position()
        .map(|cur| cur.x != x || cur.y != y)
        .unwrap_or(true);
    if needs_move {
        if let Some(st) = app.try_state::<WindowState>() {
            if is_settings {
                mark_programmatic_move(&st.settings_programmatic_move_until);
            } else {
                mark_programmatic_move(&st.main_programmatic_move_until);
            }
        }
        let _ = window.set_position(PhysicalPosition::new(x, y));
    }
}

fn position_main_window_with_mode(app: &AppHandle, window: &WebviewWindow, mode: &str) {
    let monitor = if mode == "primary" {
        window
            .primary_monitor()
            .ok()
            .flatten()
            .or_else(|| monitor_at_cursor(window))
    } else {
        monitor_at_cursor(window)
    };
    let Some(monitor) = monitor else {
        let _ = window.center();
        return;
    };
    apply_window_position_for_monitor(
        app,
        window,
        monitor,
        MAIN_WIN_LOGICAL_W,
        MAIN_WIN_LOGICAL_H,
        0.25,
        false,
    );
}

pub fn position_main_window(app: &AppHandle, window: &WebviewWindow) {
    let mode = app
        .try_state::<WindowState>()
        .and_then(|s| s.multi_monitor_mode.lock().ok().map(|g| g.clone()))
        .unwrap_or_else(|| "cursor".into());
    position_main_window_with_mode(app, window, &mode);
}

fn show_main_window_existing_with_events(
    app: &AppHandle,
    window: &WebviewWindow,
    prefill: Option<String>,
    command_id: Option<String>,
) {
    let raw_hwnd = window.hwnd().ok().map(|h| HWND(h.0 as *mut c_void));
    let mut show_gen: u64 = 0;
    if let Some(state) = app.try_state::<WindowState>() {
        if let Some(main_hwnd) = raw_hwnd {
            let fg = unsafe { GetForegroundWindow() };
            if !fg.0.is_null() && fg != main_hwnd {
                if let Ok(mut guard) = state.prev_foreground.lock() {
                    *guard = Some(fg.0 as isize);
                }
            }
        }
        if let Ok(mut guard) = state.last_shown.lock() {
            *guard = Some(Instant::now());
        }
        state.main_hide_gen.fetch_add(1, Ordering::SeqCst);
        show_gen = state.main_show_gen.fetch_add(1, Ordering::SeqCst) + 1;
        state.main_user_typed.store(false, Ordering::SeqCst);
        state.visible.store(true, Ordering::SeqCst);
    }

    // Keep position_main_window outside with_webview to avoid main-thread window_getter! deadlocks.
    position_main_window(app, window);

    // Sample behind-window luminance right BEFORE uncloaking (window is still hidden/cloaked).
    let pre_show_luma = if should_sample_backdrop_luma(app) {
        let sampled = if let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) {
            let res = crate::backdrop_luma::sample_rect_luma(
                pos.x,
                pos.y,
                size.width as i32,
                size.height as i32,
            );
            if let Some(ref p) = res {
                log_backdrop_sample_if_needed("pre-show", p);
            }
            res
        } else {
            None
        };
        sampled
    } else {
        Some(crate::backdrop_luma::BackdropLumaPayload::default())
    };

    let prev_luma = app
        .try_state::<WindowState>()
        .and_then(|s| s.backdrop_luma_last.lock().ok().and_then(|g| *g));
    let needs_paint_sync = pre_show_luma
        .map(|luma| crate::backdrop_luma::differs_materially(prev_luma, luma))
        .unwrap_or(false);

    let raw_hwnd_isize = raw_hwnd.map(|h| h.0 as isize);
    let app_h = app.clone();
    let _ = window.with_webview(move |wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
        use windows_core::Interface;

        let still_current = app_h
            .try_state::<WindowState>()
            .map(|s| {
                s.visible.load(Ordering::SeqCst)
                    && s.main_show_gen.load(Ordering::SeqCst) == show_gen
            })
            .unwrap_or(false);
        if !still_current {
            return;
        }

        // Lift out of HWND_BOTTOM while still cloaked so Chromium's occlusion tracker
        // commits the updated backdrop frame to DirectComposition before uncloaking.
        if needs_paint_sync {
            if let Some(hwnd_raw) = raw_hwnd_isize {
                set_cloaked_paint_ready(HWND(hwnd_raw as *mut c_void));
            }
        }

        // Make WebView2 visible & resumed synchronously before activating the HWND so
        // wry's WM_SETFOCUS subclass calls MoveFocus while IsVisible is already true.
        let controller = wv.controller();
        let _ = controller.SetIsVisible(true);
        if let Ok(core) = controller.CoreWebView2() {
            if let Ok(core3) = core.cast::<ICoreWebView2_3>() {
                let _ = core3.Resume();
            }
        }

        if let Some(state) = app_h.try_state::<WindowState>() {
            if let Ok(mut guard) = state.last_shown.lock() {
                *guard = Some(Instant::now());
            }
        }

        if let Some(q) = prefill {
            let _ = app_h.emit("launcher://prefill", q);
        }
        if let Some(cid) = command_id {
            let _ = app_h.emit("launcher://command-triggered", json!({ "commandId": cid }));
        }

        if needs_paint_sync {
            if let Some(state) = app_h.try_state::<WindowState>() {
                if let Ok(mut guard) = state.main_paint_sync_started.lock() {
                    *guard = Some(Instant::now());
                }
            }
            if let Some(mut luma) = pre_show_luma {
                luma.snap = true;
                luma.show_gen = show_gen;
                emit_backdrop_luma(&app_h, luma);
            }
            let fallback_app = app_h.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(180));
                confirm_main_backdrop_painted_inner(&fallback_app, show_gen, true);
            });
        } else {
            if let Some(mut luma) = pre_show_luma {
                luma.snap = true;
                luma.show_gen = 0;
                emit_backdrop_luma(&app_h, luma);
            }
            finish_main_uncloak_on_main(&app_h, show_gen, false, false);
        }
    });
}

fn show_main_window_existing(app: &AppHandle, window: &WebviewWindow) {
    show_main_window_existing_with_events(app, window, None, None);
}

/// MUST only be called from an async context / spawned async task,
/// otherwise WebviewWindowBuilder::build() deadlocks the Windows WebView2 UI thread.
pub fn create_main_window(app: &AppHandle) -> Result<(), String> {
    if app.get_webview_window("main").is_some() {
        on_main_window_ready(app);
        return Ok(());
    }

    if MAIN_CREATING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Ok(());
    }
    let _guard = MainCreatingGuard;

    let (material, glass_opacity, multi_monitor_mode) = {
        let mat = app
            .try_state::<crate::SettingsState>()
            .and_then(|s| s.settings.read().ok().map(|g| g.core.appearance.material.clone()))
            .unwrap_or_else(|| "acrylic".into());
        let op = app
            .try_state::<crate::SettingsState>()
            .and_then(|s| s.settings.read().ok().map(|g| g.core.appearance.glass_opacity))
            .unwrap_or(0.34);
        let mode = app
            .try_state::<WindowState>()
            .and_then(|s| s.multi_monitor_mode.lock().ok().map(|g| g.clone()))
            .unwrap_or_else(|| "cursor".into());
        (mat, op, mode)
    };

    logger::info("window", "recreating main window on demand (zero-idle wake)");

    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("Alight")
        .inner_size(680.0, 446.0)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .shadow(true)
        .center();

    let win = builder.build().map_err(|e| {
        let msg = format!("重建主窗口失败：{e}");
        logger::error("window", &msg);
        msg
    })?;

    let is_dark = current_effective_is_dark(app);
    let _ = win.set_background_color(Some(Color(0, 0, 0, 0)));
    position_main_window_with_mode(app, &win, &multi_monitor_mode);
    let hwnd_opt = win.hwnd().ok().map(|h| HWND(h.0 as *mut c_void));
    if let Some(hwnd) = hwnd_opt {
        set_cloaked(hwnd, true);
    }
    let _ = win.show();
    if let Some(hwnd) = hwnd_opt {
        set_cloaked_paint_ready(hwnd);
    }
    if let Some(state) = app.try_state::<WindowState>() {
        state.main_ready.store(false, Ordering::SeqCst);
        if let Ok(mut guard) = state.backdrop_luma_last.lock() {
            *guard = None;
        }
    }
    let applied = apply_material_on_window(app, &win, &material, glass_opacity, is_dark);
    apply_webview_low_memory(&win);
    if let Some(ws) = app.try_state::<WindowState>() {
        if let Ok(mut guard) = ws.material.lock() {
            *guard = applied;
        }
    }
    attach_main_window_handlers(app, &win);

    // Safety fallback if main_window_ready IPC hasn't fired within 2500ms
    let fallback_handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(2500));
        on_main_window_ready(&fallback_handle);
    });

    Ok(())
}

pub fn on_main_window_ready(app: &AppHandle) {
    let (was_ready, should_show, prefill, command_id) = {
        let Some(state) = app.try_state::<WindowState>() else {
            return;
        };
        let was_ready = state.main_ready.swap(true, Ordering::SeqCst);
        let show = state.main_pending_show.swap(false, Ordering::SeqCst);
        let pf = state.pending_prefill.lock().ok().and_then(|mut g| g.take());
        let cid = state
            .pending_command_id
            .lock()
            .ok()
            .and_then(|mut g| g.take());
        (was_ready, show, pf, cid)
    };

    if should_show {
        if let Some(win) = app.get_webview_window("main") {
            let is_preview = app
                .try_state::<WindowState>()
                .map(|s| s.appearance_preview_active.load(Ordering::SeqCst))
                .unwrap_or(false);
            if is_preview {
                show_main_window_for_preview(app, &win);
            } else {
                show_main_window_existing_with_events(app, &win, prefill, command_id);
            }
            return;
        }
    }
    if let Some(q) = prefill {
        let _ = app.emit("launcher://prefill", q);
    }
    if let Some(cid) = command_id {
        let _ = app.emit("launcher://command-triggered", json!({ "commandId": cid }));
    }
    if !was_ready {
        if let Some(state) = app.try_state::<WindowState>() {
            if !state.visible.load(Ordering::SeqCst) && app.get_webview_window("main").is_some() {
                let gen = state.main_hide_gen.fetch_add(1, Ordering::SeqCst) + 1;
                let settle_handle = app.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(80));
                    let still_hidden = settle_handle
                        .try_state::<WindowState>()
                        .map(|s| {
                            s.main_hide_gen.load(Ordering::SeqCst) == gen
                                && !s.visible.load(Ordering::SeqCst)
                        })
                        .unwrap_or(false);
                    if !still_hidden {
                        return;
                    }
                    if let Some(win) = settle_handle.get_webview_window("main") {
                        set_webview_visible(&win, false);
                        if let Ok(raw_hwnd) = win.hwnd() {
                            set_hidden_interaction(HWND(raw_hwnd.0 as *mut c_void), true);
                        }
                    }
                    std::thread::sleep(Duration::from_millis(1200));
                    let still_idle = settle_handle
                        .try_state::<WindowState>()
                        .map(|s| {
                            s.main_hide_gen.load(Ordering::SeqCst) == gen
                                && !s.visible.load(Ordering::SeqCst)
                        })
                        .unwrap_or(false);
                    if still_idle
                        && settle_handle.get_webview_window("settings").is_none()
                        && settle_handle.get_webview_window("tray-menu").is_none()
                    {
                        crate::stats::trim_process_tree_working_sets();
                    }
                });
                schedule_main_idle_cleanup(app, gen);
            }
        }
    }
}

pub fn dispatch_main_action(
    app: &AppHandle,
    show: bool,
    prefill: Option<String>,
    command_id: Option<String>,
) {
    if show {
        hide_tray_menu(app);
    }
    if let Some(window) = app.get_webview_window("main") {
        if show {
            let ready = app
                .try_state::<WindowState>()
                .map(|s| s.main_ready.load(Ordering::SeqCst))
                .unwrap_or(true);
            if !ready {
                if let Some(state) = app.try_state::<WindowState>() {
                    state.main_pending_show.store(true, Ordering::SeqCst);
                    if let Some(q) = prefill {
                        if let Ok(mut guard) = state.pending_prefill.lock() {
                            *guard = Some(q);
                        }
                    }
                    if let Some(cid) = command_id {
                        if let Ok(mut guard) = state.pending_command_id.lock() {
                            *guard = Some(cid);
                        }
                    }
                }
                return;
            }
            show_main_window_existing_with_events(app, &window, prefill, command_id);
        } else {
            if let Some(q) = prefill {
                let _ = app.emit("launcher://prefill", q);
            }
            if let Some(cid) = command_id {
                let _ = app.emit("launcher://command-triggered", json!({ "commandId": cid }));
            }
        }
        return;
    }

    if let Some(state) = app.try_state::<WindowState>() {
        if show {
            state.main_pending_show.store(true, Ordering::SeqCst);
        }
        if let Some(q) = prefill {
            if let Ok(mut guard) = state.pending_prefill.lock() {
                *guard = Some(q);
            }
        }
        if let Some(cid) = command_id {
            if let Ok(mut guard) = state.pending_command_id.lock() {
                *guard = Some(cid);
            }
        }
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = create_main_window(&handle) {
            logger::error("window", &format!("dispatch_main_action create failed: {e}"));
            if let Some(state) = handle.try_state::<WindowState>() {
                state.main_pending_show.store(false, Ordering::SeqCst);
                if let Ok(mut guard) = state.pending_prefill.lock() {
                    *guard = None;
                }
                if let Ok(mut guard) = state.pending_command_id.lock() {
                    *guard = None;
                }
            }
        }
    });
}

pub fn show_main_window(app: &AppHandle) {
    let was_preview = app
        .try_state::<WindowState>()
        .map(|s| s.appearance_preview_active.swap(false, Ordering::SeqCst))
        .unwrap_or(false);
    if was_preview {
        detach_preview_owner(app, true);
        let _ = app.emit("launcher://preview-mode", json!({ "active": false }));
    }
    hide_tray_menu(app);
    if let Some(window) = app.get_webview_window("main") {
        let ready = app
            .try_state::<WindowState>()
            .map(|s| s.main_ready.load(Ordering::SeqCst))
            .unwrap_or(true);
        if !ready {
            if let Some(state) = app.try_state::<WindowState>() {
                state.main_pending_show.store(true, Ordering::SeqCst);
            }
            return;
        }
        show_main_window_existing(app, &window);
    } else {
        dispatch_main_action(app, true, None, None);
    }
}

/// Computes the docked position for the live appearance preview launcher next to the Settings window.
/// Side encoding: `1` = right (default), `-1` = left, `2` = below, `-2` = above.
#[allow(clippy::too_many_arguments)]
fn compute_docked_preview_position(
    sx: i32,
    sy: i32,
    sw: i32,
    sh: i32,
    mw: i32,
    mh: i32,
    wx: i32,
    wy: i32,
    ww: i32,
    wh: i32,
    gap: i32,
    margin: i32,
    prev_side: i8,
) -> (i32, i32, i8) {
    let right_fits = sx + sw + gap + mw <= wx + ww - margin;
    let left_fits = sx - gap - mw >= wx + margin;
    let below_fits = sy + sh + gap + mh <= wy + wh - margin;
    let above_fits = sy - gap - mh >= wy + margin;

    let centered_y = sy + (sh - mh) / 2;
    let centered_x = sx + (sw - mw) / 2;

    let side = if prev_side == -1 {
        if left_fits {
            -1
        } else if right_fits {
            1
        } else if below_fits {
            2
        } else if above_fits {
            -2
        } else {
            let right_space = (wx + ww - margin) - (sx + sw);
            let left_space = sx - (wx + margin);
            if left_space >= right_space { -1 } else { 1 }
        }
    } else if prev_side == 2 {
        if right_fits {
            1
        } else if left_fits {
            -1
        } else if below_fits {
            2
        } else if above_fits {
            -2
        } else {
            1
        }
    } else if prev_side == -2 {
        if right_fits {
            1
        } else if left_fits {
            -1
        } else if above_fits {
            -2
        } else if below_fits {
            2
        } else {
            1
        }
    } else if right_fits {
        1
    } else if left_fits {
        -1
    } else if below_fits {
        2
    } else if above_fits {
        -2
    } else {
        let right_space = (wx + ww - margin) - (sx + sw);
        let left_space = sx - (wx + margin);
        if left_space > right_space { -1 } else { 1 }
    };

    let (mx, my) = match side {
        -1 => (sx - gap - mw, centered_y),
        2 => (centered_x, sy + sh + gap),
        -2 => (centered_x, sy - gap - mh),
        _ => (sx + sw + gap, centered_y),
    };
    let (cx, cy) = clamp_point_to_work_area(mx, my, mw, mh, wx, wy, ww, wh);
    (cx, cy, side)
}

fn attach_preview_owner(settings_hwnd: HWND, main_hwnd: HWND) {
    unsafe {
        // Lift main out of HWND_BOTTOM and TOPMOST band BEFORE setting owner,
        // otherwise Win32 drags the owner (Settings) down to HWND_BOTTOM.
        let _ = SetWindowPos(
            main_hwnd,
            HWND_NOTOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
        let _ = SetWindowPos(
            main_hwnd,
            HWND_TOP,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
        let _ = SetWindowLongPtrW(main_hwnd, GWLP_HWNDPARENT, settings_hwnd.0 as isize);
        let _ = SetWindowPos(
            main_hwnd,
            HWND_TOP,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
        let _ = SetWindowPos(
            settings_hwnd,
            main_hwnd,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
    }
}

fn detach_preview_owner(app: &AppHandle, restore_topmost: bool) {
    if let Some(main_win) = app.get_webview_window("main") {
        if let Ok(m_hwnd) = main_win.hwnd() {
            let m_hwnd = HWND(m_hwnd.0 as *mut c_void);
            unsafe {
                let _ = SetWindowLongPtrW(m_hwnd, GWLP_HWNDPARENT, 0);
                if restore_topmost {
                    let _ = SetWindowPos(
                        m_hwnd,
                        HWND_TOPMOST,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                    );
                }
            }
        }
    }
}

fn sync_preview_window_position(app: &AppHandle, allow_nudge_settings: bool) {
    let is_preview = app
        .try_state::<WindowState>()
        .map(|s| s.appearance_preview_active.load(Ordering::SeqCst))
        .unwrap_or(false);
    if !is_preview {
        return;
    }
    let (Some(settings_win), Some(main_win)) = (
        app.get_webview_window("settings"),
        app.get_webview_window("main"),
    ) else {
        return;
    };
    if settings_win.is_minimized().unwrap_or(false) {
        return;
    }
    let monitor = settings_win
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| monitor_at_cursor(&settings_win));
    let Some(monitor) = monitor else {
        position_main_window(app, &main_win);
        return;
    };
    let work = monitor.work_area();
    let scale = monitor.scale_factor();
    let wx = work.position.x;
    let wy = work.position.y;
    let ww = work.size.width as i32;
    let wh = work.size.height as i32;
    let gap = (12.0 * scale).round() as i32;
    let margin = (10.0 * scale).round() as i32;

    let mut s_pos = settings_win
        .outer_position()
        .unwrap_or(PhysicalPosition::new(wx + margin, wy + margin));
    let s_size = settings_win.outer_size().ok();
    let sw = s_size
        .map(|s| s.width as i32)
        .unwrap_or((SETTINGS_WIN_LOGICAL_W * scale).round() as i32);
    let sh = s_size
        .map(|s| s.height as i32)
        .unwrap_or((SETTINGS_WIN_LOGICAL_H * scale).round() as i32);

    let m_size = main_win.outer_size().ok();
    let mw = m_size
        .map(|s| s.width as i32)
        .filter(|&w| w > 100)
        .unwrap_or((MAIN_WIN_LOGICAL_W * scale).round() as i32);
    let mh = m_size
        .map(|s| s.height as i32)
        .filter(|&h| h > 100)
        .unwrap_or((MAIN_WIN_LOGICAL_H * scale).round() as i32);

    let prev_side = app
        .try_state::<WindowState>()
        .map(|s| s.preview_dock_side.load(Ordering::SeqCst))
        .unwrap_or(1);

    // Only nudge settings window left on initial open when screen is narrower than both side-by-side
    if allow_nudge_settings
        && s_pos.x + sw + gap + mw > wx + ww - margin
        && s_pos.x - gap - mw < wx + margin
        && sw + gap + mw <= ww - margin * 2
    {
        let target_sx = wx + margin;
        if s_pos.x > target_sx + 4 {
            if let Some(st) = app.try_state::<WindowState>() {
                mark_programmatic_move(&st.settings_programmatic_move_until);
            }
            let _ = settings_win.set_position(PhysicalPosition::new(target_sx, s_pos.y));
            s_pos.x = target_sx;
        }
    }

    let (cx, cy, next_side) = compute_docked_preview_position(
        s_pos.x, s_pos.y, sw, sh, mw, mh, wx, wy, ww, wh, gap, margin, prev_side,
    );
    if let Some(st) = app.try_state::<WindowState>() {
        st.preview_dock_side.store(next_side, Ordering::SeqCst);
        mark_programmatic_move(&st.main_programmatic_move_until);
    }
    if let Ok(m_hwnd) = main_win.hwnd() {
        let hwnd = HWND(m_hwnd.0 as *mut c_void);
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                HWND::default(),
                cx,
                cy,
                0,
                0,
                SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }
    } else {
        let _ = main_win.set_position(PhysicalPosition::new(cx, cy));
    }

    if !allow_nudge_settings && is_main_visible(app) && should_sample_backdrop_luma(app) {
        let should_emit = app
            .try_state::<WindowState>()
            .and_then(|s| s.backdrop_luma_last_emit.lock().ok().map(|g| g.map(|t| t.elapsed() >= Duration::from_millis(45)).unwrap_or(true)))
            .unwrap_or(true);
        let from_grid = app
            .try_state::<WindowState>()
            .and_then(|s| {
                s.backdrop_luma_grid
                    .lock()
                    .ok()
                    .and_then(|g| g.as_ref().and_then(|grid| grid.query_rect(cx, cy, mw, mh)))
            });
        if let Some(payload) = from_grid {
            if let Some(st) = app.try_state::<WindowState>() {
                st.backdrop_luma_gen.fetch_add(1, Ordering::SeqCst);
            }
            if should_emit {
                emit_backdrop_luma(app, payload);
            }
        } else {
            schedule_outer_ring_sample(app, cx, cy, mw, mh, 120);
        }
    }
}

fn show_main_window_for_preview(app: &AppHandle, window: &WebviewWindow) {
    let mut show_gen: u64 = 0;
    if let Some(state) = app.try_state::<WindowState>() {
        if let Ok(mut guard) = state.last_shown.lock() {
            *guard = Some(Instant::now());
        }
        state.main_hide_gen.fetch_add(1, Ordering::SeqCst);
        show_gen = state.main_show_gen.fetch_add(1, Ordering::SeqCst) + 1;
        state.visible.store(true, Ordering::SeqCst);
    }

    // Always compute & apply window positions OUTSIDE with_webview to avoid WebView2 deadlocks.
    // Do NOT attach GWLP_HWNDPARENT yet while main is still parked at HWND_BOTTOM.
    sync_preview_window_position(app, true);

    // Capture a lightweight monitor luminance grid once right before uncloaking the preview window
    // so dragging Settings + bound preview updates behind-window contrast in <0.01ms with zero flicker.
    let pre_preview_luma = if should_sample_backdrop_luma(app) {
        let grid_opt = window
            .current_monitor()
            .ok()
            .flatten()
            .or_else(|| monitor_at_cursor(window))
            .and_then(|m| {
                let mp = m.position();
                let ms = m.size();
                crate::backdrop_luma::capture_monitor_luma_grid(
                    mp.x,
                    mp.y,
                    ms.width as i32,
                    ms.height as i32,
                )
            });
        let sampled = if let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) {
            grid_opt
                .as_ref()
                .and_then(|g| g.query_rect(pos.x, pos.y, size.width as i32, size.height as i32))
                .or_else(|| {
                    crate::backdrop_luma::sample_rect_luma(
                        pos.x,
                        pos.y,
                        size.width as i32,
                        size.height as i32,
                    )
                })
        } else {
            None
        };
        if let Some(st) = app.try_state::<WindowState>() {
            if let Ok(mut guard) = st.backdrop_luma_grid.lock() {
                *guard = grid_opt;
            }
        }
        sampled
    } else {
        Some(crate::backdrop_luma::BackdropLumaPayload::default())
    };

    let settings_hwnd_opt = app
        .get_webview_window("settings")
        .and_then(|w| w.hwnd().ok())
        .map(|h| h.0 as isize);

    let app_h = app.clone();
    let win_for_wv = window.clone();
    let _ = window.with_webview(move |wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
        use windows_core::Interface;

        let still_preview = app_h
            .try_state::<WindowState>()
            .map(|s| {
                s.appearance_preview_active.load(Ordering::SeqCst)
                    && s.visible.load(Ordering::SeqCst)
                    && s.main_show_gen.load(Ordering::SeqCst) == show_gen
            })
            .unwrap_or(false);
        if !still_preview {
            return;
        }

        let controller = wv.controller();
        let _ = controller.SetIsVisible(true);
        if let Ok(core) = controller.CoreWebView2() {
            if let Ok(core3) = core.cast::<ICoreWebView2_3>() {
                let _ = core3.Resume();
            }
        }

        if let Some(mut luma) = pre_preview_luma {
            luma.snap = true;
            luma.show_gen = 0;
            emit_backdrop_luma(&app_h, luma);
        }

        if let Ok(raw_hwnd) = win_for_wv.hwnd() {
            let m_hwnd = HWND(raw_hwnd.0 as *mut c_void);
            let ex = GetWindowLongW(m_hwnd, GWL_EXSTYLE) as u32;
            let _ = SetWindowLongW(
                m_hwnd,
                GWL_EXSTYLE,
                (ex & !(WS_EX_TRANSPARENT.0 | WS_EX_NOACTIVATE.0)) as i32,
            );
            let _ = EnableWindow(m_hwnd, BOOL(1));
            if let Some(s_raw) = settings_hwnd_opt {
                let s_hwnd = HWND(s_raw as *mut c_void);
                attach_preview_owner(s_hwnd, m_hwnd);
                set_cloaked(m_hwnd, false);
                let _ = SetForegroundWindow(s_hwnd);
            } else {
                let _ = SetWindowPos(
                    m_hwnd,
                    HWND_NOTOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
                let _ = SetWindowPos(
                    m_hwnd,
                    HWND_TOP,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
                set_cloaked(m_hwnd, false);
            }
        } else {
            let _ = win_for_wv.show();
        }

        let _ = app_h.emit("launcher://shown", ());
        let _ = app_h.emit("launcher://preview-mode", json!({ "active": true }));
    });
}

pub fn set_appearance_live_preview(app: &AppHandle, enabled: bool) -> Result<bool, String> {
    if !enabled {
        let was_active = app
            .try_state::<WindowState>()
            .map(|s| s.appearance_preview_active.swap(false, Ordering::SeqCst))
            .unwrap_or(false);
        detach_preview_owner(app, false);
        if was_active {
            let _ = app.emit("launcher://preview-mode", json!({ "active": false }));
            hide_main_window_internal(app, true);
        }
        return Ok(false);
    }

    if app.get_webview_window("settings").is_none() {
        return Ok(false);
    }

    if let Some(state) = app.try_state::<WindowState>() {
        state.appearance_preview_active.store(true, Ordering::SeqCst);
        state.preview_dock_side.store(1, Ordering::SeqCst);
    }

    if let Some(main_win) = app.get_webview_window("main") {
        let ready = app
            .try_state::<WindowState>()
            .map(|s| s.main_ready.load(Ordering::SeqCst))
            .unwrap_or(true);
        if !ready {
            if let Some(state) = app.try_state::<WindowState>() {
                state.main_pending_show.store(true, Ordering::SeqCst);
            }
            return Ok(true);
        }
        show_main_window_for_preview(app, &main_win);
        return Ok(true);
    }

    if let Some(state) = app.try_state::<WindowState>() {
        state.main_pending_show.store(true, Ordering::SeqCst);
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = create_main_window(&handle) {
            logger::error("window", &format!("preview create main failed: {e}"));
            if let Some(st) = handle.try_state::<WindowState>() {
                st.appearance_preview_active.store(false, Ordering::SeqCst);
                st.main_pending_show.store(false, Ordering::SeqCst);
            }
        }
    });
    Ok(true)
}

fn hide_main_window_internal(app: &AppHandle, exiting_preview: bool) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if !exiting_preview {
        let is_preview = app
            .try_state::<WindowState>()
            .map(|s| s.appearance_preview_active.load(Ordering::SeqCst))
            .unwrap_or(false);
        if is_preview {
            // Live appearance preview is owned by Settings and cannot be dismissed standalone.
            return;
        }
    }
    let raw_hwnd = window.hwnd().ok().map(|h| HWND(h.0 as *mut c_void));
    let mut restore_hwnd: Option<HWND> = None;
    let mut hide_gen: Option<u64> = None;
    if let Some(state) = app.try_state::<WindowState>() {
        if exiting_preview && state.appearance_preview_active.swap(false, Ordering::SeqCst) {
            let _ = app.emit("launcher://preview-mode", json!({ "active": false }));
        }
        let was_visible = state.visible.swap(false, Ordering::SeqCst);
        if !was_visible {
            return;
        }
        state.frontend_blur_suppress.store(false, Ordering::SeqCst);
        state.backdrop_luma_gen.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut guard) = state.backdrop_luma_grid.lock() {
            *guard = None;
        }
        hide_gen = Some(state.main_hide_gen.fetch_add(1, Ordering::SeqCst) + 1);
        if !exiting_preview {
            if let Ok(guard) = state.prev_foreground.lock() {
                if let Some(prev) = *guard {
                    if prev != 0 {
                        restore_hwnd = Some(HWND(prev as *mut c_void));
                    }
                }
            }
        }
    }
    let was_foreground = raw_hwnd.map(is_main_foreground).unwrap_or(false);
    if was_foreground {
        let default_ime = app
            .try_state::<WindowState>()
            .and_then(|s| s.default_input_method.lock().ok().map(|g| g.clone()))
            .unwrap_or_else(|| "en".into());
        if default_ime == "en" {
            if let Some(hwnd) = raw_hwnd {
                reset_ime_to_english_on_hwnd(hwnd);
            }
        }
    }
    set_webview_visible(&window, false);
    if let Some(hwnd) = raw_hwnd {
        set_cloaked(hwnd, true);
        if !exiting_preview && was_foreground {
            if let Some(prev) = restore_hwnd {
                if prev != hwnd {
                    unsafe {
                        let _ = SetForegroundWindow(prev);
                    }
                }
            }
        }
        set_hidden_interaction(hwnd, true);
    } else {
        let _ = window.hide();
    }
    let _ = app.emit("launcher://hidden", ());
    crate::bridges::cancel_tools3000_searches(app);

    if let Some(gen) = hide_gen {
        schedule_main_idle_cleanup(app, gen);
    }
}

pub fn hide_main_window(app: &AppHandle) {
    hide_main_window_internal(app, false);
}

fn schedule_main_idle_cleanup(app: &AppHandle, gen: u64) {
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(15));
        let is_still_idle = |h: &AppHandle| {
            h.try_state::<WindowState>()
                .map(|s| {
                    s.main_hide_gen.load(Ordering::SeqCst) == gen
                        && !s.visible.load(Ordering::SeqCst)
                })
                .unwrap_or(false)
        };
        if !is_still_idle(&handle) {
            return;
        }
        if handle.get_webview_window("settings").is_none() {
            suspend_main_webview_if_idle(&handle, gen);
            std::thread::sleep(Duration::from_millis(400));
            if !is_still_idle(&handle) {
                return;
            }
            if !crate::tailremote_viewer::has_open_viewers(&handle) {
                crate::stats::trim_process_tree_working_sets();
            }
        }

        let get_mode_and_secs = |h: &AppHandle| {
            h.try_state::<WindowState>()
                .map(|s| {
                    let mode = s
                        .idle_memory_mode
                        .lock()
                        .map(|g| g.clone())
                        .unwrap_or_else(|_| "standby".into());
                    let mins = s.idle_destroy_minutes.load(Ordering::SeqCst).clamp(1, 60);
                    (mode, (mins as u64) * 60)
                })
                .unwrap_or_else(|| ("standby".into(), 180))
        };

        let (initial_mode, _) = get_mode_and_secs(&handle);
        if initial_mode != "zero" {
            return;
        }

        let mut elapsed_secs: u64 = 15;
        loop {
            let (mode, target_secs) = get_mode_and_secs(&handle);
            if mode != "zero" || !is_still_idle(&handle) {
                return;
            }
            if elapsed_secs >= target_secs {
                let blocked = handle.get_webview_window("settings").is_some()
                    || handle.get_webview_window("tray-menu").is_some()
                    || crate::bridges::has_active_shell_streams(&handle)
                    || crate::tailremote_viewer::has_open_viewers(&handle);
                if blocked {
                    std::thread::sleep(Duration::from_secs(10));
                    elapsed_secs += 10;
                    continue;
                }
                let destroy_handle = handle.clone();
                let _ = handle.run_on_main_thread(move || {
                    let still_idle = destroy_handle
                        .try_state::<WindowState>()
                        .map(|s| {
                            s.main_hide_gen.load(Ordering::SeqCst) == gen
                                && !s.visible.load(Ordering::SeqCst)
                        })
                        .unwrap_or(false);
                    let blocked_now = destroy_handle.get_webview_window("settings").is_some()
                        || destroy_handle.get_webview_window("tray-menu").is_some()
                        || crate::bridges::has_active_shell_streams(&destroy_handle)
                        || crate::tailremote_viewer::has_open_viewers(&destroy_handle);
                    if !still_idle || blocked_now {
                        return;
                    }
                    if let Some(main_win) = destroy_handle.get_webview_window("main") {
                        logger::info("window", "main window destroyed in zero-idle mode");
                        if let Some(state) = destroy_handle.try_state::<WindowState>() {
                            state.main_ready.store(false, Ordering::SeqCst);
                            if let Ok(mut guard) = state.backdrop_luma_last.lock() {
                                *guard = None;
                            }
                        }
                        let _ = main_win.destroy();
                        let trim_handle = destroy_handle.clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(Duration::from_millis(500));
                            if !is_main_visible(&trim_handle) {
                                crate::stats::trim_process_tree_working_sets();
                            }
                        });
                    }
                });
                return;
            }
            std::thread::sleep(Duration::from_secs(1));
            elapsed_secs += 1;
        }
    });
}

pub fn toggle_main_window(app: &AppHandle) {
    hide_tray_menu(app);
    let Some(window) = app.get_webview_window("main") else {
        show_main_window(app);
        return;
    };
    let visible = is_main_visible(app);
    let focused = window
        .hwnd()
        .ok()
        .map(|h| is_main_foreground(HWND(h.0 as *mut c_void)))
        .unwrap_or_else(|| window.is_focused().unwrap_or(false));
    if visible && focused {
        hide_main_window(app);
    } else {
        show_main_window(app);
    }
}

pub fn should_auto_hide_on_blur(app: &AppHandle) -> bool {
    if let Some(state) = app.try_state::<WindowState>() {
        if state.appearance_preview_active.load(Ordering::SeqCst) {
            return false;
        }
        if !state.hide_on_blur.load(Ordering::SeqCst) {
            return false;
        }
        if state.blur_suppress_count.load(Ordering::SeqCst) > 0
            || state.frontend_blur_suppress.load(Ordering::SeqCst)
        {
            return false;
        }
        if let Ok(guard) = state.last_shown.lock() {
            if let Some(ts) = *guard {
                if ts.elapsed() < Duration::from_millis(200) {
                    return false;
                }
            }
        }
    }
    true
}

/// MUST only be called from an async command or spawned async task (never sync command/event handler),
/// otherwise WebviewWindowBuilder::build() deadlocks the Windows WebView2 UI thread.
pub fn open_settings_window(app: &AppHandle, tab: Option<String>) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window("settings") {
        logger::info("window", "focusing existing settings window");
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        if let Ok(raw_hwnd) = existing.hwnd() {
            unsafe {
                let _ = SetForegroundWindow(HWND(raw_hwnd.0 as *mut c_void));
            }
        }
        if app
            .try_state::<WindowState>()
            .map(|s| s.appearance_preview_active.load(Ordering::SeqCst))
            .unwrap_or(false)
        {
            sync_preview_window_position(app, false);
        }
        if let Some(t) = tab {
            let _ = app.emit("launcher://settings-navigate", json!({ "tab": t }));
        }
        return Ok(());
    }

    if SETTINGS_CREATING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        logger::info("window", "settings window creation already in progress, skipping duplicate");
        return Ok(());
    }
    let _guard = CreatingGuard;

    let sanitized_tab = tab.as_deref().map(|t| {
        t.trim()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '-' | '_'))
            .collect::<String>()
    });
    let url = match sanitized_tab.as_deref() {
        Some(t) if !t.is_empty() => format!("settings.html?tab={t}"),
        _ => "settings.html".to_string(),
    };

    logger::info("window", &format!("creating independent settings window ({url})"));

    let is_dark = current_effective_is_dark(app);
    let settings_bg = if is_dark {
        Color(21, 24, 32, 255)
    } else {
        Color(243, 245, 249, 255)
    };
    let builder = WebviewWindowBuilder::new(app, "settings", WebviewUrl::App(url.into()))
        .title("Alight 设置")
        .inner_size(SETTINGS_WIN_LOGICAL_W, SETTINGS_WIN_LOGICAL_H)
        .min_inner_size(720.0, 480.0)
        .resizable(true)
        .decorations(false)
        .transparent(false)
        .always_on_top(false)
        .skip_taskbar(false)
        .visible(false)
        .shadow(true)
        .background_color(settings_bg);

    let win = builder.build().map_err(|e| {
        let msg = format!("创建设置窗口失败：{e}");
        logger::error("window", &msg);
        msg
    })?;

    if let Some(monitor) = monitor_at_cursor(&win) {
        apply_window_position_for_monitor(
            app,
            &win,
            monitor,
            SETTINGS_WIN_LOGICAL_W,
            SETTINGS_WIN_LOGICAL_H,
            0.5,
            true,
        );
    }

    if let Ok(raw_hwnd) = win.hwnd() {
        apply_dwm_chrome_flags(HWND(raw_hwnd.0 as *mut c_void), is_dark);
    }
    apply_webview_low_memory(&win);

    let app_handle = app.clone();
    let moved_settings_win = win.clone();
    win.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { .. } => {
            logger::info("window", "settings window close requested");
            let _ = set_appearance_live_preview(&app_handle, false);
            if let Some(hk) = app_handle.try_state::<crate::hotkey::HotkeyManager>() {
                hk.set_paused(false);
            }
        }
        WindowEvent::Moved(pos) => {
            record_window_position(&app_handle, &moved_settings_win, *pos, true);
            if app_handle
                .try_state::<WindowState>()
                .map(|s| s.appearance_preview_active.load(Ordering::SeqCst))
                .unwrap_or(false)
                && !moved_settings_win.is_minimized().unwrap_or(false)
            {
                sync_preview_window_position(&app_handle, false);
            }
        }
        WindowEvent::Resized(_) => {
            if app_handle
                .try_state::<WindowState>()
                .map(|s| s.appearance_preview_active.load(Ordering::SeqCst))
                .unwrap_or(false)
                && !moved_settings_win.is_minimized().unwrap_or(false)
            {
                sync_preview_window_position(&app_handle, false);
            }
        }
        WindowEvent::ThemeChanged(_) => {
            handle_system_theme_changed(&app_handle);
        }
        WindowEvent::Destroyed => {
            logger::info("window", "settings window destroyed");
            let _ = set_appearance_live_preview(&app_handle, false);
            if let Some(hk) = app_handle.try_state::<crate::hotkey::HotkeyManager>() {
                hk.set_paused(false);
            }
            schedule_auxiliary_trim(&app_handle);
        }
        _ => {}
    });

    // Safety fallback: show after 800ms if frontend mount IPC hasn't shown it yet
    let fallback_handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(800));
        if let Some(settings_win) = fallback_handle.get_webview_window("settings") {
            if !settings_win.is_visible().unwrap_or(false) {
                logger::info("window", "settings fallback show triggered");
                show_settings_window(&fallback_handle);
            }
        }
    });

    Ok(())
}

pub fn show_settings_window(app: &AppHandle) {
    let Some(win) = app.get_webview_window("settings") else {
        return;
    };
    let raw_hwnd = win.hwnd().ok().map(|h| HWND(h.0 as *mut c_void));
    let _cloak = raw_hwnd.map(CloakGuard::cloak);
    let _ = win.unminimize();
    let _ = win.show();
    let _ = win.set_focus();
    if let Some(hwnd) = raw_hwnd {
        unsafe {
            let _ = SetForegroundWindow(hwnd);
        }
    }
    unsafe {
        let _ = DwmFlush();
        let _ = DwmFlush();
    }
}

pub fn minimize_settings_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("settings") {
        let _ = win.minimize();
    }
}

pub fn close_settings_window(app: &AppHandle) {
    let _ = set_appearance_live_preview(app, false);
    if let Some(hk) = app.try_state::<crate::hotkey::HotkeyManager>() {
        hk.set_paused(false);
    }
    if let Some(win) = app.get_webview_window("settings") {
        logger::info("window", "destroying settings window from Rust");
        let _ = win.destroy();
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(500));
        if handle.get_webview_window("settings").is_none()
            && handle.get_webview_window("tray-menu").is_none()
        {
            crate::stats::trim_process_tree_working_sets();
        }
    });
}

fn monitor_at_point(window: &WebviewWindow, x: i32, y: i32) -> Option<tauri::Monitor> {
    if let Ok(monitors) = window.available_monitors() {
        for m in monitors {
            let pos = m.position();
            let size = m.size();
            if x >= pos.x
                && x < pos.x + size.width as i32
                && y >= pos.y
                && y < pos.y + size.height as i32
            {
                return Some(m);
            }
        }
    }
    window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())
}

fn position_tray_menu_at_point(window: &WebviewWindow, cursor_x: i32, cursor_y: i32) {
    let Some(monitor) = monitor_at_point(window, cursor_x, cursor_y) else {
        return;
    };
    let scale = monitor.scale_factor();
    let phys_w = (TRAY_MENU_WIDTH * scale).round() as i32;
    let phys_h = (TRAY_MENU_HEIGHT * scale).round() as i32;
    let margin = (8.0 * scale).round() as i32;

    let mon_pos = monitor.position();
    let mon_size = monitor.size();
    let work = monitor.work_area();

    let min_x = mon_pos.x + margin;
    let max_x = (mon_pos.x + mon_size.width as i32 - phys_w - margin).max(min_x);
    let x = cursor_x.clamp(min_x, max_x);

    let work_top = work.position.y;
    let work_bottom = work.position.y + work.size.height as i32;
    let y = if cursor_y >= work_bottom {
        (work_bottom - phys_h - margin).max(work_top + margin)
    } else if cursor_y < work_top {
        work_top + margin
    } else if cursor_y - phys_h - margin >= work_top + margin {
        cursor_y - phys_h - margin
    } else {
        let min_y = work_top + margin;
        let max_y = (work_bottom - phys_h - margin).max(min_y);
        (cursor_y + margin).clamp(min_y, max_y)
    };

    let _ = window.set_position(PhysicalPosition::new(x, y));
}

pub fn is_tray_menu_visible(app: &AppHandle) -> bool {
    app.try_state::<WindowState>()
        .map(|s| s.tray_visible.load(Ordering::SeqCst))
        .unwrap_or(false)
}

pub fn should_auto_hide_tray_on_blur(app: &AppHandle) -> bool {
    if let Some(state) = app.try_state::<WindowState>() {
        if let Ok(guard) = state.tray_last_shown.lock() {
            if let Some(ts) = *guard {
                if ts.elapsed() < Duration::from_millis(150) {
                    return false;
                }
            }
        }
    }
    true
}

fn schedule_tray_destroy_if_idle(app: &AppHandle, gen: u64) {
    let destroy_handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(3));
        let still_hidden = destroy_handle
            .try_state::<WindowState>()
            .map(|s| {
                s.tray_hide_gen.load(Ordering::SeqCst) == gen
                    && !s.tray_visible.load(Ordering::SeqCst)
                    && !s.tray_pending_show.load(Ordering::SeqCst)
            })
            .unwrap_or(false);
        if still_hidden {
            if let Some(w) = destroy_handle.get_webview_window("tray-menu") {
                logger::info("window", "tray-menu destroyed after idle");
                let _ = w.destroy();
                schedule_auxiliary_trim(&destroy_handle);
            }
        }
    });
}

pub fn hide_tray_menu(app: &AppHandle) {
    let mut hide_gen: Option<u64> = None;
    if let Some(state) = app.try_state::<WindowState>() {
        state.tray_pending_show.store(false, Ordering::SeqCst);
        state.tray_visible.store(false, Ordering::SeqCst);
        hide_gen = Some(state.tray_hide_gen.fetch_add(1, Ordering::SeqCst) + 1);
    }
    if let Some(win) = app.get_webview_window("tray-menu") {
        if let Ok(raw_hwnd) = win.hwnd() {
            let hwnd = HWND(raw_hwnd.0 as *mut c_void);
            set_cloaked(hwnd, true);
            set_hidden_interaction(hwnd, true);
        } else {
            let _ = win.hide();
        }
    }
    if let Some(gen) = hide_gen {
        schedule_tray_destroy_if_idle(app, gen);
    }
}

pub fn show_tray_menu_ready(app: &AppHandle) {
    let should_show = app
        .try_state::<WindowState>()
        .map(|s| s.tray_pending_show.swap(false, Ordering::SeqCst))
        .unwrap_or(false);
    if !should_show {
        return;
    }
    let Some(win) = app.get_webview_window("tray-menu") else {
        return;
    };
    let (ax, ay) = app
        .try_state::<WindowState>()
        .and_then(|s| s.tray_anchor.lock().ok().map(|g| *g))
        .unwrap_or_else(|| {
            let mut pt = POINT::default();
            let _ = unsafe { GetCursorPos(&mut pt) };
            (pt.x, pt.y)
        });
    position_tray_menu_at_point(&win, ax, ay);
    if let Some(state) = app.try_state::<WindowState>() {
        state.tray_visible.store(true, Ordering::SeqCst);
        if let Ok(mut guard) = state.tray_last_shown.lock() {
            *guard = Some(Instant::now());
        }
    }
    if let Ok(raw_hwnd) = win.hwnd() {
        let hwnd = HWND(raw_hwnd.0 as *mut c_void);
        set_hidden_interaction(hwnd, false);
        set_cloaked(hwnd, false);
        let _ = win.set_focus();
        unsafe {
            let _ = SetForegroundWindow(hwnd);
        }
    } else {
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn apply_tray_menu_surface(win: &WebviewWindow, is_dark: bool) {
    let Ok(raw_hwnd) = win.hwnd() else {
        return;
    };
    let hwnd = HWND(raw_hwnd.0 as *mut c_void);
    prepare_dwm_surface(hwnd, is_dark);
    let tint = if is_dark {
        (18, 20, 26, 215)
    } else {
        (248, 250, 253, 228)
    };
    if apply_swca_acrylic(hwnd, tint) {
        let _ = win.set_background_color(Some(Color(0, 0, 0, 0)));
        return;
    }
    if apply_swca_blur(hwnd) {
        let _ = win.set_background_color(Some(Color(0, 0, 0, 0)));
        return;
    }
    let solid = if is_dark {
        Color(24, 27, 34, 255)
    } else {
        Color(248, 250, 253, 255)
    };
    let _ = win.set_background_color(Some(solid));
}

/// MUST only be called from an async command or spawned async task (never sync tray callback),
/// otherwise WebviewWindowBuilder::build() deadlocks the Windows WebView2 UI thread.
pub fn open_tray_menu(app: &AppHandle, refresh_payload: serde_json::Value) -> Result<(), String> {
    if let Some(state) = app.try_state::<WindowState>() {
        state.tray_hide_gen.fetch_add(1, Ordering::SeqCst);
    }
    let mut pt = POINT::default();
    let _ = unsafe { GetCursorPos(&mut pt) };
    if let Some(state) = app.try_state::<WindowState>() {
        if let Ok(mut anchor) = state.tray_anchor.lock() {
            *anchor = (pt.x, pt.y);
        }
    }

    if let Some(win) = app.get_webview_window("tray-menu") {
        let _ = app.emit("tray://refresh", refresh_payload);
        position_tray_menu_at_point(&win, pt.x, pt.y);
        if let Some(state) = app.try_state::<WindowState>() {
            state.tray_pending_show.store(false, Ordering::SeqCst);
            state.tray_visible.store(true, Ordering::SeqCst);
            if let Ok(mut guard) = state.tray_last_shown.lock() {
                *guard = Some(Instant::now());
            }
        }
        if let Ok(raw_hwnd) = win.hwnd() {
            let hwnd = HWND(raw_hwnd.0 as *mut c_void);
            set_hidden_interaction(hwnd, false);
            set_cloaked(hwnd, false);
            let _ = win.set_focus();
            unsafe {
                let _ = SetForegroundWindow(hwnd);
            }
        } else {
            let _ = win.show();
            let _ = win.set_focus();
        }
        return Ok(());
    }

    if TRAY_CREATING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Ok(());
    }
    let _guard = TrayCreatingGuard;

    if let Some(state) = app.try_state::<WindowState>() {
        state.tray_pending_show.store(true, Ordering::SeqCst);
    }

    let builder = WebviewWindowBuilder::new(app, "tray-menu", WebviewUrl::App("tray.html".into()))
        .title("Alight 托盘菜单")
        .inner_size(TRAY_MENU_WIDTH, TRAY_MENU_HEIGHT)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .shadow(true)
        .background_color(Color(16, 18, 24, 0));

    let win = builder.build().map_err(|e| {
        if let Some(state) = app.try_state::<WindowState>() {
            state.tray_pending_show.store(false, Ordering::SeqCst);
        }
        let msg = format!("创建托盘菜单窗口失败：{e}");
        logger::error("window", &msg);
        msg
    })?;

    let still_pending = app
        .try_state::<WindowState>()
        .map(|s| s.tray_pending_show.load(Ordering::SeqCst))
        .unwrap_or(false);
    if !still_pending {
        hide_tray_menu(app);
        return Ok(());
    }

    let is_dark = current_effective_is_dark(app);
    position_tray_menu_at_point(&win, pt.x, pt.y);
    let hwnd_opt = win.hwnd().ok().map(|h| HWND(h.0 as *mut c_void));
    if let Some(hwnd) = hwnd_opt {
        set_cloaked(hwnd, true);
    }
    let _ = win.show();
    if let Some(hwnd) = hwnd_opt {
        set_hidden_interaction(hwnd, true);
    }
    apply_tray_menu_surface(&win, is_dark);
    apply_webview_low_memory(&win);

    let handle = app.clone();
    win.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            hide_tray_menu(&handle);
        }
        WindowEvent::Focused(false) => {
            if is_tray_menu_visible(&handle) && should_auto_hide_tray_on_blur(&handle) {
                hide_tray_menu(&handle);
            }
        }
        _ => {}
    });

    let still_pending_after = app
        .try_state::<WindowState>()
        .map(|s| s.tray_pending_show.load(Ordering::SeqCst))
        .unwrap_or(false);
    if !still_pending_after {
        hide_tray_menu(app);
        return Ok(());
    }

    // Safety fallback: show after 400ms if frontend ready IPC hasn't fired yet
    let fallback_handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(400));
        show_tray_menu_ready(&fallback_handle);
    });

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn monitor_key_distinguishes_positions_and_sizes() {
        let a = format_monitor_key("DISPLAY1", 0, 0, 2560, 1440);
        let b = format_monitor_key("DISPLAY2", 2560, 0, 2560, 1440);
        assert_ne!(a, b);
        assert_eq!(a, "DISPLAY1|0,0,2560x1440");
    }

    #[test]
    fn clamp_point_keeps_window_inside_work_area() {
        // Inside stays untouched
        assert_eq!(
            clamp_point_to_work_area(400, 200, 680, 446, 0, 0, 1920, 1040),
            (400, 200)
        );
        // Overflow right/bottom clamps back in
        assert_eq!(
            clamp_point_to_work_area(1700, 900, 680, 446, 0, 0, 1920, 1040),
            (1240, 594)
        );
        // Negative secondary monitor works properly
        assert_eq!(
            clamp_point_to_work_area(-2200, -100, 680, 446, -1920, 0, 1920, 1040),
            (-1920, 0)
        );
    }

    #[test]
    fn classify_ime_profile_handles_builtin_third_party_imm_and_non_zh() {
        let ms_pinyin = classify_ime_profile(0x0804_0804, Some(CLSID_MS_PINYIN));
        assert_eq!(ms_pinyin.kind, ImeProfileKind::MicrosoftBuiltIn);
        assert_eq!(ms_pinyin.label, "ms-pinyin");

        let ms_wubi = classify_ime_profile(0x0804_0804, Some(CLSID_MS_WUBI));
        assert_eq!(ms_wubi.kind, ImeProfileKind::MicrosoftBuiltIn);
        assert_eq!(ms_wubi.label, "ms-wubi");

        let ms_bopomofo = classify_ime_profile(0x0404_0404, Some(CLSID_MS_BOPOMOFO));
        assert_eq!(ms_bopomofo.kind, ImeProfileKind::MicrosoftBuiltIn);
        assert_eq!(ms_bopomofo.label, "ms-bopomofo");

        let ms_changjie = classify_ime_profile(0x0C04_0C04, Some(CLSID_MS_CHANGJIE));
        assert_eq!(ms_changjie.kind, ImeProfileKind::MicrosoftBuiltIn);
        assert_eq!(ms_changjie.label, "ms-changjie");

        let wetype = classify_ime_profile(0x0804_0804, Some(CLSID_WETYPE));
        assert_eq!(wetype.kind, ImeProfileKind::ThirdPartyChinese);
        assert_eq!(wetype.label, "wetype");

        let sogou = classify_ime_profile(0x0804_0804, Some(CLSID_SOGOU));
        assert_eq!(sogou.kind, ImeProfileKind::ThirdPartyChinese);
        assert_eq!(sogou.label, "sogou");

        let rime = classify_ime_profile(0x0804_0804, Some(CLSID_RIME));
        assert_eq!(rime.kind, ImeProfileKind::ThirdPartyChinese);
        assert_eq!(rime.label, "rime");

        let unknown_third_party = classify_ime_profile(
            0x0804_0804,
            Some(GUID::from_u128(0x11111111_2222_3333_4444_555555555555)),
        );
        assert_eq!(unknown_third_party.kind, ImeProfileKind::ThirdPartyChinese);

        let no_clsid_zh = classify_ime_profile(0x0804_0804, None);
        assert_eq!(no_clsid_zh.kind, ImeProfileKind::ThirdPartyChinese);
        assert_eq!(no_clsid_zh.label, "unknown-zh");

        let legacy_imm = classify_ime_profile(0xE020_0804, None);
        assert_eq!(legacy_imm.kind, ImeProfileKind::ThirdPartyChinese);
        assert!(legacy_imm.label.starts_with("imm("));

        let en_us = classify_ime_profile(0x0409_0409, None);
        assert_eq!(en_us.kind, ImeProfileKind::NonChineseLayout);
    }

    #[test]
    fn docked_preview_flips_at_edges_and_stays_inside_work_area() {
        // Default right side fits on 1920x1040
        let (x, y, side) = compute_docked_preview_position(
            200, 200, 820, 560, 680, 446, 0, 0, 1920, 1040, 12, 10, 1,
        );
        assert_eq!(side, 1);
        assert_eq!(x, 200 + 820 + 12);
        assert_eq!(y, 200 + (560 - 446) / 2);

        // Dragged near right edge -> flips to left side
        let (lx, _ly, lside) = compute_docked_preview_position(
            1060, 200, 820, 560, 680, 446, 0, 0, 1920, 1040, 12, 10, 1,
        );
        assert_eq!(lside, -1);
        assert_eq!(lx, 1060 - 12 - 680);

        // Dragged near left edge while docked left -> flips back to right side
        let (rx, _ry, rside) = compute_docked_preview_position(
            40, 200, 820, 560, 680, 446, 0, 0, 1920, 1040, 12, 10, -1,
        );
        assert_eq!(rside, 1);
        assert_eq!(rx, 40 + 820 + 12);

        // Narrow screen where neither side fits -> tries below
        let (_bx, by, bside) = compute_docked_preview_position(
            100, 20, 820, 500, 680, 446, 0, 0, 1280, 1040, 12, 10, 1,
        );
        assert_eq!(bside, 2);
        assert_eq!(by, 20 + 500 + 12);

        // Very tight screen -> always clamped within work area
        let (cx, cy, _cside) = compute_docked_preview_position(
            100, 100, 820, 560, 680, 446, 0, 0, 1024, 720, 12, 10, 1,
        );
        assert!(cx >= 0 && cx + 680 <= 1024);
        assert!(cy >= 0 && cy + 446 <= 720);
    }

    #[test]
    fn ime_state_predicates_distinguish_open1_conv0() {
        // Key regression: (conv=0x0, open=1) is English on MS Pinyin but Chinese on WeType/Rime
        assert!(is_ime_english(ImeProfileKind::MicrosoftBuiltIn, 0x0, 1));
        assert!(!is_ime_chinese(ImeProfileKind::MicrosoftBuiltIn, 0x0, 1));
        assert!(is_ime_chinese(ImeProfileKind::MicrosoftBuiltIn, 0x401, 1));
        assert!(!is_ime_english(ImeProfileKind::MicrosoftBuiltIn, 0x401, 1));
        assert!(is_ime_english(ImeProfileKind::MicrosoftBuiltIn, 0x1, 0));

        assert!(!is_ime_english(ImeProfileKind::ThirdPartyChinese, 0x0, 1));
        assert!(is_ime_chinese(ImeProfileKind::ThirdPartyChinese, 0x0, 1));
        assert!(is_ime_english(ImeProfileKind::ThirdPartyChinese, 0x0, 0));
        assert!(!is_ime_chinese(ImeProfileKind::ThirdPartyChinese, 0x0, 0));
        assert!(!is_ime_english(ImeProfileKind::ThirdPartyChinese, 0x1, 0));
        assert!(!is_ime_chinese(ImeProfileKind::ThirdPartyChinese, 0x1, 0));

        assert!(is_ime_english(ImeProfileKind::NonChineseLayout, 0x401, 1));
        assert!(!is_ime_chinese(ImeProfileKind::NonChineseLayout, 0x401, 1));
    }
}
